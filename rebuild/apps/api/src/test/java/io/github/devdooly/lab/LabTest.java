package io.github.devdooly.lab;

import static org.assertj.core.api.Assertions.*;

import io.github.devdooly.lab.sensor.SensorRules;
import io.github.devdooly.lab.transport.VerifiedStore;
import java.net.URI;
import java.net.http.*;
import java.nio.file.Path;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
    "spring.datasource.url=jdbc:h2:mem:test;MODE=MariaDB;DATABASE_TO_LOWER=TRUE",
    "lab.mode=local"
})
class LabTest {
    @TempDir static Path objects;
    @DynamicPropertySource static void files(DynamicPropertyRegistry registry) {
        registry.add("lab.directory", () -> objects.toString());
    }

    @Autowired RunLedger ledger;
    @Autowired Pipeline pipeline;
    @Autowired VerifiedStore store;
    @Autowired JdbcTemplate db;
    @LocalServerPort int port;
    final String id = "synthetic-v1-seed-42";
    final HttpClient client = HttpClient.newHttpClient();
    final JsonMapper mapper = JsonMapper.builder().build();

    private HttpResponse<String> request(String method, String path) throws Exception {
        var req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path))
            .method(method, HttpRequest.BodyPublishers.noBody()).build();
        return client.send(req, HttpResponse.BodyHandlers.ofString());
    }

    @Test void workerObservationIsReadOnlyAndContainsNoConnectionDetails() throws Exception {
        var response = request("GET", "/api/worker/observation");
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");
        assertThat(response.body()).doesNotContain("jdbc:", "127.0.0.1", "password", "secret", "accessKey");
        var view = mapper.readTree(response.body());
        assertThat(view.get("enabled").booleanValue()).isFalse();
        assertThat(view.get("items").size()).isZero();
        assertThat(request("POST", "/api/worker/observation").statusCode()).isEqualTo(405);
    }

    @Test void releaseRequiresBothFullRevisionAndImageDigest() {
        String revision = "0123456789abcdef".repeat(2) + "00000000";
        String digest = "sha256:" + "ad".repeat(32);
        assertThat(ReadApi.validatedDigest(revision, digest)).isEqualTo(digest);
        assertThat(ReadApi.validatedDigest(revision.substring(0, 7), digest)).isNull();
        assertThat(ReadApi.validatedDigest("unknown", digest)).isNull();
        for (String malformed : new String[]{"", "latest", "registry/app@" + digest, digest + "x", digest + "\n"}) {
            assertThat(ReadApi.validatedDigest(revision, malformed)).isNull();
        }
    }

    @Test void mixedStorageModesAreRejected() {
        Lab.verifyMode(true, "integration", "MariaDB");
        Lab.verifyMode(false, "local", "H2");
        assertThatIllegalStateException().isThrownBy(() -> Lab.verifyMode(true, "local", "MariaDB"));
        assertThatIllegalStateException().isThrownBy(() -> Lab.verifyMode(false, "integration", "H2"));
        assertThatIllegalStateException().isThrownBy(() -> Lab.verifyMode(true, "integration", "H2"));
    }

    @Test void detailAndListExposePersistedRows() throws Exception {
        var list = mapper.readTree(request("GET", "/api/demo/runs").body());
        assertThat(list.get("items").size()).isEqualTo(4);
        var large = mapper.readTree(request("GET", "/api/demo/runs/synthetic-v3-seed-42").body());
        assertThat(large.get("outcomes").size()).isEqualTo(20_000);
        assertThat(large.get("series").size()).isEqualTo(15_000);
        assertThat(large.get("failureCount").intValue()).isEqualTo(3_000);
        assertThat(large.get("duplicateCount").intValue()).isEqualTo(2_000);
        var run = mapper.readTree(request("GET", "/api/demo/runs/" + id).body());
        assertThat(run.get("id").stringValue()).isEqualTo(id);
        assertThat(run.get("outcomes").size()).isEqualTo(12);
        assertThat(run.get("series").size()).isEqualTo(7);
        assertThat(run.get("failureReasons").size()).isEqualTo(3);
        assertThat(run.get("outcomes").get(4).get("eventTime").stringValue()).isEqualTo("not-a-timestamp");
        assertThat(run.get("startedAt").stringValue()).endsWith("Z");
        assertThat(request("GET", "/actuator/health").statusCode()).isEqualTo(200);
        assertThat(request("GET", "/api/platform/summary").body()).contains("NOT_CONFIGURED", "H2");
        assertThat(request("GET", "/api/platform/releases").body()).contains("LOCAL_RUNTIME");
        var jobs = request("GET", "/api/jobs/observation");
        assertThat(jobs.headers().firstValue("cache-control")).contains("no-store");
        assertThat(jobs.body()).contains("exportedAt").doesNotContain("password", "jdbc:", "secret");
    }

    @Test void noExecutionFromTheBrowser() throws Exception {
        var unknown = request("GET", "/api/demo/runs/unknown");
        assertThat(unknown.statusCode()).isEqualTo(404);
        assertThat(unknown.body()).contains("RUN_NOT_FOUND");
        for (String path : new String[]{"/api/demo/runs", "/api/jobs/observation", "/api/platform/summary"}) {
            assertThat(request("POST", path).statusCode()).isEqualTo(405);
        }
    }

    @Test void replayAndConflictingMessagesLeaveExistingRunUntouched() {
        var before = ledger.get(id);
        pipeline.reconcile((pending, receive) -> {
            assertThat(pending).isEmpty();
            receive.accept(id, before.sourceHash());
        });
        assertThatThrownBy(() -> pipeline.reconcile((pending, receive) -> receive.accept(id, "0".repeat(64))))
            .isInstanceOf(IllegalStateException.class);
        assertThat(ledger.get(id)).isEqualTo(before);
        assertThat(ledger.outcomes(id)).hasSize(12);
    }

    @Test void rollbackRestoresQueuedJobOnFailedBatch() {
        var rows = SensorRules.classify(Scenario.byId(id).readings());
        String key = "rollback-fixture";
        ledger.queue(key, "a".repeat(64));
        try {
            assertThatThrownBy(() -> ledger.commit(key, "a".repeat(64), java.util.List.of(rows.getFirst(), rows.getFirst())))
                .isInstanceOf(org.springframework.dao.DataAccessException.class);
            assertThat(ledger.get(key).completedAt()).isNull();
            assertThat(ledger.outcomes(key)).isEmpty();
        } finally {
            db.update("DELETE FROM lab_run WHERE id=?", key);
        }
    }

    @Test void alteredMeasurementCannotBePublishedEvenWithTheSameTotals() throws Exception {
        double value = ledger.outcomes(id).getFirst().value();
        String update = "UPDATE lab_event SET reading_value=? WHERE run_id=? AND seq_no=1";
        db.update(update, value + 1, id);
        try {
            var response = request("GET", "/api/demo/runs/" + id);
            assertThat(response.statusCode()).isEqualTo(503);
            assertThat(response.body()).contains("OBSERVATION_UNAVAILABLE").doesNotContain("reading_value");
            assertThatThrownBy(() -> pipeline.reconcile(Map::forEach))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("Stored outcomes");
        } finally {
            db.update(update, value, id);
        }
    }

    @Test void recoveryAfterDbCommitAndPartialExport() {
        db.update("UPDATE lab_run SET exported_at=NULL, failures_hash=NULL, result_hash=NULL WHERE id=?", id);
        db.update("DELETE FROM lab_event WHERE run_id=?", id);
        db.update("UPDATE lab_run SET completed_at=NULL WHERE id=?", id);
        assertThatThrownBy(() -> pipeline.reconcile((pending, process) -> {
            pending.forEach(process);
            throw new IllegalStateException("offset not acknowledged");
        })).hasMessage("offset not acknowledged");
        var completed = ledger.get(id);
        assertThat(completed.completedAt()).isNotNull();
        assertThat(completed.exportedAt()).isNull();
        var interrupted = new Pipeline(ledger, (key, bytes) -> {
            if (key.equals(id + "/failures.json")) throw new IllegalStateException("second file unavailable");
            store.ensure(key, bytes);
        });
        assertThatThrownBy(() -> interrupted.reconcile((pending, process) -> process.accept(id, completed.sourceHash())))
            .hasMessage("second file unavailable");
        assertThat(ledger.get(id)).isEqualTo(completed);
        pipeline.reconcile(Map::forEach);
        assertThat(ledger.get(id).completedAt()).isEqualTo(completed.completedAt());
        assertThat(ledger.get(id).exportedAt()).isNotNull();
        assertThat(ledger.outcomes(id)).hasSize(12);
    }
}

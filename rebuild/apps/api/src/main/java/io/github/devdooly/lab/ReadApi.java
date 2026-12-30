package io.github.devdooly.lab;

import io.github.devdooly.lab.sensor.Outcome;
import java.time.Clock;
import java.time.Instant;
import java.util.*;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.http.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api")
class ReadApi {
    private final RunLedger ledger;
    private final Clock clock;
    private final JdbcTemplate db;
    private final String mode;
    private final String revision;
    private final String imageDigest;
    private final Instant started;
    private final WorkQueue queue;
    private final boolean workerMode;

    ReadApi(RunLedger ledger, Clock clock, JdbcTemplate db, WorkQueue queue,
            @Value("${lab.role:batch}") String role, @Value("${lab.mode}") String mode,
            @Value("${lab.source-commit}") String revision,
            @Value("${lab.image-digest:}") String declaredDigest) {
        this.queue = queue;
        this.workerMode = role.equals("api");
        this.ledger = ledger;
        this.clock = clock;
        this.db = db;
        this.mode = mode;
        this.revision = revision.matches("[a-f0-9]{7,40}") ? revision : "unknown";
        this.imageDigest = validatedDigest(this.revision, declaredDigest);
        started = clock.instant();
    }

    // The manifest declares the digest. The delivery test checks it against the registry and running Pod.
    static String validatedDigest(String revision, String digest) {
        return revision.matches("[a-f0-9]{40}") && digest.matches("sha256:[a-f0-9]{64}") ? digest : null;
    }

    record Series(String eventTime, String sensorId, Double value) {}
    record Reason(String reason, long count) {}

    private Map<String, Object> run(RunLedger.Job job, boolean detail) {
        if (job.completedAt() == null) throw new Scenario.UnknownRun();
        var sample = Scenario.byId(job.id());
        var rows = ledger.checkedOutcomes(sample);
        var counts = rows.stream().collect(Collectors.groupingBy(Outcome::status, Collectors.counting()));
        var dto = new LinkedHashMap<String, Object>();
        dto.put("id", sample.id());
        dto.put("name", sample.name());
        dto.put("status", "COMPLETED");
        dto.put("synthetic", true);
        dto.put("seed", sample.seed());
        dto.put("startedAt", job.startedAt());
        dto.put("completedAt", job.completedAt());
        dto.put("inputCount", rows.size());
        dto.put("successCount", counts.getOrDefault("SUCCESS", 0L));
        dto.put("failureCount", counts.getOrDefault("FAILED", 0L));
        dto.put("duplicateCount", counts.getOrDefault("DUPLICATE", 0L));
        dto.put("pendingCount", 0);
        if (detail) {
            dto.put("scenario", sample.version());
            dto.put("description", sample.description());
            dto.put("observedAt", clock.instant());
            dto.put("outcomes", rows);
            dto.put("series", rows.stream().filter(o -> o.status().equals("SUCCESS"))
                .map(o -> new Series(o.eventTime(), o.sensorId(), o.value())).toList());
            var failures = rows.stream().filter(o -> o.status().equals("FAILED"))
                .collect(Collectors.groupingBy(Outcome::reason, TreeMap::new, Collectors.counting()));
            dto.put("failureReasons", failures.entrySet().stream()
                .map(e -> new Reason(e.getKey(), e.getValue())).toList());
        }
        return dto;
    }

    @GetMapping("/demo/runs")
    Map<String, Object> runs() {
        var items = ledger.jobs().stream().filter(j -> j.completedAt() != null).map(j -> run(j, false)).toList();
        return Map.of("items", items, "observedAt", clock.instant());
    }

    @GetMapping("/demo/runs/{id}")
    Map<String, Object> detail(@PathVariable String id) {
        return run(ledger.get(Scenario.byId(id).id()), true);
    }

    @GetMapping("/worker/observation")
    ResponseEntity<WorkQueue.View> worker() {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(queue.observation(workerMode));
    }

    @GetMapping("/jobs/observation")
    ResponseEntity<?> observation() {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(Map.of(
            "kind", "lab-batch", "schemaVersion", 1, "synthetic", true, "mode", mode,
            "observedAt", clock.instant(), "items", ledger.jobs()));
    }

    record Component(String name, String status, String detail) {}

    @GetMapping("/platform/summary")
    Map<String, Object> platform() {
        boolean up;
        try {
            up = Integer.valueOf(1).equals(db.queryForObject("SELECT 1", Integer.class));
        } catch (DataAccessException unavailable) {
            up = false;
        }
        boolean external = mode.equals("integration");
        return Map.of("service", "devdooly-platform-lab-api", "environment", mode, "sourceCommit", revision,
            "status", up ? "UP" : "DEGRADED", "synthetic", true, "publicExecutionEnabled", false,
            "observedAt", clock.instant(), "components", List.of(
                new Component("API", "RUNNING", "Spring Boot"),
                new Component("DATABASE", up ? "RUNNING" : "UNAVAILABLE", external ? "MariaDB" : "H2"),
                new Component("KAFKA", external ? "CONFIGURED" : "NOT_CONFIGURED", external ? "Apache Kafka" : "로컬 호출"),
                new Component("S3", external ? "CONFIGURED" : "NOT_CONFIGURED", external ? "Garage S3" : "로컬 파일")));
    }

    @GetMapping("/platform/releases")
    Map<String, Object> releases() {
        var item = new LinkedHashMap<String, Object>();
        item.put("service", "api");
        item.put("version", "0.2.0");
        item.put("sourceCommit", revision);
        item.put("imageDigest", imageDigest);
        item.put("deploymentStatus", imageDigest == null ? "LOCAL_RUNTIME" : "DIGEST_DECLARED");
        item.put("startedAt", started);
        return Map.of("items", List.of(item), "observedAt", clock.instant());
    }

    @ExceptionHandler(Scenario.UnknownRun.class)
    @ResponseStatus(HttpStatus.NOT_FOUND)
    Map<String, Object> missing() {
        return Map.of("code", "RUN_NOT_FOUND", "message", "요청한 실행 결과가 없습니다.", "observedAt", clock.instant());
    }

    @ExceptionHandler({DataAccessException.class, IllegalStateException.class, org.springframework.transaction.TransactionException.class})
    @ResponseStatus(HttpStatus.SERVICE_UNAVAILABLE)
    Map<String, Object> unavailable() {
        return Map.of("code", "OBSERVATION_UNAVAILABLE", "observedAt", clock.instant());
    }
}

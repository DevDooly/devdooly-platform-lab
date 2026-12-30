package io.github.devdooly.lab;

import static org.assertj.core.api.Assertions.*;

import java.nio.file.Path;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.annotation.Transactional;

@SpringBootTest(properties = {
    "spring.datasource.url=jdbc:h2:mem:queue;MODE=MariaDB;DATABASE_TO_LOWER=TRUE",
    "lab.mode=local"
})
@Transactional
public class WorkQueueTest {
    @TempDir static Path objects;
    @DynamicPropertySource static void files(DynamicPropertyRegistry registry) {
        registry.add("lab.directory", () -> objects.toString());
    }

    @Autowired WorkQueue queue;
    @Autowired RunLedger ledger;
    @Autowired JdbcTemplate db;
    final Scenario sample = Scenario.byId("synthetic-v1-seed-42-job-first");
    final WorkerBarrier barrier = new WorkerBarrier(new MockEnvironment());

    // H2 stands in for the owner lookup only. Session death is tested against real MariaDB.
    public static long owner(String lock) {
        if (!WorkerLease.LOCK.equals(lock)) throw new AssertionError();
        return 17L;
    }

    @BeforeEach void installOwnerLookup() {
        db.execute("CREATE ALIAS IF NOT EXISTS IS_USED_LOCK FOR \"io.github.devdooly.lab.WorkQueueTest.owner\"");
    }

    @Test void submissionIsIdempotentAndClaimSurvivesPromotion() {
        queue.submit(sample);
        var first = ledger.get(sample.id());
        queue.submit(sample);
        queue.submit(Scenario.byId("synthetic-v1-seed-43-job-second"));
        assertThat(ledger.get(sample.id())).isEqualTo(first);
        var lease = queue.promote(17L);
        var work = queue.claim(lease).orElseThrow();
        assertThat(work.id()).isEqualTo(sample.id());
        assertThat(queue.observation(true).items()).hasSize(2);
        var successor = queue.promote(17L);
        assertThat(queue.claim(successor)).contains(work);
        assertThatThrownBy(() -> queue.brokerWrite(lease, () -> { throw new AssertionError(); }))
            .isInstanceOf(WorkQueue.LostLease.class);
    }

    @Test void previousZeroIsClearedDuringDispatchAndAfterAReadFailure() {
        var lease = queue.promote(17L);
        queue.recordLag(lease, 0L);
        assertThat(queue.observation(true).lag()).isZero();
        queue.heartbeat(lease, "WORKING", "DISPATCH");
        assertThat(queue.observation(true).lag()).isNull();
        assertThat(queue.observation(true).lagObservedAt()).isNull();
        queue.recordLag(lease, 1L);
        assertThat(queue.observation(true).lagObservedAt()).isNotNull();
        queue.lagUnavailable(lease);
        assertThat(queue.observation(true).lag()).isNull();
        assertThat(queue.observation(true).lagObservedAt()).isNull();
        queue.recordLag(lease, 0L);
        assertThat(queue.observation(true).lag()).isZero();
    }

    @Test void oldGenerationCannotClearCurrentLag() {
        var first = queue.promote(17L);
        var second = queue.promote(17L);
        queue.recordLag(second, 5L);
        assertThatThrownBy(() -> queue.lagUnavailable(first)).isInstanceOf(WorkQueue.LostLease.class);
        assertThat(queue.observation(true).lag()).isEqualTo(5L);
    }

    @Test void slotConstraintRejectsTwoActiveRows() {
        queue.submit(sample);
        queue.submit(Scenario.byId("synthetic-v1-seed-43-job-second"));
        queue.claim(queue.promote(17L));
        assertThatThrownBy(() -> db.update("UPDATE lab_work SET slot_no=1, admission='ACTIVE' WHERE slot_no IS NULL"))
            .isInstanceOf(DataIntegrityViolationException.class);
    }

    @Test void replayPreservesResultsAndOnlyExportReleasesTheSlot() {
        var lease = queue.promote(17L);
        queue.submit(sample);
        String id = queue.claim(lease).orElseThrow().id();
        String hash = ledger.get(id).sourceHash();
        queue.accept(lease, id, id, hash, barrier);
        var first = ledger.get(id);
        assertThat(first.completedAt()).isNotNull();
        assertThat(first.exportedAt()).isNull();
        queue.accept(lease, id, id, hash, barrier);
        assertThat(ledger.get(id)).isEqualTo(first);
        assertThat(ledger.checkedOutcomes(sample)).hasSize(12);
        queue.dispatched(lease, id);
        assertThat(queue.observation(true).activeRunId()).isEqualTo(id);
        queue.release(lease, id, "a".repeat(64), "b".repeat(64));
        queue.submit(sample);
        assertThat(queue.claim(lease)).isEmpty();
        assertThat(queue.observation(true).activeRunId()).isNull();
    }

    @Test void ownershipLossBlocksMutationEvenWhenGenerationMatches() {
        var lease = queue.promote(17L);
        var stale = new WorkQueue.Lease(18, lease.generation());
        assertThatThrownBy(() -> queue.heartbeat(stale, "WORKING", "EXPORT"))
            .isInstanceOf(WorkQueue.LostLease.class);
    }

    @Test void batchAdmissionPreventsAConcurrentSubmit() {
        queue.beginBatch();
        queue.beginBatch();
        assertThatIllegalStateException().isThrownBy(() -> queue.submit(sample)).withMessageContaining("separate");
    }

    @Test void queuedWorkPreventsBatchEvenBeforeTheFirstWorkerStarts() {
        queue.submit(sample);
        assertThatIllegalStateException().isThrownBy(queue::beginBatch).withMessageContaining("separate");
    }

    @Test void interruptionHooksRequireBothTestAndIntegrationProfiles() {
        var env = new MockEnvironment().withProperty("lab.test-barrier", "BEFORE_DB_COMMIT");
        env.setActiveProfiles("integration");
        assertThatIllegalArgumentException().isThrownBy(() -> new WorkerBarrier(env));
        env.setActiveProfiles("integration", "fault-test");
        new WorkerBarrier(env);
    }
}

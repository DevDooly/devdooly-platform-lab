package io.github.devdooly.lab;

import io.github.devdooly.lab.transport.KafkaDispatch;
import jakarta.annotation.PreDestroy;
import java.sql.SQLException;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.annotation.Lazy;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;

/** One active process per database. A standby owns no work until it gets a fresh term. */
@Component
@Lazy
class WorkerLoop {
    static KafkaDispatch transport(Environment env) {
        return new KafkaDispatch(env.getProperty("lab.kafka.bootstrap", "127.0.0.1:19092"));
    }

    private static final Logger log = LoggerFactory.getLogger(WorkerLoop.class);
    private final Environment env;
    private final WorkQueue queue;
    private final Pipeline pipeline;
    private final RunLedger ledger;
    private final KafkaDispatch transport;
    private final WorkerBarrier barrier;
    private volatile boolean stopping;
    private String stage = "IDLE";

    WorkerLoop(Environment env, WorkQueue queue, Pipeline pipeline, RunLedger ledger) {
        this.env = env;
        this.transport = transport(env);
        this.queue = queue;
        this.pipeline = pipeline;
        this.ledger = ledger;
        this.barrier = new WorkerBarrier(env);
    }

    @PreDestroy void shutdown() { stopping = true; }

    void run() {
        try (var lease = new WorkerLease(env)) {
            boolean announced = false;
            while (!stopping && !lease.acquire()) {
                if (!env.getProperty("lab.standby", Boolean.class, true)) {
                    throw new IllegalStateException("LAB_WORKER_BUSY");
                }
                if (!announced) log.info("LAB_WORKER_STANDBY");
                announced = true;
                Thread.sleep(750);
            }
            if (stopping) return;
            WorkQueue.Lease term;
            if (lease.replicated()) {
                while (true) {
                    lease.verifySession();
                    var elected = queue.promoteMember(lease.owner());
                    if (elected.isPresent()) {
                        term = elected.get();
                        break;
                    }
                    if (!announced) log.info("LAB_WORKER_STANDBY");
                    announced = true;
                    Thread.sleep(1000);
                    if (stopping) return;
                }
            } else {
                term = queue.promote(lease.owner());
            }
            log.info("LAB_WORKER_ACTIVE generation={}", term.generation());
            loop(lease, term);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        } catch (SQLException unavailable) {
            throw new IllegalStateException("Worker session unavailable", unavailable);
        }
    }

    private void loop(WorkerLease session, WorkQueue.Lease lease) throws InterruptedException, SQLException {
        int retries = 0;
        long nextLag = System.nanoTime();
        try {
            while (!stopping) {
                session.verifySession();
                try {
                    var claimed = queue.claim(lease);
                    if (claimed.isPresent()) {
                        execute(lease, claimed.get());
                        nextLag = System.nanoTime();
                    }
                    stage = "IDLE";
                    queue.heartbeat(lease, "IDLE", stage);
                    if (System.nanoTime() - nextLag >= 0) {
                        if (!ledger.jobs().isEmpty()) observeLag(lease);
                        nextLag = System.nanoTime() + Duration.ofSeconds(8).toNanos();
                    }
                    retries = 0;
                    if (claimed.isEmpty()) Thread.sleep(750);
                } catch (WorkQueue.LostLease lost) {
                    throw lost;
                } catch (RuntimeException problem) {
                    // Retain the slot and the first uncommitted offset. A conflict never triggers overwrite.
                    queue.heartbeat(lease, "RETRYING", stage);
                    log.warn("LAB_RETRY stage={} type={}", stage, problem.getClass().getSimpleName());
                    TimeUnit.SECONDS.sleep(1L << Math.min(3, retries++));
                }
            }
        } finally {
            try { queue.heartbeat(lease, "STOPPED", "IDLE"); }
            catch (RuntimeException ignored) { log.warn("Worker could not record shutdown"); }
        }
    }

    private void observeLag(WorkQueue.Lease lease) {
        try {
            queue.recordLag(lease, transport.lag());
        } catch (org.apache.kafka.common.KafkaException | IllegalStateException failure) {
            if (failure instanceof WorkQueue.LostLease lost) throw lost;
            queue.lagUnavailable(lease);
            log.warn("LAB_LAG_UNAVAILABLE");
        }
    }

    private void step(WorkQueue.Lease lease, String name) {
        stage = name;
        queue.heartbeat(lease, "WORKING", name);
    }

    private void execute(WorkQueue.Lease lease, WorkQueue.Work work) {
        var id = work.id();
        var sample = Scenario.byId(id);
        step(lease, "STAGE");
        pipeline.verifyInput(sample);
        if ("PENDING".equals(work.dispatch())) {
            step(lease, "DISPATCH");
            var job = ledger.get(id);
            // A DB completion alone does not prove a Kafka commit. Drain any matching
            // backlog first, or publish again if the record was already acknowledged.
            transport.deliver(Map.of(id, job.sourceHash()), (received, hash) -> {
                queue.accept(lease, id, received, hash, barrier);
                if (received.equals(id)) barrier.reached("AFTER_DB_COMMIT", id);
            }, action -> queue.brokerWrite(lease, action));
            queue.dispatched(lease, id);
        }
        step(lease, "EXPORT");
        var proof = pipeline.verifyExport(sample, () -> {
            queue.check(lease);
            barrier.reached("BETWEEN_FILES", id);
            queue.check(lease);
        });
        queue.release(lease, id, proof.result(), proof.failures());
    }
}

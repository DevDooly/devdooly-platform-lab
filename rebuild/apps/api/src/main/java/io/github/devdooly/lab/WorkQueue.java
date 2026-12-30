package io.github.devdooly.lab;

import io.github.devdooly.lab.sensor.SensorRules;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.function.LongSupplier;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

/** The slot survives a dead worker. Only guarded broker writes hold the promotion lock during I/O. */
@Service
class WorkQueue {
    record Lease(long connection, long generation) {}
    record Work(String id, String admission, String dispatch, String exportStatus, Instant submittedAt) {}
    record View(String kind, int schemaVersion, boolean enabled, String state, String stage, long generation,
                Instant heartbeatAt, Instant observedAt, Long lag, Instant lagObservedAt, String activeRunId,
                List<Work> items) {}
    static final class LostLease extends IllegalStateException {}

    private final RunLedger ledger;
    private final JdbcTemplate db;
    private final Clock clock;

    WorkQueue(RunLedger ledger, JdbcTemplate db, Clock clock) {
        this.ledger = ledger;
        this.db = db;
        this.clock = clock;
    }

    private long lockedGeneration() {
        return db.queryForObject("SELECT generation FROM lab_worker WHERE singleton=1 FOR UPDATE", Long.class);
    }

    private void selectMode(String mode) {
        String current = db.queryForObject(
            "SELECT runtime_mode FROM lab_worker WHERE singleton=1 FOR UPDATE", String.class);
        if (current == null) db.update("UPDATE lab_worker SET runtime_mode=? WHERE singleton=1", mode);
        else if (!mode.equals(current)) throw new IllegalStateException("Batch and worker require separate databases");
    }

    @Transactional
    public void beginBatch() { selectMode("BATCH"); }

    @Transactional
    public void submit(Scenario sample) {
        selectMode("WORKER");
        var hash = Pipeline.digest(Pipeline.raw(sample));
        var work = byId(sample.id());
        if (work.isPresent()) {
            ledger.get(sample.id()).check(hash);
            return;
        }
        var job = ledger.queue(sample.id(), hash);
        if (job.completedAt() != null) throw new IllegalStateException("This run belongs to an earlier batch");
        db.update("""
            INSERT INTO lab_work(run_id,submitted_at,admission,dispatch_status,export_status)
            VALUES (?,?,'QUEUED','PENDING','WAITING')
            """, sample.id(), clock.millis());
    }

    private static final String OWNER = "SELECT IS_USED_LOCK(?)";

    private void requireOwner(long owner) {
        if (!Long.valueOf(owner).equals(db.queryForObject(OWNER, Long.class, WorkerLease.LOCK))) {
            throw new LostLease();
        }
    }

    @Transactional
    public Lease promote(long owner) {
        selectMode("WORKER");
        long generation = Math.incrementExact(lockedGeneration());
        requireOwner(owner);
        db.update("""
            UPDATE lab_worker SET generation=?, worker_state='IDLE', stage='IDLE', heartbeat_at=?,
                kafka_lag=NULL, lag_observed_at=NULL WHERE singleton=1
            """, generation, clock.millis());
        return new Lease(owner, generation);
    }

    // GET_LOCK is local to one server. Replicate the owner and generation in the same
    // transaction. Galera certification rejects concurrent writes to the singleton.
    @Transactional
    public Optional<Lease> promoteMember(long owner) {
        // A standby must not lock a row that the local Galera applier updates on every heartbeat.
        String read = "SELECT active_member FROM lab_worker WHERE singleton=1";
        String current = db.queryForObject(read, String.class);
        var view = GaleraView.read(db);
        if (!view.eligible(current)) return Optional.empty();
        if (!java.util.Objects.equals(current, db.queryForObject(read + " FOR UPDATE", String.class))) {
            return Optional.empty();
        }
        var lease = promote(owner);
        db.update("UPDATE lab_worker SET active_member=? WHERE singleton=1", view.local());
        return Optional.of(lease);
    }

    // Recheck the actual session as well as its generation. The lock row serializes takeover and mutation.
    void fence(Lease lease) {
        if (lockedGeneration() != lease.generation()) throw new LostLease();
        requireOwner(lease.connection());
    }

    @Transactional
    public void check(Lease lease) { fence(lease); }

    // The single-server row lock is local. Galera failover assumes the old VM has stopped.
    // The DB decision is already durable. Broker timeouts may cause replay, never a cleared slot.
    @Transactional
    public long brokerWrite(Lease lease, LongSupplier action) {
        fence(lease);
        long position = action.getAsLong();
        requireOwner(lease.connection());
        return position;
    }

    @Transactional
    public void heartbeat(Lease lease, String state, String stage) {
        fence(lease);
        db.update("UPDATE lab_worker SET worker_state=?, stage=?, heartbeat_at=? WHERE singleton=1",
            state, stage, clock.millis());
        // A zero measured before dispatch says nothing about the new message.
        if ("DISPATCH".equals(stage)) invalidateLag();
    }

    private void invalidateLag() {
        db.update("UPDATE lab_worker SET kafka_lag=NULL, lag_observed_at=NULL WHERE singleton=1 AND kafka_lag IS NOT NULL");
    }

    @Transactional
    public void lagUnavailable(Lease lease) {
        fence(lease);
        invalidateLag();
    }

    @Transactional
    public void recordLag(Lease lease, long lag) {
        fence(lease);
        if (lag < 0) throw new IllegalArgumentException("Kafka lag must not be negative");
        db.update("UPDATE lab_worker SET kafka_lag=?, lag_observed_at=? WHERE singleton=1", lag, clock.millis());
    }

    private static Work work(java.sql.ResultSet row, int n) throws java.sql.SQLException {
        return new Work(row.getString("run_id"), row.getString("admission"), row.getString("dispatch_status"),
            row.getString("export_status"), Instant.ofEpochMilli(row.getLong("submitted_at")));
    }

    private Optional<Work> byId(String id) {
        return db.query("SELECT * FROM lab_work WHERE run_id=?", WorkQueue::work, id).stream().findFirst();
    }

    @Transactional
    public Optional<Work> claim(Lease lease) {
        fence(lease);
        var active = db.query("SELECT * FROM lab_work WHERE slot_no=1", WorkQueue::work);
        if (!active.isEmpty()) return active.stream().findFirst();
        var next = db.queryForList("""
            SELECT run_id FROM lab_work WHERE admission='QUEUED'
            ORDER BY submitted_at,run_id LIMIT 1 FOR UPDATE
            """, String.class);
        if (next.isEmpty()) return Optional.empty();
        String id = next.getFirst();
        db.update("UPDATE lab_work SET admission='ACTIVE', slot_no=1 WHERE run_id=?", id);
        return byId(id);
    }

    @Transactional
    public void accept(Lease lease, String active, String received, String hash, WorkerBarrier barrier) {
        fence(lease);
        var current = byId(received).orElseThrow();
        var sample = Scenario.byId(received);
        if (!current.id().equals(sample.id()) || !Pipeline.digest(Pipeline.raw(sample)).equals(hash)) {
            throw new IllegalStateException("Dispatch identity conflict");
        }
        var job = ledger.get(received);
        job.check(hash);
        if (current.admission().equals("RELEASED")) {
            if (job.exportedAt() == null) throw new IllegalStateException("Missing export");
            ledger.checkedOutcomes(sample);
            return;
        }
        if (!active.equals(received) || !current.admission().equals("ACTIVE")) throw new IllegalStateException();
        if (job.completedAt() == null) {
            ledger.commit(received, hash, SensorRules.classify(sample.readings()));
            db.update("UPDATE lab_work SET export_status='PENDING' WHERE run_id=?", received);
            barrier.reached("BEFORE_DB_COMMIT", received);
        } else {
            ledger.checkedOutcomes(sample);
        }
        requireOwner(lease.connection());
    }

    @Transactional
    public void dispatched(Lease lease, String id) {
        fence(lease);
        if (ledger.get(id).completedAt() == null || db.update("""
            UPDATE lab_work SET dispatch_status='COMMITTED'
            WHERE run_id=? AND slot_no=1 AND export_status='PENDING'
            """, id) != 1) throw new IllegalStateException("Dispatch is not complete");
    }

    @Transactional
    public void release(Lease lease, String id, String result, String failures) {
        fence(lease);
        ledger.exported(id, result, failures);
        if (db.update("""
            UPDATE lab_work SET admission='RELEASED', export_status='EXPORTED', slot_no=NULL
            WHERE run_id=? AND slot_no=1 AND export_status='PENDING' AND dispatch_status='COMMITTED'
            """, id) != 1) throw new IllegalStateException("Export is not complete");
    }

    private static Instant instant(Long ms) { return ms == null ? null : Instant.ofEpochMilli(ms); }

    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    public View observation(boolean enabled) {
        if (!enabled) return new View("lab-worker", 1, false, "WAITING", "IDLE", 0, null,
            clock.instant(), null, null, null, List.of());
        var items = db.query("""
            SELECT * FROM lab_work ORDER BY CASE WHEN slot_no=1 THEN 0 ELSE 1 END,
            submitted_at DESC, run_id LIMIT 20
            """, WorkQueue::work);
        var active = items.stream().filter(w -> "ACTIVE".equals(w.admission())).map(Work::id).findFirst();
        return db.queryForObject("SELECT * FROM lab_worker WHERE singleton=1", (r,n) ->
            new View("lab-worker", 1, true, r.getString("worker_state"), r.getString("stage"),
                r.getLong("generation"), instant(r.getObject("heartbeat_at", Long.class)), clock.instant(),
                r.getObject("kafka_lag", Long.class), instant(r.getObject("lag_observed_at", Long.class)),
                active.orElse(null), items));
    }
}

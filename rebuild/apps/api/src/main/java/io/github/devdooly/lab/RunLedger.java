package io.github.devdooly.lab;

import io.github.devdooly.lab.sensor.Outcome;
import io.github.devdooly.lab.sensor.SensorRules;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

@Repository
class RunLedger {
    record Job(String id, String sourceHash, Instant startedAt, Instant completedAt,
               Instant exportedAt, String resultHash, String failuresHash) {
        void check(String hash) {
            if (!sourceHash.equals(hash)) throw new IllegalStateException("Source identity conflict");
        }
    }

    private final JdbcTemplate db;
    private final Clock clock;

    RunLedger(JdbcTemplate db, Clock clock) {
        this.db = db;
        this.clock = clock;
    }

    private static Instant time(ResultSet row, String name) throws SQLException {
        long ms = row.getLong(name);
        return row.wasNull() ? null : Instant.ofEpochMilli(ms);
    }

    private static Job job(ResultSet row, int index) throws SQLException {
        return new Job(row.getString("id"), row.getString("source_hash"), time(row, "started_at"),
            time(row, "completed_at"), time(row, "exported_at"), row.getString("result_hash"),
            row.getString("failures_hash"));
    }

    List<Job> jobs() {
        return db.query("SELECT * FROM lab_run ORDER BY started_at DESC, id LIMIT 20", RunLedger::job);
    }

    Job get(String id) {
        return db.query("SELECT * FROM lab_run WHERE id=?", RunLedger::job, id)
            .stream().findFirst().orElseThrow(Scenario.UnknownRun::new);
    }

    @Transactional
    public Job queue(String id, String hash) {
        var found = db.query("SELECT * FROM lab_run WHERE id=? FOR UPDATE", RunLedger::job, id);
        if (found.isEmpty()) {
            db.update("INSERT INTO lab_run(id,source_hash,started_at) VALUES (?,?,?)", id, hash, clock.millis());
        }
        var job = get(id);
        job.check(hash);
        return job;
    }

    // Lock before checking completion. A replay must never clear or append to existing results.
    @Transactional
    public void commit(String id, String hash, List<Outcome> rows) {
        var job = db.queryForObject("SELECT * FROM lab_run WHERE id=? FOR UPDATE", RunLedger::job, id);
        job.check(hash);
        if (job.completedAt() != null) return;
        db.batchUpdate("""
            INSERT INTO lab_event(run_id,seq_no,event_id,sensor_id,event_time,reading_value,verdict,reason)
            VALUES (?,?,?,?,?,?,?,?)
            """, rows, 200, (stmt, row) -> {
                stmt.setString(1, id);
                stmt.setInt(2, row.sequence());
                stmt.setString(3, row.eventId());
                stmt.setString(4, row.sensorId());
                stmt.setString(5, row.eventTime());
                stmt.setObject(6, row.value());
                stmt.setString(7, row.status());
                stmt.setString(8, row.reason());
            });
        db.update("UPDATE lab_run SET completed_at=? WHERE id=?", clock.millis(), id);
    }

    // Fixed inputs are small and versioned. A partial or altered DB row must not become a new export.
    List<Outcome> checkedOutcomes(Scenario sample) {
        var rows = outcomes(sample.id());
        if (!rows.equals(SensorRules.classify(sample.readings()))) {
            throw new IllegalStateException("Stored outcomes differ from the fixed scenario");
        }
        return rows;
    }

    List<Outcome> outcomes(String id) {
        return db.query("SELECT * FROM lab_event WHERE run_id=? ORDER BY seq_no LIMIT 20001", (row, n) ->
            new Outcome(row.getInt("seq_no"), row.getString("event_id"), row.getString("sensor_id"),
                row.getString("event_time"), row.getObject("reading_value", Double.class),
                row.getString("verdict"), row.getString("reason")), id);
    }

    @Transactional
    public void exported(String id, String result, String failures) {
        db.update("""
            UPDATE lab_run SET exported_at=?, result_hash=?, failures_hash=?
            WHERE id=? AND completed_at IS NOT NULL AND exported_at IS NULL
            """, clock.millis(), result, failures, id);
        var job = get(id);
        if (!result.equals(job.resultHash()) || !failures.equals(job.failuresHash())) {
            throw new IllegalStateException("Export identity conflict");
        }
    }
}

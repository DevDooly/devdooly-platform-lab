package io.github.devdooly.lab;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import org.springframework.core.env.Environment;

/** One physical MariaDB session per candidate. Do not return a named lock to the connection pool. */
final class WorkerLease implements AutoCloseable {
    static final String LOCK = "devdooly_lab_worker_v1";
    private final Connection session;
    private long owner;

    WorkerLease(Environment env) throws SQLException {
        var url = env.getRequiredProperty("spring.datasource.url");
        if (!"jdbc:mariadb://127.0.0.1:13306/lab_rebuild".equals(url)) {
            throw new IllegalArgumentException("The integration database must be local");
        }
        session = DriverManager.getConnection(url + "?connectTimeout=3000&socketTimeout=5000",
            env.getRequiredProperty("spring.datasource.username"), env.getRequiredProperty("spring.datasource.password"));
    }

    boolean acquire() throws SQLException {
        if (owner != 0) throw new IllegalStateException("Already acquired");
        try (var query = session.prepareStatement("SELECT GET_LOCK(?, 0), CONNECTION_ID()")) {
            query.setString(1, LOCK);
            try (var row = query.executeQuery()) {
                if (!row.next() || row.getObject(1) == null) throw new SQLException("Cannot check lease");
                if (row.getInt(1) == 0) return false;
                owner = row.getLong(2);
                return true;
            }
        }
    }

    boolean replicated() throws SQLException {
        try (var query = session.createStatement(); var rows = query.executeQuery("SELECT @@wsrep_on")) {
            if (!rows.next()) throw new SQLException("Missing replication mode");
            if (!rows.getBoolean(1)) return false;
        }
        // This dedicated connection checks only local session identity. A causal read
        // barrier can outlast its 5s socket timeout while Galera installs a new view.
        // All replicated state, including election, uses the normal synchronized pool.
        try (var query = session.createStatement()) {
            query.execute("SET SESSION wsrep_sync_wait=0");
            return true;
        }
    }

    long owner() { return owner; }

    // Pool activity does not reset wait_timeout on the physical lock holder.
    // A reconnect must never silently resume an old generation.
    void verifySession() throws SQLException {
        try (var query = session.prepareStatement("SELECT CONNECTION_ID(), IS_USED_LOCK(?)")) {
            query.setString(1, LOCK);
            try (var row = query.executeQuery()) {
                if (!row.next() || owner == 0 || row.getLong(1) != owner || row.getLong(2) != owner) {
                    throw new WorkQueue.LostLease();
                }
            }
        }
    }

    @Override public void close() throws SQLException {
        // Closing a non-pooled session releases its named lock, including on process death.
        session.close();
    }
}

package io.github.devdooly.lab;

import java.util.Arrays;
import java.util.HashMap;
import java.util.TreeSet;
import org.springframework.jdbc.core.JdbcTemplate;

/** Three co-located worker / DB pairs. A whole guest outage removes one address from the primary view. */
record GaleraView(String local, String members, int size, boolean primary, boolean synced) {
    static GaleraView read(JdbcTemplate db) {
        var status = new HashMap<String, String>();
        db.query("""
            SHOW GLOBAL STATUS WHERE Variable_name IN ('wsrep_incoming_addresses',
                'wsrep_cluster_size','wsrep_cluster_status','wsrep_local_state_comment','wsrep_ready')
            """, row -> { status.put(row.getString(1), row.getString(2)); });
        return new GaleraView(db.queryForObject("SELECT CONCAT(@@wsrep_node_address, ':', @@port)", String.class),
            status.get("wsrep_incoming_addresses"), Integer.parseInt(status.get("wsrep_cluster_size")),
            "Primary".equals(status.get("wsrep_cluster_status")),
            "Synced".equals(status.get("wsrep_local_state_comment")) && "ON".equals(status.get("wsrep_ready")));
    }

    boolean eligible(String incumbent) {
        if (!primary || !synced || size < 2 || size > 3 || members == null) return false;
        var ring = new TreeSet<>(Arrays.asList(members.split(",", -1)));
        if (ring.size() != size || !ring.contains(local)
                || ring.stream().anyMatch(ip -> !ip.matches("[0-9]+(?:[.][0-9]+){3}:13306"))) return false;
        // Only the member holding the local session lock may resume its term with a new generation.
        // A restored server never preempts a live owner. No time-based takeover on slow I/O.
        if (incumbent == null) return size == 3 && local.equals(ring.first());
        if (ring.contains(incumbent)) return incumbent.equals(local);
        var successor = ring.higher(incumbent);
        return local.equals(successor == null ? ring.first() : successor);
    }
}

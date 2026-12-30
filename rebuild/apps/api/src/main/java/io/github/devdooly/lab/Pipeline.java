package io.github.devdooly.lab;

import io.github.devdooly.lab.sensor.Outcome;
import io.github.devdooly.lab.sensor.SensorRules;
import io.github.devdooly.lab.transport.VerifiedStore;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.function.BiConsumer;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import tools.jackson.databind.json.JsonMapper;

@Service
class Pipeline {
    interface Dispatch {
        void deliver(Map<String, String> pending, BiConsumer<String, String> process);
    }

    private final RunLedger ledger;
    private final VerifiedStore store;
    private final JsonMapper json = JsonMapper.builder().build();

    Pipeline(RunLedger ledger, VerifiedStore store) {
        this.ledger = ledger;
        this.store = store;
    }

    private static String hash(byte[] document) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(document));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    // Three fixed sources form the complete allowlist. A message never supplies a file path or payload.
    void reconcile(Dispatch transport) {
        var pending = new LinkedHashMap<String, String>();
        var sources = new LinkedHashMap<String, String>();
        for (var sample : Scenario.ALL) {
            var bytes = sample.readings().stream().map(json::writeValueAsString)
                .collect(Collectors.joining("\n", "", "\n")).getBytes(StandardCharsets.UTF_8);
            var digest = hash(bytes);
            var job = ledger.queue(sample.id(), digest);
            store.ensure(sample.id() + "/raw.ndjson", bytes);
            sources.put(sample.id(), digest);
            if (job.completedAt() == null) pending.put(sample.id(), digest);
        }
        transport.deliver(pending, (id, digest) -> {
            if (digest == null || !digest.equals(sources.get(id))) {
                throw new IllegalStateException("Unrecognized dispatch");
            }
            var sample = Scenario.byId(id);
            ledger.commit(id, digest, SensorRules.classify(sample.readings()));
        });

        // Restart also reconciles the gap between an acknowledged delivery and export.
        for (var sample : Scenario.ALL) verifyExport(sample);
    }

    private void verifyExport(Scenario sample) {
        var id = sample.id();
        var job = ledger.get(id);
        if (job.completedAt() == null) {
            throw new IllegalStateException("Incomplete delivery");
        }
        var rows = ledger.checkedOutcomes(sample);
        byte[] result = json.writeValueAsBytes(rows);
        byte[] failures = json.writeValueAsBytes(rows.stream().filter(Pipeline::failed).toList());
        if (job.exportedAt() != null && (!hash(result).equals(job.resultHash()) ||
                !hash(failures).equals(job.failuresHash()))) {
            throw new IllegalStateException("Persisted results changed");
        }
        store.ensure(id + "/result.json", result);
        store.ensure(id + "/failures.json", failures);
        ledger.exported(id, hash(result), hash(failures));
    }

    private static boolean failed(Outcome row) { return "FAILED".equals(row.status()); }
}

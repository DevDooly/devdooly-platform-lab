package io.github.devdooly.lab.sensor;

import static io.github.devdooly.lab.sensor.SensorRules.classify;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.Random;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;

class SensorRulesTest {
    private static final String EARLY = "2026-01-01T00:00:00Z";
    private static final String LATE = "2026-01-01T00:01:00Z";

    @Test
    void matchesIndependentV1ContractInInputOrder() throws IOException {
        var path = Path.of("../../tests/scenarios/sensor-validation-v1.json");
        var fixture = JsonMapper.builder().build().readTree(Files.readString(path));
        var expected = fixture.get("expected");
        var rows = fixture.get("expectedOutcomes");
        var actual = classify(Samples.forSeed(fixture.get("seed").intValue()));

        assertThat(actual).hasSize(expected.get("inputCount").intValue()).hasSize(rows.size());
        assertThat(actual).filteredOn("status", "SUCCESS").hasSize(expected.get("successCount").intValue());
        assertThat(actual).filteredOn("status", "FAILED").hasSize(expected.get("failureCount").intValue());
        assertThat(actual).filteredOn("status", "DUPLICATE").hasSize(expected.get("duplicateCount").intValue());
        assertThat(actual).filteredOn("status", "PENDING").hasSize(expected.get("pendingCount").intValue());
        for (int i = 0; i < actual.size(); i++) {
            var row = actual.get(i);
            assertThat(row.sequence()).isEqualTo(rows.get(i).get("sequence").intValue());
            assertThat(row.status()).as("행 %d", i + 1).isEqualTo(rows.get(i).get("status").stringValue());
            assertThat(row.reason()).as("행 %d", i + 1).isEqualTo(rows.get(i).get("reason").stringValue());
        }
    }

    @Test
    void baselinePreservesOriginalSeededMeasurements() {
        var random = new Random(42);
        var original = IntStream.range(0, 7).mapToObj(i -> 20.0 + random.nextInt(101) / 10.0).toList();
        assertThat(classify(Samples.forSeed(42))).filteredOn("status", "SUCCESS")
                .extracting(Outcome::value).containsExactlyElementsOf(original);
        assertThatIllegalArgumentException().isThrownBy(() -> Samples.forSeed(44));
    }

    @Test
    void correctedScenarioOnlyChangesTheFiveRejectedRows() {
        var before = Samples.forSeed(42);
        var after = Samples.forSeed(43);
        assertThat(after).hasSize(12);
        assertThat(IntStream.range(0, 12).filter(i -> !before.get(i).equals(after.get(i)))
                .map(i -> i + 1).toArray()).containsExactly(4, 5, 6, 7, 11);
        assertThat(classify(after)).allSatisfy(row -> {
            assertThat(row.status()).isEqualTo("SUCCESS");
            assertThat(row.reason()).isEqualTo("ACCEPTED");
        });
    }

    @Test
    void v2RepeatsTheSamePatternForOneHundredIndependentSensors() {
        var rows = classify(Samples.maximum());
        assertThat(rows).hasSize(1000);
        assertThat(rows.getFirst().eventId()).isEqualTo("max-000-a");
        assertThat(rows.getLast().eventId()).isEqualTo("max-099-h");
        assertThat(rows.stream().map(Outcome::sensorId).distinct().count()).isEqualTo(100);
        assertThat(rows).filteredOn("status", "SUCCESS").hasSize(500);
        assertThat(rows).filteredOn("status", "FAILED").hasSize(300);
        assertThat(rows).filteredOn("status", "DUPLICATE").hasSize(200);
        for (int offset = 0; offset < 1000; offset += 10) {
            var group = rows.subList(offset, offset + 10);
            assertThat(group).extracting(Outcome::sensorId).containsOnly(group.getFirst().sensorId());
            assertThat(group).extracting(Outcome::reason).containsExactly(
                    "ACCEPTED", "ACCEPTED", "DUPLICATE_EVENT_ID", "INVALID_TIMESTAMP", "OUT_OF_ORDER",
                    "OUT_OF_RANGE", "ACCEPTED", "ACCEPTED", "DUPLICATE_EVENT_ID", "ACCEPTED");
            assertThat(group.getLast().sequence()).isEqualTo(offset + 10);
        }
    }

    @Test
    void structureErrorsNeitherReserveIdsNorBecomeDuplicates() {
        var rows = classify(Arrays.asList(
                null,
                new Reading("  ", "s", EARLY, 1.0),
                new Reading("a", null, EARLY, 1.0),
                new Reading("a", "\t", EARLY, 1.0),
                new Reading("a", "s", EARLY, null),
                new Reading("a", "s", EARLY, Double.NaN),
                new Reading("a", "s", EARLY, Double.NEGATIVE_INFINITY),
                new Reading("a", "s", EARLY, 10.0),
                new Reading("a", "s", EARLY, Double.POSITIVE_INFINITY)));
        assertThat(rows).extracting(Outcome::reason).containsExactly(
                "INVALID_INPUT", "INVALID_INPUT", "INVALID_INPUT", "INVALID_INPUT", "INVALID_INPUT",
                "INVALID_INPUT", "INVALID_INPUT", "ACCEPTED", "INVALID_INPUT");
        assertThat(rows).extracting(Outcome::value)
                .containsExactly(null, 1.0, 1.0, 1.0, null, null, null, 10.0, null);
        assertThat(rows.getFirst()).isEqualTo(new Outcome(1, null, null, null, null, "FAILED", "INVALID_INPUT"));
    }

    @Test
    void structuralSuccessReservesAnIdAcrossSensorsEvenIfLaterValidationFails() {
        var rows = classify(List.of(
                new Reading("a", "one", null, 2.0),
                new Reading("a", "two", EARLY, 2.0),
                new Reading("b", "one", LATE, 101.0),
                new Reading("b", "two", "bad", 101.0),
                new Reading("c", "one", EARLY, 3.0),
                new Reading("d", "one", "bad", -1.0)));
        assertThat(rows).extracting(Outcome::reason).containsExactly("INVALID_TIMESTAMP", "DUPLICATE_EVENT_ID",
                "OUT_OF_RANGE", "DUPLICATE_EVENT_ID", "ACCEPTED", "INVALID_TIMESTAMP");
        assertThat(rows.getLast().eventTime()).isEqualTo("bad");
    }

    @Test
    void rangeIsInclusiveAndTakesPriorityOverOrder() {
        var rows = classify(List.of(
                new Reading("a", "s", LATE, 0.0),
                new Reading("b", "s", LATE, 100.0),
                new Reading("c", "s", EARLY, Math.nextDown(0.0)),
                new Reading("d", "s", EARLY, Math.nextUp(100.0)),
                new Reading("e", "s", EARLY, 10.0)));
        assertThat(rows).extracting(Outcome::reason).containsExactly(
                "ACCEPTED", "ACCEPTED", "OUT_OF_RANGE", "OUT_OF_RANGE", "OUT_OF_ORDER");
    }

    @Test
    void onlyAcceptedReadingsAdvanceThatSensorsClock() {
        var rows = classify(List.of(
                new Reading("a", "s", "2026-01-01T09:01:00+09:00", 4.0),
                new Reading("b", "s", LATE, 5.0),
                new Reading("c", "t", EARLY, 6.0),
                new Reading("a", "t", LATE, 7.0),
                new Reading("d", "t", LATE, 200.0),
                new Reading("e", "t", EARLY, 8.0),
                new Reading("f", "s", "2026-01-01T00:00:59.999999999Z", 9.0),
                new Reading("g", "s", "2026-01-01T00:00:59.999999999Z", 10.0)));
        assertThat(rows).extracting(Outcome::reason).containsExactly(
                "ACCEPTED", "ACCEPTED", "ACCEPTED", "DUPLICATE_EVENT_ID",
                "OUT_OF_RANGE", "ACCEPTED", "OUT_OF_ORDER", "OUT_OF_ORDER");
    }

    @Test
    void runsDoNotShareState() {
        var input = Samples.forSeed(42);
        assertThat(classify(List.of())).isEmpty();
        assertThat(classify(input)).isEqualTo(classify(input));
    }

    @Test void twoPassesKeepIndependentSensorClocksAndGlobalEventIds() {
        var rows = classify(Samples.fleet());
        assertThat(rows).hasSize(20_000);
        assertThat(rows.stream().map(Outcome::sensorId).distinct().count()).isEqualTo(10_000);
        var reasons = List.of("ACCEPTED", "ACCEPTED", "ACCEPTED", "ACCEPTED", "ACCEPTED",
                "INVALID_TIMESTAMP", "OUT_OF_ORDER", "OUT_OF_RANGE", "DUPLICATE_EVENT_ID", "DUPLICATE_EVENT_ID");
        for (int i = 0; i < 10_000; i++) {
            var first = rows.get(i);
            var second = rows.get(i + 10_000);
            assertThat(first.reason()).isEqualTo("ACCEPTED");
            assertThat(second.sensorId()).isEqualTo(first.sensorId());
            assertThat(second.sequence()).isEqualTo(i + 10_001);
            assertThat(second.reason()).isEqualTo(reasons.get(i % 10));
        }
    }
}

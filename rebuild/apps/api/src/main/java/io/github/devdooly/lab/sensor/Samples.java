package io.github.devdooly.lab.sensor;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

public final class Samples {
    private Samples() {}

    // 기존 seed 42의 측정값을 고정해 비교할 때 같은 입력 순서와 성공 행을 유지한다.
    private static final List<Reading> BASELINE = List.of(
            new Reading("evt-001", "sensor-a", "2026-01-01T00:00:00Z", 21.5),
            new Reading("evt-002", "sensor-b", "2026-01-01T00:00:00Z", 25.9),
            new Reading("evt-003", "sensor-a", "2026-01-01T00:01:00Z", 20.4),
            new Reading("evt-003", "sensor-a", "2026-01-01T00:01:00Z", 30.0),
            new Reading("evt-004", "sensor-a", "not-a-timestamp", 30.0),
            new Reading("evt-005", "sensor-a", "2026-01-01T00:00:30Z", 30.0),
            new Reading("evt-006", "sensor-b", "2026-01-01T00:01:00Z", 120.0),
            new Reading("evt-007", "sensor-b", "2026-01-01T00:01:00Z", 28.9),
            new Reading("evt-008", "sensor-a", "2026-01-01T00:02:00Z", 21.1),
            new Reading("evt-009", "sensor-b", "2026-01-01T00:02:00Z", 25.6),
            new Reading("evt-001", "sensor-a", "2026-01-01T00:00:00Z", 30.0),
            new Reading("evt-010", "sensor-a", "2026-01-01T00:03:00Z", 20.3));

    public static List<Reading> forSeed(int seed) {
        return switch (seed) {
            case 42 -> BASELINE;
            case 43 -> List.of(
                    BASELINE.get(0), BASELINE.get(1), BASELINE.get(2),
                    new Reading("evt-011", "sensor-a", "2026-01-01T00:01:10Z", 21.3),
                    new Reading("evt-004", "sensor-a", "2026-01-01T00:01:20Z", 22.8),
                    new Reading("evt-005", "sensor-a", "2026-01-01T00:01:30Z", 23.2),
                    new Reading("evt-006", "sensor-b", "2026-01-01T00:00:30Z", 26.4),
                    BASELINE.get(7), BASELINE.get(8), BASELINE.get(9),
                    new Reading("evt-012", "sensor-a", "2026-01-01T00:02:30Z", 24.6),
                    BASELINE.get(11));
            default -> throw new IllegalArgumentException("지원하지 않는 합성 입력 seed입니다. " + seed);
        };
    }

    private record Step(String suffix, String time, double value) {}

    /** v2는 센서마다 같은 열 건을 재생한다. 이벤트 ID는 센서 번호로 구분한다. */
    public static List<Reading> maximum() {
        var steps = List.of(
                new Step("a", "2026-02-01T00:00:00Z", 25),
                new Step("b", "2026-02-01T00:00:02Z", 26),
                new Step("a", "2026-02-01T00:00:00Z", 25),
                new Step("c", "not-a-timestamp", 30),
                new Step("d", "2026-02-01T00:00:01Z", 30),
                new Step("e", "2026-02-01T00:00:03Z", 120),
                new Step("f", "2026-02-01T00:00:03Z", 27),
                new Step("g", "2026-02-01T00:00:04Z", 28),
                new Step("b", "2026-02-01T00:00:02Z", 26),
                new Step("h", "2026-02-01T00:00:05Z", 29));
        var readings = new ArrayList<Reading>(100 * steps.size());
        for (int number = 0; number < 100; number++) {
            String label = String.format(Locale.ROOT, "%03d", number);
            String sensor = "max-sensor-" + label;
            for (Step step : steps) {
                readings.add(new Reading("max-" + label + "-" + step.suffix(), sensor, step.time(), step.value()));
            }
        }
        return List.copyOf(readings);
    }

    /** v3는 1만 대가 한 번씩 전송한 뒤 두 번째 전송에서만 오류를 섞는다. */
    public static List<Reading> fleet() {
        var readings = new ArrayList<Reading>(20_000);
        for (int round = 0; round < 2; round++) {
            for (int index = 0; index < 10_000; index++) {
                String label = Integer.toString(10_000 + index).substring(1);
                String sensor = "sensor-" + label;
                String id = "fleet-" + label;
                double value = (200 + index % 150) / 10.0;
                if (round == 0) {
                    readings.add(new Reading(id + "-a", sensor, "2026-03-01T00:00:00Z", value));
                    continue;
                }
                int kind = index % 10;
                String time = switch (kind) {
                    case 5 -> "not-a-timestamp";
                    case 6 -> "2026-02-28T23:59:59Z";
                    default -> "2026-03-01T00:01:00Z";
                };
                readings.add(new Reading(id + (kind >= 8 ? "-a" : "-b"), sensor, time,
                        kind == 7 ? 120.0 : (210 + index % 150) / 10.0));
            }
        }
        return List.copyOf(readings);
    }
}

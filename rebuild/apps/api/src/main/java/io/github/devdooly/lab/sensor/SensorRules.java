package io.github.devdooly.lab.sensor;

import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

public final class SensorRules {
    private enum Verdict {
        ACCEPTED("SUCCESS"),
        DUPLICATE_EVENT_ID("DUPLICATE"),
        INVALID_INPUT("FAILED"),
        INVALID_TIMESTAMP("FAILED"),
        OUT_OF_RANGE("FAILED"),
        OUT_OF_ORDER("FAILED");

        final String status;

        Verdict(String status) {
            this.status = status;
        }
    }

    private final Set<String> attempted = new HashSet<>();
    private final Map<String, Instant> acceptedAt = new HashMap<>();

    private SensorRules() {}

    public static List<Outcome> classify(List<Reading> input) {
        var batch = new SensorRules();
        var results = new ArrayList<Outcome>(input.size());
        for (Reading row : input) {
            results.add(batch.evaluate(results.size() + 1, row));
        }
        return List.copyOf(results);
    }

    private Outcome evaluate(int sequence, Reading row) {
        if (row == null) {
            row = new Reading(null, null, null, null);
        }
        // JSON 숫자로 표현할 수 없는 값은 누락값과 같은 규칙으로 판정한다.
        Double value = row.value() != null && Double.isFinite(row.value()) ? row.value() : null;
        Verdict verdict = decide(row.eventId(), row.sensorId(), row.eventTime(), value);
        return new Outcome(sequence, row.eventId(), row.sensorId(), row.eventTime(),
                value, verdict.status, verdict.name());
    }

    private Verdict decide(String id, String sensor, String rawTime, Double value) {
        if (id == null || id.isBlank() || sensor == null || sensor.isBlank() || value == null) {
            return Verdict.INVALID_INPUT;
        }
        // 구조 검사를 통과한 ID는 이후 검증에 실패해도 이번 실행에서 다시 쓰지 않는다.
        if (!attempted.add(id)) {
            return Verdict.DUPLICATE_EVENT_ID;
        }
        if (rawTime == null) {
            return Verdict.INVALID_TIMESTAMP;
        }
        Instant time;
        try {
            time = Instant.parse(rawTime);
        } catch (DateTimeParseException invalid) {
            return Verdict.INVALID_TIMESTAMP;
        }
        if (value < 0 || value > 100) {
            return Verdict.OUT_OF_RANGE;
        }
        Instant last = acceptedAt.get(sensor);
        if (last != null && time.isBefore(last)) {
            return Verdict.OUT_OF_ORDER;
        }
        acceptedAt.put(sensor, time);
        return Verdict.ACCEPTED;
    }
}

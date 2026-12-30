package io.github.devdooly.lab.sensor;

/** 중복 ID도 별도 행으로 보존한다. sequence는 입력 순서이며 1부터 시작한다. */
public record Outcome(
        int sequence, String eventId, String sensorId, String eventTime, Double value,
        String status, String reason) {}

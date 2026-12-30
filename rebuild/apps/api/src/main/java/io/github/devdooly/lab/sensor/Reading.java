package io.github.devdooly.lab.sensor;

/** 잘못된 시간도 원문 그대로 판정할 수 있게 입력은 문자열로 받는다. */
public record Reading(String eventId, String sensorId, String eventTime, Double value) {}

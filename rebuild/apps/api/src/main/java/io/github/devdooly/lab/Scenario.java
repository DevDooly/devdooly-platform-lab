package io.github.devdooly.lab;

import io.github.devdooly.lab.sensor.Reading;
import io.github.devdooly.lab.sensor.Samples;
import java.util.List;

record Scenario(String id, String name, String version, int seed, String description, List<Reading> readings) {
    static final List<Scenario> ALL = List.of(
        new Scenario("synthetic-v1-seed-42", "기준 데이터", "sensor-validation-v1", 42,
            "두 센서의 입력에서 중복 ID와 시각·범위 오류를 찾습니다.", Samples.forSeed(42)),
        new Scenario("synthetic-v1-seed-43", "오류 교정", "sensor-corrected-v1", 43,
            "기준 데이터에서 실패하거나 중복된 다섯 행만 교정했습니다.", Samples.forSeed(43)),
        new Scenario("synthetic-v2-seed-42", "센서 100개", "sensor-validation-v2", 42,
            "센서마다 같은 열 가지 입력을 반복해 센서 간 판정이 독립적인지 확인합니다.", Samples.maximum()),
        new Scenario("synthetic-v3-seed-42", "센서 1만 대", "sensor-validation-v3", 42,
            "센서 10,000대가 두 번씩 보낸 20,000건에서 중복 ID와 시각·범위 오류를 찾습니다.", Samples.fleet())
    );

    static Scenario byId(String id) {
        for (var sample : ALL) {
            if (sample.id.equals(id)) return sample;
            // A repeat experiment gets its own identity without changing the synthetic input.
            if (id != null && id.matches(sample.id + "-job-[a-z0-9]{1,20}")) {
                return new Scenario(id, sample.name, sample.version, sample.seed, sample.description, sample.readings);
            }
        }
        throw new UnknownRun();
    }

    static final class UnknownRun extends RuntimeException {}
}

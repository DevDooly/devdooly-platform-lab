import io.github.devdooly.lab.sensor.*;
import io.github.devdooly.platformlab.demo.SensorEvent;
import io.github.devdooly.platformlab.demo.SensorProcessor;
import io.github.devdooly.platformlab.demo.SyntheticScenario;
import java.util.List;
import java.util.Random;
import java.util.stream.IntStream;

public class Parity {
    static void verify(String name, List<SensorEvent> source, List<Reading> current) {
        var prior = new SensorProcessor().process(source).outcomes().stream()
            .map(r -> new Outcome(r.sequence(), r.eventId(), r.sensorId(), r.eventTime(),
                r.value(), r.status().name(), r.reason().name())).toList();
        var actual = SensorRules.classify(current);
        if (!actual.equals(prior)) throw new AssertionError(name + " differs from c754035");
        System.out.println(name + ": " + actual.size() + " outcomes identical");
    }

    public static void main(String[] args) {
        verify("v1", SyntheticScenario.events(), Samples.forSeed(42));
        verify("v2", SyntheticScenario.events("sensor-validation-v2"), Samples.maximum());
        var rng = new Random(42);
        Double[] values = {null, 0d, 100d, 0.01, -0.01, 100.01, Double.NaN, Double.POSITIVE_INFINITY, 55d};
        String[] times = {null, "oops", "2026-01-01T00:00:00Z", "2026-01-01T00:00:01Z",
            "2026-01-01T00:00:00.999Z", "2026-01-01T09:00:01+09:00"};
        var rows = IntStream.range(0, 10000).mapToObj(i -> new Reading(
            i % 23 == 0 ? " " : "event-" + rng.nextInt(4000),
            i % 29 == 0 ? null : "sensor-" + rng.nextInt(100),
            times[rng.nextInt(times.length)], values[rng.nextInt(values.length)])).toList();
        var source = rows.stream().map(r ->
            new SensorEvent(r.eventId(), r.sensorId(), r.eventTime(), r.value())).toList();
        verify("boundaries", source, rows);
    }
}

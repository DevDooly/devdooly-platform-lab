package io.github.devdooly.bench;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Random;
import static io.github.devdooly.bench.Intervals.*;

record Fixture(List<Incident> input, Summary expected) {
    static final long SEED = 42;

    static Fixture generate(int size, String shape) {
        if (size <= 0 || size % 4 != 0) throw new IllegalArgumentException("Expected groups of four");
        var incidents = new ArrayList<Incident>(size);
        int groups = size / 4;
        // Four intervals cover [0,8) and [11,12). The first two overlap, the third touches the second.
        for (int i = 0; i < groups; i++) {
            long base = switch (shape) {
                case "spread" -> 12L * i;
                case "stacked" -> 0L;
                default -> throw new IllegalArgumentException("Unknown shape");
            };
            incidents.add(new Incident(base, base + 4));
            incidents.add(new Incident(base + 2, base + 6));
            incidents.add(new Incident(base + 6, base + 8));
            incidents.add(new Incident(base + 11, base + 12));
        }
        Collections.shuffle(incidents, new Random(SEED));
        Summary expected = shape.equals("spread") ? new Summary(9L * groups, 2) : new Summary(9, 2 * groups);
        return new Fixture(List.copyOf(incidents), expected);
    }
}

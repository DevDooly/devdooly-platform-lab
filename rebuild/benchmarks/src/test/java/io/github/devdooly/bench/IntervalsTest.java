package io.github.devdooly.bench;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Random;
import org.junit.jupiter.api.Test;
import static io.github.devdooly.bench.Intervals.*;
import static org.junit.jupiter.api.Assertions.*;

class IntervalsTest {
    private static void check(List<Incident> input, Summary expected) {
        List<Incident> copy = List.copyOf(input);
        assertEquals(expected, scan(input));
        assertEquals(expected, sweep(input));
        assertEquals(copy, input);
    }

    @Test void zeroGapsAndCoincidentBoundaries() {
        check(List.of(), new Summary(0, 0));
        check(List.of(new Incident(0, 4), new Incident(4, 5)), new Summary(5, 1));
        check(List.of(new Incident(1, 8), new Incident(1, 8), new Incident(2, 3)), new Summary(7, 3));
        check(List.of(new Incident(Long.MAX_VALUE - 1, Long.MAX_VALUE), new Incident(0, 1)), new Summary(2, 1));
        check(List.of(new Incident(0, Long.MAX_VALUE)), new Summary(Long.MAX_VALUE, 1));
    }

    @Test void refuseInvalidIntervals() {
        assertThrows(IllegalArgumentException.class, () -> new Incident(-1, 0));
        assertThrows(IllegalArgumentException.class, () -> new Incident(5, 5));
        assertThrows(IllegalArgumentException.class, () -> new Incident(8, 7));
        assertThrows(IllegalArgumentException.class, () -> Fixture.generate(13, "spread"));
    }

    @Test void fixedShapesHaveIndependentClosedForms() {
        for (String shape : List.of("spread", "stacked")) {
            for (int size : List.of(4, 64, 512, 4096)) {
                Fixture fixture = Fixture.generate(size, shape);
                check(fixture.input(), fixture.expected());
                check(fixture.input().reversed(), fixture.expected());
                assertEquals(fixture.input(), Fixture.generate(size, shape).input());
            }
        }
    }

    @Test void compareToBruteForceGrid() {
        var random = new Random(421);
        for (int i = 0; i < 3000; i++) {
            int[] grid = new int[64];
            var rows = new ArrayList<Incident>();
            for (int count = random.nextInt(40); count > 0; count--) {
                int start = random.nextInt(grid.length);
                int end = start + 1 + random.nextInt(grid.length - start);
                rows.add(new Incident(start, end));
                for (int tick = start; tick < end; tick++) grid[tick]++;
            }
            int covered = 0, peak = 0;
            for (int value : grid) {
                if (value != 0) covered++;
                peak = Math.max(value, peak);
            }
            var answer = new Summary(covered, peak);
            check(rows, answer);
            Collections.shuffle(rows, random);
            check(rows, answer);
        }
    }
}

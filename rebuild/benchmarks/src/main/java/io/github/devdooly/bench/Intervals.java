package io.github.devdooly.bench;

import java.util.Arrays;
import java.util.List;

/** Fixed integer millisecond intervals. The right boundary is excluded. */
public final class Intervals {
    private Intervals() {}

    public record Incident(long start, long end) {
        public Incident {
            if (start < 0 || end <= start) throw new IllegalArgumentException("Expected 0 <= start < end");
        }
    }

    public record Summary(long coveredMillis, int peak) {}

    /** Count all active intervals at every distinct boundary. */
    public static Summary scan(List<Incident> input) {
        long[] bounds = new long[Math.multiplyExact(2, input.size())];
        int p = 0;
        for (Incident incident : input) {
            bounds[p++] = incident.start();
            bounds[p++] = incident.end();
        }
        Arrays.sort(bounds);
        long covered = 0;
        int peak = 0;
        for (int i = 1; i < bounds.length; i++) {
            long left = bounds[i - 1];
            if (left == bounds[i]) continue;
            int active = 0;
            for (Incident incident : input) {
                if (incident.start() <= left && left < incident.end()) active++;
            }
            if (active > 0) covered += bounds[i] - left;
            peak = Math.max(peak, active);
        }
        return new Summary(covered, peak);
    }

    /** Merge sorted starts and ends. Process all transitions at the same time together. */
    public static Summary sweep(List<Incident> input) {
        int size = input.size();
        long[] starts = new long[size];
        long[] ends = new long[size];
        int p = 0;
        for (Incident incident : input) {
            starts[p] = incident.start();
            ends[p++] = incident.end();
        }
        Arrays.sort(starts);
        Arrays.sort(ends);
        long covered = 0;
        long previous = 0;
        int i = 0, j = 0, peak = 0;
        while (j < size) {
            long now = i == size ? ends[j] : Math.min(starts[i], ends[j]);
            if (i > j) covered += now - previous;
            while (j < size && ends[j] == now) j++;
            while (i < size && starts[i] == now) i++;
            peak = Math.max(peak, i - j);
            previous = now;
        }
        return new Summary(covered, peak);
    }
}

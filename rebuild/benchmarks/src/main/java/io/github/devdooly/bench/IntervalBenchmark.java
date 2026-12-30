package io.github.devdooly.bench;

import java.util.List;
import java.util.concurrent.TimeUnit;
import org.openjdk.jmh.annotations.*;

@BenchmarkMode(Mode.AverageTime)
@OutputTimeUnit(TimeUnit.MICROSECONDS)
@Warmup(iterations = 4, time = 1)
@Measurement(iterations = 5, time = 1)
@Fork(value = 3, jvmArgs = {"-Xms256m", "-Xmx256m"})
@Threads(1)
@State(Scope.Thread)
public class IntervalBenchmark {
    @Param({"64", "512", "4096"})
    public int size;
    @Param({"spread", "stacked"})
    public String shape;
    private List<Intervals.Incident> input;

    @Setup(Level.Trial)
    public void prepare() {
        var fixture = Fixture.generate(size, shape);
        input = fixture.input();
        if (!fixture.expected().equals(Intervals.scan(input)) || !fixture.expected().equals(Intervals.sweep(input))) {
            throw new IllegalStateException("Both implementations must match the independent expectation");
        }
    }

    @Benchmark
    public Intervals.Summary scan() {
        return Intervals.scan(input);
    }

    @Benchmark
    public Intervals.Summary sweep() {
        return Intervals.sweep(input);
    }
}

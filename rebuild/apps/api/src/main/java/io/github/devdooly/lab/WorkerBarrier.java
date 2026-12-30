package io.github.devdooly.lab;

import java.util.Set;
import org.springframework.core.env.Environment;

/** The isolated test driver terminates the child JVM. There is no HTTP or messaging control channel. */
final class WorkerBarrier {
    private final String target;
    WorkerBarrier(Environment env) {
        target = env.getProperty("lab.test-barrier", "");
        if (!target.isEmpty() && (!env.matchesProfiles("fault-test") || !env.matchesProfiles("integration")
                || !Set.of("BEFORE_DB_COMMIT","AFTER_DB_COMMIT","BETWEEN_FILES").contains(target))) {
            throw new IllegalArgumentException("Unexpected interruption test configuration");
        }
    }

    void reached(String stage, String id) {
        if (!stage.equals(target)) return;
        System.out.println("LAB_BARRIER " + stage + " " + id);
        System.out.flush();
        try {
            Thread.sleep(90000);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
        throw new IllegalStateException("Interruption test did not terminate the JVM");
    }
}

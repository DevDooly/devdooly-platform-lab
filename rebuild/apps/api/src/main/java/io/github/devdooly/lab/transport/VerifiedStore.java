package io.github.devdooly.lab.transport;

/** Persist a new object or verify an existing one. Never replace a conflicting object. */
public interface VerifiedStore extends AutoCloseable {
    int MAX_BYTES = 4 << 20;

    void ensure(String key, byte[] expected);

    @Override
    default void close() {}

    static byte[] snapshot(String key, byte[] expected) {
        if (key == null || !key.matches("[a-z0-9][a-z0-9-]{0,63}/(raw\\.ndjson|result\\.json|failures\\.json)")
                || key.matches("(con|prn|aux|nul|com[1-9]|lpt[1-9])/.*")) {
            throw new IllegalArgumentException("Invalid lab object key");
        }
        if (expected == null || expected.length > MAX_BYTES) {
            throw new IllegalArgumentException("Object must be at most 4 MiB");
        }
        return expected.clone();
    }
}

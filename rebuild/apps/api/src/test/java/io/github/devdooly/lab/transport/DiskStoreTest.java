package io.github.devdooly.lab.transport;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import static org.assertj.core.api.Assertions.*;

class DiskStoreTest {
    private static final String KEY = "synthetic-v1-seed-42/raw.ndjson";
    @TempDir Path root;

    @Test
    void repeatsPreserveTheOriginalAndConflictsNeverOverwriteIt() throws Exception {
        var store = new DiskStore(root);
        var file = root.resolve(KEY);
        byte[] bytes = {1, 2};
        store.ensure(KEY, bytes);
        Files.setLastModifiedTime(file, FileTime.fromMillis(1_700_000_000_000L));
        var originalTime = Files.getLastModifiedTime(file);
        new DiskStore(root).ensure(KEY, bytes);
        assertThat(Files.getLastModifiedTime(file)).isEqualTo(originalTime);
        assertThatIllegalStateException().isThrownBy(() -> store.ensure(KEY, new byte[]{2, 1}));
        assertThatIllegalStateException().isThrownBy(() -> store.ensure(KEY, new byte[]{1}));
        assertThat(Files.readAllBytes(file)).containsExactly(bytes);
        assertThat(file.getParent()).isDirectoryContaining("glob:**/raw.ndjson");
    }

    @Test
    void interruptedTemporaryFileDoesNotPreventRetry() throws Exception {
        Path file = root.resolve(KEY);
        Files.createDirectories(file.getParent());
        Files.write(file.resolveSibling(".writing-interrupted.part"), new byte[]{3});
        byte[] bytes = new byte[VerifiedStore.MAX_BYTES];
        new DiskStore(root).ensure(KEY, bytes);
        assertThat(Files.readAllBytes(file)).isEqualTo(bytes);
    }

    @Test
    void rejectsUnknownKeysAndOversizedInputsBeforeStorage() {
        var store = new DiskStore(root);
        for (String key : List.of("../result.json", "/run/result.json", "run/../result.json", "run\\result.json",
                "run/input.json", "1/a/failures.json", "con/raw.ndjson", "run/result.json\n")) {
            assertThatIllegalArgumentException().isThrownBy(() -> store.ensure(key, new byte[]{1}));
        }
        assertThatIllegalArgumentException()
                .isThrownBy(() -> store.ensure(KEY, new byte[VerifiedStore.MAX_BYTES + 1]));
        assertThat(root).isEmptyDirectory();
    }
}

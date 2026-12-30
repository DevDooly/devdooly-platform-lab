package io.github.devdooly.lab.transport;

import java.io.IOException;
import java.nio.file.FileAlreadyExistsException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;

import static java.nio.file.LinkOption.NOFOLLOW_LINKS;

public final class DiskStore implements VerifiedStore {
    private final Path root;

    public DiskStore(Path root) {
        this.root = root.toAbsolutePath().normalize();
    }

    @Override
    public void ensure(String key, byte[] expected) {
        byte[] bytes = VerifiedStore.snapshot(key, expected);
        Path file = root.resolve(key);
        try {
            Files.createDirectories(root);
            if (!Files.isDirectory(root, NOFOLLOW_LINKS)) {
                throw new IllegalStateException("Invalid storage root");
            }
            Path directory = Files.createDirectories(file.getParent());
            if (!Files.isDirectory(directory, NOFOLLOW_LINKS) || !directory.toRealPath().getParent().equals(root.toRealPath())) {
                throw new IllegalStateException("Invalid run directory");
            }
            if (Files.notExists(file, NOFOLLOW_LINKS)) publish(file, bytes);
            if (!Files.isRegularFile(file, NOFOLLOW_LINKS)) {
                throw new IllegalStateException("Expected a regular object file");
            }
            try (var input = Files.newInputStream(file, NOFOLLOW_LINKS)) {
                if (!Arrays.equals(bytes, input.readNBytes(bytes.length + 1))) {
                    throw new IllegalStateException("Stored bytes differ from expected contents");
                }
            }
        } catch (IOException e) {
            throw new IllegalStateException("Cannot store or verify lab object", e);
        }
    }

    private static void publish(Path file, byte[] bytes) throws IOException {
        Path temp = Files.createTempFile(file.getParent(), ".writing-", ".part");
        try {
            Files.write(temp, bytes);
            // Publish only complete files. A link cannot replace a concurrent writer's object.
            try {
                Files.createLink(file, temp);
            } catch (FileAlreadyExistsException concurrentWriter) {
                // The caller reads and verifies the winner.
            }
        } finally {
            Files.deleteIfExists(temp);
        }
    }
}

package io.github.devdooly.lab.transport;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import software.amazon.awssdk.services.s3.model.S3Exception;

import static java.nio.charset.StandardCharsets.UTF_8;
import static org.assertj.core.api.Assertions.*;

/** The SDK sends requests only to this loopback fixture. No AWS or Garage account is used. */
class S3StoreTest {
    private static final String KEY = "synthetic-v1-seed-42/result.json";
    private static final byte[] EXPECTED = "[1]".getBytes(UTF_8);
    private final List<String> methods = new CopyOnWriteArrayList<>();
    private HttpServer server;
    private S3Store store;
    private volatile byte[] object;
    private volatile boolean race;
    private volatile boolean deny;
    private volatile boolean corrupt;

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/lab-bucket/" + KEY, this::serve);
        server.start();
        store = new S3Store("http://127.0.0.1:" + server.getAddress().getPort(), "lab-bucket", "lab", "fixture");
    }

    @AfterEach
    void stop() {
        if (store != null) store.close();
        if (server != null) server.stop(0);
    }

    private void serve(HttpExchange exchange) throws IOException {
        try (exchange) {
            String method = exchange.getRequestMethod();
            methods.add(method);
            if (deny) {
                reply(exchange, 403, "<Error><Code>AccessDenied</Code></Error>".getBytes(UTF_8));
            } else if ("GET".equals(method)) {
                if (object == null) reply(exchange, 404, "<Error><Code>NoSuchKey</Code></Error>".getBytes(UTF_8));
                else reply(exchange, 200, object);
            } else if ("PUT".equals(method) && "*".equals(exchange.getRequestHeaders().getFirst("If-None-Match"))) {
                object = exchange.getRequestBody().readAllBytes();
                if (corrupt) object[0] ^= 1;
                exchange.sendResponseHeaders(race ? 412 : 200, -1);
            } else {
                exchange.sendResponseHeaders(400, -1);
            }
        }
    }

    private static void reply(HttpExchange exchange, int status, byte[] body) throws IOException {
        exchange.getResponseHeaders().set("Content-Type", status == 200 ? "application/json" : "application/xml");
        exchange.sendResponseHeaders(status, body.length);
        exchange.getResponseBody().write(body);
    }

    @Test
    void createsConditionallyThenReadsBackAndReuses() {
        store.ensure(KEY, EXPECTED);
        assertThat(object).isEqualTo(EXPECTED);
        store.ensure(KEY, EXPECTED);
        assertThat(methods).containsExactly("GET", "PUT", "GET", "GET");
    }

    @Test
    void aConcurrentCreateIsVerified() {
        race = true;
        store.ensure(KEY, EXPECTED);
        assertThat(methods).containsExactly("GET", "PUT", "GET");
    }

    @Test
    void corruptWriteAndRepeatedAttemptBothFailWithoutOverwrite() {
        corrupt = true;
        assertThatIllegalStateException().isThrownBy(() -> store.ensure(KEY, EXPECTED));
        assertThatIllegalStateException().isThrownBy(() -> store.ensure(KEY, EXPECTED));
        assertThat(methods).containsExactly("GET", "PUT", "GET", "GET");
    }

    @Test
    void oversizedObjectAndDeniedReadsNeverTriggerWrites() {
        object = new byte[VerifiedStore.MAX_BYTES + 1];
        assertThatIllegalStateException().isThrownBy(() -> store.ensure(KEY, EXPECTED));
        deny = true;
        assertThatThrownBy(() -> store.ensure(KEY, EXPECTED)).isInstanceOf(S3Exception.class);
        assertThat(methods).containsExactly("GET", "GET");
    }

    @Test
    void credentialsAndLoopbackOriginAreMandatory() {
        for (String endpoint : List.of("https://example.org", "http://localhost", "http://127.0.0.1/path",
                "http://u:p@127.0.0.1", "http://127.0.0.1?x", "http://127.0.0.1:65536")) {
            assertThatIllegalArgumentException().isThrownBy(() -> new S3Store(endpoint, "lab-bucket", "lab", "fixture"));
        }
        assertThatIllegalArgumentException().isThrownBy(() -> new S3Store("https://[::1]", "lab-bucket", "lab", ""));
    }
}

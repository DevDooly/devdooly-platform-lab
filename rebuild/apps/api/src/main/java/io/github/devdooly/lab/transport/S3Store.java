package io.github.devdooly.lab.transport;

import java.net.URI;
import java.time.Duration;
import java.util.Arrays;
import software.amazon.awssdk.auth.credentials.AwsBasicCredentials;
import software.amazon.awssdk.auth.credentials.StaticCredentialsProvider;
import software.amazon.awssdk.core.checksums.RequestChecksumCalculation;
import software.amazon.awssdk.core.sync.RequestBody;
import software.amazon.awssdk.core.sync.ResponseTransformer;
import software.amazon.awssdk.http.apache5.Apache5HttpClient;
import software.amazon.awssdk.http.apache5.ProxyConfiguration;
import software.amazon.awssdk.regions.Region;
import software.amazon.awssdk.retries.StandardRetryStrategy;
import software.amazon.awssdk.services.s3.S3Client;
import software.amazon.awssdk.services.s3.S3Configuration;
import software.amazon.awssdk.services.s3.model.GetObjectRequest;
import software.amazon.awssdk.services.s3.model.GetObjectResponse;
import software.amazon.awssdk.services.s3.model.NoSuchKeyException;
import software.amazon.awssdk.services.s3.model.PutObjectRequest;
import software.amazon.awssdk.services.s3.model.S3Exception;

public final class S3Store implements VerifiedStore {
    private final S3Client client;
    private final String bucket;

    public S3Store(String endpoint, String bucket, String accessKey, String secretKey) {
        if (endpoint == null) throw new IllegalArgumentException("Missing lab endpoint");
        URI uri = URI.create(endpoint);
        if (!("http".equals(uri.getScheme()) || "https".equals(uri.getScheme()))
                || !("127.0.0.1".equals(uri.getHost()) || "[::1]".equals(uri.getHost()))
                || uri.getUserInfo() != null || uri.getRawQuery() != null || uri.getRawFragment() != null
                || !uri.getRawPath().matches("/?") || uri.getPort() == 0 || uri.getPort() > 65535) {
            throw new IllegalArgumentException("Use a numeric loopback HTTP(S) origin");
        }
        if (bucket == null || !bucket.matches("[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]") || bucket.contains("..")
                || accessKey == null || accessKey.isBlank() || secretKey == null || secretKey.isBlank()) {
            throw new IllegalArgumentException("Explicit lab bucket and credentials required");
        }
        this.bucket = bucket;
        client = S3Client.builder().endpointOverride(uri).region(Region.US_EAST_1)
                .serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(true)
                        .chunkedEncodingEnabled(false).build())
                .credentialsProvider(StaticCredentialsProvider.create(AwsBasicCredentials.create(accessKey, secretKey)))
                .requestChecksumCalculation(RequestChecksumCalculation.WHEN_REQUIRED)
                .httpClientBuilder(Apache5HttpClient.builder()
                        .proxyConfiguration(ProxyConfiguration.builder().useEnvironmentVariableValues(false)
                                .useSystemPropertyValues(false).build())
                        .connectionTimeout(Duration.ofSeconds(2)).socketTimeout(Duration.ofSeconds(4)))
                .overrideConfiguration(c -> c.apiCallTimeout(Duration.ofSeconds(12))
                        .apiCallAttemptTimeout(Duration.ofSeconds(5))
                        .retryStrategy(StandardRetryStrategy.builder().maxAttempts(2).build()))
                .build();
    }

    @Override
    public void ensure(String key, byte[] expected) {
        byte[] bytes = VerifiedStore.snapshot(key, expected);
        var get = GetObjectRequest.builder().bucket(bucket).key(key).build();
        try {
            verify(get, bytes);
            return;
        } catch (NoSuchKeyException missing) {
            // A missing bucket or a permission failure must never trigger a write.
        }
        var put = PutObjectRequest.builder().bucket(bucket).key(key).ifNoneMatch("*")
                .contentType(key.endsWith(".ndjson") ? "application/x-ndjson" : "application/json").build();
        try {
            client.putObject(put, RequestBody.fromBytes(bytes));
        } catch (S3Exception failure) {
            if (failure.statusCode() != 412) throw failure;
            // Another caller created the object. Verify its bytes as for our own write.
        }
        verify(get, bytes);
    }

    private void verify(GetObjectRequest get, byte[] bytes) {
        // Keep the entire body read inside the SDK's call timeout.
        ResponseTransformer<GetObjectResponse, Boolean> matches = (response, input) -> {
            if (response.contentLength() == null || response.contentLength() != bytes.length) {
                input.abort();
                return false;
            }
            byte[] actual = input.readNBytes(bytes.length + 1);
            if (actual.length > bytes.length) input.abort();
            return Arrays.equals(bytes, actual);
        };
        if (!client.getObject(get, matches)) {
            throw new IllegalStateException("Stored S3 bytes differ from expected contents");
        }
    }

    @Override
    public void close() {
        client.close();
    }
}

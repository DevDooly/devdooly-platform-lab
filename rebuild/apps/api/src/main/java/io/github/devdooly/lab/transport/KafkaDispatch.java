package io.github.devdooly.lab.transport;

import java.time.Duration;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.BiConsumer;
import java.util.function.LongSupplier;
import java.util.regex.Pattern;
import org.apache.kafka.clients.consumer.Consumer;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.clients.consumer.OffsetAndMetadata;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.Producer;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.apache.kafka.common.serialization.StringSerializer;

/** 하나의 활성 worker와 로컬 브로커 전용. process는 재전달을 허용하고 DB 커밋을 끝낸 뒤 반환해야 한다. */
public final class KafkaDispatch {
    private static final TopicPartition QUEUE = new TopicPartition("lab-rebuild-v1", 0);
    private static final String GROUP = "lab-rebuild-worker-v1";
    private static final Pattern LOCAL = Pattern.compile("(?:127[.]0[.]0[.]1|localhost|\\[::1\\]):([1-9][0-9]{0,4})");
    @FunctionalInterface
    public interface Guard {
        long execute(LongSupplier action);
    }

    private final String bootstrap;

    public KafkaDispatch(String bootstrapServers) {
        var seeds = bootstrapServers == null ? new String[0] : bootstrapServers.split(",", -1);
        if (seeds.length < 1 || seeds.length > 3) {
            throw new IllegalArgumentException("로컬 Kafka 접속 주소는 1~3개까지 지정할 수 있습니다.");
        }
        var seen = new HashSet<String>();
        for (var seed : seeds) {
            var local = LOCAL.matcher(seed);
            if (!local.matches() || Integer.parseInt(local.group(1)) > 65535 || !seen.add(seed)) {
                throw new IllegalArgumentException("중복 없이 로컬 Kafka 주소와 포트를 지정하세요.");
            }
        }
        this.bootstrap = bootstrapServers;
    }

    public void deliver(Map<String, String> pending, BiConsumer<String, String> process) {
        deliver(pending, process, LongSupplier::getAsLong);
    }

    public void deliver(Map<String, String> pending, BiConsumer<String, String> process, Guard guard) {
        var producer = new KafkaProducer<>(Map.<String, Object>of(
                "bootstrap.servers", bootstrap, "acks", "all", "enable.idempotence", true,
                "max.block.ms", 10000, "request.timeout.ms", 5000, "delivery.timeout.ms", 15000),
                new StringSerializer(), new StringSerializer());
        try (var consumer = new KafkaConsumer<>(Map.<String, Object>of(
                "bootstrap.servers", bootstrap, "group.id", GROUP, "max.poll.records", 1,
                "enable.auto.commit", false, "auto.offset.reset", "none", "isolation.level", "read_committed"),
                new StringDeserializer(), new StringDeserializer())) {
            consumer.assign(Set.of(QUEUE));
            transfer(producer, consumer, pending, process, Duration.ofSeconds(45), guard);
        } finally {
            producer.close(Duration.ofSeconds(2));
        }
    }

    static void transfer(Producer<String, String> producer, Consumer<String, String> consumer,
                         Map<String, String> pending, BiConsumer<String, String> process, Duration budget) {
        transfer(producer, consumer, pending, process, budget, LongSupplier::getAsLong);
    }

    static void transfer(Producer<String, String> producer, Consumer<String, String> consumer,
                         Map<String, String> pending, BiConsumer<String, String> process, Duration budget,
                         Guard guard) {
        long deadline = System.nanoTime() + budget.toNanos();
        var outgoing = new LinkedHashMap<>(pending);
        outgoing.forEach(KafkaDispatch::validate);
        var partitions = producer.partitionsFor(QUEUE.topic());
        if (partitions.size() != 1 || partitions.getFirst().partition() != 0) {
            throw new IllegalStateException("전용 Kafka 토픽은 파티션 한 개만 허용합니다.");
        }

        // 새 입력이 없어도 DB 커밋 직후 중단되어 아직 확인하지 못한 레코드를 다시 전달한다.
        var queue = Set.of(QUEUE);
        var saved = consumer.committed(queue, remaining(deadline)).get(QUEUE);
        long first = consumer.beginningOffsets(queue, remaining(deadline)).get(QUEUE);
        long previousEnd = consumer.endOffsets(queue, remaining(deadline)).get(QUEUE);
        long next = saved == null ? first : saved.offset();
        if (next < first || next > previousEnd) {
            throw new IllegalStateException("저장된 offset이 현재 로그 범위를 벗어났습니다.");
        }
        consumer.seek(QUEUE, next);
        // 기존 구간에서 막히면 새 메시지를 하나도 추가하지 않는다.
        drain(consumer, next, previousEnd, outgoing, process, deadline, guard);
        long stop = previousEnd;
        for (var message : outgoing.entrySet()) {
            long offset = guard.execute(() -> publish(producer, message, deadline));
            if (offset < stop) {
                throw new IllegalStateException("Kafka 전송 확인 위치가 이전 기록과 겹칩니다.");
            }
            stop = Math.incrementExact(offset);
        }

        // 종료 위치를 고정해 이번 발행 이후 추가된 메시지는 다음 실행에 남긴다.
        drain(consumer, previousEnd, stop, outgoing, process, deadline, guard);
        if (!outgoing.isEmpty()) {
            throw new IllegalStateException("일부 발행 작업의 처리를 확인하지 못했습니다.");
        }
    }

    private static void drain(Consumer<String, String> consumer, long next, long stop,
                              Map<String, String> outgoing, BiConsumer<String, String> process, long deadline, Guard guard) {
        while (next < stop) {
            var records = consumer.poll(remaining(deadline));
            if (records.isEmpty()) {
                continue;
            }
            var record = records.iterator().next();
            if (records.count() != 1 || !QUEUE.topic().equals(record.topic())
                    || record.partition() != QUEUE.partition() || record.offset() != next) {
                throw new IllegalStateException("예상한 파티션과 순서로 단일 메시지를 받지 못했습니다.");
            }
            validate(record.key(), record.value());
            remaining(deadline);
            process.accept(record.key(), record.value());
            var offset = new OffsetAndMetadata(next + 1, record.leaderEpoch(), "");
            guard.execute(() -> {
                consumer.commitSync(Map.of(QUEUE, offset), remaining(deadline));
                return offset.offset();
            });
            outgoing.remove(record.key(), record.value());
            next++;
        }
    }

    private static long publish(Producer<String, String> producer, Map.Entry<String, String> message, long deadline) {
        var record = new ProducerRecord<>(QUEUE.topic(), QUEUE.partition(), message.getKey(), message.getValue());
        remaining(deadline);
        try {
            var ack = producer.send(record).get(remaining(deadline).toNanos(), TimeUnit.NANOSECONDS);
            return ack.offset();
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Kafka 전송 대기가 중단됐습니다.", interrupted);
        } catch (ExecutionException | TimeoutException failure) {
            throw new IllegalStateException("Kafka 전송을 확인하지 못했습니다.", failure);
        }
    }

    /** A separate observer never publishes, reads records or commits an offset. */
    public long lag() {
        var queue = Set.of(QUEUE);
        try (var reader = new KafkaConsumer<>(Map.<String, Object>of(
                "bootstrap.servers", bootstrap, "group.id", GROUP, "enable.auto.commit", false,
                "allow.auto.create.topics", false, "default.api.timeout.ms", 3000, "request.timeout.ms", 2500),
                new StringDeserializer(), new StringDeserializer())) {
            var saved = reader.committed(queue).get(QUEUE);
            if (saved == null) throw new IllegalStateException("No committed offset");
            long end = reader.endOffsets(queue).get(QUEUE);
            if (saved.offset() > end) throw new IllegalStateException("Offset outside log");
            return end - saved.offset();
        }
    }

    private static void validate(String runId, String sha256) {
        if (runId == null || !runId.matches("[a-z0-9][a-z0-9-]{0,95}")
                || sha256 == null || !sha256.matches("[0-9a-f]{64}")) {
            throw new IllegalArgumentException("실행 ID 또는 원본 SHA-256 형식이 올바르지 않습니다.");
        }
    }

    private static Duration remaining(long deadline) {
        long nanos = deadline - System.nanoTime();
        if (nanos <= 0) {
            throw new IllegalStateException("Kafka 전달 제한 시간을 초과했습니다.");
        }
        return Duration.ofNanos(nanos);
    }
}

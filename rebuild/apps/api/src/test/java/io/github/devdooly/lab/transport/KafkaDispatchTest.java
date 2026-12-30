package io.github.devdooly.lab.transport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;
import static org.assertj.core.api.Assertions.assertThatIllegalStateException;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.BiConsumer;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.consumer.MockConsumer;
import org.apache.kafka.clients.consumer.OffsetAndMetadata;
import org.apache.kafka.clients.producer.MockProducer;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.Cluster;
import org.apache.kafka.common.KafkaException;
import org.apache.kafka.common.Node;
import org.apache.kafka.common.PartitionInfo;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.StringSerializer;
import org.junit.jupiter.api.Test;

class KafkaDispatchTest {
    private static final TopicPartition QUEUE = new TopicPartition("lab-rebuild-v1", 0);
    private static final String ID = "synthetic-v1-seed-42";
    private static final String SHA = "a1".repeat(32);
    private static final Duration LIMIT = Duration.ofSeconds(2);
    private static final BiConsumer<String, String> UNEXPECTED = (id, sha) -> {
        throw new AssertionError("예상하지 않은 DB 처리");
    };

    private final Node broker = new Node(0, "127.0.0.1", 9092);
    private final PartitionInfo info = new PartitionInfo(QUEUE.topic(), 0, broker, new Node[]{broker}, new Node[]{broker});
    private final MockProducer<String, String> producer = new MockProducer<>(
            new Cluster("lab", List.of(broker), List.of(info), Set.of(), Set.of()),
            true, null, new StringSerializer(), new StringSerializer());
    private final TestConsumer consumer = new TestConsumer();

    private static final class TestConsumer extends MockConsumer<String, String> {
        boolean failCommit;

        TestConsumer() {
            super("none");
        }

        @Override
        public void commitSync(Map<TopicPartition, OffsetAndMetadata> offsets, Duration timeout) {
            if (failCommit) throw new KafkaException("offset commit 실패");
            super.commitSync(offsets, timeout);
        }
    }

    private void log(long start, long end) {
        consumer.assign(Set.of(QUEUE));
        consumer.updateBeginningOffsets(Map.of(QUEUE, start));
        consumer.updateEndOffsets(Map.of(QUEUE, end));
    }

    private void receive(long offset, String key, String value) {
        consumer.schedulePollTask(() ->
                consumer.addRecord(new ConsumerRecord<>(QUEUE.topic(), 0, offset, key, value)));
    }

    private OffsetAndMetadata committed() {
        return consumer.committed(Set.of(QUEUE)).get(QUEUE);
    }

    @Test
    void aFencedWorkerCannotPublishOrCommit() {
        var pending = Map.of(ID, SHA);
        KafkaDispatch.Guard blocked = action -> { throw new IllegalStateException("lost"); };
        log(0, 0);
        assertThatIllegalStateException().isThrownBy(() ->
            KafkaDispatch.transfer(producer, consumer, pending, UNEXPECTED, LIMIT, blocked)).withMessage("lost");
        assertThat(producer.history()).isEmpty();

        log(0, 1);
        receive(0, ID, SHA);
        var handled = new ArrayList<String>();
        assertThatIllegalStateException().isThrownBy(() ->
            KafkaDispatch.transfer(producer, consumer, pending, (id, sha) -> handled.add(id), LIMIT, blocked))
            .withMessage("lost");
        assertThat(handled).containsExactly(ID);
        assertThat(committed()).isNull();
    }

    @Test
    void acceptsOneToThreeLoopbackSeeds() {
        new KafkaDispatch("127.0.0.1:19092");
        new KafkaDispatch("localhost:9092");
        new KafkaDispatch("[::1]:9092,localhost:9093");
        new KafkaDispatch("127.0.0.1:19092,127.0.0.1:29092,127.0.0.1:39092");
    }

    @Test
    void rejectsEveryInvalidBootstrapBeforeUsingAnySeed() {
        assertThatIllegalArgumentException().isThrownBy(() -> new KafkaDispatch(null));
        for (String invalid : List.of("", "broker:9092", "127.0.0.1:9092,other:9092", "localhost:0",
                "[::1]:65536", "localhost:1,localhost:1", ",localhost:1", "localhost:1,", "localhost:1,,localhost:2",
                "localhost:1, localhost:2", "localhost:1,localhost:2,[::1]:3,localhost:4",
                "127.0.0.1:9092,127.0.0.1:9093,192.0.2.1:9094")) {
            assertThatIllegalArgumentException().isThrownBy(() -> new KafkaDispatch(invalid));
        }
    }

    @Test
    void stopsAtAcknowledgedOffsetAndCommitsOnlyAfterTheDatabase() {
        log(0, 0);
        receive(0, ID, SHA);
        receive(1, "later", SHA);
        KafkaDispatch.transfer(producer, consumer, Map.of(ID, SHA), (id, sha) -> {
            assertThat(producer.history()).singleElement().satisfies(sent -> {
                assertThat(sent.topic()).isEqualTo(QUEUE.topic());
                assertThat(sent.partition()).isZero();
                assertThat(sent.key()).isEqualTo(ID);
                assertThat(sent.value()).isEqualTo(SHA);
            });
            assertThat(id).isEqualTo(ID);
            assertThat(sha).isEqualTo(SHA);
            assertThat(committed()).isNull();
        }, LIMIT);
        assertThat(committed().offset()).isEqualTo(1);
    }

    @Test
    void includesBacklogAndOwnPublicationButLeavesLaterMessagesForNextRun() {
        log(0, 1);
        producer.send(new ProducerRecord<>(QUEUE.topic(), 0, "old", SHA));
        receive(0, "old", SHA);
        receive(1, ID, SHA);
        receive(2, "later", SHA);
        var handled = new ArrayList<String>();
        KafkaDispatch.transfer(producer, consumer, Map.of(ID, SHA), (id, sha) -> handled.add(id), LIMIT);
        assertThat(handled).containsExactly("old", ID);
        assertThat(committed().offset()).isEqualTo(2);
    }

    @Test
    void malformedBacklogPreventsAppendingTheSamePendingJobOnEveryRestart() {
        log(0, 1);
        producer.send(new ProducerRecord<>(QUEUE.topic(), 0, "bad", "broken"));
        for (int attempt = 0; attempt < 2; attempt++) {
            receive(0, "bad", "broken");
            assertThatIllegalArgumentException().isThrownBy(() ->
                    KafkaDispatch.transfer(producer, consumer, Map.of(ID, SHA), UNEXPECTED, LIMIT));
            assertThat(committed()).isNull();
            assertThat(producer.history()).hasSize(1);
        }
    }

    @Test
    void redeliveryCompletesPendingJobAndOnlyMissingJobsArePublished() {
        log(0, 1);
        producer.send(new ProducerRecord<>(QUEUE.topic(), 0, ID, SHA));
        receive(0, ID, SHA);
        receive(1, "new", SHA);
        var handled = new ArrayList<String>();
        KafkaDispatch.transfer(producer, consumer, Map.of(ID, SHA, "new", SHA), (id, sha) -> {
            if (id.equals(ID)) assertThat(producer.history()).hasSize(1);
            handled.add(id);
        }, LIMIT);
        assertThat(handled).containsExactly(ID, "new");
        assertThat(producer.history()).extracting(ProducerRecord::key).containsExactly(ID, "new");
        assertThat(committed().offset()).isEqualTo(2);
    }

    @Test
    void matchingIdAloneCannotSuppressAPendingPublication() {
        log(0, 1);
        var oldHash = "b2".repeat(32);
        producer.send(new ProducerRecord<>(QUEUE.topic(), 0, ID, oldHash));
        receive(0, ID, oldHash);
        receive(1, ID, SHA);
        var handled = new ArrayList<String>();
        KafkaDispatch.transfer(producer, consumer, Map.of(ID, SHA), (id, sha) -> handled.add(sha), LIMIT);
        assertThat(handled).containsExactly(oldHash, SHA);
        assertThat(producer.history()).extracting(ProducerRecord::value).containsExactly(oldHash, SHA);
        assertThat(committed().offset()).isEqualTo(2);
    }

    @Test
    void databaseFailureLeavesThatOffsetAndLaterRecordsForNextRun() {
        log(0, 3);
        receive(0, "first", SHA);
        receive(1, ID, SHA);
        var handled = new ArrayList<String>();
        assertThatIllegalStateException().isThrownBy(() ->
                KafkaDispatch.transfer(producer, consumer, Map.of(), (id, sha) -> {
                    handled.add(id);
                    if (id.equals(ID)) throw new IllegalStateException("DB");
                }, LIMIT)).withMessage("DB");
        assertThat(committed().offset()).isEqualTo(1);

        receive(1, ID, SHA);
        receive(2, "last", SHA);
        KafkaDispatch.transfer(producer, consumer, Map.of(), (id, sha) -> handled.add(id), LIMIT);
        assertThat(handled).containsExactly("first", ID, ID, "last");
        assertThat(committed().offset()).isEqualTo(3);
        assertThat(producer.history()).isEmpty();
    }

    @Test
    void failedOffsetCommitAfterDatabaseSuccessCanReplayWithoutNewMessages() {
        log(0, 1);
        receive(0, ID, SHA);
        var writes = new ArrayList<String>();
        consumer.failCommit = true;
        assertThatThrownBy(() -> KafkaDispatch.transfer(producer, consumer, Map.of(),
                (id, sha) -> writes.add(id), LIMIT)).isInstanceOf(KafkaException.class).hasMessage("offset commit 실패");
        assertThat(committed()).isNull();
        consumer.failCommit = false;
        receive(0, ID, SHA);
        KafkaDispatch.transfer(producer, consumer, Map.of(), (id, sha) -> writes.add(id), LIMIT);
        assertThat(writes).containsExactly(ID, ID);
        assertThat(committed().offset()).isEqualTo(1);
        KafkaDispatch.transfer(producer, consumer, Map.of(), UNEXPECTED, LIMIT);
    }

    @Test
    void malformedRecordOrUnexpectedOffsetCannotAdvanceTheGroup() {
        log(0, 1);
        receive(0, "../invalid", SHA);
        assertThatIllegalArgumentException().isThrownBy(() ->
                KafkaDispatch.transfer(producer, consumer, Map.of(), UNEXPECTED, LIMIT));
        receive(0, ID, null);
        assertThatIllegalArgumentException().isThrownBy(() ->
                KafkaDispatch.transfer(producer, consumer, Map.of(), UNEXPECTED, LIMIT));
        receive(1, ID, SHA);
        assertThatIllegalStateException().isThrownBy(() ->
                KafkaDispatch.transfer(producer, consumer, Map.of(), UNEXPECTED, LIMIT));
        assertThat(committed()).isNull();
    }

    @Test
    void invalidBatchAndProducerFailureStopBeforeProcessing() {
        log(0, 0);
        assertThatIllegalArgumentException().isThrownBy(() ->
                KafkaDispatch.transfer(producer, consumer, Map.of(ID, SHA, "other", "bad"), UNEXPECTED, LIMIT));
        assertThat(producer.history()).isEmpty();
        producer.sendException = new KafkaException("전송 실패");
        assertThatThrownBy(() -> KafkaDispatch.transfer(producer, consumer, Map.of(ID, SHA), UNEXPECTED, LIMIT))
                .isSameAs(producer.sendException);
        assertThat(committed()).isNull();
    }

    @Test
    void refusesToSkipExpiredOffsetsOrWaitForeverForMissingRecords() {
        log(5, 7);
        consumer.commitSync(Map.of(QUEUE, new OffsetAndMetadata(4)));
        assertThatIllegalStateException().isThrownBy(() ->
                KafkaDispatch.transfer(producer, consumer, Map.of(), UNEXPECTED, LIMIT)).withMessageContaining("범위");
        consumer.commitSync(Map.of(QUEUE, new OffsetAndMetadata(5)));
        assertThatIllegalStateException().isThrownBy(() ->
                KafkaDispatch.transfer(producer, consumer, Map.of(), UNEXPECTED, Duration.ofMillis(10)))
                .withMessageContaining("제한 시간");
        assertThat(committed().offset()).isEqualTo(5);
    }
}

import java.time.Duration;
import java.util.Map;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.errors.RetriableException;
import org.apache.kafka.common.serialization.StringSerializer;

/** Only the isolated broker's tunnel is open. Never substitute the majority bootstrap. */
public final class MinorityWriter {
    public static void main(String[] args) throws Exception {
        if (args.length != 1 || !args[0].matches("[123]9092")) throw new IllegalArgumentException();
        var writer = new KafkaProducer<>(Map.<String, Object>of(
                "bootstrap.servers", "127.0.0.1:" + args[0], "acks", "all",
                "enable.idempotence", false, "retries", 0, "max.block.ms", 9000,
                "request.timeout.ms", 5500, "delivery.timeout.ms", 8000, "linger.ms", 0),
                new StringSerializer(), new StringSerializer());
        try {
            var record = new ProducerRecord<>("lab-rebuild-v1", 0, "partition-must-not-commit", "0".repeat(64));
            writer.send(record).get(12, TimeUnit.SECONDS);
            throw new IllegalStateException("Isolated broker acknowledged the forbidden write");
        } catch (ExecutionException e) {
            if (!(e.getCause() instanceof RetriableException cause)) throw e;
            System.out.println("NO_ACK " + cause.getClass().getSimpleName());
        } catch (RetriableException e) {
            System.out.println("NO_ACK " + e.getClass().getSimpleName());
        } finally {
            writer.close(Duration.ZERO);
        }
    }
}

import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import org.apache.kafka.clients.admin.Admin;
import org.apache.kafka.clients.admin.AlterConfigOp;
import org.apache.kafka.clients.admin.ConfigEntry;
import org.apache.kafka.clients.admin.NewTopic;
import org.apache.kafka.clients.admin.NewPartitionReassignment;
import org.apache.kafka.clients.admin.OffsetSpec;
import org.apache.kafka.clients.admin.QuorumInfo;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.clients.producer.KafkaProducer;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.ElectionType;
import org.apache.kafka.common.Node;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.config.ConfigResource;
import org.apache.kafka.common.errors.NotEnoughReplicasException;
import org.apache.kafka.common.errors.TopicExistsException;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.apache.kafka.common.serialization.StringSerializer;
import tools.jackson.databind.ObjectMapper;

/** Independent of the application, its DB and its group. Never commits a consumer offset. */
class HaProbe {
    static final String TOPIC = "lab-rebuild-v1";
    static final String OFFSETS = "__consumer_offsets";
    static final String GROUP = "lab-rebuild-worker-v1";
    static final TopicPartition QUEUE = new TopicPartition(TOPIC, 0);

    static List<Integer> ids(Collection<Node> nodes) {
        return nodes.stream().map(Node::id).sorted().toList();
    }

    // The node drill exercises a worst-case outage. Alignment is allowed only
    // before the power cut, with all three brokers and replicas in sync.
    static void align(Admin admin, int target) throws Exception {
        var all = List.of(1, 2, 3);
        if (!ids(admin.describeCluster().nodes().get()).equals(all)) {
            throw new IllegalStateException("Alignment requires a full cluster");
        }
        var names = List.of(TOPIC, OFFSETS);
        var topics = admin.describeTopics(names).allTopicNames().get();
        var ordered = new ArrayList<>(all);
        ordered.remove(Integer.valueOf(target));
        ordered.addFirst(target);
        var plan = new java.util.HashMap<TopicPartition, java.util.Optional<NewPartitionReassignment>>();
        var change = new java.util.HashSet<TopicPartition>();
        for (var name : names) {
            var partition = topics.get(name).partitions().getFirst();
            if (!ids(partition.isr()).equals(all) || !ids(partition.replicas()).equals(all)) {
                throw new IllegalStateException("Alignment requires all replicas in sync");
            }
            var key = new TopicPartition(name, 0);
            if (partition.replicas().getFirst().id() != target) {
                plan.put(key, java.util.Optional.of(new NewPartitionReassignment(ordered)));
            }
            if (partition.leader().id() != target) change.add(key);
        }
        if (!admin.listPartitionReassignments().reassignments().get().isEmpty()) {
            throw new IllegalStateException("Reassignment not finished");
        }
        if (!plan.isEmpty()) {
            // Keep the replica set intact. A later observation checks preferred order.
            admin.alterPartitionReassignments(plan).all().get();
        } else if (!change.isEmpty()) {
            admin.electLeaders(ElectionType.PREFERRED, change).all().get();
        }
    }

    static int writeMetadata(Admin admin, int off) throws Exception {
        String name = "lab-two-survivors-" + off;
        var live = List.of(1, 2, 3).stream().filter(id -> id != off).toList();
        if (!ids(admin.describeCluster().nodes().get()).equals(live)) {
            throw new IllegalStateException("Expected exactly the two surviving brokers");
        }
        var topic = new NewTopic(name, Map.of(0, live));
        topic.configs(Map.of("min.insync.replicas", "2", "unclean.leader.election.enable", "false"));
        try {
            admin.createTopics(List.of(topic)).all().get();
        } catch (ExecutionException attempt) {
            if (!(attempt.getCause() instanceof TopicExistsException)) throw attempt;
        }
        var info = admin.describeTopics(List.of(name)).allTopicNames().get().get(name);
        var p = info.partitions().getFirst();
        if (!ids(p.replicas()).equals(live) || !ids(p.isr()).equals(live)) {
            throw new IllegalStateException("Marker not replicated on both survivors");
        }
        return p.isr().size();
    }

    static Map<String, Object> observe(Admin admin, String op) throws Exception {
        var result = new LinkedHashMap<String, Object>();
        if (op.matches("node-(align|write)-[123]")) {
            int target = Integer.parseInt(op.substring(op.length() - 1));
            if (op.startsWith("node-align-")) align(admin, target);
            else result.put("markerReplicas", writeMetadata(admin, target));
        }
        if (op.equals("init")) {
            long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(20);
            while (admin.describeCluster().nodes().get().size() != 3) {
                if (System.nanoTime() > until) throw new IllegalStateException("Brokers did not register");
                Thread.sleep(250);
            }
            var topic = new NewTopic(TOPIC, Map.of(0, List.of(1, 2, 3)));
            topic.configs(Map.of("min.insync.replicas", "2", "unclean.leader.election.enable", "false"));
            admin.createTopics(List.of(topic)).all().get();
            // Discover the group coordinator before there are any workers. Kafka creates its own
            // internal topic, including the correct cleanup policy. Pin its write requirement too.
            admin.listConsumerGroupOffsets(GROUP).partitionsToOffsetAndMetadata().get();
            var offsets = new ConfigResource(ConfigResource.Type.TOPIC, OFFSETS);
            Collection<AlterConfigOp> changes = List.of(
                    new AlterConfigOp(new ConfigEntry("min.insync.replicas", "2"), AlterConfigOp.OpType.SET),
                    new AlterConfigOp(new ConfigEntry("unclean.leader.election.enable", "false"), AlterConfigOp.OpType.SET));
            admin.incrementalAlterConfigs(Map.of(offsets, changes)).all().get();
        }
        if (op.equals("marker")) {
            // Commit one metadata change while the previous controller leader is down.
            String marker = "ha-controller-check";
            try {
                admin.createTopics(List.of(new NewTopic(marker, 1, (short) 3))).all().get();
            } catch (ExecutionException attempt) {
                // A controller transition can break the reply to a successful creation.
                if (!(attempt.getCause() instanceof TopicExistsException)) throw attempt;
            }
            var found = admin.describeTopics(List.of(marker)).allTopicNames().get().get(marker);
            if (found.partitions().size() != 1 || found.partitions().getFirst().isr().size() != 3) {
                throw new IllegalStateException("Marker topic not fully replicated");
            }
            result.put("markerReplicas", found.partitions().getFirst().isr().size());
        }
        if (op.equals("prefer")) {
            admin.electLeaders(ElectionType.PREFERRED, java.util.Set.of(QUEUE)).all().get();
        }
        var cluster = admin.describeCluster();
        var quorum = admin.describeMetadataQuorum().quorumInfo().get();
        var brokers = ids(cluster.nodes().get());
        result.put("cluster", cluster.clusterId().get());
        result.put("brokers", brokers);
        result.put("controller", quorum.leaderId());
        result.put("epoch", quorum.leaderEpoch());
        result.put("voters", quorum.voters().stream().map(QuorumInfo.ReplicaState::replicaId).sorted().toList());
        var ends = new TreeMap<Integer, Long>();
        for (var voter : quorum.voters()) ends.put(voter.replicaId(), voter.logEndOffset());
        result.put("voterEnds", ends);
        result.put("highWatermark", quorum.highWatermark());
        if (op.equals("ready") || op.equals("init") || op.equals("marker")) return result;
        var names = List.of(TOPIC, OFFSETS);
        var resources = names.stream().map(n -> new ConfigResource(ConfigResource.Type.TOPIC, n)).toList();
        var configs = admin.describeConfigs(resources).all().get();
        var topics = admin.describeTopics(names).allTopicNames().get();
        var storage = admin.describeLogDirs(brokers).allDescriptions().get();
        for (var resource : resources) {
            var t = topics.get(resource.name());
            if (t.partitions().size() != 1) throw new IllegalStateException("Expected one partition");
            var partition = t.partitions().getFirst();
            var tp = new TopicPartition(t.name(), partition.partition());
            var config = configs.get(resource);
            var behind = new TreeMap<Integer, Long>();
            for (var node : storage.entrySet()) {
                for (var dir : node.getValue().values()) {
                    if (dir.error() != null) throw dir.error();
                    var replica = dir.replicaInfos().get(tp);
                    if (replica != null && !replica.isFuture()) behind.put(node.getKey(), replica.offsetLag());
                }
            }
            result.put(t.isInternal() ? "offsets" : "data", Map.of(
                "id", t.topicId().toString(), "leader", partition.leader().id(),
                "replicas", ids(partition.replicas()), "isr", ids(partition.isr()),
                "minIsr", Integer.parseInt(config.get("min.insync.replicas").value()),
                "unclean", config.get("unclean.leader.election.enable").value(),
                "replicaLag", behind));
        }
        if (op.equals("topology") || op.equals("reject")) return result;
        var group = admin.listConsumerGroupOffsets(GROUP).partitionsToOffsetAndMetadata().get();
        if (group.size() != 1) throw new IllegalStateException("Expected one committed partition");
        long position = group.get(QUEUE).offset();
        long end = admin.listOffsets(Map.of(QUEUE, OffsetSpec.latest())).all().get().get(QUEUE).offset();
        result.put("position", Map.of("committed", position, "end", end, "lag", end - position));
        return result;
    }

    static List<Object> audit(String seeds) {
        var rows = new ArrayList<>();
        try (var reader = new KafkaConsumer<>(Map.<String, Object>of(
                "bootstrap.servers", seeds, "enable.auto.commit", false, "allow.auto.create.topics", false,
                "default.api.timeout.ms", 8000, "isolation.level", "read_committed"),
                new StringDeserializer(), new StringDeserializer())) {
            var partitions = List.of(QUEUE);
            reader.assign(partitions);
            reader.seek(QUEUE, 0);
            long end = reader.endOffsets(partitions).get(QUEUE);
            long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(8);
            while (rows.size() < end && System.nanoTime() < until) {
                for (var record : reader.poll(Duration.ofMillis(400))) {
                    rows.add(List.of(record.offset(), record.key(), record.value()));
                }
            }
            if (rows.size() != end) throw new IllegalStateException("Incomplete log");
        }
        return rows;
    }

    // An isolated producer distinguishes an explicit ISR rejection from a timeout. It is
    // invoked only after observing one synchronized replica in our disposable cluster.
    static String reject(String seeds) throws Exception {
        try (var writer = new KafkaProducer<>(Map.<String, Object>of(
                "bootstrap.servers", seeds, "acks", "all", "enable.idempotence", false, "retries", 0,
                "request.timeout.ms", 4000, "max.block.ms", 8000, "delivery.timeout.ms", 7500),
                new StringSerializer(), new StringSerializer())) {
            try {
                writer.send(new ProducerRecord<>(TOPIC, 0, "must-not-append", "0".repeat(64)))
                        .get(10, TimeUnit.SECONDS);
                throw new IllegalStateException("Broker accepted a write without enough replicas");
            } catch (ExecutionException refused) {
                if (!(refused.getCause() instanceof NotEnoughReplicasException)) throw refused;
                return refused.getCause().getClass().getSimpleName();
            }
        }
    }

    public static void main(String[] args) {
        String seeds = args[0], op = args[1];
        try (var admin = Admin.create(Map.<String, Object>of(
                "bootstrap.servers", seeds, "request.timeout.ms", 3500,
                "default.api.timeout.ms", (op.equals("init") || op.equals("marker")) ? 25000 : 8000))) {
            if (!admin.describeCluster().clusterId().get().equals(args[2])) {
                throw new IllegalStateException("Wrong test cluster");
            }
            var result = observe(admin, op);
            if (op.equals("reject")) {
                var survivors = (List<?>) result.get("brokers");
                if (survivors.size() != 1 || !List.of(1, 2, 3).contains(survivors.getFirst())) {
                    throw new IllegalStateException("Expected exactly one test broker");
                }
                for (var key : List.of("data", "offsets")) {
                    var cfg = (Map<?, ?>) result.get(key);
                    if (!cfg.get("isr").equals(survivors) || !cfg.get("minIsr").equals(2)) {
                        throw new IllegalStateException("Unexpected ISR policy");
                    }
                }
                result.put("refusal", reject(seeds));
            }
            if (op.equals("audit")) result.put("records", audit(seeds));
            var out = new PrintStream(System.out, true, StandardCharsets.UTF_8);
            out.println("LAB_HA " + new ObjectMapper().writeValueAsString(result));
        } catch (Exception failure) {
            Throwable cause = failure;
            while (cause.getCause() != null) cause = cause.getCause();
            System.err.println("LAB_HA_ERROR " + cause.getClass().getSimpleName());
            System.exit(1);
        }
    }
}

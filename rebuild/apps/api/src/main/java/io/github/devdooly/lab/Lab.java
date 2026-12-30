package io.github.devdooly.lab;

import io.github.devdooly.lab.transport.*;
import java.nio.file.Path;
import java.time.Clock;
import javax.sql.DataSource;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.context.annotation.Bean;
import org.springframework.core.env.Environment;

@SpringBootApplication
public class Lab {
    public static void main(String[] args) {
        SpringApplication.run(Lab.class, args);
    }

    @Bean Clock clock() { return Clock.systemUTC(); }

    static void verifyMode(boolean integration, String mode, String database) {
        if (integration ? !"integration".equals(mode) || !"MariaDB".equals(database)
                        : !"local".equals(mode) || !"H2".equals(database)) {
            throw new IllegalStateException("Lab profile, storage mode and database must agree");
        }
    }

    @Bean VerifiedStore store(Environment env, DataSource database) throws java.sql.SQLException {
        try (var connection = database.getConnection()) {
            verifyMode(env.matchesProfiles("integration"), env.getRequiredProperty("lab.mode"),
                connection.getMetaData().getDatabaseProductName());
        }
        return switch (env.getRequiredProperty("lab.mode")) {
            case "local" -> new DiskStore(Path.of(env.getRequiredProperty("lab.directory")));
            case "integration" -> new S3Store("http://127.0.0.1:13900", "lab-rebuild",
                env.getRequiredProperty("LAB_ACCESS_KEY"), env.getRequiredProperty("LAB_SECRET_KEY"));
            default -> throw new IllegalArgumentException("Unknown lab.mode");
        };
    }

    @Bean ApplicationRunner run(Pipeline pipeline, Environment env) {
        return args -> {
            if ("integration".equals(env.getRequiredProperty("lab.mode"))) {
                pipeline.reconcile(new KafkaDispatch("127.0.0.1:19092")::deliver);
            } else {
                pipeline.reconcile(java.util.Map::forEach);
            }
        };
    }
}

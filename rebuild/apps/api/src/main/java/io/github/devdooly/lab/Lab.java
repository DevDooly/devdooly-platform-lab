package io.github.devdooly.lab;

import io.github.devdooly.lab.transport.*;
import java.nio.file.Path;
import java.time.Clock;
import javax.sql.DataSource;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.WebApplicationType;
import org.springframework.boot.context.event.ApplicationEnvironmentPreparedEvent;
import org.springframework.context.ApplicationListener;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Lazy;
import org.springframework.core.env.Environment;

@SpringBootApplication
public class Lab {
    public static void main(String[] args) {
        var app = new SpringApplication(Lab.class);
        app.addListeners((ApplicationListener<ApplicationEnvironmentPreparedEvent>) event -> {
            var role = event.getEnvironment().getProperty("lab.role", "batch");
            if (role.equals("worker") || role.equals("submit")) app.setWebApplicationType(WebApplicationType.NONE);
        });
        var context = app.run(args);
        switch (context.getEnvironment().getProperty("lab.role", "batch")) {
            case "worker" -> {
                try (context) { context.getBean(WorkerLoop.class).run(); }
            }
            case "submit" -> context.close();
        }
    }

    @Bean Clock clock() { return Clock.systemUTC(); }

    static void verifyMode(boolean integration, String mode, String database) {
        if (integration ? !"integration".equals(mode) || !"MariaDB".equals(database)
                        : !"local".equals(mode) || !"H2".equals(database)) {
            throw new IllegalStateException("Lab profile, storage mode and database must agree");
        }
    }

    @Bean @Lazy VerifiedStore store(Environment env) {
        return switch (env.getRequiredProperty("lab.mode")) {
            case "local" -> new DiskStore(Path.of(env.getRequiredProperty("lab.directory")));
            case "integration" -> new S3Store("http://127.0.0.1:13900", "lab-rebuild",
                env.getRequiredProperty("LAB_ACCESS_KEY"), env.getRequiredProperty("LAB_SECRET_KEY"));
            default -> throw new IllegalArgumentException("Unknown lab.mode");
        };
    }

    @Bean ApplicationRunner run(ObjectProvider<Pipeline> pipelines, Environment env,
                                DataSource database, WorkQueue queue) {
        return args -> {
            boolean integration = env.matchesProfiles("integration");
            try (var connection = database.getConnection()) {
                verifyMode(integration, env.getRequiredProperty("lab.mode"),
                    connection.getMetaData().getDatabaseProductName());
            }
            var role = env.getProperty("lab.role", "batch");
            if (!role.equals("batch") && !integration) {
                throw new IllegalArgumentException("Independent roles require the integration profile");
            }
            switch (role) {
                case "api", "worker" -> { /* Neither role automatically submits a sample. */ }
                case "submit" -> {
                    queue.submit(Scenario.byId(env.getRequiredProperty("lab.run-id")));
                    System.out.println("LAB_SUBMITTED");
                }
                case "batch" -> {
                    if (integration) {
                        try (var lease = new WorkerLease(env)) {
                            if (!lease.acquire()) {
                                throw new IllegalStateException("Use a dedicated database for batch jobs");
                            }
                            queue.beginBatch();
                            pipelines.getObject().reconcile(new KafkaDispatch(WorkerLoop.BROKER)::deliver);
                        }
                    } else {
                        pipelines.getObject().reconcile(java.util.Map::forEach);
                    }
                }
                default -> throw new IllegalArgumentException("Unknown lab.role");
            }
        };
    }
}

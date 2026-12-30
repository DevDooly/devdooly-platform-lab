FROM eclipse-temurin:21-jre-noble@sha256:24993b031606539deb2743c4623a63285995177fcabbf8f99378a241dddab5f7
ARG REVISION
ARG JAR_SHA
LABEL org.opencontainers.image.revision=${REVISION} io.github.devdooly.jar-sha256=${JAR_SHA}
ENV SOURCE_COMMIT=${REVISION}
WORKDIR /app
COPY lab.jar /app/lab.jar
RUN echo "$JAR_SHA  /app/lab.jar" | sha256sum -c -
USER 10001:10001
ENTRYPOINT ["java", "-Xmx384m", "-jar", "/app/lab.jar"]

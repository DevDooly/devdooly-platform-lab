#!/bin/sh
set -eu
case "$1" in
  A|B) artifact=$1; expected=$(cat "/inputs/$1.sha256") ;;
  wrong-digest) artifact=B; expected=$(printf '%064d' 0) ;;
  *) exit 64 ;;
esac
jar="/inputs/$artifact.jar"
if [ "$(sha256sum "$jar" | cut -d' ' -f1)" != "$expected" ]; then
  echo ARTIFACT_DIGEST_MISMATCH
  exit 1
fi
export SOURCE_COMMIT="$(cat "/inputs/$artifact.commit")"
java -Xmx384m -jar "$jar" --server.port=18080 --management.endpoint.health.probes.enabled=true >app.log 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true' EXIT
for i in $(seq 1 65); do
  kill -0 "$pid" || exit 1
  if curl -fs --max-time 2 http://127.0.0.1:18080/actuator/health/readiness | grep -Fq '"UP"'; then
    curl -fs --max-time 4 http://127.0.0.1:18080/api/platform/releases | grep -Fq "$SOURCE_COMMIT"
    test "$(curl -fs --max-time 4 http://127.0.0.1:18080/api/demo/runs | grep -o 'COMPLETED' | wc -l)" -eq 3
    echo ARTIFACT_READY
    exit 0
  fi
  sleep 1
done
exit 1

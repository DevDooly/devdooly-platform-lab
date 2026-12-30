"""Compare Spring, Spark SQL and Trino against the same fixed inputs and Iceberg history."""
import argparse
import hashlib
import json
import os
import subprocess
import tempfile
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from fixture import Lab, ROOT, ensure_images, jars, progress, require


COLUMNS = ["run_id", "seq", "event_id", "sensor_id", "event_time", "reading", "status", "reason"]
INPUT_FIELDS = ["eventId", "sensorId", "eventTime", "value"]
RUNS = {"synthetic-v1-seed-42": 12, "synthetic-v1-seed-43": 12, "synthetic-v2-seed-42": 1000}
BASE = next(iter(RUNS))


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def digest(data):
    return hashlib.sha256(data).hexdigest()


def reference(directory, jar):
    # Prevent Spring from inheriting application-specific settings, external credentials or profiles.
    allowed = {"JAVA_HOME", "PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "HOME", "USERPROFILE", "LANG"}
    env = {k: v for k, v in os.environ.items() if k.upper() in allowed}
    subprocess.run(["java", "-jar", str(jar), "--spring.main.web-application-type=none",
                    "--lab.mode=local", "--spring.profiles.active=default"], env=env, cwd=directory,
                   check=True, timeout=90, stdout=subprocess.DEVNULL)
    contract = read(ROOT / "tests/scenarios/sensor-validation-v1.json")
    result = []
    source = directory / "readings.ndjson"
    with source.open("w", encoding="utf-8", newline="\n") as output:
        for run, size in RUNS.items():
            objects = directory / ".local" / "objects" / run
            raw = (objects / "raw.ndjson").read_text(encoding="utf-8").splitlines()
            outcomes = read(objects / "result.json")
            require(len(raw) == len(outcomes) == size, f"Wrong row count for {run}")
            if run == BASE:
                observed = [{k: row[k] for k in ("sequence", "status", "reason")} for row in outcomes]
                require(observed == contract["expectedOutcomes"], "Java differs from the baseline contract")
            for seq, (line, verified) in enumerate(zip(raw, outcomes), 1):
                row = json.loads(line)
                require(sorted(row) == sorted(INPUT_FIELDS), "Unexpected input field")
                require(verified["sequence"] == seq and all(row[k] == verified[k] for k in INPUT_FIELDS),
                        "Java output did not preserve its source row")
                values = [run, seq] + [row[k] for k in INPUT_FIELDS]
                print(json.dumps(dict(zip(COLUMNS, values))), file=output)
                result.append(values + [verified["status"], verified["reason"]])
    return source, result


def query_version(query, snapshot=None):
    clause = ""
    if snapshot is not None:
        require(snapshot.isdigit(), "Unexpected snapshot identifier")
        clause = " FOR VERSION AS OF " + snapshot
    rows = query("SELECT " + ",".join(COLUMNS) + " FROM lab.sensors.outcomes" + clause + " ORDER BY run_id, seq")
    return [[row[key] for key in COLUMNS] for row in rows]


def validate(jar):
    ensure_images()
    dependencies = list(jars())
    with tempfile.TemporaryDirectory(prefix="rebuild-query-") as tmp:
        directory = Path(tmp)
        source, expected = reference(directory, jar)
        baseline = [row for row in expected if row[0] == BASE]
        counts = dict(Counter(row[-2] for row in baseline))
        require(counts == {"SUCCESS": 7, "FAILED": 3, "DUPLICATE": 2}, "Incorrect baseline counts")
        with Lab(directory) as lab:
            writer, reader = lab.stores()
            spark = lab.spark(writer, dependencies, source)
            result = spark("build")
            require(result["rows"] == expected, "Spark SQL differs from Java")
            history = result["snapshots"]
            progress("Query the original 12 rows, pre-rewrite and current versions using Trino")
            query = lab.trino(reader)
            version = query("SELECT version() AS engine")[0]["engine"]
            require(query_version(query, history[1]) == baseline, "Trino baseline differs")
            require(query_version(query, history[-2]) == expected, "Trino pre-rewrite data differs")
            require(query_version(query) == expected, "Trino current data differs")
            maintenance = spark("expire")
            current = query('SELECT snapshot_id FROM lab.sensors."outcomes$snapshots"')
            require([str(row["snapshot_id"]) for row in current] == history[-1:], "Trino sees stale history")
            require(query_version(query) == expected, "Trino differs after expiration")
        progress("Verified all 1,024 rows and removed the isolated containers and network")
        return {
            "kind": "lakehouse", "schemaVersion": 1,
            "recordedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "jarSha256": digest(jar.read_bytes()), "sourceSha256": digest(source.read_bytes()),
            "outcomesSha256": digest(json.dumps(expected, separators=(",", ":")).encode()),
            "spark": result["version"], "trino": version, "runs": RUNS, "baseline": counts,
            "compaction": {"before": sorted(result["before"].values()), "after": sorted(result["after"].values())},
            "history": history, "expiration": maintenance,
            "rowsCompared": {"spark": len(result["rows"]), "trinoBaseline": len(baseline),
                             "trinoBefore": len(expected), "trinoAfter": len(expected),
                             "trinoAfterExpiration": len(expected)},
        }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--jar", type=Path, default=ROOT / "apps/api/target/lab.jar")
    args = parser.parse_args()
    print(json.dumps(validate(args.jar.resolve(strict=True)), indent=2))

"""Run inside the isolated Spark container. No application decisions are supplied."""
import json
import os
import sys
from pathlib import Path

from pyspark.sql import SparkSession

TABLE = "lab.sensors.outcomes"
BASE = "synthetic-v1-seed-42"
WAREHOUSE = "s3://lab-rebuild/warehouse"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def session():
    options = {
        "type": "jdbc",
        "uri": "jdbc:postgresql://postgres:5432/catalog",
        "jdbc.user": "lab",
        "jdbc.password": os.environ["CATALOG_PASSWORD"],
        "jdbc.schema-version": "V1",
        "cache-enabled": "false",
        "warehouse": WAREHOUSE,
        "io-impl": "org.apache.iceberg.aws.s3.S3FileIO",
        "client.region": "garage",
        "s3.endpoint": "http://storage:3900",
        "s3.access-key-id": os.environ["S3_ACCESS_KEY"],
        "s3.secret-access-key": os.environ["S3_SECRET_KEY"],
        "s3.path-style-access": "true",
        "s3.crt.enabled": "false",
        "s3.chunked-encoding-enabled": "false",
        "s3.multipart.num-threads": "1",
    }
    builder = (
        SparkSession.builder.appName("lab-sensors")
        .config("spark.ui.enabled", "false")
        .config("spark.sql.session.timeZone", "UTC")
        .config("spark.sql.shuffle.partitions", "2")
        .config("spark.sql.extensions", "org.apache.iceberg.spark.extensions.IcebergSparkSessionExtensions")
        .config("spark.sql.catalog.lab", "org.apache.iceberg.spark.SparkCatalog")
    )
    for key, value in options.items():
        builder = builder.config(f"spark.sql.catalog.lab.{key}", value)
    return builder.getOrCreate()


def snapshot_ids(spark):
    return [str(row.snapshot_id) for row in spark.sql(
        f"SELECT snapshot_id FROM {TABLE}.snapshots ORDER BY committed_at"
    ).collect()]


def data_files(spark):
    return {row.file_path: row.record_count for row in spark.sql(
        f"SELECT file_path, record_count FROM {TABLE}.files WHERE content = 0"
    ).collect()}


def rows(frame):
    return [list(r) for r in frame.orderBy("run_id", "seq").collect()]


def build(spark):
    spark.read.schema(
        "run_id STRING, seq INT, event_id STRING, sensor_id STRING, event_time STRING, reading DOUBLE"
    ).json("file:///tmp/readings.ndjson").createOrReplaceTempView("readings")
    classified = spark.sql(Path("/tmp/classify.sql").read_text()).cache()
    expected = rows(classified)
    require(len(expected) == 1024, "Wrong input size")
    spark.sql(f"CREATE NAMESPACE lab.sensors LOCATION '{WAREHOUSE}/sensors'")
    spark.sql(f"""
        CREATE TABLE {TABLE} (
          run_id STRING, seq INT, event_id STRING, sensor_id STRING,
          event_time STRING, reading DOUBLE, status STRING, reason STRING
        ) USING iceberg PARTITIONED BY (run_id)
        LOCATION '{WAREHOUSE}/sensors/outcomes'
        TBLPROPERTIES ('format-version'='2', 'write.distribution-mode'='none')
    """)
    # Split the baseline across two commits only after computing the windows over all input.
    for condition in (f"run_id = '{BASE}' AND seq <= 6", f"run_id = '{BASE}' AND seq > 6",
                      "run_id = 'synthetic-v1-seed-43'", "run_id = 'synthetic-v2-seed-42'"):
        classified.where(condition).coalesce(1).writeTo(TABLE).append()
    old = snapshot_ids(spark)
    before = data_files(spark)
    require(len(old) == 4 and sorted(before.values()) == [6, 6, 12, 1000], "Append layout changed")
    require(rows(spark.table(TABLE)) == expected, "Iceberg append changed data")
    change = spark.sql("""
      CALL lab.system.rewrite_data_files(
        table => 'sensors.outcomes',
        where => "run_id = 'synthetic-v1-seed-42'",
        options => map('min-input-files', '2')
      )
    """).first()
    after = data_files(spark)
    require((change.rewritten_data_files_count, change.added_data_files_count) == (2, 1),
            "Expected two small files to become one")
    require(sorted(after.values()) == [12, 12, 1000], "Wrong compacted layout")
    require(rows(spark.table(TABLE)) == expected, "Compaction changed data")
    snapshots = snapshot_ids(spark)
    require(len(snapshots) == 5 and snapshots[:-1] == old, "Expected one rewrite snapshot")
    shared = before.keys() & after.keys()
    require(len(shared) == 2, "Unexpected rewrite outside baseline")
    return {
        "version": spark.version, "rows": expected, "snapshots": snapshots,
        "before": before, "after": after,
    }


def expire(spark):
    previous = json.loads(Path("/tmp/build.json").read_text())
    before = set(previous["before"])
    after = set(previous["after"])
    require(snapshot_ids(spark) == previous["snapshots"], "Snapshot history changed")
    require(data_files(spark) == previous["after"], "Live files changed")
    table = spark._jvm.org.apache.iceberg.spark.Spark3Util.loadIcebergTable(spark._jsparkSession, TABLE)
    require(table.location() == WAREHOUSE + "/sensors/outcomes", "Unexpected warehouse")
    require(all(path.startswith(table.location() + "/data/") for path in before | after),
            "Unexpected data path")

    def exists(path):
        return table.io().newInputFile(path).exists()

    require(all(exists(path) for path in before | after), "An old file is already missing")
    # This catalog belongs exclusively to this temporary lab. Keep the current snapshot.
    result = spark.sql("""
      CALL lab.system.expire_snapshots(
        table => 'sensors.outcomes', older_than => current_timestamp(), retain_last => 1
      )
    """).first()
    require(result.deleted_data_files_count == 2, "Expected to remove only two obsolete files")
    require(all(not exists(path) for path in before - after), "Obsolete data files survived")
    require(all(exists(path) for path in after), "Loss of live or shared data")
    require(snapshot_ids(spark) == previous["snapshots"][-1:], "Expected only the live snapshot")
    require(rows(spark.table(TABLE)) == previous["rows"], "Expiration changed data")
    return {"removed": result.deleted_data_files_count, "shared": len(before & after),
            "live": len(after), "remaining": snapshot_ids(spark)}


if __name__ == "__main__":
    task = sys.argv[1]
    operation = {"build": build, "expire": expire}[task]
    spark = session()
    try:
        spark.sparkContext.setLogLevel("WARN")
        result = operation(spark)
        Path(f"/tmp/{task}.json").write_text(json.dumps(result))
    finally:
        spark.stop()

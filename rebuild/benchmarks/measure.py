"""Produce a public, path-free JMH report. Run after mvnw verify."""
import hashlib
import json
import math
import os
import platform
import statistics
import subprocess
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
JAR = ROOT / "target/intervals.jar"
PREFIX = "io.github.devdooly.bench.IntervalBenchmark."
SETTINGS = {
    "jmhVersion": "1.37", "mode": "avgt", "threads": 1, "forks": 3,
    "jvmArgs": ["-Xms256m", "-Xmx256m"],
    "warmupIterations": 4, "warmupTime": "1 s", "warmupBatchSize": 1,
    "measurementIterations": 5, "measurementTime": "1 s", "measurementBatchSize": 1,
}
CASES = {(algorithm, shape, size) for algorithm in ("scan", "sweep")
         for shape in ("spread", "stacked") for size in (64, 512, 4096)}


def require(value, message):
    if not value:
        raise ValueError(message)


def sources():
    fingerprint = hashlib.sha256()
    for file in [ROOT / "pom.xml", *sorted(ROOT.glob("src/**/*.java"))]:
        fingerprint.update(file.relative_to(ROOT).as_posix().encode() + b"\0")
        fingerprint.update(file.read_text(encoding="utf-8").encode() + b"\0")
    return fingerprint.hexdigest()


def cpu_model():
    if platform.system() == "Windows":
        import winreg
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as key:
            return winreg.QueryValueEx(key, "ProcessorNameString")[0].strip()
    if platform.system() == "Linux":
        for line in Path("/proc/cpuinfo").read_text().splitlines():
            if line.startswith("model name"):
                return line.split(":", 1)[1].strip()
    return platform.processor() or platform.machine()


def summarize(rows):
    pending = CASES.copy()
    results = []
    runtime = None
    for row in rows:
        require(all(row[key] == value for key, value in SETTINGS.items()), "Incorrect JMH settings")
        current = {key: row[key] for key in ("jdkVersion", "vmName", "vmVersion")}
        require(current["jdkVersion"].startswith("21.") and (runtime is None or current == runtime),
                "Run all cases on the same JDK 21")
        runtime = current
        require(row["benchmark"].startswith(PREFIX), "Unexpected benchmark")
        algorithm = row["benchmark"].removeprefix(PREFIX)
        shape, size = row["params"]["shape"], int(row["params"]["size"])
        case = algorithm, shape, size
        require(case in pending, "Unexpected or duplicate case")
        pending.remove(case)
        metric = row["primaryMetric"]
        raw = metric["rawData"]
        require(metric["scoreUnit"] == "us/op" and len(raw) == 3 and all(len(f) == 5 for f in raw),
                "Expected 15 measured iterations in microseconds per operation")
        samples = [x for fork in raw for x in fork]
        require(all(math.isfinite(x) and x > 0 for x in samples), "Invalid sample")
        require(math.isclose(statistics.fmean(samples), metric["score"], rel_tol=1e-9),
                "Mean differs from samples")
        require(math.isfinite(metric["scoreError"]) and metric["scoreError"] >= 0, "Invalid JMH error")
        results.append({"algorithm": algorithm, "shape": shape, "size": size, "mean": metric["score"],
                        "error": metric["scoreError"], "samples": raw})
    require(not pending, "Missing case")
    return {"kind": "interval-jmh", "schemaVersion": 1, "recordedAt": datetime.now(timezone.utc).isoformat(),
            "environment": {"os": platform.system(), "arch": platform.machine(), "cpu": cpu_model(),
                            "logicalCpus": os.cpu_count(), **runtime},
            "sourceSha256": sources(), "jarSha256": hashlib.sha256(JAR.read_bytes()).hexdigest(),
            "settings": SETTINGS, "unit": "us/op", "seed": 42, "results": results}


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="lab-jmh-") as directory:
        raw = Path(directory) / "result.json"
        print("JMH 1.37, 12 cases, 3 forks per case. Each fork runs 4+5 iterations.", file=sys.stderr)
        before = sources()
        subprocess.run(["java", "-jar", str(JAR), "-foe", "true", "-rf", "json", "-rff", str(raw),
                        "-v", "SILENT"], cwd=ROOT, timeout=1000, check=True, stdout=sys.stderr)
        require(before == sources(), "Sources changed during the run")
        print(json.dumps(summarize(json.loads(raw.read_text(encoding="utf-8"))), indent=2, allow_nan=False))

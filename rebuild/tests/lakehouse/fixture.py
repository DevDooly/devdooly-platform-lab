"""One ephemeral internal Docker network. Use no host ports, bind mounts or inherited credentials."""
import hashlib
import json
import os
import re
import secrets
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
VERSIONS = json.loads((HERE / "versions.json").read_text(encoding="utf-8"))


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def progress(message):
    print(message, file=sys.stderr, flush=True)


def jars():
    cache = ROOT / ".local" / "lakehouse"
    cache.mkdir(parents=True, exist_ok=True)
    for entry in VERSIONS["jars"]:
        path = entry["path"]
        algorithm = "sha512" if "sha512" in entry else "sha256"
        dest = cache / Path(path).name
        if not dest.exists():
            progress("Download " + dest.name)
            with urllib.request.urlopen("https://repo.maven.apache.org/maven2/" + path, timeout=100) as response:
                data = response.read(100_000_000)
            require(hashlib.new(algorithm, data).hexdigest() == entry[algorithm], "Unexpected Maven download")
            dest.write_bytes(data)
        require(hashlib.new(algorithm, dest.read_bytes()).hexdigest() == entry[algorithm],
                f"Wrong digest for {dest.name}")
        yield dest


def docker(*args, env=None, timeout=100, allow_failure=False):
    result = subprocess.run(["docker", *args], env={**os.environ, **(env or {})},
                            text=True, encoding="utf-8", errors="replace", capture_output=True, timeout=timeout)
    if result.returncode:
        if allow_failure:
            return None
        # Commands may contain generated credentials. Never log argv or raw environment.
        lines = [line for line in result.stderr.splitlines() if "password" not in line.lower()
                 and "secret" not in line.lower() and "access-key" not in line.lower()]
        errors = [s for s in lines if re.search(r"Error|Exception|Caused by|FAILED", s)]
        detail = "\n".join((errors[:5] or lines[-5:]))[-1700:]
        raise RuntimeError(f"Docker {args[0]} failed ({result.returncode}). {detail}")
    return result.stdout.strip()


def ensure_images():
    host = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
    require(not os.getenv("DOCKER_HOST") and host.startswith(("npipe://", "unix://")),
            "Select local Docker without a DOCKER_HOST override")
    for image in VERSIONS["images"].values():
        require(re.fullmatch(r"[a-z0-9./:_-]+@sha256:[0-9a-f]{64}", image), "Image digest required")
        if docker("image", "inspect", "--format", "{{.Id}}", image, allow_failure=True) is None:
            progress("Pull " + image.split("@")[0])
            docker("pull", "--quiet", image, timeout=400)


def identifier(value):
    require(re.fullmatch("[a-f0-9]{64}", value), "Expected a full Docker ID")
    return value


class Lab:
    def __init__(self, directory):
        self.directory = directory
        self.name = "rebuild-lake-" + secrets.token_hex(10)
        self.label = "devdooly.lakehouse=" + self.name
        self.containers = []

    def __enter__(self):
        self.network = identifier(docker("network", "create", "--internal", "--label", self.label, self.name))
        return self

    def __exit__(self, *exc):
        failed = []
        for container in reversed(self.containers):
            if docker("rm", "--force", "--volumes", container, allow_failure=True) is None:
                failed.append(container[:12])
        if docker("network", "rm", self.network, allow_failure=True) is None:
            failed.append(self.name)
        require(not failed, "Check cleanup of fixture " + ", ".join(failed))

    def create(self, component, alias, memory, env=None, command=()):
        options = ["--pull=never", "--network", self.network, "--network-alias", alias,
                   "--memory", memory, "--cpus", "2", "--label", self.label]
        for key in env or {}:
            options.extend(["--env", key])
        image = VERSIONS["images"][component]
        container = identifier(docker("create", *options, image, *command, env=env))
        self.containers.append(container)
        return container

    def wait(self, container, args, timeout=60):
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            output = docker("exec", container, *args, timeout=30, allow_failure=True)
            if output is not None:
                return output
            if docker("inspect", "--format", "{{.State.Running}}", container) != "true":
                break
            time.sleep(1)
        raise RuntimeError(f"Container {container[:12]} failed its readiness check")

    def stores(self):
        password = secrets.token_hex(24)
        postgres = self.create("postgres", "postgres", "512m",
                               {"POSTGRES_USER": "lab", "POSTGRES_DB": "catalog", "POSTGRES_PASSWORD": password})
        storage = self.create("garage", "storage", "512m")
        config = self.directory / "garage.toml"
        config.write_text(f"""metadata_dir="/meta"
data_dir="/data"
db_engine="sqlite"
replication_factor=1
rpc_secret="{secrets.token_hex(32)}"
rpc_bind_addr="127.0.0.1:3901"
rpc_public_addr="127.0.0.1:3901"
[s3_api]
s3_region="garage"
api_bind_addr="0.0.0.0:3900"
root_domain=".s3.invalid"
""", encoding="utf-8")
        docker("cp", str(config), storage + ":/etc/garage.toml")
        docker("start", storage, postgres)
        cli = ["/garage", "-c", "/etc/garage.toml"]
        node = self.wait(storage, [*cli, "node", "id", "--quiet"]).split("@")[0]
        require(re.fullmatch("[0-9a-f]{64}", node), "Expected one Garage node")
        docker("exec", storage, *cli, "layout", "assign", "-z", "local", "-c", "128M", node)
        docker("exec", storage, *cli, "layout", "apply", "--version", "1")

        def api(operation, payload):
            raw = docker("exec", storage, *cli, "json-api", operation, json.dumps(payload))
            return json.loads(raw)

        bucket = api("CreateBucket", {"globalAlias": "lab-rebuild"})

        def access(client, write):
            key = api("CreateKey", {"name": client})
            api("AllowBucketKey", {"bucketId": bucket["id"], "accessKeyId": key["accessKeyId"],
                                   "permissions": {"read": True, "write": write, "owner": False}})
            return {"S3_ACCESS_KEY": key["accessKeyId"], "S3_SECRET_KEY": key["secretAccessKey"],
                    "CATALOG_PASSWORD": password, "AWS_EC2_METADATA_DISABLED": "true"}

        self.wait(postgres, ["pg_isready", "-h", "127.0.0.1", "-U", "lab", "-d", "catalog"])
        return access("spark", True), access("trino", False)

    def spark(self, credentials, dependencies, source):
        container = self.create("spark", "spark", "3g", credentials, ["sleep", "infinity"])
        for file in [HERE / "spark_job.py", HERE / "classify.sql", source, *dependencies]:
            docker("cp", str(file), f"{container}:/tmp/{file.name}")
        docker("start", container)
        libraries = ",".join("/tmp/" + dep.name for dep in dependencies)

        def job(task):
            progress("Spark / Iceberg " + task)
            docker("exec", container, "/opt/spark/bin/spark-submit", "--master", "local[2]",
                   "--driver-memory", "1408m", "--jars", libraries, "/tmp/spark_job.py", task, timeout=240)
            return json.loads(docker("exec", container, "cat", "/tmp/" + task + ".json"))

        return job

    def trino(self, credentials):
        container = self.create("trino", "trino", "3g", credentials)
        docker("cp", str(HERE / "lab.properties"), container + ":/etc/trino/catalog/lab.properties")
        docker("start", container)
        cli = ["trino", "--output-format", "JSON", "--execute"]
        self.wait(container, [*cli, "SELECT 1"], timeout=115)

        def query(statement):
            raw = docker("exec", container, *cli, statement, timeout=100)
            return [json.loads(line) for line in raw.splitlines() if line]

        return query

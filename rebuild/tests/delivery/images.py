"""Build two traceable local images only after real Jenkins jobs accept their JARs."""

import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import time
from urllib.request import Request, urlopen

HERE = Path(__file__).resolve().parent
JENKINS = "jenkins/jenkins:lts-jdk21@sha256:161ec15b027ea80911256552191034bf2aaede1aa39dd06ca1fef60d9b585be5"
REGISTRY = "registry:3@sha256:b16f50434f3fc0f545c4b340b166b0d80f229c027859729bff1407396d006586"
ENDPOINT = "127.0.0.1:5001"
REPO = "lab/api"


def run(*args, timeout=240):
    return subprocess.check_output(args, text=True, timeout=timeout).strip()


def require(value, message):
    if not value:
        raise RuntimeError(message)


def runner():
    require(os.environ.get("GITHUB_ACTIONS") == "true" and
            os.environ.get("RUNNER_ENVIRONMENT") == "github-hosted" and
            os.environ.get("RUNNER_OS") == "Linux" and os.uname().machine == "x86_64",
            "Use the disposable GitHub-hosted Linux x64 workflow")
    require(not os.environ.get("DOCKER_HOST") and
            run("docker", "context", "inspect", "--format", "{{.Endpoints.docker.Host}}")
            == "unix:///var/run/docker.sock", "Expected the runner's own Docker daemon")
    return Path(os.environ["RUNNER_TEMP"])


def prepare(inputs):
    inputs.mkdir(mode=0o755)
    shutil.copyfile(HERE / "preflight.sh", inputs / "preflight.sh")
    reports = {}
    for label, root, var in (("A", Path("previous"), "BASE_REVISION"),
                             ("B", Path("."), "CANDIDATE_REVISION")):
        revision = os.environ[var]
        require(re.fullmatch("[a-f0-9]{40}", revision) and
                run("git", "-C", root, "rev-parse", "HEAD") == revision, "Wrong source checkout")
        jar = inputs / f"{label}.jar"
        shutil.copyfile(root / "rebuild/apps/api/target/lab.jar", jar)
        digest = hashlib.sha256(jar.read_bytes()).hexdigest()
        (inputs / f"{label}.sha256").write_text(digest)
        (inputs / f"{label}.commit").write_text(revision)
        reports[label] = {"source": revision, "jarSha256": digest}
    for item in inputs.iterdir():
        item.chmod(0o444)
    require(reports["A"]["jarSha256"] != reports["B"]["jarSha256"], "Expected different releases")
    return reports


def check_jenkins(inputs):
    # No host credentials, Docker socket, host network, browser or cluster credentials.
    ident = run("docker", "run", "--detach", "--network=none", "--memory=2304m",
                "--mount", f"type=bind,source={inputs},target=/inputs,readonly",
                "--mount", f"type=bind,source={HERE}/jenkins.groovy,target=/usr/share/jenkins/ref/init.groovy.d/check.groovy,readonly",
                "--env", "JAVA_OPTS=-Xmx768m -Djenkins.install.runSetupWizard=false",
                "--env", "JENKINS_OPTS=--httpListenAddress=127.0.0.1", JENKINS)
    require(re.fullmatch("[a-f0-9]{64}", ident), "Unexpected controller ID")
    try:
        limit = time.monotonic() + 370
        while time.monotonic() < limit:
            text = subprocess.check_output(["docker", "logs", ident], stderr=subprocess.STDOUT,
                                           text=True, timeout=10)
            if "LAB_CI_VERIFIED" in text or "LAB_CI_REJECTED" in text:
                break
            if run("docker", "inspect", "-f", "{{.State.Running}}", ident) != "true":
                break
            time.sleep(2)
        markers = re.findall(r"LAB_BUILD (A|wrong-digest|B) (\d+) (SUCCESS|FAILURE)", text)
        version = re.search(r"LAB_JENKINS_VERSION ([0-9.]+)", text)
        print("Jenkins", markers, flush=True)
        if not version or "LAB_CI_VERIFIED" not in text or markers != [
            ("A", "1", "SUCCESS"), ("wrong-digest", "1", "FAILURE"), ("B", "1", "SUCCESS")
        ]:
            errors = re.findall(r"(?:LAB_CI_REJECTED |Caused by: )([\w.$]+)", text)
            raise RuntimeError(f"Jenkins verification failed: {errors[-4:]}")
        return {"version": version[1], "jobs": [
            {"candidate": label, "number": int(number), "result": state}
            for label, number, state in markers]}
    finally:
        run("docker", "rm", "--force", "--volumes", ident)


def verified_manifest(tag, release):
    url = f"http://{ENDPOINT}/v2/{REPO}"
    accept = "application/vnd.oci.image.manifest.v1+json,application/vnd.docker.distribution.manifest.v2+json"
    with urlopen(Request(f"{url}/manifests/{tag}", headers={"Accept": accept}), timeout=10) as response:
        raw = response.read()
        digest = response.headers["Docker-Content-Digest"]
    require(digest == "sha256:" + hashlib.sha256(raw).hexdigest(), "Manifest digest mismatch")
    config = json.loads(raw)["config"]["digest"]
    require(re.fullmatch("sha256:[0-9a-f]{64}", config), "Bad config digest")
    with urlopen(f"{url}/blobs/{config}", timeout=10) as response:
        data = response.read()
    require(config == "sha256:" + hashlib.sha256(data).hexdigest(), "Image config mismatch")
    labels = json.loads(data)["config"]["Labels"]
    require(labels["org.opencontainers.image.revision"] == release["source"] and
            labels["io.github.devdooly.jar-sha256"] == release["jarSha256"], "Image labels differ")
    return {"imageDigest": digest, "configDigest": config}


def build():
    tmp = runner()
    inputs = tmp / "lab-inputs"
    reports = prepare(inputs)
    checks = check_jenkins(inputs)
    run("docker", "run", "--detach", "--publish", ENDPOINT + ":5000", REGISTRY)
    for label, release in reports.items():
        context = tmp / f"image-{label}"
        context.mkdir()
        shutil.copyfile(inputs / f"{label}.jar", context / "lab.jar")
        image = f"{ENDPOINT}/{REPO}:" + release["source"]
        run("docker", "buildx", "build", "--load", "--provenance=false", "--sbom=false",
            "--network=none", "--build-arg", "REVISION=" + release["source"],
            "--build-arg", "JAR_SHA=" + release["jarSha256"], "-t", image,
            "-f", HERE / "Dockerfile", context)
        run("docker", "push", image)
        release.update(verified_manifest(release["source"], release))
        print(label, release["imageDigest"], flush=True)
    require(reports["A"]["imageDigest"] != reports["B"]["imageDigest"], "Identical image manifests")
    (tmp / "images.json").write_text(json.dumps({"jenkins": checks, "releases": reports}))


if __name__ == "__main__":
    build()

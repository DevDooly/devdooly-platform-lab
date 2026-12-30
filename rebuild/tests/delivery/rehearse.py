"""Observe real Argo CD reconciliation. Only Git changes the deployed workload."""

from datetime import datetime, timezone
import hashlib
import json
import os
import subprocess
import time
from threading import Event, Thread

from desired import DesiredState
from images import ENDPOINT, REPO, require, run, runner

K = ["sudo", "/usr/local/bin/k3s", "kubectl", "--kubeconfig", "/etc/rancher/k3s/k3s.yaml",
     "--request-timeout=20s"]
NS = "recovery-lab"
ARGO = "argocd"
SERVER = "https://kubernetes.default.svc"
APP = "lab-api"
COUNT = {"synthetic-v1-seed-42": (12, 7, 3, 2), "synthetic-v1-seed-43": (12, 12, 0, 0),
         "synthetic-v2-seed-42": (1000, 500, 300, 200)}


def k(*args):
    return run(*K, *args, timeout=35)


def get(kind, *args, ns=NS):
    return json.loads(k("-n", ns, "get", kind, *args, "-o", "json"))


def register(url):
    destination = {"server": SERVER, "namespace": NS}
    project = {"apiVersion": "argoproj.io/v1alpha1", "kind": "AppProject",
               "metadata": {"name": "lab", "namespace": ARGO},
               "spec": {"sourceRepos": [url], "destinations": [destination],
                        "namespaceResourceWhitelist": [
                            {"group": "", "kind": "PersistentVolumeClaim"},
                            {"group": "", "kind": "Service"},
                            {"group": "apps", "kind": "Deployment"}]}}
    app = {"apiVersion": "argoproj.io/v1alpha1", "kind": "Application",
           "metadata": {"name": APP, "namespace": ARGO},
           "spec": {"project": "lab", "destination": destination,
                    "source": {"repoURL": url, "targetRevision": "main", "path": "manifests"},
                    "syncPolicy": {"automated": {"prune": False, "selfHeal": True}}}}
    for body in (project, app):
        subprocess.run([*K, "create", "-f", "-"], input=json.dumps(body), text=True,
                       check=True, timeout=35)


def revision_status(revision, health):
    status = get("application", APP, ns=ARGO).get("status", {})
    sync = status.get("sync", {})
    op = status.get("operationState", {})
    current = status.get("health", {}).get("status")
    matched = (sync.get("revision") == revision and sync.get("status") == "Synced"
               and op.get("syncResult", {}).get("revision") == revision and current == health
               and (health == "Degraded" or op.get("phase") == "Succeeded"))
    conditions = [c["type"] for c in status.get("conditions", [])]
    return matched, (sync.get("status"), current, op.get("phase"), conditions)


def inspect_pod(expected, broken):
    deployment = get("deployment", APP)
    spec, status = deployment["spec"], deployment.get("status", {})
    managed = deployment["metadata"].get("annotations", {}).get("argocd.argoproj.io/tracking-id", "")
    managed_label = deployment["metadata"].get("labels", {}).get("app.kubernetes.io/instance")
    require(managed.startswith(APP + ":") or managed_label == APP, "Missing Argo CD tracking")
    require(status["observedGeneration"] == deployment["metadata"]["generation"], "Unobserved template")
    require(spec["template"]["spec"]["containers"][0]["image"] == expected, "Unexpected desired image")
    pods = [p for p in get("pods", "-l", "app=" + APP)["items"] if not p["metadata"].get("deletionTimestamp")]
    require(len(pods) == 1, "Expected one writer")
    pod = pods[0]
    container = pod["status"]["containerStatuses"][0]
    require(pod["spec"]["containers"][0]["image"] == expected and "running" in container["state"],
            "Pod not running the declared image")
    require(container["ready"] == (not broken) and status.get("availableReplicas", 0) == int(not broken),
            "Deployment readiness mismatch")
    targets = [e for s in get("endpointslices", "-l", "kubernetes.io/service-name=" + APP)["items"]
               for e in s.get("endpoints", []) if e.get("conditions", {}).get("ready")]
    require(len(targets) == int(not broken), "Unexpected number of serving endpoints")
    if broken:
        require(any(c.get("reason") == "ProgressDeadlineExceeded" for c in status["conditions"]),
                "Failure must be a real readiness deadline")
    else:
        require(targets[0]["targetRef"]["uid"] == pod["metadata"]["uid"], "Endpoint points to wrong Pod")
    return pod["metadata"]["name"], pod["metadata"]["uid"], container["imageID"]


def reconcile(revision, release, broken=False):
    # Refresh only. The controller's automated policy must perform the sync.
    k("-n", ARGO, "annotate", "application", APP, "argocd.argoproj.io/refresh=hard", "--overwrite")
    health = "Degraded" if broken else "Healthy"
    expected = f"{ENDPOINT}/{REPO}@" + release["imageDigest"]
    start = time.monotonic()
    last = None
    while time.monotonic() - start < 255:
        matched, stage = revision_status(revision, health)
        if stage != last:
            print("Git", revision[:10], *stage, flush=True)
            last = stage
        if matched:
            try:
                name, uid, image_id = inspect_pod(expected, broken)
                break
            except (RuntimeError, KeyError, IndexError, subprocess.CalledProcessError):
                # Deployment, Endpoints and Pod are observed independently.
                pass
        time.sleep(3)
    else:
        status = get("application", APP, ns=ARGO).get("status", {})
        # Keep credentials and raw controller responses out of the report.
        for condition in status.get("conditions", []):
            print("Argo condition", condition["type"], flush=True)
        kstatus = get("pods")["items"]
        print("Pods", [(p["status"]["phase"], [c.get("state", {}).get("waiting", {}).get("reason")
                          for c in p["status"].get("containerStatuses", [])]) for p in kstatus])
        if kstatus:
            inspect_pod(expected, broken)
        raise TimeoutError("Argo or Pod did not converge")
    runtime_digest = image_id.split("@")[-1].split("://")[-1]
    require(runtime_digest in (release["imageDigest"], release["configDigest"]), "Unrelated runtime image")
    jar = hashes(name, ["/app/lab.jar"])
    require(jar == [release["jarSha256"]], "Runtime JAR differs from the Jenkins input")
    record = {"gitRevision": revision, "sync": stage[0], "health": stage[1],
              "elapsedMs": round(1000 * (time.monotonic() - start)),
              "runtimeDigest": runtime_digest, "jarSha256": jar[0], "readyEndpoints": int(not broken)}
    if broken:
        record["failure"] = "ProgressDeadlineExceeded"
    return name, uid, record


def hashes(name, files):
    output = k("-n", NS, "exec", name, "-c", "api", "--", "sha256sum", *files)
    return [line.split()[0] for line in output.splitlines()]


SERVICE = f"/api/v1/namespaces/{NS}/services/http:{APP}:http/proxy/api/"


def api(path):
    return json.loads(k("get", "--raw", SERVICE + path))


class Availability:
    """Sample the service, not the Pod, from the last healthy B to the first healthy A."""

    def __init__(self, releases):
        self.source = {release["source"]: label for label, release in releases.items()}
        self.rows = []
        self.stop = Event()
        self.thread = Thread(target=self.collect, daemon=True)

    def sample(self):
        try:
            result = subprocess.run([*K, "get", "--raw", SERVICE + "platform/releases"],
                                    capture_output=True, timeout=3, text=True)
            if result.returncode:
                # Do not interpret an admin permission or client error as application downtime.
                if any(error in result.stderr for error in
                       ("ServiceUnavailable", "no endpoints available", "connection refused", "BadGateway")):
                    return "unavailable"
                return "unknown"
            return self.source[json.loads(result.stdout)["items"][0]["sourceCommit"]]
        except (subprocess.TimeoutExpired, IndexError, KeyError, ValueError):
            return "unknown"

    def collect(self):
        while not self.stop.is_set():
            outcome = self.sample()
            self.rows.append((time.monotonic(), outcome))
            if outcome == "A":
                return
            self.stop.wait(1)

    def start(self):
        require(self.sample() == "B", "Expected B before failure")
        self.rows.append((time.monotonic(), "B"))
        self.thread.start()

    def finish(self):
        self.thread.join(timeout=8)
        self.stop.set()
        down = [ts for ts, state in self.rows if state == "unavailable"]
        require(down and self.rows[-1][1] == "A", "Service outage or recovery not observed")
        return {"failedSamples": len(down),
                "unknownSamples": sum(state == "unknown" for _, state in self.rows),
                "firstFailureToRestoredResponseMs": round((self.rows[-1][0] - down[0]) * 1000),
                "largestSampleGapMs": round(1000 * max(b[0] - a[0] for a, b in zip(self.rows, self.rows[1:])))}


def verify_data(name, release, candidate):
    version = api("platform/releases")["items"][0]
    require(version["sourceCommit"] == release["source"], "Wrong source revision")
    if candidate:
        require(version["imageDigest"] == release["imageDigest"] and
                version["deploymentStatus"] == "DIGEST_DECLARED", "Wrong declared image")
    jobs = sorted(api("jobs/observation")["items"], key=lambda item: item["id"])
    runs = sorted(api("demo/runs")["items"], key=lambda item: item["id"])
    require([job["id"] for job in jobs] == [row["id"] for row in runs] == sorted(COUNT), "Wrong jobs")
    paths, expected, outcomes = [], [], []
    for job, row in zip(jobs, runs):
        key = job["id"]
        require(tuple(row[k] for k in ("inputCount", "successCount", "failureCount", "duplicateCount"))
                == COUNT[key], "Bad sensor counts")
        require(job["completedAt"] and job["exportedAt"], "Missing completion timestamps")
        detail = api("demo/runs/" + key)["outcomes"]
        require(len(detail) == COUNT[key][0], "Incomplete outcomes")
        outcomes.extend(detail)
        for file, field in (("raw.ndjson", "sourceHash"), ("result.json", "resultHash"),
                            ("failures.json", "failuresHash")):
            paths.append("/app/.local/objects/" + key + "/" + file)
            expected.append(job[field])
    require(hashes(name, paths) == expected, "Files do not match the database")
    pvc = get("pvc", "lab-state")
    require(pvc["status"]["phase"] == "Bound", "Storage not bound")
    digest = hashlib.sha256(json.dumps([jobs, runs, outcomes], sort_keys=True).encode()).hexdigest()
    return pvc["metadata"]["uid"], digest


def rehearse():
    tmp = runner()
    evidence = json.loads((tmp / "images.json").read_text())
    releases = evidence["releases"]
    node = json.loads(k("get", "nodes", "-o", "json"))["items"]
    require(len(node) == 1, "Use a fresh single-node cluster")
    address = json.loads(run("ip", "-j", "-4", "addr", "show", "dev", "cni0"))[0]["addr_info"][0]["local"]
    version = node[0]["status"]["nodeInfo"]["kubeletVersion"]
    require(version == "v1.37.4+k3s1", "Unexpected K3s")
    controller = get("statefulset", "argocd-application-controller", ns=ARGO)
    image = controller["spec"]["template"]["spec"]["containers"][0]["image"]
    require(image.startswith("quay.io/argoproj/argocd:v3.6.7@sha256:"), "Unexpected Argo controller")
    probe = Availability(releases)
    state = DesiredState(tmp)
    seen = set()
    stages = []
    snapshot = None
    with state.serve(address, node[0]["spec"]["podCIDR"]) as url:
        for step, label in (("deploy", "A"), ("upgrade", "B"), ("bad-readiness", "B"), ("rollback", "A")):
            broken = step == "bad-readiness"
            if broken:
                probe.start()
            if step == "rollback":
                revision = state.rollback(*(s["gitRevision"] for s in stages))
            else:
                revision = state.publish(releases[label]["imageDigest"], broken)
            if step == "deploy":
                require(run("git", "ls-remote", url, "HEAD").split()[0] == revision, "Git probe failed")
                register(url)
            name, uid, report = reconcile(revision, releases[label], broken)
            require(uid not in seen, "Expected a replacement Pod")
            seen.add(uid)
            if not broken:
                observed = verify_data(name, releases[label], label == "B")
                if snapshot is None:
                    snapshot = observed
                require(snapshot == observed, "Changed PVC, run times, verdicts or file digests")
                report["dataSha256"] = observed[1]
            stages.append({"step": step, "release": label, **report})
            print("Verified", step, report["health"], flush=True)
    evidence["serviceProbe"] = probe.finish()
    evidence.update({"kind": "isolated-k3s-rollout", "schemaVersion": 1, "k3s": version,
                     "argoController": image.split(":v")[-1], "stages": stages,
                     "sameClaim": True, "distinctPods": len(seen), "sameGitTreeAfterRevert": True,
                     "runs": 3, "events": 1024, "files": 9, "workflowRun": int(os.environ["GITHUB_RUN_ID"]),
                     "recordedAt": datetime.now(timezone.utc).isoformat()})
    (tmp / "verified-delivery.json").write_text(json.dumps(evidence, indent=2) + "\n")


if __name__ == "__main__":
    rehearse()

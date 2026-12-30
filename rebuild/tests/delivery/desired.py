"""A disposable Git remote, accessible to Argo only through the runner's pod network."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import ipaddress
import os
from pathlib import Path
import re
import subprocess
from threading import Thread
from urllib.parse import urlsplit

from images import require, run

TEMPLATE = Path(__file__).resolve().parents[2] / "gitops/lab.yaml.in"


def render(digest, broken=False):
    require(re.fullmatch("sha256:[a-f0-9]{64}", digest), "Unpinned image")
    return (TEMPLATE.read_text().replace("__DIGEST__", digest)
            .replace("__READINESS_PORT__", "18081" if broken else "8080"))


class ReadOnlyGit(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.serve()

    def do_POST(self):
        self.serve()

    def serve(self):
        url = urlsplit(self.path)
        allowed = (self.command, url.path, url.query) in {
            ("GET", "/desired.git/info/refs", "service=git-upload-pack"),
            ("POST", "/desired.git/git-upload-pack", ""),
        }
        if not allowed or ipaddress.ip_address(self.client_address[0]) not in self.server.network:
            return self.send_error(403)
        length = int(self.headers.get("Content-Length", "0"))
        if not 0 <= length <= 1024 * 1024 or "Transfer-Encoding" in self.headers:
            return self.send_error(413)
        # Do not forward runner credentials or arbitrary request headers to Git.
        env = {"PATH": os.environ["PATH"], "GIT_HTTP_EXPORT_ALL": "1",
               "GIT_PROJECT_ROOT": str(self.server.project_root), "PATH_INFO": url.path,
               "QUERY_STRING": url.query, "REQUEST_METHOD": self.command,
               "CONTENT_TYPE": self.headers.get("Content-Type", ""), "CONTENT_LENGTH": str(length),
               "REMOTE_ADDR": self.client_address[0]}
        if self.headers.get("Git-Protocol") == "version=2":
            env["HTTP_GIT_PROTOCOL"] = "version=2"
        response = subprocess.run(["git", "http-backend"], input=self.rfile.read(length), env=env,
                                  stdout=subprocess.PIPE, timeout=25, check=True)
        headers, sep, body = response.stdout.partition(b"\r\n\r\n")
        if not sep:
            return self.send_error(502)
        values = dict(line.split(": ", 1) for line in headers.decode().splitlines())
        self.send_response(int(values.get("Status", "200").split()[0]))
        self.send_header("Content-Type", values["Content-Type"])
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)


class DesiredState:
    def __init__(self, tmp):
        self.root = tmp / "git-root"
        self.root.mkdir()
        remote = self.root / "desired.git"
        run("git", "init", "--bare", "--initial-branch=main", remote)
        self.work = tmp / "desired"
        run("git", "init", "--initial-branch=main", self.work)
        self.git("config", "user.name", "Lab delivery test")
        self.git("config", "user.email", "lab@example.invalid")
        self.git("remote", "add", "origin", remote)
        (self.work / "manifests").mkdir()

    def git(self, *args):
        return run("git", "-C", self.work, *args)

    def commit(self, message):
        self.git("commit", "-m", message)
        self.git("push", "-q", "origin", "main")
        return self.git("rev-parse", "HEAD")

    def publish(self, digest, broken=False):
        (self.work / "manifests/lab.yaml").write_text(render(digest, broken))
        self.git("add", "manifests/lab.yaml")
        return self.commit("Break readiness" if broken else "Deploy " + digest)

    def rollback(self, first, second, failure):
        self.git("revert", "--no-commit", failure, second)
        require(self.git("write-tree") == self.git("rev-parse", first + "^{tree}"),
                "Rollback must restore exactly the original Git tree")
        return self.commit("Restore A by reverting the last two desired states")

    @contextmanager
    def serve(self, address, cidr):
        network = ipaddress.ip_network(cidr)
        require(ipaddress.ip_address(address) in network and network.is_private,
                "Git is restricted to the disposable pod network")
        with ThreadingHTTPServer((address, 0), ReadOnlyGit) as server:
            server.network = network
            server.project_root = self.root
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                yield f"http://{address}:{server.server_port}/desired.git"
            finally:
                server.shutdown()
                thread.join()

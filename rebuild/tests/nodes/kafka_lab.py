"""Install the six Kafka roles, verify real placements and expose guest-local tunnels only."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import select
import socket
import subprocess as sp
import tarfile

from machine import NODES, VERSION, check, name, run, wait_for
from manifests import IMAGE, NS, PORTS, ROLES, disk, key, obj, objects, service, uid


def make_id():
    return secrets.token_urlsafe(16)


def stage_image(lab):
    # Import the exact config pulled by digest into all three otherwise offline guests.
    src = json.loads(run('node', '--input-type=module', '-e',
                        "import {images} from './tests/integration/fixture.mjs'; console.log(JSON.stringify(images))"))
    for image in src.values():
        check(re.fullmatch(r'[a-z0-9./:-]+@sha256:[0-9a-f]{64}', image), 'Expected pinned image')
        run('docker', 'pull', image, timeout=240)
    run('docker', 'tag', src['kafka'], IMAGE)
    archive = lab.images / 'kafka.tar'
    run('docker', 'save', '-o', archive, IMAGE, timeout=120)
    with tarfile.open(archive) as tar:
        meta = json.load(tar.extractfile('manifest.json'))
        check(len(meta) == 1, 'Expected one Kafka image')
        digest = 'sha256:' + hashlib.sha256(tar.extractfile(meta[0]['Config']).read()).hexdigest()

    def load(i):
        with archive.open('rb') as stream:
            sp.run([*lab.ssh_args(i), 'sudo -n /usr/local/bin/k3s ctr -n k8s.io images import -'],
                   stdin=stream, stdout=sp.DEVNULL, check=True, timeout=240)
        info = lab.ssh(i, 'sudo', '-n', '/usr/local/bin/k3s', 'crictl', 'inspecti', IMAGE)
        check(json.loads(info)['status']['id'] == digest, 'Image config changed on import')
        for role in ROLES:
            lab.ssh(i, 'sudo', 'install', '-d', '-o', '1000', '-g', '1000', '-m', '750', disk(role, i))

    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(load, NODES))
    print('All three guest runtimes verified the same pinned Kafka image')
    return digest


def create(lab, items):
    data = {'apiVersion': 'v1', 'kind': 'List', 'items': items}
    lab.k(1, 'create', '-f', '-', data=json.dumps(data).encode(), timeout=60)


def resources(lab, via, resource):
    return {r['metadata']['name']: r for r in
            json.loads(lab.k(via, '-n', NS, 'get', resource, '-o', 'json'))['items']}


def placements(lab, via, active=NODES):
    pods = resources(lab, via, 'pods')
    claims = resources(lab, via, 'pvc')
    check(len(pods) == len(claims) == 6, 'Unexpected number of Kafka processes or claims')
    ids = {}
    for i in NODES:
        for role in ROLES:
            title = key(role, i)
            pod = pods[title + '-0']
            claim = claims[title]
            check(claim['status']['phase'] == 'Bound' and claim['spec']['volumeName'] == title, 'Wrong PV')
            spec = pod['spec']
            check(spec['nodeName'] == name(i) and not spec.get('hostNetwork'), 'Placement mismatch')
            check(any(v.get('persistentVolumeClaim', {}).get('claimName') == title
                      for v in spec['volumes']), 'Missing mount')
            check(pod['metadata']['ownerReferences'][0]['kind'] == 'StatefulSet', 'Missing controller')
            check(pod['metadata']['labels']['lab-id'] == str(uid(role, i)), 'Wrong role ID')
            if i in active:
                check(pod['status']['phase'] == 'Running' and any(
                    c['type'] == 'Ready' and c['status'] == 'True' for c in pod['status'].get('conditions', [])),
                    'Waiting for ' + title)
            ids[title] = (claim['metadata']['uid'], pod['metadata']['uid'])
    return ids


def directories(lab, cluster, active=NODES):
    result = {}
    for i in active:
        for role in ROLES:
            lines = lab.ssh(i, 'sudo', 'cat', disk(role, i) + '/meta.properties')
            data = dict(line.split('=', 1) for line in lines.splitlines() if '=' in line and not line.startswith('#'))
            check(data['cluster.id'] == cluster and data['node.id'] == str(uid(role, i)), 'Wrong Kafka identity')
            check(re.fullmatch(r'[a-zA-Z0-9_-]{22}', data['directory.id']), 'Missing directory ID')
            result[key(role, i)] = data['directory.id']
    check(len(set(result.values())) == len(active) * 2, 'Storage directory reused')
    return result


class Kafka:
    def __init__(self, lab):
        self.lab = lab
        self.cluster = make_id()
        self.tunnels = {}
        self.addresses = {}
        self.owners = {}
        self.volumes = {}

    def deploy(self):
        lab = self.lab
        image = stage_image(lab)
        lab.k(1, 'create', 'namespace', NS)
        peers = obj('Service', 'kafka-peers', {
            'clusterIP': 'None', 'publishNotReadyAddresses': True,
            'selector': {'app.kubernetes.io/name': 'kafka'},
            'ports': [{'port': 9092, 'name': 'internal'}]})
        create(lab, [peers] + [service(r, i) for r in ROLES for i in NODES])
        services = resources(lab, 1, 'services')
        self.addresses = {key(r, i): services[key(r, i)]['spec']['clusterIP'] for r in ROLES for i in NODES}
        voters = {i: make_id() for i in NODES}
        workloads = [objects(r, i, self.addresses, self.cluster, voters) for r in ROLES for i in NODES]
        create(lab, [resource for group in workloads for resource in group])
        self.owners = wait_for('six ready Kafka pods with bound volumes', lambda: placements(lab, 1), 240)
        self.volumes = directories(lab, self.cluster)
        for i in NODES:
            check(self.volumes[key('controller', i)] == voters[i], 'Unexpected KRaft voter directory')
            self.connect(i)
        print('Verified six StatefulSets and distinct log directories, one pair per VM')
        return {'nodes': [{'node': i, 'broker': i, 'controller': i + 100} for i in NODES],
                'boundVolumes': len(self.owners), 'directories': len(self.volumes),
                'imageConfig': image, 'podNetwork': True}

    def connect(self, i):
        check(i not in self.tunnels, 'Tunnel already running')
        port = PORTS[i-1]
        address = self.addresses[key('broker', i)]
        argv = self.lab.ssh_args(i)
        with socket.socket() as sock:
            check(sock.connect_ex(('127.0.0.1', port)) != 0, 'Loopback port occupied')
        proc = sp.Popen([*argv[:-1], '-NT', '-o', 'ExitOnForwardFailure=yes', '-L',
                         f'127.0.0.1:{port}:{address}:19092', argv[-1]], stdin=sp.DEVNULL, stdout=sp.DEVNULL)
        self.tunnels[i] = proc

        def listening():
            with socket.socket() as sock:
                sock.settimeout(1)
                return proc.poll() is None and sock.connect_ex(('127.0.0.1', port)) == 0
        wait_for('loopback tunnel', listening, 20, 0.5)

    def disconnect(self, i):
        proc = self.tunnels.pop(i)
        if proc.poll() is None:
            proc.terminate()
            proc.wait(timeout=10)

    def verify(self, active=NODES):
        check(placements(self.lab, active[0], active) == self.owners, 'Changed workload identity')
        expected = {key(r, i): self.volumes[key(r, i)] for i in active for r in ROLES}
        check(directories(self.lab, self.cluster, active) == expected, 'Changed Kafka log')
        return True

    def work(self, incident, known):
        env = {**os.environ, 'LAB_NODE_CLUSTER': self.cluster}
        with sp.Popen(['node', 'tests/nodes/work.mjs'], env=env, stdin=sp.PIPE, stdout=sp.PIPE) as proc:
            try:
                channel = Channel(proc)
                channel.expect('baseline', [0])
                self.verify()
                channel.reply('baseline', 0)
                remaining = set(NODES)
                while remaining:
                    target = channel.expect('prepare', remaining)
                    incident(self.lab, self, channel, target, known)
                    remaining.remove(target)
                data = channel.receive()
                check(set(data) == {'baseline', 'outage'}, 'Missing workload result')
                check(proc.wait(timeout=30) == 0 and not proc.stdout.read(), 'Unexpected application exit')
                self.verify()
                return data
            finally:
                # EOF lets the isolated fixture stop its own JVMs and containers on errors.
                proc.stdin.close()
                try:
                    proc.wait(timeout=60)
                except sp.TimeoutExpired:
                    proc.kill()

    def close(self):
        for i in list(self.tunnels):
            self.disconnect(i)


class Channel:
    """Lockstep requests only. The child cannot send machine names, PIDs or commands."""
    def __init__(self, proc):
        self.proc = proc

    def receive(self):
        pipe = self.proc.stdout
        check(select.select([pipe], [], [], 360)[0], 'Timed out waiting for workload')
        line = pipe.readline(200_000)
        check(line.endswith(b'\n'), 'Missing or oversized workload message')
        return json.loads(line)

    def expect(self, operation, allowed):
        message = self.receive()
        target = message['target']
        check(message == {'op': operation, 'target': target} and type(target) is int
              and target in allowed, 'Unexpected step or target')
        return target

    def reply(self, operation, target, data=None):
        message = {'op': operation, 'target': target, 'data': data}
        self.proc.stdin.write(json.dumps(message).encode() + b'\n')
        self.proc.stdin.flush()


def node_test(lab, incident, known):
    workload = Kafka(lab)
    try:
        layout = workload.deploy()
        result = workload.work(incident, known)
        jar = hashlib.sha256(Path('apps/api/target/lab.jar').read_bytes()).hexdigest()
        check(all(part['jarSha256'] == jar for part in result.values()), 'Unexpected application JAR')
        expected = json.loads(Path('docs/evidence/kafka-ha-baseline.json').read_text())
        for field in ['events', 'records', 'verifiedObjects', 'logSha256']:
            check(result['baseline'][field] == expected[field], 'Result changed: ' + field)
        return {
            'placement': {'kind': 'k3s-kafka-placement', 'schemaVersion': 1,
                          'layout': layout, **result['baseline']},
            'outage': {'kind': 'k3s-kafka-node-loss', 'schemaVersion': 1,
                       'k3s': VERSION, **result['outage']}
        }
    finally:
        workload.close()

"""Storage probes talk to real SQL sockets and signed S3 origins on the test LAN."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import re
import secrets
import subprocess as sp
import tarfile

from machine import NODES, check, ip, name, run, wait_for
from storage_spec import DB, STORE, NS, IMAGES, config, directory, objects, resource


def fanout(action, nodes=NODES):
    with ThreadPoolExecutor(max_workers=3) as pool:
        return dict(zip(nodes, pool.map(action, nodes)))


def install_image(lab, tag, origin=None):
    if origin:
        check(re.fullmatch(r'[a-z0-9./:-]+@sha256:[a-f0-9]{64}', origin), 'Expected digest')
        run('docker', 'pull', origin, timeout=240)
        run('docker', 'tag', origin, tag)
    archive = lab.images / 'service.tar'
    run('docker', 'save', '-o', archive, tag, timeout=180)
    with tarfile.open(archive) as tar:
        data = json.load(tar.extractfile('manifest.json'))
        check(len(data) == 1, 'Expected single image')
        digest = 'sha256:' + hashlib.sha256(tar.extractfile(data[0]['Config']).read()).hexdigest()

    def install(i):
        with archive.open('rb') as src:
            sp.run([*lab.ssh_args(i), 'sudo -n /usr/local/bin/k3s ctr -n k8s.io images import -'],
                   stdin=src, stdout=sp.DEVNULL, timeout=240, check=True)
        status = lab.ssh(i, 'sudo', '-n', '/usr/local/bin/k3s', 'crictl', 'inspecti', tag)
        check(json.loads(status)['status']['id'] == digest, 'Imported image changed')

    fanout(install)
    archive.unlink()
    return digest


def create(lab, items):
    body = {'apiVersion': 'v1', 'kind': 'List', 'items': items}
    lab.k(1, 'create', '-f', '-', data=json.dumps(body).encode(), timeout=60)


def secret(key, values):
    return {'apiVersion': 'v1', 'kind': 'Secret', 'metadata': {'name': key, 'namespace': NS},
            'stringData': values}


def resources(lab, via, kind):
    data = json.loads(lab.k(via, '-n', NS, 'get', kind, '-o', 'json'))
    return {r['metadata']['name']: r for r in data['items']}


def ready(pod, i):
    check(pod['spec']['nodeName'] == name(i), 'Misplaced pod')
    status = pod['status']
    return status['phase'] == 'Running' and any(c['type'] == 'Ready' and c['status'] == 'True'
                                                for c in status.get('conditions', []))


def sql(lab, i, statement):
    # Keep credentials out of both the process list and error reports.
    return lab.k(i, '-n', NS, 'exec', '-i', f'sql-{i}-0', '--', 'mariadb', '--protocol=socket',
                 '--socket=/tmp/galera.sock', '-u', 'mysql', '--batch', '--skip-column-names',
                 data=statement.encode())


def sync(lab, i, size):
    rows = sql(lab, i, """SHOW GLOBAL STATUS WHERE Variable_name IN
        ('wsrep_cluster_status','wsrep_cluster_size','wsrep_ready','wsrep_connected',
         'wsrep_local_state_comment','wsrep_cluster_state_uuid','wsrep_last_committed')""")
    status = dict(line.split('\t', 1) for line in rows.splitlines())
    for key, value in [('cluster_status', 'Primary'), ('cluster_size', str(size)),
                       ('connected', 'ON'), ('ready', 'ON'), ('local_state_comment', 'Synced')]:
        check(status.get('wsrep_' + key) == value, f'Galera member {i} waiting for {key}')
    return status['wsrep_cluster_state_uuid'], int(status['wsrep_last_committed'])


def garage(lab, i, *args):
    return lab.k(i, '-n', NS, 'exec', f'garage-{i}-0', '--', '/garage', '-c', '/config/garage.toml', *args)


def node_id(lab, i):
    addr = garage(lab, i, 'node', 'id', '--quiet')
    check(re.fullmatch(r'[0-9a-f]{64}@' + re.escape(ip(i)) + ':3901', addr), 'Garage node address')
    return addr


class Storage:
    def __init__(self, lab):
        self.lab = lab
        self.origins = {}
        self.claims = {}
        self.cluster = None
        self.key = None

    def deploy(self):
        lab = self.lab
        lab.k(1, 'create', 'namespace', NS)
        images = {role: install_image(lab, IMAGES[role], image) for role, image in [('sql', DB), ('garage', STORE)]}
        rpc = secrets.token_hex(32)
        create(lab, [resource('Service', 'storage', {'clusterIP': 'None',
                     'ports': [{'port': 3901}], 'selector': {'lab-role': 'garage'}})])
        for i in NODES:
            for role in IMAGES:
                lab.ssh(i, 'sudo', 'install', '-d', '-m', '750', '-o', '999', '-g', '999', directory(role, i))
            create(lab, [secret(f'garage-{i}', {'garage.toml': config(i, rpc)}), *objects('garage', i)])
        for i in NODES:
            create(lab, list(objects('sql', i)))
            wait_for('Synced SQL ' + str(i), lambda: sync(lab, i, i), 140)
            print('Galera Synced', i, flush=True)
        self.cluster = sync(lab, 1, 3)[0]
        self.origins = fanout(lambda i: wait_for('Garage member', lambda: node_id(lab, i)))
        check(len(set(a.split('@')[0] for a in self.origins.values())) == 3, 'Duplicate Garage node ID')
        for i in (2, 3):
            garage(lab, 1, 'node', 'connect', self.origins[i])
        for i, addr in self.origins.items():
            wait_for('Garage member assignment', lambda: garage(
                lab, 1, 'layout', 'assign', '-z', name(i), '-c', '256M', addr.split('@')[0]) or True)
        garage(lab, 1, 'layout', 'apply', '--version', '1')

        def api(op, args):
            return json.loads(garage(lab, 1, 'json-api', op, json.dumps(args)))

        wait_for('three Garage zones', lambda: self.health(NODES))
        store = api('CreateBucket', {'globalAlias': 'lab-rebuild'})
        key = api('CreateKey', {'name': 'service'})
        api('AllowBucketKey', {'bucketId': store['id'], 'accessKeyId': key['accessKeyId'],
            'permissions': {'read': True, 'write': True, 'owner': False}})
        self.key = (key['accessKeyId'], key['secretAccessKey'])
        check(all(re.fullmatch('[A-Za-z0-9]+', k) for k in self.key), 'Garage key format')
        self.claims = self.disks(NODES)
        print('Six local volumes verified. Galera and Garage ready.', flush=True)
        return images

    def disks(self, active):
        pods = resources(self.lab, active[0], 'pods')
        claims = resources(self.lab, active[0], 'pvc')
        result = {}
        for i in NODES:
            for role in IMAGES:
                title = f'{role}-{i}'
                pod, claim = pods[title + '-0'], claims[title]
                check(claim['status']['phase'] == 'Bound' and claim['spec']['volumeName'] == title, 'Wrong disk')
                if i in active:
                    check(ready(pod, i), 'Unready ' + title)
                result[title] = (claim['metadata']['uid'], pod['metadata']['uid'])
        return result

    def s3(self, i, key, body=None):
        access, private = self.key
        check(re.fullmatch('[a-zA-Z0-9_./-]+', key) and '..' not in key, 'Object path')
        config = f'user = "{access}:{private}"\n'
        args = ['curl', '-q', '--silent', '--fail', '--noproxy', '*', '--max-time', '12',
                '--aws-sigv4', 'aws:amz:us-east-1:s3', '--config', '-']
        if body is not None:
            source = self.lab.root / 'probe.bin'
            source.write_bytes(body)
            args.extend(['--header', 'x-amz-content-sha256: ' + hashlib.sha256(body).hexdigest(),
                         '--upload-file', str(source)])
        p = sp.run([*args, f'http://{ip(i)}:13900/lab-rebuild/{key}'], input=config.encode(),
                   stdout=sp.PIPE, stderr=sp.PIPE, timeout=18)
        check(p.returncode == 0, f'S3 request failed on {i}, curl code {p.returncode}')
        return p.stdout

    def health(self, active):
        def inspect(i):
            uuid, applied = sync(self.lab, i, len(active))
            check(uuid == self.cluster, 'Galera identity changed')
            state = json.loads(garage(self.lab, i, 'json-api', 'GetClusterStatus', 'null'))
            check(state['layoutVersion'] == 1 and len(state['nodes']) == 3, 'Unexpected Garage layout')
            nodes = {n['id']: n for n in state['nodes']}
            for j, addr in self.origins.items():
                member = nodes.get(addr.split('@')[0])
                check(member and (member.get('role') or {}).get('zone') == name(j), 'Garage role changed')
                check(member['isUp'] == (j in active), 'Waiting for Garage membership')
            return applied

        positions = fanout(inspect, active)
        if self.claims:
            check(self.disks(active) == self.claims, 'Storage identity changed')
        return {'synced': list(active), 'garageUp': list(active), 'applied': list(positions.values())}

    def blocks(self, i):
        data = self.lab.ssh(i, 'sudo', 'find', directory('garage', i) + '/blocks',
                            '-type', 'f', '-size', '+128k', '-printf', '%f\\n')
        return set(data.splitlines())

    def check_blocks(self, active, expected):
        blocks = fanout(self.blocks, active)
        first = blocks[active[0]]
        matches = len(first) >= expected and all(x == first for x in blocks.values())
        if not matches:
            print('Waiting for local Garage blocks', [len(x) for x in blocks.values()])
        return matches

    def repair(self, target):
        # A successful GET can be served by a peer. Request metadata sync first so
        # that the returning node knows which missing blocks it must pull.
        check(target in NODES, 'Unknown guest')
        garage(self.lab, target, 'repair', '--all-nodes', '--yes', 'tables')
        print('Garage requested metadata sync after guest return', target)
        import time
        time.sleep(8)
        garage(self.lab, target, 'repair', '--all-nodes', '--yes', 'blocks')
        print('Garage requested block reconciliation')

    def write(self, i, n):
        body = secrets.token_bytes(384 * 1024)
        key = f'control/probe-{n}'
        digest = hashlib.sha256(body).hexdigest()
        sql(self.lab, i, f"INSERT INTO proof.objects VALUES ({n},'{digest}')")
        wait_for('S3 PUT', lambda: self.s3(i, key, body) == b'', 90)
        return key, digest

    def read(self, active, probes):
        def verify(i):
            rows = sql(self.lab, i, 'SELECT digest FROM proof.objects ORDER BY id')
            check(rows.splitlines() == [h for _, h in probes], 'SQL read mismatch')
            for key, digest in probes:
                check(hashlib.sha256(self.s3(i, key)).hexdigest() == digest, 'Object read mismatch')
            return True
        wait_for('SQL rows and signed S3 bytes', lambda: fanout(verify, active))
        wait_for('local Garage block copies', lambda: self.check_blocks(active, len(probes)), 300, 5)
        return len(probes)


def diagnose(lab):
    for i in NODES:
        try:
            pods = resources(lab, i, 'pods')
            for title, pod in pods.items():
                states = pod['status'].get('containerStatuses', [])
                print(title, [(s['ready'], s['restartCount'], list(s['state']),
                              s.get('lastState', {}).get('terminated', {}).get('exitCode')) for s in states])
                try:
                    raw = lab.k(i, '-n', NS, 'logs', title, '-c', title.split('-')[0], '--tail=160').lower()
                    print('Log categories', [k for k in ('error', 'unavailable', 'timeout', 'fatal', 'denied',
                          'sst', 'ist received', 'primary', 'synced', 'unknown variable', 'failed', 'recover',
                          'ready for connections', 'address already', 'unknown host', 'missing', 'refused',
                          'unable to access jarfile', 'sockettimeout', 'timed out', 'started lab',
                          'connection refused', 'outofmemory', 'invalid', 'accessdenied', 'unknownhost',
                          'caused by', 'lostlease', 'flyway', 'standby', 'active generation', 'exception', 'retry') if k in raw])
                except Exception:
                    pass
            break
        except Exception:
            continue

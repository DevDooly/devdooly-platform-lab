"""Exercise a three-server K3s cluster, including an actual VM power loss."""
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import json
import os
import re
import secrets
import socket
import time

from machine import Lab, NODES, VERSION, check, ip, name, runner, wait_for
from kafka_lab import node_test, resources
from verify import validate


def elapsed(start):
    return round((time.monotonic() - start) * 1000)


def online(except_id):
    return [n for n in NODES if n != except_id]


def etcd(lab, i, *args):
    certs = '/var/lib/rancher/k3s/server/tls/etcd/'
    result = lab.ssh(i, 'sudo', '-n', '/usr/local/bin/etcdctl',
                     '--endpoints=https://127.0.0.1:2379',
                     '--cacert=' + certs + 'server-ca.crt', '--cert=' + certs + 'client.crt',
                     '--key=' + certs + 'client.key', '--command-timeout=8s', '-w',
                     'simple' if args[0] == 'move-leader' else 'json', *args)
    return result if args[0] == 'move-leader' else json.loads(result)


def status(lab, i):
    return etcd(lab, i, 'endpoint', 'status')[0]['Status']


def inspect_nodes(lab, via, absent=None):
    rows = json.loads(lab.k(via, 'get', 'nodes', '-o', 'json'))['items']
    nodes = {row['metadata']['name']: row for row in rows}
    check(set(nodes) == {name(i) for i in NODES}, 'Expected exactly three nodes')
    result = {}
    for i in NODES:
        row = nodes[name(i)]
        meta = row['metadata']
        for role in ['control-plane', 'etcd']:
            check('node-role.kubernetes.io/' + role in meta['labels'], 'Missing server role')
        info = row['status']['nodeInfo']
        check(info['kubeletVersion'] == VERSION, 'Inconsistent K3s version')
        condition = next(c for c in row['status']['conditions'] if c['type'] == 'Ready')
        if i == absent:
            check(condition['status'] == 'Unknown', 'Power loss not yet detected by Kubernetes')
            check(any(t['key'] == 'node.kubernetes.io/unreachable'
                      for t in row['spec'].get('taints', [])), 'Missing unreachable taint')
        else:
            check(condition['status'] == 'True', 'Node not ready')
            check(info['bootID'] == lab.boot_id(i), 'Guest and kubelet report different boots')
        result[i] = (meta['uid'], info['bootID'])
    return result


def quorum(lab, active, known=None, floor=0):
    indexes = {}
    ids = {}
    leaders = set()
    for i in active:
        check(lab.k(i, 'get', '--raw=/readyz') == 'ok', 'Kubernetes API not ready')
        s = status(lab, i)
        ids[i] = s['header']['member_id']
        leaders.add(s.get('leader'))
        indexes[i] = s['raftAppliedIndex']
        check(indexes[i] >= floor, 'Member has not caught up')
        check(not s.get('isLearner', False) and not s.get('errors'), 'Member unhealthy')
    members = etcd(lab, active[0], 'member', 'list')['members']
    check(len(members) == 3 and all(not m.get('isLearner') for m in members), 'Need three voters')
    check(len(set(ids.values())) == len(active), 'Duplicate etcd member')
    if known is None:
        known = ids
    check(all(known[i] == member_id for i, member_id in ids.items()), 'Member changed')
    check(set(known.values()) == {m['ID'] for m in members}, 'Voting set changed')
    check(len(leaders) == 1 and next(iter(leaders)) in ids.values(), 'Leader not agreed')
    return {'leader': next(i for i in active if ids[i] in leaders), 'ids': ids, 'indexes': indexes}


def boot_cluster(lab):
    lab.setup()
    with ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(lab.install, NODES))
    for i in NODES:
        print(name(i), 'starting K3s', flush=True)
        lab.ssh(i, 'sudo', '-n', 'systemctl', 'enable', '--now', '--no-block', 'lab-k3s.service')
        wait_for(name(i) + ' API', lambda: lab.k(i, 'get', '--raw=/readyz') == 'ok', 240)
        print(name(i), 'API available', flush=True)
    nodes = wait_for('three Ready nodes', lambda: inspect_nodes(lab, 1))
    check(len({row[1] for row in nodes.values()}) == 3, 'Guests must have independent kernels')
    first = wait_for('three voters', lambda: quorum(lab, NODES))
    print('Three Ready K3s servers with distinct boots and voting members. Leader', first['leader'])
    return nodes, first


def down(lab, target):
    check(not (lab.root / name(target) / 'pid').exists(), 'Guest was restarted early')
    for port in (22, 6443):
        with socket.socket() as sock:
            sock.settimeout(1)
            check(sock.connect_ex((ip(target), port)) != 0, 'Guest still reachable')


def write_read(lab, active, marker):
    value = secrets.token_hex(12)
    # A fresh API write after node loss, followed by a read through another API.
    lab.k(active[0], 'create', 'configmap', marker, '--from-literal=proof=' + value)
    check(read(lab, active[1], marker) == value, 'Cross-server read failed')
    return value


def read(lab, i, marker):
    return lab.k(i, 'get', 'configmap', marker, '-o', 'jsonpath={.data.proof}')


def interrupted(lab, target, initial, marker, started):
    active = online(target)
    wait_for('Unknown node and unreachable taint', lambda: inspect_nodes(lab, active[0], target))
    noticed = elapsed(started)
    while_down = wait_for('remaining majority', lambda: quorum(lab, active, initial['ids']))
    down(lab, target)
    expected = write_read(lab, active, marker)
    floor = status(lab, active[1])['raftAppliedIndex']
    down(lab, target)
    print('Kubernetes reported Unknown, two servers agreed on leader', while_down['leader'],
          'and confirmed an API write and read while powered off.', flush=True)
    return {'notReadyObservedMs': noticed, 'leaderDuring': while_down['leader'],
            'survivors': active, 'crossApiWriteRead': True, 'unreachable': True,
            'appliedDuring': floor}, expected


def rejoin(lab, target, before, initial, marker, evidence, expected):
    down(lab, target)
    started = time.monotonic()
    lab.boot(target)
    boot = wait_for('restarted guest', lambda: lab.boot_id(target))
    check(boot != before[target][1], 'Guest did not reboot')
    after = wait_for('all kubelets ready after reboot', lambda: inspect_nodes(lab, target), 240)
    for i in NODES:
        check(after[i][0] == before[i][0], 'Node UID changed')
        if i != target:
            check(after[i] == before[i], 'Other guest restarted')
    final = wait_for('returned voter caught up',
                     lambda: quorum(lab, NODES, initial['ids'], evidence['appliedDuring']))
    check(read(lab, target, marker) == expected, 'Missing write made during the outage')
    print('New kernel boot, same node UID and etcd membership. Guest read the outage marker.')
    return {'rejoinedMs': elapsed(started), 'leaderAfter': final['leader'],
            'returnedApplied': final['indexes'][target], 'sameNodeIds': True,
            'rebootedOnlyTarget': True, 'sameEtcdIds': True, 'markerPreserved': True}


def control_test(lab, nodes, first):
    target = first['leader']
    started = time.monotonic()
    lab.kill(target)
    proof, value = interrupted(lab, target, first, 'lab-quorum', started)
    recovery = rejoin(lab, target, nodes, first, 'lab-quorum', proof, value)
    return {'kind': 'k3s-vm-quorum', 'schemaVersion': 2, 'servers': 3, 'voters': 3,
            'independentKernels': 3, 'k3s': VERSION, 'target': target, 'leaderBefore': target,
            'cut': 'KVM guest SIGKILL', **proof, **recovery}


def align_etcd(lab, target, known):
    # Transfer only in a healthy cluster. During the loss there is no manual election.
    before = quorum(lab, NODES, known)
    if before['leader'] != target:
        etcd(lab, before['leader'], 'move-leader', format(known[target], 'x'))

    def transferred():
        now = quorum(lab, NODES, known)
        return now if now['leader'] == target else None

    return wait_for('preflight leadership transfer', transferred, 60)


def incident(lab, workload, channel, target, known):
    marker = 'lab-interrupted-' + str(target)
    before = inspect_nodes(lab, 1)
    workload.verify()
    align_etcd(lab, target, known)
    channel.reply('prepare', target)
    channel.expect('cut', [target])
    initial = quorum(lab, NODES, known)
    check(initial['leader'] == target, 'Selected node must be etcd leader')
    started = time.monotonic()
    lab.kill(target)
    workload.disconnect(target)
    # Work starts as soon as this guest has exited. Observe Kubernetes independently.
    with ThreadPoolExecutor(max_workers=1) as pool:
        task = pool.submit(interrupted, lab, target, initial, marker, started)
        channel.reply('cut', target)
        channel.expect('confirm', [target])
        evidence, expected = task.result()
    workload.verify(online(target))
    down(lab, target)
    channel.reply('confirm', target)
    channel.expect('restart', [target])
    down(lab, target)
    held = elapsed(started)
    recovery = rejoin(lab, target, before, initial, marker, evidence, expected)
    wait_for('same six ready pods and storage identities', lambda: workload.verify(), 240)
    workload.connect(target)
    channel.reply('restart', target, {
        'node': {'cut': 'KVM guest SIGKILL', 'leaderBefore': initial['leader'],
                 'offThroughBothJobsMs': held, 'samePodClaims': True, 'sameDirectories': True,
                 **evidence, **recovery}
    })
    channel.expect('complete', [target])
    workload.verify()
    quorum(lab, NODES, known)
    channel.reply('complete', target)


def diagnose(lab):
    try:
        for pod in resources(lab, 1, 'pods').values():
            state = pod['status']
            states = state.get('containerStatuses', [])
            print('Kafka', pod['metadata']['name'], state['phase'],
                  [(s['ready'], s['restartCount'], list(s['state'].keys())) for s in states])
            if states and not states[0]['ready']:
                log = lab.k(1, '-n', 'kafka-lab', 'logs', pod['metadata']['name'], '--tail=60')
                print('Kafka log categories:', [key for key in
                      ('Invalid', 'Timeout', 'Refused', 'Disconnection', 'Duplicate', 'ERROR', 'Exception',
                       'UnknownHost', 'Unable', 'denied', 'No such file', 'format')
                      if key.lower() in log.lower()])
    except Exception:
        print('Kafka status unavailable')
    # Log only allowlisted diagnostics. Raw service logs may contain credentials.
    for i in NODES:
        try:
            lab.verify_pid(i)
        except Exception:
            print(name(i), 'not running')
            continue
        try:
            unit = lab.ssh(i, 'systemctl', 'show', 'lab-k3s', '--property=SubState', '--value')
            print(name(i), 'SSH ready. Unit state:', unit if unit.isalpha() else 'unknown')
            lines = lab.ssh(i, 'sudo', 'journalctl', '-u', 'lab-k3s', '-n', '90', '--no-pager')
            print('K3s log categories:', [w for w in ('failed', 'fatal', 'timeout', 'refused', 'unreachable',
                  'already exists', 'not found', 'certificate', 'bootstrap', 'etcd', 'flannel', 'kubelet',
                  'permission denied', 'no space', 'image', 'unrecognized', 'module', 'lease')
                  if w in lines.lower()])
        except Exception:
            console = lab.root / name(i) / 'console'
            if console.exists():
                data = console.read_text(errors='replace')
                print(name(i), 'no SSH. Boot events:',
                      [m for m in ('GNU GRUB', 'Ubuntu', 'cloud-init', 'login:', 'Kernel panic',
                                   'No bootable device', 'failed', 'lan0') if m in data])


def main():
    source = os.environ['SOURCE']
    check(re.fullmatch('[0-9a-f]{40}', source), 'Expected a git revision')
    lab = Lab()
    try:
        nodes, first = boot_cluster(lab)
        reports = {'quorum': control_test(lab, nodes, first)}
        reports.update(node_test(lab, incident, first['ids']))
    except Exception:
        diagnose(lab)
        raise
    finally:
        lab.close()
    stamp = datetime.now(timezone.utc).isoformat()
    for report in reports.values():
        report.update(commit=source, recordedAt=stamp)
    validate(reports)
    dest = runner() / 'verified-nodes'
    dest.mkdir()
    for label, report in reports.items():
        (dest / (label + '.json')).write_text(json.dumps(report, indent=2) + '\n')
        print('Verified', report['kind'], 'on', source)


if __name__ == '__main__':
    main()

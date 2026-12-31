"""Negative writes from the isolated side. A transport failure alone is not a SQL rejection."""
import re
import shlex
import socket
import subprocess as sp

from cluster import etcd, status
from machine import NODES, check, ip, run
from manifests import PORTS


def voter(lab, target):
    # K3s can stop serving local etcd during a partition. This is observable
    # separately from an endpoint that is up but reports no elected leader.
    try:
        member = status(lab, target)
    except RuntimeError:
        lab.boot_id(target)
        return 'unavailable'
    check(not member.get('leader'), 'Isolated voter still sees a leader')
    return 'no-leader'


def refuse_etcd(lab, target, key):
    certs = '/var/lib/rancher/k3s/server/tls/etcd/'
    args = ['sudo', '-n', '/usr/local/bin/etcdctl', '--endpoints=https://127.0.0.1:2379',
            '--cacert=' + certs + 'server-ca.crt', '--cert=' + certs + 'client.crt',
            '--key=' + certs + 'client.key', '--command-timeout=8s', 'put', key, 'forbidden']
    proc = sp.run([*lab.ssh_args(target), shlex.join(args)], timeout=30,
                  stdout=sp.PIPE, stderr=sp.PIPE)
    check(proc.returncode not in (0, 255), 'Unexpected etcd ack or broken management session')
    failure = proc.stderr.decode(errors='replace').lower()
    reason = next((cause for cause in ('no leader', 'connection refused', 'deadline exceeded',
                   'request timed out', 'unavailable', 'connection reset', 'transport is closing',
                   'context canceled', 'eof', 'timed out') if cause in failure), None)
    check(reason, 'Unexpected etcd client failure')
    print('Minority etcd PUT', reason)
    return reason


def no_marker(lab, i, key):
    result = etcd(lab, i, 'get', key)
    check('header' in result and not result.get('kvs') and not result.get('count'), 'Forbidden etcd marker')


def refuse_broker(probe, target):
    # Keep the old leader reachable to a fresh acks=all producer. Remove every
    # other host-side tunnel so even stale metadata cannot route to the majority.
    port = PORTS[target - 1]
    check(set(probe.kafka.tunnels) == {target}, 'Unexpected broker tunnels')
    for i in NODES:
        with socket.socket() as sock:
            sock.settimeout(2)
            reachable = sock.connect_ex(('127.0.0.1', PORTS[i - 1])) == 0
            check(reachable == (i == target), 'Unexpected client route')
    output = run('java', '-cp', probe.cp, 'MinorityWriter', str(port), timeout=30)
    rows = [row[7:] for row in output.splitlines() if row.startswith('NO_ACK ')]
    check(len(rows) == 1 and re.fullmatch('[A-Za-z]+Exception', rows[0]), 'Missing broker refusal')
    return rows[0]


def isolated_put(store, target, read=False):
    # A separate control key can never be mistaken for a job object. A timeout
    # is inconclusive, so also require a confirmed 404 on all three after healing.
    access, secret = store.key
    auth = f'user = "{access}:{secret}"\n'
    args = ['curl', '-q', '--silent', '--noproxy', '*', '--max-time', '18',
            '--aws-sigv4', 'aws:amz:us-east-1:s3', '--config', '-', '-o', '/dev/null', '-w', '%{http_code}']
    if not read:
        import hashlib
        data = b'minority probe'
        args += ['--header', 'x-amz-content-sha256: ' + hashlib.sha256(data).hexdigest(),
                 '--request', 'PUT', '--data-binary', data.decode()]
    url = f'http://{ip(target)}:13900/lab-rebuild/control/minority'
    p = sp.run([*args, url], input=auth.encode(), stdout=sp.PIPE, stderr=sp.PIPE, timeout=25)
    if read:
        check(p.returncode == 0 and p.stdout == b'404', 'Minority write visible or absence unconfirmed')
        return 404
    if p.returncode == 28 and p.stdout == b'000':
        return 'timeout'
    print('Minority PUT', p.returncode, p.stdout[:3])
    check(p.returncode == 0 and p.stdout in (b'500', b'503', b'504'), 'Expected a failed minority PUT')
    return p.stdout.decode()

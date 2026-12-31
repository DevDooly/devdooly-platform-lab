"""Negative writes from the isolated side. A transport failure alone is not a SQL rejection."""
import re
import secrets
import socket
import subprocess as sp

from app_spec import JAVA
from cluster import etcd, status
from machine import NODES, check, ip, run, wait_for
from manifests import PORTS


def local(lab, i, role, *command):
    # The minority API server cannot be used for kubectl exec. Use its local runtime.
    prefix = ['sudo', '-n', '/usr/local/bin/k3s', 'crictl']
    cid = lab.ssh(i, *prefix, 'ps', '--name', '^' + role + '$', '-q')
    check(re.fullmatch('[0-9a-f]{12,64}', cid), 'Expected one ' + role + ' container')
    # Persist a unique, private result *inside this disposable container*. A
    # broken exec stream must never repeat the write or simulate a refusal.
    path = '/tmp/lab-check-' + secrets.token_hex(12)
    wrapper = """
umask 077
result=$1
shift
"$@" > "$result.log" 2>&1
rc=$?
if [ "$1" = java ]; then
    # Keep the summary small even when Spring emits a full stack trace.
    grep -Ei -o 'LAB_SUBMITTED|WSREP|1047|08S01|not yet prepared|starting Lab|[A-Za-z]+Exception|connection is not available|failed to obtain jdbc connection|could not open jdbc connection' "$result.log" | sort -u > "$result.out"
else
    cat "$result.log" > "$result.out"
fi
printf '\\nLAB_PROBE_EXIT=%s\\n' "$rc" >> "$result.out"
mv "$result.out" "$result"
"""
    try:
        lab.ssh(i, *prefix, 'exec', cid, '/bin/sh', '-c', wrapper, 'probe', path, *command, timeout=75)
    except (RuntimeError, sp.TimeoutExpired):
        print('Checking independent receipt from', role, 'on VM', i)

    def receipt():
        raw = lab.ssh(i, *prefix, 'exec', cid, '/bin/cat', path)
        output, sep, code = raw.rpartition('LAB_PROBE_EXIT=')
        check(sep and code.isdigit(), 'Incomplete local command result')
        return int(code), output.strip()

    return wait_for('local ' + role + ' receipt', receipt, 45, 1)


def db(lab, i, query):
    return local(lab, i, 'sql', 'mariadb', '--protocol=socket', '--socket=/tmp/galera.sock',
                 '-u', 'mysql', '--batch', '--skip-column-names', '-e', query)


def view(lab, i):
    code, output = db(lab, i, """SHOW GLOBAL STATUS WHERE Variable_name IN
        ('wsrep_cluster_status','wsrep_ready')""")
    check(code == 0, 'Local Galera status failed')
    values = dict(line.split('\t', 1) for line in output.splitlines() if line.startswith('wsrep_'))
    return values.get('wsrep_cluster_status', '').lower(), values.get('wsrep_ready')


def no_primary(lab, i):
    return view(lab, i) == ('non-primary', 'OFF')


def refuse_sql(lab, i):
    check(no_primary(lab, i), 'Minority SQL must be non-primary before writing')
    code, output = db(lab, i, f"INSERT INTO proof.objects VALUES ({100+i}, REPEAT('f',64))")
    errors = re.findall(r'ERROR ([0-9]{4})', output)
    print('Minority SQL exit', code, 'codes', errors, 'WSREP', 'wsrep' in output.lower())
    check(code != 0, 'Isolated SQL write acknowledged')
    check(errors == ['1047'] and 'wsrep' in output.lower(),
          'Isolated SQL write was not explicitly rejected by WSREP')
    return int(errors[0])


def local_submit(lab, i, key, isolated=False):
    code, output = local(lab, i, 'api', *JAVA, '--lab.role=submit', '--spring.flyway.enabled=false',
                         '--lab.run-id=' + key)
    if not isolated:
        check(code == 0 and 'LAB_SUBMITTED' in output, 'Local submit control failed')
        return
    # Pool acquisition can fail before a WSREP SQL code reaches the submitter.
    # Classify only a database error, never a failed exec or a missing JVM.
    text = output.lower()
    explicit = any(word in text for word in ('wsrep', '1047', '08s01', 'not yet prepared'))
    unavailable = any(word in text for word in (
        'sqlexception', 'sqltransientconnectionexception', 'sqlnontransientconnectionexception',
        'cannotcreatetransactionexception', 'cannotgetjdbcconnectionexception',
        'connection is not available', 'failed to obtain jdbc connection', 'jdbcconnectionexception',
        'could not open jdbc connection', 'hikaripool$poolinitializationexception'))
    print('Minority CLI exit', code, 'submitted', 'LAB_SUBMITTED' in output,
          'SQL categories', explicit, unavailable, 'started', 'starting lab' in text,
          'error classes', sorted(set(re.findall(r'\b([A-Za-z]+Exception)\b', output)))[:12])
    check(code != 0 and 'LAB_SUBMITTED' not in output and (explicit or unavailable),
          'Expected a database failure on minority submission')
    check(no_primary(lab, i), 'Minority regained primary during admission')
    return 'WSREP' if explicit else 'DB_UNAVAILABLE'


def refuse_etcd(lab, target, key):
    check(not status(lab, target).get('leader'), 'Isolated etcd voter still has a leader')
    try:
        etcd(lab, target, 'put', key, 'forbidden')
    except RuntimeError:
        check(not status(lab, target).get('leader'), 'Lost contact with local etcd')
        return True
    raise RuntimeError('Minority etcd write acknowledged')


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

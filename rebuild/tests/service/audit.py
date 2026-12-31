"""Check every available endpoint, local SQL replica, object and Kafka offset."""
import gzip
import hashlib
import http.client
import json
import os
import zipfile

from app_spec import JAR
from machine import NODES, check, ip, run, wait_for
from manifests import PORTS
from storage import fanout, ready, resources, sql
from verify import REBUILD, expected_logs, proof, stage

FILES = {'raw.ndjson': 'sourceHash', 'result.json': 'resultHash', 'failures.json': 'failuresHash'}
SAMPLE = 'synthetic-v3-seed-42'
BASE = [SAMPLE, SAMPLE + '-job-base2', SAMPLE + '-job-base3']
SCRIPTS = REBUILD / 'apps/lab-web/scripts'
REFERENCE = next(row for row in json.loads((SCRIPTS / 'recording.json').read_text(encoding='utf-8'))
                 ['responses']['jobs/observation']['items'] if row['id'] == SAMPLE)
EXPECTED = json.loads(gzip.decompress((SCRIPTS / 'fleet.json.gz').read_bytes()))['outcomes']
check(len(EXPECTED) == 20000, 'Wrong fleet reference')


def get(i, route, timeout=5):
    client = http.client.HTTPConnection(ip(i), 18080, timeout=timeout)
    try:
        client.request('GET', '/api/' + route, headers={'Connection': 'close'})
        response = client.getresponse()
        check(response.status == 200, f'HTTP {response.status} on API {i}')
        return json.loads(response.read())
    except (OSError, http.client.HTTPException) as problem:
        raise RuntimeError(f'API {i} unavailable') from problem
    finally:
        client.close()


def summary(i):
    data = get(i, 'platform/summary')
    return data['sourceCommit'] == os.environ['SOURCE'] and data['environment'] == 'integration' and (
        data['status'] == 'UP' and data['publicExecutionEnabled'] is False)


def applications(lab, active):
    pods = resources(lab, active[0], 'pods')
    for i in active:
        check(summary(i), 'API not serving the requested revision')
        for role in ('api', 'worker'):
            name = f'{role}-{i}-0'
            check(name in pods and ready(pods[name], i), 'Waiting for ' + name)
        # Each candidate must own its own local session. Only one has the replicated term.
        check(sql(lab, i, "SELECT IS_USED_LOCK('devdooly_lab_worker_v1') IS NOT NULL") == '1',
              'Worker session unavailable')
    return True


def term(lab, i):
    member, generation = sql(lab, i, 'SELECT active_member,generation FROM lab_rebuild.lab_worker').split()
    return {'owner': next((k for k in NODES if member == ip(k) + ':13306'), None),
            'generation': int(generation)}


def done(i, ids):
    w = get(i, 'worker/observation')
    return (w['enabled'] and w['state'] == 'IDLE' and w['activeRunId'] is None
            and {x['id'] for x in w['items']} == set(ids)
            and all((x['admission'], x['dispatch'], x['exportStatus']) == ('RELEASED', 'COMMITTED', 'EXPORTED')
                    for x in w['items']))


class Probe:
    def __init__(self, kafka):
        self.kafka = kafka
        root = kafka.lab.root / 'audit'
        root.mkdir()
        with zipfile.ZipFile(JAR) as jar:
            for name in jar.namelist():
                if name.startswith('BOOT-INF/lib/') and name.endswith('.jar'):
                    jar.extract(name, root)
        self.cp = str(root) + ':' + str(root / 'BOOT-INF/lib/*')
        run('javac', '-cp', self.cp, '-d', root, 'tests/integration/ha/HaProbe.java')
        wait_for('broker registrations', lambda: self.call('ready')['brokers'] == list(NODES))
        self.call('init')
        self.topics = None
        self.previous = {}

    def call(self, op, active=NODES):
        seeds = ','.join(f'127.0.0.1:{PORTS[i-1]}' for i in active)
        output = run('java', '-cp', self.cp, 'HaProbe', seeds, op, self.kafka.cluster, timeout=60)
        lines = [line[7:] for line in output.splitlines() if line.startswith('LAB_HA ')]
        check(len(lines) == 1, 'Kafka observation missing')
        return json.loads(lines[0])

    def audit(self, active, expected, leader):
        data = self.call('audit', active)
        names = ('data', 'offsets')
        ids = [data[key].pop('id') for key in names]
        if self.topics is None:
            self.topics = ids
        check(ids == self.topics, 'Kafka topic recreated')
        for name in names:
            check(data[name].pop('unclean') == 'false', 'Unsafe Kafka election')
            data[name]['uncleanElection'] = False
        view = {k: data[k] for k in (*names, 'position', 'brokers', 'controller', 'epoch', 'voters')}
        stage(view, list(active), len(expected), leader)
        records = data['records']
        check(records == expected, 'Unexpected Kafka log contents')
        return view


def evidence(store, probe, active, ids, owner, generation, leader=None):
    lab = store.lab
    wait_for('applications and sessions', lambda: applications(lab, active))
    health = wait_for('storage quorum', lambda: store.health(active))
    wait_for('Kafka disks', lambda: probe.kafka.verify(active))

    def inspect(i):
        check(term(lab, i) == {'owner': owner, 'generation': generation}, 'Worker ownership changed')
        check(done(i, ids), 'Unfinished work')
        entries = get(i, 'jobs/observation', 15)['items']
        jobs = {j['id']: j for j in entries}
        check(len(entries) == len(jobs), 'Repeated job in ledger')
        check(set(jobs) == set(ids), 'Unexpected jobs')
        rows = sql(lab, i, """SELECT id,source_hash,result_hash,failures_hash,COUNT(seq_no)
            FROM lab_rebuild.lab_run JOIN lab_rebuild.lab_event ON id=run_id
            WHERE exported_at IS NOT NULL GROUP BY id,source_hash,result_hash,failures_hash ORDER BY id""")
        counts = {}
        for row in rows.splitlines():
            key, source, result, failed, count = row.split()
            counts[key] = int(count)
            check([jobs[key][h] for h in FILES.values()] == [source, result, failed], 'SQL hashes')
        check(set(counts) == set(ids), 'Missing rows')
        names = ('jobs', 'uniqueSequences', 'success', 'uniqueSuccessIds', 'failed', 'duplicateInputs')
        # Check the entire table, including any rows not reflected in the job summaries.
        observed = sql(lab, i, """SELECT COUNT(*), COUNT(DISTINCT run_id), COUNT(DISTINCT run_id,seq_no),
            SUM(verdict='SUCCESS'), COUNT(DISTINCT run_id, IF(verdict='SUCCESS',event_id,NULL)),
            SUM(verdict='FAILED'), SUM(verdict='DUPLICATE') FROM lab_rebuild.lab_event""")
        total, *values = map(int, observed.split())
        integrity = dict(zip(names, values, strict=True))
        check(total == integrity['uniqueSequences'] == sum(counts.values()), 'Unexpected verdict rows')
        for key in ids:
            detail = get(i, 'demo/runs/' + key, 30)
            check(detail['id'] == key and detail['status'] == 'COMPLETED'
                  and detail['inputCount'] == len(detail['outcomes']) == counts[key], 'Verdict mismatch')
            check(detail['outcomes'] == EXPECTED, 'Lost, reordered or changed fleet row')
            for file, field in FILES.items():
                digest = hashlib.sha256(store.s3(i, key + '/' + file)).hexdigest()
                check(digest == jobs[key][field] == REFERENCE[field], 'S3 digest mismatch')
        return jobs, total, integrity

    results = fanout(inspect, active)
    jobs, count, integrity = results[active[0]]
    check(all(r == (jobs, count, integrity) for r in results.values()), 'Different job ledgers')
    for key, previous in probe.previous.items():
        check(jobs[key] == previous, 'Changed timestamps or hashes for completed job')
    probe.previous = jobs
    records = [[n, key, jobs[key]['sourceHash']] for n, key in enumerate(ids)]
    view = wait_for('Kafka contents, ISR and offsets', lambda: probe.audit(active, records, leader))
    digest = hashlib.sha256(json.dumps(records, separators=(',', ':')).encode()).hexdigest()
    row = {'records': len(ids), 'events': count, 'integrity': integrity,
           'verifiedObjects': 3 * len(ids), 'logSha256': digest,
           'apis': list(active), 'worker': {'owner': owner, 'generation': generation},
           'storage': health, 'kafka': view}
    proof(row, expected_logs(fleet=True)[len(ids)])
    print('Verified', len(ids), 'jobs on', list(active), 'owner', owner, 'generation', generation)
    return row

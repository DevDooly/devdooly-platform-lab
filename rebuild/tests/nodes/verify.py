"""Cross-check a single run offline. Never accept totals without the observed intermediate states."""
from datetime import datetime
import hashlib
import json
from pathlib import Path
import re
import sys
from machine import NODES, check

ALL = list(NODES)
VOTERS = [i + 100 for i in ALL]
TOPICS = ('data', 'offsets')
REBUILD = Path(__file__).resolve().parents[2]


def expected_logs():
    # Derive log prefixes independently from the three original, recorded input hashes.
    record = json.loads((REBUILD / 'apps/lab-web/scripts/recording.json').read_text(encoding='utf-8'))
    jobs = record['responses']['jobs/observation']['items']
    sources = {row['id']: row['sourceHash'] for row in jobs}
    a, b, c = 'synthetic-v1-seed-42', 'synthetic-v1-seed-43', 'synthetic-v2-seed-42'
    plan = [a, b, c]
    for n in range(1, 4):
        plan.extend([f'{b}-job-aftercut{n}', f'{c}-job-unreachable{n}', f'{a}-job-return{n}'])
    rows = []
    proofs = {}
    total = 0
    for offset, key in enumerate(plan):
        base = key.split('-job-')[0]
        rows.append([offset, key, sources[base]])
        total += 1000 if base == c else 12
        digest = hashlib.sha256(json.dumps(rows, separators=(',', ':')).encode()).hexdigest()
        proofs[len(rows)] = {'events': total, 'records': len(rows), 'verifiedObjects': 3 * len(rows),
                             'logSha256': digest}
    return proofs


def proof(observed, expected):
    for key, value in expected.items():
        check(observed[key] == value, 'Independent result mismatch: ' + key)


def positive(row, *keys):
    for key in keys:
        check(type(row[key]) is int and row[key] > 0, 'Invalid observation: ' + key)


def required(row, *keys):
    for key in keys:
        check(row[key] is True, 'Missing evidence: ' + key)


def server(row, target):
    alive = [i for i in ALL if i != target]
    check(target in ALL and row['leaderBefore'] == target, 'Target was not etcd leader')
    check(row['cut'] == 'KVM guest SIGKILL' and row['survivors'] == alive, 'Incorrect fault')
    check(row['leaderDuring'] in alive and row['leaderAfter'] in ALL, 'Invalid etcd leader')
    required(row, 'unreachable', 'crossApiWriteRead', 'rebootedOnlyTarget', 'sameNodeIds',
             'sameEtcdIds', 'markerPreserved')
    positive(row, 'appliedDuring', 'returnedApplied', 'rejoinedMs', 'notReadyObservedMs')
    check(row['returnedApplied'] >= row['appliedDuring'], 'etcd behind outage write')
    return alive


def stage(row, alive, count, leader=None):
    check(row['brokers'] == alive and row['voters'] == VOTERS, 'Unexpected broker or voter membership')
    check(row['controller'] in [n + 100 for n in alive], 'Unreachable KRaft leader')
    positive(row, 'epoch')
    check(row['position'] == {'committed': count, 'end': count, 'lag': 0}, 'Wrong consumer position')
    for key in TOPICS:
        part = row[key]
        check(part['replicas'] == ALL and part['isr'] == alive, 'Wrong replicas on ' + key)
        check(part['minIsr'] == 2 and part['uncleanElection'] is False, 'Unsafe election or write policy')
        check(part['replicaLag'] == {str(n): 0 for n in alive}, 'Replica still behind')
        check(part['leader'] in alive and (leader is None or part['leader'] == leader), 'Wrong leader')


def cycle(row, count, logs):
    target = row['target']
    infra = row['node']
    alive = server(infra, target)
    required(infra, 'samePodClaims', 'sameDirectories')
    positive(infra, 'offThroughBothJobsMs')
    positive(row, 'firstJobMs', 'immediateMs', 'afterUnknownMs', 'restoredMs', 'returnedEnd')
    check(row['firstJobMs'] <= row['immediateMs'] <= infra['offThroughBothJobsMs'], 'Job timing')
    check(infra['notReadyObservedMs'] < infra['offThroughBothJobsMs'], 'Premature reboot')
    check(infra['rejoinedMs'] <= row['restoredMs'], 'Recovery timing')
    stage(row['before'], ALL, count, target)
    stage(row['immediate'], alive, count + 1)
    stage(row['whileDown'], alive, count + 2)
    stage(row['recovered'], ALL, count + 2)
    stage(row['readFromReturned'], ALL, count + 2, target)
    stage(row['newWrite'], ALL, count + 3, target)
    for label, extra in [('beforeProof', 0), ('firstProof', 1), ('outageProof', 2),
                         ('recoveredProof', 2), ('newWriteProof', 3)]:
        proof(row[label], logs[count + extra])

    meta = row['metadata']
    check(meta['active'] == [100 + n for n in alive] and meta['markerReplicas'] == 2, 'KRaft survivors')
    check(meta['leader'] == row['whileDown']['controller'] and meta['epoch'] == row['whileDown']['epoch'],
          'Lost KRaft metadata leader')
    positive(meta, 'committed', 'observedBeforeWrite')
    check(meta['committed'] > max(meta['stoppedEnd'], meta['observedBeforeWrite']), 'No metadata progress')
    check(len(meta['activeEnds']) == 2 and min(*meta['activeEnds'], row['returnedEnd']) >= meta['committed'],
          'Incomplete metadata catch-up')
    if count == 3:
        check(row['before']['controller'] == 100 + target, 'First guest must host the KRaft leader')
    if row['before']['controller'] == 100 + target:
        check(row['immediate']['epoch'] > row['before']['epoch'], 'KRaft did not elect a new leader')
    phases = ('before', 'immediate', 'whileDown', 'recovered', 'readFromReturned', 'newWrite')
    epochs = [row[phase]['epoch'] for phase in phases]
    check(epochs == sorted(epochs), 'KRaft epoch decreased')


def validate(reports):
    q, p, o = (reports[key] for key in ('quorum', 'placement', 'outage'))
    for record, kind in [(q, 'k3s-vm-quorum'), (p, 'k3s-kafka-placement'), (o, 'k3s-kafka-node-loss')]:
        check(record['kind'] == kind and record['schemaVersion'] == 1, 'Unknown report')
        check(record['commit'] == o['commit'] and record['recordedAt'] == o['recordedAt'], 'Mixed runs')
    check(re.fullmatch('[0-9a-f]{40}', o['commit']), 'Missing source revision')
    check(datetime.fromisoformat(o['recordedAt']).tzinfo, 'Missing timezone')
    check(q['k3s'] == o['k3s'] and q['independentKernels'] == q['servers'] == q['voters'] == 3, 'K3s config')
    server(q, q['target'])
    layout = p['layout']
    check(layout['nodes'] == [{'node': i, 'broker': i, 'controller': 100 + i} for i in ALL], 'Placement')
    check(layout['boundVolumes'] == layout['directories'] == 6 and layout['podNetwork'] is True, 'Storage')
    check(re.fullmatch('sha256:[0-9a-f]{64}', layout['imageConfig']), 'Image config')
    check(p['jarSha256'] == o['jarSha256'] and re.fullmatch('[0-9a-f]{64}', o['jarSha256']), 'JAR mismatch')
    stage(p['stage'], ALL, 3)
    logs = expected_logs()
    proof(p, logs[3])
    required(o, 'sameWorkerSession', 'sameTopicIds')
    check(sorted(c['target'] for c in o['cycles']) == ALL, 'Each guest must be stopped once')
    for n, row in enumerate(o['cycles'], 1):
        cycle(row, n * 3, logs)
    proof(o, logs[12])


def load(directory):
    return {key: json.loads((directory / (key + '.json')).read_text(encoding='utf-8'))
            for key in ('quorum', 'placement', 'outage')}


if __name__ == '__main__':
    reports = load(Path(sys.argv[1]))
    validate(reports)
    print(reports['outage']['commit'], '3 node losses, 12 commits, 4096 outcomes, 36 verified objects')

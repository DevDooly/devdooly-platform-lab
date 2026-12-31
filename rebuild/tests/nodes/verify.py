"""Cross-check a single run offline. Never accept totals without the observed intermediate states."""
import argparse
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


def expected_logs(fleet=False):
    # v1 reports keep their original workload. v2 uses a fresh v3 run ID for every job.
    record = json.loads((REBUILD / 'apps/lab-web/scripts/recording.json').read_text(encoding='utf-8'))
    jobs = record['responses']['jobs/observation']['items']
    sources = {row['id']: row['sourceHash'] for row in jobs}
    a, b, c = 'synthetic-v1-seed-42', 'synthetic-v1-seed-43', 'synthetic-v2-seed-42'
    sample = 'synthetic-v3-seed-42'
    if fleet:
        a = b = c = sample
    plan = [sample, sample + '-job-base2', sample + '-job-base3'] if fleet else [a, b, c]
    for n in range(1, 4):
        plan.extend([f'{b}-job-aftercut{n}', f'{c}-job-unreachable{n}', f'{a}-job-return{n}'])
    rows = []
    proofs = {}
    total = 0
    for offset, key in enumerate(plan):
        base = key.split('-job-')[0]
        rows.append([offset, key, sources[base]])
        total += 20000 if fleet else (1000 if base == c else 12)
        digest = hashlib.sha256(json.dumps(rows, separators=(',', ':')).encode()).hexdigest()
        proofs[len(rows)] = {'events': total, 'records': len(rows), 'verifiedObjects': 3 * len(rows),
                             'logSha256': digest}
        if fleet:
            n = len(rows)
            proofs[n]['integrity'] = {'jobs': n, 'uniqueSequences': 20000 * n,
                                      'success': 15000 * n, 'uniqueSuccessIds': 15000 * n,
                                      'failed': 3000 * n, 'duplicateInputs': 2000 * n}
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
    version = o['schemaVersion']
    check(version in (1, 2), 'Unknown version')
    for record, kind in [(q, 'k3s-vm-quorum'), (p, 'k3s-kafka-placement'), (o, 'k3s-kafka-node-loss')]:
        check(record['kind'] == kind and record['schemaVersion'] == version, 'Unknown report')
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
    logs = expected_logs(fleet=version == 2)
    proof(p, logs[3])
    required(o, 'sameWorkerSession', 'sameTopicIds')
    check(sorted(c['target'] for c in o['cycles']) == ALL, 'Each guest must be stopped once')
    for n, row in enumerate(o['cycles'], 1):
        cycle(row, n * 3, logs)
    proof(o, logs[12])


def load(directory):
    return {key: json.loads((directory / (key + '.json')).read_text(encoding='utf-8'))
            for key in ('quorum', 'placement', 'outage')}


def summary(reports):
    """Only publish checks from the three serialized reports, never guest logs."""
    validate(reports)
    result = reports['outage']
    lines = [
        '## K3s 서버 한 대씩 강제 종료 · Kafka 복구 확인',
        '',
        f"검증 커밋 `{result['commit']}` · Linux 게스트 3대 · 브로커 3대 · 전용 컨트롤러 3대",
        '',
        '| 대상 | KRaft 리더 | etcd 리더 | 첫 작업 | 단절 확인 | 복제 복구 | 중단 중 커밋 → 복귀 후 쓰기 |',
        '| --- | --- | --- | ---: | ---: | ---: | ---: |',
    ]
    for c in result['cycles']:
        node, before, down = c['node'], c['before'], c['whileDown']
        position = down['position']['committed']
        new = c['newWrite']['position']['committed']
        lines.append(
            f"| VM {c['target']} | {before['controller']} → {down['controller']} | "
            f"{node['leaderBefore']} → {node['leaderDuring']} | {c['firstJobMs'] / 1000:.3f}초 | "
            f"{node['notReadyObservedMs'] / 1000:.3f}초 | {c['restoredMs'] / 1000:.3f}초 | "
            f"{position} → {new} |")
    lines += [
        '',
        f"두 토픽의 ISR 3 → 2 → 3 · 로그 {result['records']}건 · 판정 {result['events']:,}건 · "
        f"파일 {result['verifiedObjects']}개 · 최종 미처리 0건",
        '',
        '첫 작업은 종료 확인 후 접수부터 저장·커밋까지, 단절 확인은 종료 시작부터 Kubernetes의 Unknown 관측까지다. '
        '복제 복구는 재부팅 요청부터 두 ISR과 컨트롤러의 복귀 확인까지다. 서비스 중단 시간과 구분한다.',
        '',
        '한 호스트의 VM을 한 대씩 종료했다. 워커·DB·객체 저장소는 VM 밖에서 계속 실행했다.',
    ]
    return '\n'.join(lines)


if __name__ == '__main__':
    if not sys.stdout.isatty():
        sys.stdout.reconfigure(encoding='utf-8')
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    args = parser.parse_args()
    print(summary(load(args.directory)))

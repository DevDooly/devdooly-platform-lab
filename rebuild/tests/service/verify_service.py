"""Offline cross-check of all three outages against the independently recorded inputs."""
import json
from pathlib import Path
import re
import sys

from machine import check
from verify import ALL, expected_logs, positive, proof, required, server, stage


def snapshot(row, logs, active, count, owner, generation, leader=None):
    proof(row, logs[count])
    check(row['apis'] == active, 'Missing API')
    check(row['worker'] == {'owner': owner, 'generation': generation}, 'Unexpected promotion')
    db = row['storage']
    check(db['synced'] == active and db['garageUp'] == active, 'Storage membership')
    check(len(db['applied']) == len(active) and min(db['applied']) > 0, 'SQL position')
    stage(row['kafka'], active, count, leader)


def validate(report):
    check(report['kind'] == 'k3s-service-node-loss' and report['schemaVersion'] in (1, 2), 'Schema')
    check(re.fullmatch('[0-9a-f]{40}', report['commit']), 'Source')
    logs = expected_logs(fleet=report['schemaVersion'] == 2)
    check([c['target'] for c in report['cycles']] == ALL, 'Expected all three power cuts')
    snapshot(report['baseline'], logs, ALL, 3, 1, 1)
    for c in report['cycles']:
        target = c['target']
        successor = target % 3 + 1
        n = 3 * target
        node = c['node']
        check(c['replicatedControlBlocks'] == target, 'Missing control blocks')
        active = server(node, target)
        required(node, 'samePodClaims', 'sameDirectories')
        positive(c, 'firstJobMs', 'promotionObservedMs', 'restoredMs')
        check(len(c['submitAttempts']) == 3 and all(type(n) is int and n > 0 for n in c['submitAttempts']),
              'Submission attempts')
        held = node['offThroughBothJobsMs']
        check(held > max(c['firstJobMs'], c['promotionObservedMs'], node['notReadyObservedMs']),
              'Rebooted too soon')
        check(node['rejoinedMs'] <= c['restoredMs'], 'Recovery time')
        snapshot(c['before'], logs, ALL, n, target, target, target)
        snapshot(c['during'], logs, active, n + 2, successor, target + 1)
        snapshot(c['recovered'], logs, ALL, n + 2, successor, target + 1)
        snapshot(c['newWrite'], logs, ALL, n + 3, successor, target + 1)
        check(min(c['recovered']['storage']['applied']) >= min(c['during']['storage']['applied']),
              'Returned SQL node behind')
        client = c['client']
        positive(client, 'successful', 'failedAttempts', 'firstSuccessMs', 'longestRequestMs', 'maxGapMs')
        check(0 <= client['failed'] and client['failedAttempts'] > client['failed'], 'Client counters')
        check(client['firstSuccessMs'] < client['lastSuccessMs'] <= held and
              client['lastSuccessMs'] > node['notReadyObservedMs'], 'Read timing')


if __name__ == '__main__':
    report = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
    validate(report)
    print('## Whole service — three K3s guest outages')
    print('|VM|Off (ms)|Worker observed (ms)|First job (ms)|Recovery (ms)|Read OK / failed|Failed attempts|')
    print('|---|---:|---:|---:|---:|---:|---:|')
    for row in report['cycles']:
        read = row['client']
        print(f"|{row['target']}|{row['node']['offThroughBothJobsMs']}|{row['promotionObservedMs']}|"
              f"{row['firstJobMs']}|{row['restoredMs']}|{read['successful']} / {read['failed']}|"
              f"{read['failedAttempts']}|")

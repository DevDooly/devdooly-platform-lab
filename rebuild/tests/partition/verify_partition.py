"""Validate published evidence offline. Derive per-job totals and ordered Kafka digests independently."""
from datetime import datetime
import json
from pathlib import Path
import re
import sys

from machine import check
from verify import ALL, expected_logs, positive, required
from verify_service import snapshot
from wire import DIRECTIONS


def validate(report):
    check(report['kind'] == 'k3s-network-partition' and report['schemaVersion'] == 1, 'Wrong schema')
    check(re.fullmatch('[0-9a-f]{40}', report['commit']), 'Missing commit')
    check(datetime.fromisoformat(report['recordedAt']).tzinfo, 'Missing timezone')
    check(re.fullmatch('[0-9a-f]{64}', report['app']['jarSha256']), 'Invalid application digest')
    check(report['kafkaLayout']['nodes'] == [
        {'node': i, 'broker': i, 'controller': 100 + i} for i in ALL], 'Unexpected layout')
    check([c['target'] for c in report['cycles']] == ALL, 'Expected each guest as minority')
    logs = expected_logs(fleet=True)
    for c in report['cycles']:
        i = c['target']
        n, owner = i * 3, i % 3 + 1
        alive = [j for j in ALL if i != j]
        snapshot(c['before'], logs, ALL, n, i, i, i)
        snapshot(c['during'], logs, alive, n + 2, owner, i + 1)
        snapshot(c['recovered'], logs, ALL, n + 2, owner, i + 1)
        snapshot(c['newWrite'], logs, ALL, n + 3, owner, i + 1)
        check(c['retriedRunId'] == f'synthetic-v3-seed-42-job-aftercut{i}', 'Wrong retry')
        required(c, 'sameBootsAndNodes')
        check(c['paths'] == [[1] * 6, [int(i not in edge) for edge in DIRECTIONS], [1] * 6],
              'Expected two-way split and full return')
        for key, count in [('drops', 4), ('submitAttempts', 3)]:
            check(len(c[key]) == count and all(type(x) is int and x > 0 for x in c[key]), key)
        positive(c, 'fencedMs', 'successorObservedMs', 'firstJobMs',
                 'unknownObservedMs', 'partitionMs', 'reconciledMs')
        check(c['fencedMs'] <= c['successorObservedMs'] <= c['firstJobMs'] <=
              c['unknownObservedMs'] < c['partitionMs'], 'Observation outside the split')
        m = c['minority']
        required(m, 'etcdNoAck', 'etcdMarkerAbsent')
        check(len(m['voterStates']) == 2 and all(v in ('no-leader', 'unavailable')
              for v in m['voterStates']) and m['etcdError'], 'Missing voter observations')
        check(m['sqlErrors'] == [1047, 1047] and m['submitRejected'] in ('WSREP', 'DB_UNAVAILABLE'), 'Missing SQL fence')
        check(m['brokerNoAck'] in ('TimeoutException', 'NotEnoughReplicasException',
              'NotEnoughReplicasAfterAppendException', 'NotLeaderOrFollowerException',
              'NetworkException', 'LeaderNotAvailableException', 'RequestTimedOutException'), 'Broker fence')
        check(m['garagePut'] in ('500', '503', '504', 'timeout') and m['garageReads'] == [404] * 3,
              'Minority object may be visible')
        a = c['majority']
        required(a, 'markerReadBack')
        check(a['etcdLeader'] in alive and a['returnedApplied'] >= a['applied'] > 0, 'etcd mismatch')
        check(a['metadataReplicas'] == 2 and a['blocks'] == i, 'Missing control writes')
        check(min(c['recovered']['storage']['applied']) >= min(c['during']['storage']['applied']),
              'SQL node behind')


if __name__ == '__main__':
    data = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
    validate(data)
    print('## Network partition on three live K3s guests')
    print('|Isolated|SQL rejection|Kafka no ack|S3 PUT|Partition ms|Reconciled ms|Rows|')
    print('|---|---|---|---|---:|---:|---:|')
    for row in data['cycles']:
        m = row['minority']
        print(f"|{row['target']}|{m['sqlErrors']}|{m['brokerNoAck']}|{m['garagePut']}|"
              f"{row['partitionMs']}|{row['reconciledMs']}|{row['newWrite']['events']}|")

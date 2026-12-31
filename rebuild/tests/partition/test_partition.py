"""Reject one-way cuts, stale ownership and false success even with unchanged totals."""
import copy
import json
from pathlib import Path
import unittest

from unittest.mock import Mock, patch

from probes import local
from verify_partition import validate
from wire import DIRECTIONS, rules


class PartitionTest(unittest.TestCase):
    def test_status_must_come_from_inside_the_container(self):
        lab = Mock()
        lab.ssh.side_effect = ['a'*64, '', 'ERROR 1047 (08S01) WSREP unavailable\nLAB_PROBE_EXIT=1',
                               'b'*64, '', 'incomplete']
        self.assertEqual(local(lab, 1, 'sql', 'mariadb'), (1, 'ERROR 1047 (08S01) WSREP unavailable'))
        with patch('probes.wait_for', side_effect=lambda name, fn, *_: fn()):
            with self.assertRaises(RuntimeError):
                local(lab, 1, 'sql', 'mariadb')
        self.assertEqual(sum('/bin/sh' in c.args for c in lab.ssh.call_args_list), 2)

    def test_rules(self):
        for target in (1, 2, 3):
            body = rules(target).decode()
            self.assertEqual(body.count('counter drop'), 4)
            self.assertIn('hook forward', body)
            for i, j in DIRECTIONS:
                self.assertEqual(f'iifname "labk3stap{i}" oifname "labk3stap{j}"' in body,
                                 target in (i, j))
        for invalid in [True, 4, '1', 0, None]:
            with self.assertRaises(RuntimeError):
                rules(invalid)

    def test_reject_inconsistent_reports(self):
        # Use the existing service snapshots only as a unit-test fixture.
        # No fixture is emitted or accepted by the live runner.
        fixture = Path(__file__).resolve().parents[2] / 'docs/evidence/fleet/k3s-service/service.json'
        report = json.loads(fixture.read_text(encoding='utf-8'))
        report.update(kind='k3s-network-partition', schemaVersion=1)
        for c in report['cycles']:
            i = c['target']
            c.update(paths=[[1]*6, [int(i not in edge) for edge in DIRECTIONS], [1]*6],
                     drops=[1]*4, partitionMs=500000, successorObservedMs=100, fencedMs=50,
                     unknownObservedMs=200000, reconciledMs=500, sameBootsAndNodes=True,
                     retriedRunId=f'synthetic-v3-seed-42-job-aftercut{i}',
                     minority=dict(etcdNoAck=True, etcdMarkerAbsent=True, submitRejected='WSREP',
                                   brokerNoAck='TimeoutException', sqlErrors=[1047, 1047],
                                   garagePut='503', garageReads=[404]*3),
                     majority=dict(etcdLeader=i % 3 + 1, applied=2, returnedApplied=3,
                                   markerReadBack=True, metadataReplicas=2, blocks=i))
        validate(report)
        for path, value in [
                (('paths', 1, 0), 1), (('drops', 2), 0), (('sameBootsAndNodes',), False),
                (('minority', 'etcdNoAck'), False), (('majority', 'returnedApplied'), 1),
                (('minority', 'sqlErrors', 1), 0), (('minority', 'garageReads', 0), 200),
                (('minority', 'brokerNoAck'), 'ack'), (('during', 'worker', 'owner'), 1),
                (('recovered', 'worker', 'generation'), 3), (('recovered', 'logSha256'), '0'*64),
                (('newWrite', 'integrity', 'uniqueSuccessIds'), 89999),
                (('newWrite', 'integrity', 'uniqueSequences'), 119999),
                (('newWrite', 'kafka', 'position', 'lag'), 1)]:
            with self.subTest(path=path):
                bad = copy.deepcopy(report)
                node = bad['cycles'][0]
                for key in path[:-1]:
                    node = node[key]
                node[path[-1]] = value
                with self.assertRaises(RuntimeError):
                    validate(bad)

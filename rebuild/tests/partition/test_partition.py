"""Reject one-way cuts, stale ownership and false success even with unchanged totals."""
import copy
import json
from pathlib import Path
import unittest

from unittest.mock import Mock

from observers import observer, receipt, signal
from verify_partition import validate
from wire import DIRECTIONS, rules


class PartitionTest(unittest.TestCase):
    def test_local_receipt_requires_a_recognized_refusal(self):
        lab = Mock()
        for status in ('ACCEPTED', 'AMBIGUOUS', 'UNKNOWN', 'NO_VIEW', 'anything'):
            lab.ssh.return_value = status
            with self.assertRaises(RuntimeError):
                receipt(lab, 1, 'submit', ['WSREP', 'DB_UNAVAILABLE'])
        with self.assertRaises(RuntimeError):
            signal(lab, 1, 'other')
        for i in (1, 2, 3):
            spec = observer(i)['spec']
            self.assertEqual(spec['restartPolicy'], 'Never')
            self.assertEqual(spec['nodeSelector']['kubernetes.io/hostname'], f'lab-{i}')
            self.assertFalse(spec['automountServiceAccountToken'])
            for container in spec['containers']:
                self.assertEqual(container['env'][0]['value'], str(i))
                self.assertFalse(container['securityContext']['allowPrivilegeEscalation'])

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
                     minority=dict(voterStates=['no-leader', 'unavailable'], etcdError='deadline exceeded',
                                   etcdNoAck=True, etcdMarkerAbsent=True, submitRejected='WSREP',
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

"""Mutation tests against a committed VM run. Mutated copies never leave memory."""
from copy import deepcopy
import unittest

from verify import REBUILD, expected_logs, load, proof, summary, validate


class Evidence(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.reports = load(REBUILD / 'docs/evidence/k3s-nodes')

    def test_three_real_incidents(self):
        validate(self.reports)

    def test_actions_summary_only_describes_verified_observations(self):
        body = summary(self.reports)
        self.assertEqual(body.count('| VM '), 3)
        self.assertIn(self.reports['outage']['commit'], body)
        self.assertIn('4,096건', body)
        for row in self.reports['outage']['cycles']:
            self.assertIn(f"{row['restoredMs'] / 1000:.3f}초", body)
        copy = deepcopy(self.reports)
        copy['outage']['cycles'][0]['metadata']['markerReplicas'] = 1
        with self.assertRaises(RuntimeError):
            summary(copy)

    def test_refuse_mixed_or_partial_reports(self):
        for doc, field, value in [
            ('quorum', 'independentKernels', 1),
            ('quorum', 'markerPreserved', False),
            ('quorum', 'returnedApplied', 1),
            ('placement', 'commit', 'x' * 40),
            ('placement', 'recordedAt', '2020-01-01T00:00:00+00:00'),
            ('placement', 'jarSha256', 'x' * 64),
            ('outage', 'records', 11),
            ('outage', 'events', 4095),
            ('outage', 'logSha256', 'x' * 64),
            ('outage', 'verifiedObjects', 35),
            ('outage', 'sameWorkerSession', False),
            ('outage', 'sameTopicIds', False),
            ('outage', 'cycles', self.reports['outage']['cycles'][:2]),
        ]:
            with self.subTest(doc=doc, field=field):
                copy = deepcopy(self.reports)
                copy[doc][field] = value
                with self.assertRaises(RuntimeError):
                    validate(copy)

    def test_each_incident_proves_loss_progress_and_recovery(self):
        for n, original in enumerate(self.reports['outage']['cycles']):
            target = original['target']
            for field, value in [
                ('target', self.reports['outage']['cycles'][(n + 1) % 3]['target']),
                ('node.cut', 'delete Pod'),
                ('node.unreachable', False),
                ('node.leaderDuring', target),
                ('node.crossApiWriteRead', False),
                ('node.sameNodeIds', False),
                ('node.sameEtcdIds', False),
                ('node.rebootedOnlyTarget', False),
                ('node.samePodClaims', False),
                ('node.sameDirectories', False),
                ('node.offThroughBothJobsMs', original['node']['notReadyObservedMs']),
                ('before.offsets.leader', target % 3 + 1),
                ('immediate.controller', 100 + target),
                ('immediate.data.isr', [1, 2, 3]),
                ('immediate.position.committed', original['before']['position']['committed']),
                ('metadata.markerReplicas', 1),
                ('metadata.committed', original['metadata']['observedBeforeWrite']),
                ('metadata.activeEnds', [0, 0]),
                ('whileDown.offsets.minIsr', 1),
                ('whileDown.data.uncleanElection', True),
                ('whileDown.offsets.isr', [target]),
                ('whileDown.position.lag', 1),
                ('whileDown.data.leader', target),
                ('returnedEnd', original['metadata']['committed'] - 1),
                ('recovered.data.replicaLag', {str(target): 1}),
                ('recovered.offsets.isr', original['node']['survivors']),
                ('readFromReturned.data.leader', target % 3 + 1),
                ('recoveredProof.logSha256', '0' * 64),
                ('newWrite.offsets.leader', target % 3 + 1),
                ('newWriteProof.verifiedObjects', 0),
            ]:
                with self.subTest(round=n, field=field):
                    copy = deepcopy(self.reports)
                    obj = copy['outage']['cycles'][n]
                    *path, last = field.split('.')
                    for key in path:
                        obj = obj[key]
                    obj[last] = value
                    with self.assertRaises(RuntimeError):
                        validate(copy)

    def test_fleet_prefix_and_integrity(self):
        logs = expected_logs(fleet=True)
        self.assertEqual(len(set(p['logSha256'] for p in logs.values())), 12)
        for n, expected in logs.items():
            self.assertEqual(expected['events'], 20000 * n)
            self.assertEqual(expected['integrity']['duplicateInputs'], 2000 * n)
            for field in expected['integrity']:
                copy = deepcopy(expected)
                copy['integrity'][field] -= 1
                with self.assertRaises(RuntimeError):
                    proof(copy, expected)

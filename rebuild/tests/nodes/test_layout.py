"""Offline contract tests. The GitHub VM run supplies the actual observations."""
import unittest
from unittest.mock import patch
from machine import NODES, name
from manifests import ROLES, IMAGE, key, objects, service, uid
from kafka_lab import placements


class Layout(unittest.TestCase):
    def setUp(self):
        self.roles = [(role, i) for role in ROLES for i in NODES]
        self.endpoints = {key(r, i): f'10.43.1.{n}' for n, (r, i) in enumerate(self.roles, 10)}
        self.voters = {n: str(n) * 22 for n in NODES}
        self.resources = {key(r, i): objects(r, i, self.endpoints, 'c' * 22, self.voters)
                          for r, i in self.roles}

    def test_unique_data_paths_and_single_role_placement(self):
        self.assertEqual(len({item[0]['spec']['local']['path'] for item in self.resources.values()}), 6)
        for role, i in self.roles:
            title = key(role, i)
            volume, claim, stateful = self.resources[title]
            self.assertEqual(volume['spec']['claimRef'], {'name': title, 'namespace': 'kafka-lab'})
            self.assertEqual(claim['spec']['volumeName'], title)
            terms = volume['spec']['nodeAffinity']['required']['nodeSelectorTerms']
            self.assertEqual(terms[0]['matchExpressions'][0]['values'], [name(i)])
            pod = stateful['spec']['template']['spec']
            self.assertEqual(pod['nodeSelector']['kubernetes.io/hostname'], name(i))
            self.assertEqual(pod['volumes'][0]['persistentVolumeClaim']['claimName'], title)
            constraint = pod['affinity']['podAntiAffinity']['requiredDuringSchedulingIgnoredDuringExecution'][0]
            self.assertEqual(constraint['labelSelector']['matchLabels'], {'lab-role': role})
            self.assertEqual(stateful['spec']['serviceName'], 'kafka-peers')
            self.assertEqual(pod['containers'][0]['image'], IMAGE)
            self.assertEqual(pod['containers'][0]['imagePullPolicy'], 'Never')
            self.assertFalse(pod['automountServiceAccountToken'])

    def test_service_routes_and_quorum(self):
        seeds = set()
        for role, i in self.roles:
            title = key(role, i)
            spec = self.resources[title][2]['spec']['template']
            route = service(role, i)['spec']
            self.assertEqual(route['selector'], spec['metadata']['labels'])
            self.assertEqual(route['type'], 'ClusterIP')
            env = {item['name']: item['value'] for item in spec['spec']['containers'][0]['env']}
            cfg = dict(row.split('=', 1) for row in env['LAB_PROPERTIES'].splitlines())
            self.assertEqual(cfg['process.roles'], role)
            self.assertEqual(int(cfg['node.id']), uid(role, i))
            self.assertEqual(cfg['min.insync.replicas'], '2')
            self.assertEqual(cfg['unclean.leader.election.enable'], 'false')
            self.assertIn(self.endpoints[title], cfg['advertised.listeners'])
            seeds.add(cfg['controller.quorum.bootstrap.servers'])
            self.assertEqual(env['LAB_VOTERS'].count('@'), 3 if role == 'controller' else 0)
        self.assertEqual(len(seeds), 1)

    def test_duplicate_service_rejected(self):
        self.endpoints['broker-1'] = self.endpoints['controller-101']
        with self.assertRaises(RuntimeError):
            objects('broker', 1, self.endpoints, 'x' * 22, self.voters)

    def test_reject_moved_pod_even_if_ready(self):
        pods, claims = {}, {}
        for title, (_, claim, sts) in self.resources.items():
            claim['metadata']['uid'] = title
            claim['status'] = {'phase': 'Bound'}
            claims[title] = claim
            pod = sts['spec']['template']
            pod['metadata'].update(uid=title, ownerReferences=[{'kind': 'StatefulSet'}])
            pod['spec']['nodeName'] = pod['spec']['nodeSelector']['kubernetes.io/hostname']
            pod['status'] = {'phase': 'Running', 'conditions': [{'type': 'Ready', 'status': 'True'}]}
            pods[title + '-0'] = pod
        with patch('kafka_lab.resources', side_effect=lambda lab, via, res: pods if res == 'pods' else claims):
            self.assertEqual(len(placements(None, 1)), 6)
            pods['broker-1-0']['spec']['nodeName'] = name(2)
            with self.assertRaisesRegex(RuntimeError, 'Placement'):
                placements(None, 1)


if __name__ == '__main__':
    unittest.main()

import unittest
from machine import NODES, name
from storage_spec import IMAGES, START, config, objects


class Layout(unittest.TestCase):
    def test_volumes_and_placement(self):
        paths = set()
        for role in IMAGES:
            for i in NODES:
                pv, claim, app = objects(role, i)
                paths.add(pv['spec']['local']['path'])
                self.assertEqual(claim['spec']['volumeName'], pv['metadata']['name'])
                pod = app['spec']['template']['spec']
                self.assertEqual(pod['nodeSelector']['kubernetes.io/hostname'], name(i))
                self.assertEqual(pod['volumes'][0]['persistentVolumeClaim']['claimName'], claim['metadata']['name'])
                self.assertFalse(pod['automountServiceAccountToken'])
        self.assertEqual(len(paths), 6)

    def test_single_bootstrap_and_quorum(self):
        self.assertEqual(START.count('--wsrep-new-cluster'), 1)
        self.assertIn('if [[ "$ORDINAL" == 1 ]]', START)
        self.assertIn('--wsrep-start-position=', START)
        self.assertIn('replication_factor=3', config(2, 'example'))
        self.assertIn('consistency_mode="consistent"', config(2, 'example'))

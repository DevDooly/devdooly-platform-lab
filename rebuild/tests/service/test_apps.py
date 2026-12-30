import unittest

from app_spec import application
from machine import NODES, name


class Applications(unittest.TestCase):
    def test_role_separation(self):
        migrators = []
        for i in NODES:
            for role in ('api', 'worker'):
                spec = application(role, i, '10.43.0.17')['spec']['template']['spec']
                self.assertEqual(spec['nodeSelector']['kubernetes.io/hostname'], name(i))
                self.assertFalse(spec['automountServiceAccountToken'])
                main, *other = spec['containers']
                credentials = [r['secretRef']['name'] for r in main['envFrom']]
                self.assertIn('db-login', credentials)
                if '--spring.flyway.enabled=true' in main['command']:
                    migrators.append((i, role))
                if role == 'api':
                    self.assertNotIn('s3-login', credentials)
                    self.assertFalse(other)
                else:
                    self.assertIn('s3-login', credentials)
                    self.assertIn('bind=127.0.0.1', other[0]['command'][1])
                    self.assertEqual('TCP4:10.43.0.17:9092', other[0]['command'][2])
        self.assertEqual(migrators, [(1, 'api')])

    def test_refuse_external_seed(self):
        with self.assertRaises(RuntimeError):
            application('worker', 1, '203.0.113.9')

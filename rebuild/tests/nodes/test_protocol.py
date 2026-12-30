"""A child request can never initiate a second concurrent outage or skip the recovery check."""
import unittest
from unittest.mock import Mock
from kafka_lab import Channel
from verify import expected_logs


class Protocol(unittest.TestCase):
    def test_one_expected_message(self):
        channel = Channel(None)
        channel.receive = Mock(return_value={'op': 'cut', 'target': 3})
        self.assertEqual(channel.expect('cut', [3]), 3)

    def test_reject_wrong_target_operation_and_extra_parameters(self):
        channel = Channel(None)
        for request in ({'op': 'cut', 'target': 2}, {'op': 'cut', 'target': True},
                        {'op': 'cut', 'target': '1'}, {'op': 'cut', 'target': 1, 'pid': 100},
                        {'op': 'restart', 'target': 1}, {'op': 'prepare', 'target': 1}):
            with self.subTest(request=request):
                channel.receive = Mock(return_value=request)
                with self.assertRaises(RuntimeError):
                    channel.expect('cut', [1])

    def test_log_prefixes_match_baseline_and_fixed_plan(self):
        logs = expected_logs()
        self.assertEqual(len({v['logSha256'] for v in logs.values()}), 12)
        self.assertEqual(logs[3]['logSha256'], '01102d7c5c7258b206ef97178ab26dae1a61a3995ca9f3f406cb97ac5f21e324')
        self.assertEqual([logs[key]['events'] for key in [3, 6, 9, 12]], [1024, 2048, 3072, 4096])
        self.assertEqual(logs[12]['verifiedObjects'], 36)

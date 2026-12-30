"""Regression checks for the public JMH report. Keep CPU scores out of pass/fail thresholds."""
import copy
import unittest

from measure import CASES, PREFIX, SETTINGS, summarize


def records():
    return [
        {**SETTINGS, "jdkVersion": "21.0.1", "vmName": "fixture", "vmVersion": "fixture",
         "benchmark": PREFIX + algorithm, "params": {"size": str(size), "shape": shape},
         "primaryMetric": {"scoreUnit": "us/op", "rawData": [[1.] * 5 for _ in range(3)],
                           "score": 1., "scoreError": 0.}}
        for algorithm, shape, size in sorted(CASES)
    ]


class MeasurementTest(unittest.TestCase):
    def test_incomplete_or_duplicate(self):
        rows = records()
        for broken in (rows[:-1], rows + rows[:1], rows[1:] + rows[-1:]):
            with self.assertRaises(ValueError):
                summarize(broken)

    def test_incompatible_settings(self):
        rows = records()
        for delta in ({"forks": 1}, {"warmupIterations": 1}, {"threads": 2}, {"jdkVersion": "17.0.1"}):
            with self.assertRaises(ValueError):
                summarize([{**rows[0], **delta}, *rows[1:]])

    def test_unreliable_numbers(self):
        rows = records()
        for delta in ({"score": 5}, {"scoreUnit": "ms/op"}, {"scoreError": float("inf")},
                      {"rawData": [[1.] * 5]}, {"rawData": [[1.] * 4 + [float("nan")]] * 3}):
            copy_rows = copy.deepcopy(rows)
            copy_rows[0]["primaryMetric"].update(delta)
            with self.assertRaises(ValueError):
                summarize(copy_rows)


if __name__ == "__main__":
    unittest.main()

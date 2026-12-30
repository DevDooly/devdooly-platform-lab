import test from 'node:test';
import assert from 'node:assert/strict';
import { loadReports, verify } from './verify.mjs';

test('published HA observations agree', () => verify(loadReports()));
for (const [name, corrupt] of [
  [
    'offsets topic accepts one replica',
    (r) => {
      r.baseline.stage.offsets.minIsr = 1;
    },
  ],
  [
    'offline broker still present',
    (r) => {
      r.failover.cases[0].whileDown.brokers.push(1);
    },
  ],
  [
    'unchanged offsets leader',
    (r) => {
      const c = r.failover.cases[1];
      c.replacement = c.target;
    },
  ],
  [
    'consumer never committed during fault',
    (r) => {
      r.failover.cases[0].whileDown.position.committed = 1;
    },
  ],
  [
    'lagging replica claimed as recovered',
    (r) => {
      r.failover.cases[0].recovered.data.replicaLag[1] = 8;
    },
  ],
  [
    'timeout interpreted as ISR rejection',
    (r) => {
      r.durability.blocked.rejection = 'TimeoutException';
    },
  ],
  [
    'stale lag during rejected writes',
    (r) => {
      r.durability.blocked.lag = 0;
    },
  ],
  [
    'unconfirmed controller catch-up',
    (r) => {
      r.durability.controller.returnedVoterEnd = 0;
    },
  ],
  [
    'lost original job',
    (r) => {
      r.durability.sameJobAndSource = false;
    },
  ],
  [
    'different log with the same count',
    (r) => {
      r.durability.logSha256 = '0'.repeat(64);
    },
  ],
]) {
  test('reject ' + name, () => {
    const reports = loadReports();
    corrupt(reports);
    assert.throws(() => verify(reports), assert.AssertionError);
  });
}

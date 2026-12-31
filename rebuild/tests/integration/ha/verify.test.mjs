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
    'replacement reused the old volume',
    (r) => {
      r.replacement.newDirectory = false;
    },
  ],
  [
    'unverified empty disk',
    (r) => {
      r.replacement.verifiedEmptyVolume = false;
    },
  ],
  [
    'wrong broker serving the rebuilt log',
    (r) => {
      r.replacement.rebuilt.data.leader = 3;
    },
  ],
  [
    'different log on the new leader',
    (r) => {
      r.replacement.rebuiltHash = '1'.repeat(64);
    },
  ],
  [
    'work had already been acknowledged before killing the worker',
    (r) => {
      r.handoff.before.position = { committed: 3, end: 3, lag: 0 };
    },
  ],
  [
    'worker remained in the same generation',
    (r) => {
      r.handoff.finalGeneration = 2;
    },
  ],
  [
    'completion only observed after restart',
    (r) => {
      r.handoff.whileDown = r.handoff.recovered;
    },
  ],
  [
    'replay appended the pending message again',
    (r) => {
      r.handoff.whileDown.position = { committed: 4, end: 4, lag: 0 };
    },
  ],
  [
    'changed outcome timestamps',
    (r) => {
      r.handoff.sameCompletionTimestamps = false;
    },
  ],
  [
    'missing existing file',
    (r) => {
      r.handoff.preservedObjects--;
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

for (const survivor of [1, 2, 3]) {
  test('validate the ISR boundary for surviving broker ' + survivor, () => {
    const data = loadReports();
    const { firstLoss, blocked, resumed } = data.durability;
    const [first, second] = [1, 2, 3].filter((id) => id !== survivor);
    for (const [s, ids] of [
      [firstLoss, [survivor, second]],
      [blocked, [survivor]],
      [resumed, [survivor, first]],
    ]) {
      s.brokers = ids.sort();
      for (const t of [s.data, s.offsets]) {
        t.isr = [...s.brokers];
        t.leader = survivor;
        t.replicaLag = Object.fromEntries(s.brokers.map((n) => [n, 0]));
      }
    }
    verify(data);
    blocked.offsets.isr = [first];
    assert.throws(() => verify(data), assert.AssertionError);
  });
}

test('reject missing, duplicate or reordered verdicts even at the same row count', async () => {
  const { verifyJob, verifyCounts, sample } = await import('./fleet.mjs');
  const { readFileSync } = await import('node:fs');
  const { gunzipSync } = await import('node:zlib');
  const dir = new URL('../../../apps/lab-web/scripts/', import.meta.url);
  const rows = JSON.parse(gunzipSync(readFileSync(new URL('fleet.json.gz', dir)))).outcomes;
  const job = JSON.parse(readFileSync(new URL('recording.json', dir))).responses[
    'jobs/observation'
  ].items.find((row) => row.id === sample);
  verifyJob(job, rows);
  assert.throws(() => verifyJob(job, rows.slice(0, -1)));
  assert.throws(() => verifyJob({ ...job, sourceHash: '0'.repeat(64) }, rows));
  const first = rows[0];
  rows[0] = rows[1];
  assert.throws(() => verifyJob(job, rows));
  rows[1] = first;
  assert.throws(() => verifyJob(job, rows));
  const counts = {
    jobs: 1,
    uniqueSequences: 20000,
    success: 15000,
    uniqueSuccessIds: 15000,
    failed: 3000,
    duplicateInputs: 2000,
  };
  verifyCounts(counts, 1);
  for (const field in counts) assert.throws(() => verifyCounts({ ...counts, [field]: counts[field] - 1 }, 1));
});

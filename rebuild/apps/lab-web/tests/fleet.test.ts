import assert from 'node:assert/strict';
import { test } from 'node:test';
import baseline from '../../../docs/evidence/fleet/kafka/baseline.json' with { type: 'json' };
import failover from '../../../docs/evidence/fleet/kafka/failover.json' with { type: 'json' };
import durability from '../../../docs/evidence/fleet/kafka/durability.json' with { type: 'json' };
import replacement from '../../../docs/evidence/fleet/kafka/replacement.json' with { type: 'json' };
import handoff from '../../../docs/evidence/fleet/kafka/handoff.json' with { type: 'json' };

type Proof = Pick<typeof baseline, 'records' | 'events' | 'integrity' | 'verifiedObjects' | 'logSha256'>;

function checkProof(report: Proof, jobs: number) {
  assert.equal(report.records, jobs);
  assert.equal(report.events, jobs * 20_000);
  assert.equal(report.verifiedObjects, 3 * jobs);
  assert.deepEqual(report.integrity, {
    jobs,
    uniqueSequences: jobs * 20_000,
    success: jobs * 15_000,
    uniqueSuccessIds: jobs * 15_000,
    failed: jobs * 3_000,
    duplicateInputs: jobs * 2_000,
  });
  assert.match(report.logSha256, /^[a-f0-9]{64}$/);
}

test('five Kafka runs finish with the same ordered log and one verdict per fleet input', () => {
  for (const report of [baseline, failover, durability, replacement, handoff]) {
    assert.equal(report.schemaVersion, 2);
    assert.equal(report.logSha256, baseline.logSha256);
    assert.equal(report.jarSha256, baseline.jarSha256);
    checkProof(report, 3);
  }
  assert.equal(failover.cases.length, 2);
  for (const [index, c] of failover.cases.entries()) {
    checkProof(c.whileDownProof, index + 2);
    assert.deepEqual(c.whileDown.position, c.recovered.position);
    assert.equal(c.recovered.position.lag, 0);
    for (const topic of ['data', 'offsets'] as const) {
      assert.equal(c.whileDown[topic].isr.length, 2);
      assert.equal(c.recovered[topic].isr.length, 3);
    }
  }
  assert.equal(durability.blocked.newOutcomes, 0);
  assert.equal(replacement.beforeHash, replacement.rebuiltHash);
});

test('replaying the pending offset and resubmitting the completed ID preserve all persisted outcomes', () => {
  assert.equal(handoff.retriedRunId, 'synthetic-v3-seed-42-job-base3');
  assert.equal(handoff.sameOutcomes && handoff.sameCompletionTimestamps, true);
  assert.equal(handoff.beforeHash, handoff.logSha256);
  assert.deepEqual(handoff.before.position, { committed: 2, end: 3, lag: 1 });
  assert.deepEqual(handoff.whileDown.position, { committed: 3, end: 3, lag: 0 });
  assert.deepEqual(handoff.recovered.position, handoff.whileDown.position);
});

import partition from '../../../docs/evidence/fleet/partition/partition.json' with { type: 'json' };
import assert from 'node:assert/strict';
import { test } from 'node:test';
import baseline from '../../../docs/evidence/fleet/kafka/baseline.json' with { type: 'json' };
import failover from '../../../docs/evidence/fleet/kafka/failover.json' with { type: 'json' };
import durability from '../../../docs/evidence/fleet/kafka/durability.json' with { type: 'json' };
import replacement from '../../../docs/evidence/fleet/kafka/replacement.json' with { type: 'json' };
import handoff from '../../../docs/evidence/fleet/kafka/handoff.json' with { type: 'json' };
import nodes from '../../../docs/evidence/fleet/k3s-nodes/outage.json' with { type: 'json' };
import service from '../../../docs/evidence/fleet/k3s-service/service.json' with { type: 'json' };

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

test('two independent K3s clusters retain identical log prefixes through all six guest outages', () => {
  for (const result of [nodes, service]) {
    assert.equal(result.schemaVersion, 2);
    assert.deepEqual(result.cycles.map((c) => c.target).sort(), [1, 2, 3]);
  }
  assert.equal(nodes.commit, service.commit);
  assert.equal(nodes.jarSha256, baseline.jarSha256);
  assert.match(service.app.jarSha256, /^[0-9a-f]{64}$/);
  checkProof(service.baseline, 3);
  assert.equal(service.baseline.logSha256, baseline.logSha256);
  let previous = service.baseline;
  for (const [index, c] of nodes.cycles.entries()) {
    const s = service.cycles[index];
    const n = 3 + 3 * index;
    assert.equal(c.beforeProof.logSha256, previous.logSha256);
    assert.deepEqual(c.outageProof, c.recoveredProof);
    assert.equal(s.during.worker.generation, s.before.worker.generation + 1);
    assert.notEqual(s.during.worker.owner, s.before.worker.owner);
    assert.deepEqual(s.newWrite.worker, s.during.worker);
    checkProof(c.firstProof, n + 1);
    for (const [a, b, count, online] of [
      [c.beforeProof, s.before, n, 3],
      [c.outageProof, s.during, n + 2, 2],
      [c.recoveredProof, s.recovered, n + 2, 3],
      [c.newWriteProof, s.newWrite, n + 3, 3],
    ] as const) {
      checkProof(a, count);
      checkProof(b, count);
      assert.equal(a.logSha256, b.logSha256);
      assert.deepEqual(b.kafka.position, { committed: count, end: count, lag: 0 });
      assert.equal(b.apis.length, online);
      assert.deepEqual(b.storage.synced, b.apis);
      assert.deepEqual(b.storage.garageUp, b.apis);
      assert.deepEqual(b.kafka.data.isr, b.apis);
      assert.deepEqual(b.kafka.offsets.isr, b.apis);
    }
    previous = s.newWrite;
  }
  checkProof(nodes, 12);
  assert.equal(nodes.logSha256, previous.logSha256);
});

test('a single worker generation advances on each split, with no committed minority marker or extra job', () => {
  assert.equal(partition.kind, 'k3s-network-partition');
  assert.equal(partition.schemaVersion, 1);
  assert.deepEqual(
    partition.cycles.map((c) => c.target),
    [1, 2, 3],
  );
  for (const [i, c] of partition.cycles.entries()) {
    const alive = [1, 2, 3].filter((n) => n !== c.target);
    const other = service.cycles[i];
    assert.equal(c.sameBootsAndNodes, true);
    assert.deepEqual(
      c.paths.map((path) => path.reduce((a, b) => a + b, 0)),
      [6, 2, 6],
    );
    assert.ok(c.drops.length === 4 && c.drops.every((v) => v > 0));
    assert.deepEqual(c.minority.sqlErrors, [1047, 1047]);
    assert.ok(['WSREP', 'DB_UNAVAILABLE'].includes(c.minority.submitRejected));
    assert.equal(c.minority.etcdNoAck && c.minority.etcdMarkerAbsent, true);
    assert.match(c.minority.brokerNoAck, /Exception$/);
    assert.deepEqual(c.minority.garageReads, [404, 404, 404]);
    assert.ok(c.majority.markerReadBack && c.majority.returnedApplied >= c.majority.applied);
    for (const key of ['before', 'during', 'recovered', 'newWrite'] as const) {
      const p = c[key],
        ref = other[key];
      checkProof(p, ref.records);
      assert.equal(p.logSha256, ref.logSha256);
      assert.deepEqual(p.worker, ref.worker);
      assert.equal(p.kafka.position.lag, 0);
      assert.deepEqual(p.kafka.data.isr, key === 'during' ? alive : [1, 2, 3]);
      assert.deepEqual(p.storage.synced, p.apis);
      assert.deepEqual(p.storage.garageUp, p.apis);
    }
  }
});

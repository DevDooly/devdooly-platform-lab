import { test } from 'node:test';
import assert from 'node:assert/strict';
import run from '../../../docs/evidence/k3s-service/service.json' with { type: 'json' };
import placement from '../../../docs/evidence/k3s-service/placement.json' with { type: 'json' };
import storage from '../../../docs/evidence/k3s-service/storage.json' with { type: 'json' };

test('the storage-only drill includes an actual disk check after a new boot', () => {
  const all = [1, 2, 3];
  const alive = all.filter((i) => i !== storage.target);
  assert.deepEqual(storage.during.synced, alive);
  assert.deepEqual(storage.during.garageUp, alive);
  assert.deepEqual(storage.after.synced, all);
  assert.deepEqual(storage.after.garageUp, all);
  assert.equal(storage.node.rebootedOnlyTarget, true);
  assert.equal(storage.sameVolumes, true);
  assert.equal(storage.returnedWrite, true);
  assert.equal(storage.rows, 3);
  assert.equal(storage.objects, 3);
  assert.ok(storage.localBlocksPerNode >= storage.objects);
  assert.deepEqual(storage.garageRepair, ['tables', 'blocks']);
});

test('the service drill preserves work across successive changes of worker ownership', () => {
  assert.equal(run.kind, 'k3s-service-node-loss');
  assert.equal(run.baseline.logSha256, placement.baseline.logSha256);
  assert.equal(run.baseline.events, 1024);
  assert.deepEqual(
    run.cycles.map((c) => c.target),
    [1, 2, 3],
  );
  let last = run.baseline;
  for (const c of run.cycles) {
    const { before, during, recovered, newWrite, node, client, target } = c;
    const alive = [1, 2, 3].filter((i) => i !== target);
    assert.equal(before.logSha256, last.logSha256);
    assert.equal(before.worker.owner, target);
    assert.equal(before.kafka.data.leader, target);
    assert.equal(before.kafka.offsets.leader, target);
    assert.equal(node.leaderBefore, target);
    assert.equal(node.rebootedOnlyTarget, true);
    assert.equal(node.markerPreserved, true);
    assert.deepEqual(node.survivors, alive);
    assert.ok(
      node.offThroughBothJobsMs > Math.max(c.firstJobMs, node.notReadyObservedMs, c.promotionObservedMs),
    );
    assert.ok(client.lastSuccessMs > node.notReadyObservedMs);
    assert.ok(client.successful > 0 && client.failed >= 0 && client.failedAttempts > client.failed);
    assert.equal(during.worker.generation, before.worker.generation + 1);
    assert.ok(alive.includes(during.worker.owner));
    assert.equal(during.events, before.events + 1012);
    assert.equal(during.records, before.records + 2);
    assert.equal(during.logSha256, recovered.logSha256);
    assert.equal(c.replicatedControlBlocks, target);
    assert.equal(c.submitAttempts.length, 3);
    assert.ok(c.submitAttempts.every((n) => Number.isInteger(n) && n >= 1));
    assert.deepEqual(recovered.worker, during.worker);
    assert.deepEqual(newWrite.worker, during.worker);
    for (const row of [before, during, recovered, newWrite]) {
      const members = row === during ? alive : [1, 2, 3];
      assert.deepEqual(row.apis, members);
      assert.deepEqual(row.storage.synced, members);
      assert.deepEqual(row.storage.garageUp, members);
      assert.deepEqual(row.kafka.data.isr, members);
      assert.deepEqual(row.kafka.offsets.isr, members);
      assert.deepEqual(row.kafka.position, { committed: row.records, end: row.records, lag: 0 });
      assert.equal(row.verifiedObjects, 3 * row.records);
    }
    assert.equal(newWrite.records, recovered.records + 1);
    assert.equal(newWrite.events, recovered.events + 12);
    last = newWrite;
  }
  assert.deepEqual([last.records, last.events, last.verifiedObjects], [12, 4096, 36]);
});

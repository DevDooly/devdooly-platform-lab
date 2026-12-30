// Lose the broker and the active JVM after the database commit, with a live standby.
import assert from 'node:assert/strict';
import {
  expected,
  launch,
  objectNames,
  offsets,
  query,
  readObject,
  snapshot,
  startApi,
  until,
  withLab,
} from './fixture.mjs';
import { view, submit, ready, dbState } from './worker-steps.mjs';

const [first, second, last] = Object.keys(expected);
const ownerSql = "SELECT IS_USED_LOCK('devdooly_lab_worker_v1')";
const elapsed = (start) => Math.round(performance.now() - start);

const result = await withLab(async ({ broker, db, controller, jarSha256 }) => {
  const api = await startApi();
  const warm = launch('worker');
  await ready(api, warm, 0, 1);
  await submit(first);
  await ready(api, warm, 1, 1);
  await submit(second);
  await ready(api, warm, 2, 1);
  const baseline = await snapshot(api.get, broker, 2);
  await warm.stop();
  await until('release of first lock', () => query(db, ownerSql) === 'NULL');

  const active = launch('worker', { barrier: 'AFTER_DB_COMMIT' });
  await ready(api, active, 2, 2);
  const original = query(db, ownerSql);
  assert.match(original, /^\d+$/);
  const standby = launch('worker');
  await standby.waitFor('standby present', () => standby.stdout.includes('LAB_WORKER_STANDBY'));
  await submit(last);
  await active.waitFor('database committed before acknowledgement', () =>
    active.stdout.split(/\r?\n/).includes('LAB_BARRIER AFTER_DB_COMMIT ' + last),
  );
  const before = await dbState(api);
  assert.equal(before.outcomes[last].length, 1000);
  const job = before.jobs.find((j) => j.id === last);
  assert.ok(job.completedAt && !job.exportedAt);
  const originals = new Map(objectNames().map((key) => [key, readObject(key)]));
  assert.equal(originals.size, 7);
  assert.ok(originals.has(last + '/raw.ndjson'));
  const cut = offsets(broker);
  assert.deepEqual(cut, { committed: 2, end: 3, lag: 1 });
  const identity = controller.identity();
  assert.equal(query(db, ownerSql), original);
  assert.ok(!standby.exited && !standby.stdout.includes('LAB_WORKER_ACTIVE'));

  console.error('Database committed with 2/3 in Kafka. Terminating broker, then active worker.');
  const outage = performance.now();
  controller.crash();
  assert.ok(elapsed(active.barrierAt) < 80_000, 'Worker no longer at the acknowledgement barrier');
  const killed = performance.now();
  await active.stop(true);
  await standby.waitFor(
    'ownership while Kafka is down',
    () => standby.stdout.includes('LAB_WORKER_ACTIVE generation=3'),
    30,
  );
  const promotedAfterMs = Math.round(standby.activeAt - killed);
  assert.ok(promotedAfterMs >= 0);
  const replacement = query(db, ownerSql);
  assert.match(replacement, /^\d+$/);
  assert.notEqual(replacement, original);
  const offline = await standby.waitFor('retries with the original slot', async () => {
    const o = await api.get(view);
    return o.state === 'RETRYING' && o.stage === 'DISPATCH' && o;
  });
  assert.deepEqual(
    [offline.generation, offline.lag, offline.lagObservedAt, offline.activeRunId],
    [3, null, null, last],
  );
  const held = offline.items.find((w) => w.id === last);
  assert.deepEqual([held.admission, held.dispatch, held.exportStatus], ['ACTIVE', 'PENDING', 'PENDING']);
  assert.equal(query(db, 'SELECT COUNT(*) FROM lab_work WHERE slot_no IS NOT NULL'), '1');
  assert.deepEqual(await dbState(api), before);
  assert.equal(readObject(last + '/result.json', true), null);
  assert.equal(readObject(last + '/failures.json', true), null);
  console.error('Original standby promoted, retained slot, lag unavailable, 1,024 DB decisions unchanged.');
  const restarting = performance.now();
  controller.restart();
  const resumed = await ready(api, standby, 3, 3);
  const completed = performance.now();
  assert.ok(!standby.exited);
  assert.equal(query(db, ownerSql), replacement);
  assert.equal(query(db, 'SELECT COUNT(*) FROM lab_work WHERE slot_no IS NOT NULL'), '0');
  assert.equal(controller.identity(), identity);
  const after = await snapshot(api.get, broker);
  assert.deepEqual(after.offsets, { committed: 3, end: cut.end, lag: 0 });
  assert.deepEqual(after.runs, before.runs);
  assert.deepEqual(after.outcomes, before.outcomes);
  for (const entry of baseline.jobs)
    assert.deepEqual(
      after.jobs.find((j) => j.id === entry.id),
      entry,
    );
  const finished = after.jobs.find((j) => j.id === last);
  for (const field of ['startedAt', 'completedAt', 'sourceHash']) assert.equal(finished[field], job[field]);
  assert.ok(finished.exportedAt);
  for (const [name, bytes] of originals) assert.ok(bytes.equals(readObject(name)));
  assert.equal(objectNames().length, 9);
  const events = Number(query(db, 'SELECT COUNT(*) FROM lab_event'));
  assert.equal(events, 1024);
  await standby.stop();
  await api.stop();
  console.error('The promoted worker finished without an extra Kafka record. Verified all nine objects.');
  return {
    kind: 'combined-recovery',
    schemaVersion: 1,
    jarSha256,
    barrier: 'AFTER_DB_COMMIT',
    before: cut,
    brokerForcedExit: true,
    activeForcedExit: true,
    standbyReadyBeforeSubmit: true,
    originalGeneration: 2,
    promotedAfterMs,
    whileOffline: {
      generation: offline.generation,
      state: offline.state,
      stage: offline.stage,
      lag: offline.lag,
      slot: held.admission,
      dispatch: held.dispatch,
      exportStatus: held.exportStatus,
    },
    sameStandbyThroughRecovery: true,
    finalGeneration: resumed.generation,
    after: after.offsets,
    restartToReadyMs: Math.round(completed - restarting),
    crashToReadyMs: Math.round(completed - outage),
    sameLogEnd: true,
    sameCompletionTimestamps: true,
    sameOutcomes: true,
    events,
    preservedObjects: originals.size,
    verifiedObjects: 9,
  };
});
console.log(JSON.stringify({ ...result, recordedAt: new Date().toISOString() }, null, 2));

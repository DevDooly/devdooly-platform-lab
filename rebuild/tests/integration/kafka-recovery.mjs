// Each half owns its own Docker network, MariaDB, Garage and single-node KRaft broker.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  dump,
  expected,
  launch,
  objectNames,
  offsets,
  query,
  readObject,
  restoreDatabase,
  restoreObject,
  snapshot,
  startApi,
  until,
  withLab,
} from './fixture.mjs';

const [first, second, third] = Object.keys(expected);
const view = '/api/worker/observation';
const jobs = '/api/jobs/observation';
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const elapsed = (start) => Math.round(performance.now() - start);
const cut = { committed: 2, end: 3, lag: 1 };

async function submit(id) {
  const child = launch('submit', { id });
  await until('submit exit', () => child.exited);
  if (child.code !== 0) throw child.failure();
  assert.ok(child.stdout.includes('LAB_SUBMITTED'));
}

async function ready(api, worker, count, generation) {
  return worker.waitFor('work delivered, exported and committed', async () => {
    const o = await api.get(view);
    return (
      o.generation === generation &&
      o.state === 'IDLE' &&
      !o.activeRunId &&
      o.items.length === count &&
      o.items.every(
        (w) => w.admission === 'RELEASED' && w.dispatch === 'COMMITTED' && w.exportStatus === 'EXPORTED',
      ) &&
      (count === 0 || (o.lag === 0 && Date.parse(o.lagObservedAt) >= Date.parse(o.items[0].submittedAt))) &&
      o
    );
  });
}

async function dbState(api) {
  const observations = (await api.get(jobs)).items;
  const runs = (await api.get('/api/demo/runs')).items;
  const outcomes = {};
  for (const { id } of runs) outcomes[id] = (await api.get('/api/demo/runs/' + id)).outcomes;
  return { jobs: observations, runs, outcomes };
}

async function interruptBroker({ broker, db, controller }, api) {
  const worker = launch('worker');
  await ready(api, worker, 0, 1);
  await submit(first);
  await ready(api, worker, 1, 1);
  const baseline = await snapshot(api.get, broker, 1);
  const fingerprint = controller.identity();
  controller.crash();
  console.error('Broker exited on SIGKILL. Submitting the second run while it is offline.');
  await submit(second);
  const failed = await worker.waitFor('retry with no stale lag', async () => {
    const status = await api.get(view);
    return status.state === 'RETRYING' && status.stage === 'DISPATCH' && status;
  });
  assert.equal(failed.activeRunId, second);
  assert.equal(failed.lag, null);
  assert.equal(failed.lagObservedAt, null);
  const work = failed.items.find((w) => w.id === second);
  assert.deepEqual([work.admission, work.dispatch, work.exportStatus], ['ACTIVE', 'PENDING', 'WAITING']);
  const pending = (await api.get(jobs)).items.find((w) => w.id === second);
  assert.equal(pending.completedAt, null);
  assert.equal(pending.exportedAt, null);
  assert.equal(digest(readObject(second + '/raw.ndjson')), pending.sourceHash);
  assert.equal(readObject(second + '/result.json', true), null);
  assert.equal(readObject(second + '/failures.json', true), null);
  assert.equal(query(db, "SELECT COUNT(*) FROM lab_event WHERE run_id='synthetic-v1-seed-43'"), '0');
  assert.deepEqual((await api.get('/api/demo/runs')).items, baseline.runs);

  const started = performance.now();
  controller.restart();
  const after = await ready(api, worker, 2, 1);
  const recoveredAfterMs = elapsed(started);
  assert.equal(worker.exited, false);
  assert.equal(after.generation, failed.generation);
  const restored = await snapshot(api.get, broker, 2);
  assert.equal(controller.identity(), fingerprint);
  assert.deepEqual(
    restored.jobs.find((j) => j.id === first),
    baseline.jobs[0],
  );
  assert.equal(restored.jobs.find((j) => j.id === second).startedAt, pending.startedAt);
  await worker.stop();
  console.error('The same worker recovered the pending run after broker restart.');
  return {
    fingerprint,
    verified: restored,
    report: {
      forcedExit: true,
      whileOffline: {
        state: failed.state,
        stage: failed.stage,
        lag: failed.lag,
        dispatch: work.dispatch,
        exportStatus: work.exportStatus,
        persistedOutcomes: 0,
      },
      workerGeneration: after.generation,
      sameWorker: true,
      recoveredAfterMs,
      kafka: restored.offsets,
    },
  };
}

const backup = await withLab(async (lab) => {
  const api = await startApi();
  const restart = await interruptBroker(lab, api);
  const writer = launch('worker', { barrier: 'AFTER_DB_COMMIT' });
  await ready(api, writer, 2, 2);
  await submit(third);
  await writer.waitFor('DB commit before Kafka acknowledgement', () =>
    writer.stdout.includes('LAB_BARRIER AFTER_DB_COMMIT ' + third),
  );
  assert.ok(elapsed(writer.barrierAt) < 80_000);
  await writer.stop(true);
  const before = await dbState(api);
  assert.equal(before.outcomes[third].length, 1000);
  const item = before.jobs.find((j) => j.id === third);
  assert.ok(item.completedAt && !item.exportedAt);
  const observed = await api.get(view);
  assert.equal(observed.activeRunId, third);
  const current = observed.items.find((w) => w.id === third);
  assert.deepEqual(
    [current.admission, current.dispatch, current.exportStatus],
    ['ACTIVE', 'PENDING', 'PENDING'],
  );
  assert.deepEqual(offsets(lab.broker), cut);
  for (const job of restart.verified.jobs)
    assert.deepEqual(
      before.jobs.find((j) => j.id === job.id),
      job,
    );
  await api.stop();

  // No writer or reader JVM is left. Preserve the pending consumer position and DB decision together.
  const kafka = lab.controller.coldBackup();
  const sql = dump(lab.db);
  const objects = new Map(objectNames().map((key) => [key, readObject(key)]));
  assert.equal(objects.size, 7);
  assert.equal(digest(objects.get(third + '/raw.ndjson')), item.sourceHash);
  assert.ok(!objects.has(third + '/result.json') && !objects.has(third + '/failures.json'));
  console.error('Stopped all writers. Backed up Kafka 2/3, SQL and seven objects.');
  return { kafka, sql, objects, before, restart, jarSha256: lab.jarSha256 };
});

const report = await withLab(
  async (lab) => {
    assert.equal(lab.jarSha256, backup.jarSha256);
    assert.equal(lab.controller.identity(), backup.restart.fingerprint);
    const position = offsets(lab.broker);
    assert.deepEqual(position, cut, 'Kafka must recover its own offset before any application starts');
    restoreDatabase(lab.db, backup.sql);
    assert.deepEqual(objectNames(), []);
    for (const [key, bytes] of backup.objects) restoreObject(key, bytes);
    const api = await startApi();
    assert.deepEqual(await dbState(api), backup.before);
    const original = backup.before.jobs.find((j) => j.id === third);
    assert.equal((await api.get(view)).activeRunId, third);
    const started = performance.now();
    const worker = launch('worker');
    const final = await ready(api, worker, 3, 3);
    const resumedAfterMs = elapsed(started);
    const verified = await snapshot(api.get, lab.broker);
    assert.deepEqual(verified.outcomes, backup.before.outcomes);
    assert.deepEqual(verified.runs, backup.before.runs);
    for (const job of backup.restart.verified.jobs)
      assert.deepEqual(
        verified.jobs.find((j) => j.id === job.id),
        job,
      );
    const replay = verified.jobs.find((j) => j.id === third);
    for (const field of ['startedAt', 'completedAt', 'sourceHash'])
      assert.equal(replay[field], original[field]);
    assert.ok(replay.exportedAt);
    assert.equal(query(lab.db, 'SELECT COUNT(*) FROM lab_event'), '1024');
    assert.equal(query(lab.db, "SELECT COUNT(*) FROM lab_work WHERE admission='RELEASED'"), '3');
    for (const [key, bytes] of backup.objects) assert.ok(bytes.equals(readObject(key)));
    assert.equal(objectNames().length, 9);
    await worker.stop();
    await api.stop();
    console.error('Replayed one record with no extra publication. Verified 1,024 rows and nine objects.');
    return {
      kind: 'kafka-recovery',
      schemaVersion: 1,
      jarSha256: lab.jarSha256,
      restart: backup.restart.report,
      coldRestore: {
        originalVolumeRemoved: true,
        sameClusterDirectoryAndTopic: true,
        archiveBytes: backup.kafka.bytes,
        archiveSha256: backup.kafka.sha256,
        dbDumpSha256: digest(backup.sql),
        beforeStop: cut,
        beforeWorker: position,
        afterWorker: verified.offsets,
        sameLogEnd: verified.offsets.end === position.end,
        workerGeneration: final.generation,
        resumedAfterMs,
        sameCompletionTimestamps: true,
        sameOutcomes: true,
        events: 1024,
        preservedObjects: backup.objects.size,
        verifiedObjects: 9,
      },
    };
  },
  { kafkaBackup: backup.kafka },
);
console.log(JSON.stringify({ ...report, recordedAt: new Date().toISOString() }, null, 2));

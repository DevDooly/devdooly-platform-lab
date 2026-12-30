import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  expected,
  launch,
  offsets,
  query,
  readObject,
  snapshot,
  startApi,
  until,
  withLab,
} from './fixture.mjs';

const path = '/api/worker/observation';
const lock = "SELECT IS_USED_LOCK('devdooly_lab_worker_v1')";
const scenarios = [
  ['BEFORE_DB_COMMIT', 'synthetic-v1-seed-42'],
  ['AFTER_DB_COMMIT', 'synthetic-v1-seed-43'],
  ['BETWEEN_FILES', 'synthetic-v2-seed-42'],
];

function item(observation, id) {
  const matches = observation.items.filter((row) => row.id === id);
  assert.equal(matches.length, 1);
  return matches[0];
}

async function idle(api, worker, afterGeneration, count) {
  const observed = await worker.waitFor('worker IDLE', async () => {
    const status = await api.get(path);
    return (
      status.state === 'IDLE' &&
      status.generation > afterGeneration &&
      status.heartbeatAt &&
      status.items.length === count &&
      status.items.every((job) => job.admission === 'RELEASED') &&
      (count === 0 || (status.lag === 0 && status.lagObservedAt)) &&
      status
    );
  });
  assert.equal(observed.kind, 'lab-worker');
  assert.equal(observed.schemaVersion, 1);
  assert.equal(observed.enabled, true);
  assert.equal(observed.activeRunId, null);
  assert.ok(Number.isSafeInteger(observed.generation));
  return observed;
}

async function checkOwnership(db, api, worker, initial) {
  const owner = query(db, lock);
  assert.match(owner, /^\d+$/);
  const contender = launch('worker', { standby: false });
  await until('second worker rejection', () => contender.exited);
  assert.ok(
    Number.isInteger(contender.code) && contender.code !== 0 && contender.logs.includes('LAB_WORKER_BUSY'),
    'second worker did not report LAB_WORKER_BUSY',
  );
  assert.equal(query(db, lock), owner);
  const release = async (app) => (await app.get('/api/platform/releases')).items[0].startedAt;
  const firstStart = await release(api);
  await api.stop();
  const restarted = await startApi();
  assert.notEqual(await release(restarted), firstStart);
  const firstBeat = (await restarted.get(path)).heartbeatAt;
  const heartbeat = await worker.waitFor('heartbeat after API restart', async () => {
    const status = await restarted.get(path);
    return Date.parse(status.heartbeatAt) > Date.parse(firstBeat) && status;
  });
  assert.equal(heartbeat.generation, initial.generation);
  assert.equal(query(db, lock), owner);
  assert.equal(heartbeat.items.length, 0);
  // A DB heartbeat on a pooled connection cannot keep the lock-holding session alive.
  // Observe that connection independently after enough idle time to detect a missed ping.
  const elapsed = Date.parse(heartbeat.heartbeatAt) - Date.parse(initial.heartbeatAt);
  if (elapsed < 5000) await new Promise((resolve) => setTimeout(resolve, 5000 - elapsed));
  await worker.waitFor('activity on the original lock session', () => {
    const idle = query(db, 'SELECT TIME FROM information_schema.PROCESSLIST WHERE ID=' + owner);
    return /^\d+$/.test(idle) && Number(idle) < 3 && query(db, lock) === owner;
  }, 12);
  console.error('Rejected second worker; original owner and advancing heartbeat survived API restart.');
  return restarted;
}

async function submit(id) {
  const client = launch('submit', { id });
  await until('submit completion', () => client.exited);
  if (client.code !== 0) throw client.failure();
  assert.ok(client.stdout.includes('LAB_SUBMITTED'));
}

// IDs come only from the three fixed test cases, never from a response or CLI argument.
async function inspect(db, api, id, admission, dispatch, exportStatus, rows) {
  assert.ok(Object.hasOwn(expected, id));
  const sql = `SELECT w.admission, w.dispatch_status, w.export_status, w.submitted_at,
    r.started_at, r.completed_at, r.exported_at, r.source_hash,
    (SELECT COUNT(*) FROM lab_event WHERE run_id=w.run_id), w.slot_no,
    (SELECT COUNT(*) FROM lab_work WHERE slot_no IS NOT NULL)
    FROM lab_work w JOIN lab_run r ON r.id=w.run_id WHERE w.run_id='${id}'`;
  const values = query(db, sql).split('\t');
  assert.deepEqual(values.slice(0, 3), [admission, dispatch, exportStatus]);
  const [, , , submittedAt, startedAt, completedAt, exportedAt, sourceHash, count, slot, slots] = values;
  assert.equal(slot, admission === 'ACTIVE' ? '1' : 'NULL');
  assert.equal(Number(slots), admission === 'ACTIVE' ? 1 : 0);
  assert.equal(Number(count), rows);
  assert.equal(completedAt !== 'NULL', rows > 0);
  assert.equal(exportedAt !== 'NULL', exportStatus === 'EXPORTED');
  const status = await api.get(path);
  assert.equal(status.activeRunId, admission === 'ACTIVE' ? id : null);
  const work = item(status, id);
  assert.deepEqual([work.admission, work.dispatch, work.exportStatus], [admission, dispatch, exportStatus]);
  assert.equal(Date.parse(work.submittedAt), Number(submittedAt));
  const job = item(await api.get('/api/jobs/observation'), id);
  assert.equal(job.sourceHash, sourceHash);
  assert.equal(Date.parse(job.startedAt), Number(startedAt));
  assert.equal(job.completedAt && Date.parse(job.completedAt), rows ? Number(completedAt) : null);
  assert.equal(
    job.exportedAt && Date.parse(job.exportedAt),
    exportStatus === 'EXPORTED' ? Number(exportedAt) : null,
  );
  const visible = (await api.get('/api/demo/runs')).items.filter((row) => row.id === id);
  assert.equal(visible.length, rows ? 1 : 0);
  const outcomes = rows ? (await api.get('/api/demo/runs/' + id)).outcomes : [];
  assert.equal(outcomes.length, rows);
  return { submittedAt, startedAt, completedAt, sourceHash, outcomes };
}

function objects(id, record, resultExpected) {
  const raw = readObject(id + '/raw.ndjson');
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
  assert.equal(hash(raw), record.sourceHash);
  const result = readObject(id + '/result.json', true);
  assert.equal(result !== null, resultExpected);
  assert.equal(readObject(id + '/failures.json', true), null);
  if (result) assert.deepEqual(JSON.parse(result), record.outcomes);
  return result && hash(result);
}

async function checkInterrupted({ db, broker }, api, id, barrier, index) {
  const between = barrier === 'BETWEEN_FILES';
  const rows = barrier === 'BEFORE_DB_COMMIT' ? 0 : expected[id][0];
  const dispatch = between ? 'COMMITTED' : 'PENDING';
  const exportStatus = rows ? 'PENDING' : 'WAITING';
  const record = await inspect(db, api, id, 'ACTIVE', dispatch, exportStatus, rows);
  const resultHash = objects(id, record, between);
  const position = offsets(broker, index === 0);
  assert.equal(position.end, index + 1);
  assert.equal(position.committed ?? 0, between ? index + 1 : index);
  assert.equal(position.lag, position.committed === null ? null : between ? 0 : 1);
  return {
    record,
    resultHash,
    report: {
      admission: 'ACTIVE',
      dispatch,
      exportStatus,
      rows,
      raw: true,
      result: between,
      failures: false,
      kafka: position,
    },
  };
}

function active(worker, generation) {
  return worker.stdout
    .split(/\r?\n/)
    .some((line) => line.endsWith('LAB_WORKER_ACTIVE generation=' + generation));
}

async function recover(lab, api, worker, id, interrupted, generation, previous, killedAt) {
  const total = previous.jobs.length + 1;
  const state = await idle(api, worker, generation, total);
  const recoveredAfterMs = Math.round(performance.now() - killedAt);
  assert.equal(state.generation, generation + 1, 'exactly one owner change');
  const current = await inspect(lab.db, api, id, 'RELEASED', 'COMMITTED', 'EXPORTED', expected[id][0]);
  for (const field of ['submittedAt', 'startedAt', 'sourceHash']) {
    assert.equal(current[field], interrupted.record[field]);
  }
  if (interrupted.record.outcomes.length) {
    assert.equal(current.completedAt, interrupted.record.completedAt);
    assert.deepEqual(current.outcomes, interrupted.record.outcomes);
  }
  const complete = await snapshot(api.get, lab.broker, total);
  const byId = new Map(complete.jobs.map((job) => [job.id, job]));
  if (interrupted.resultHash) assert.equal(byId.get(id).resultHash, interrupted.resultHash);
  for (const job of previous.jobs) assert.deepEqual(byId.get(job.id), job);
  assert.equal(worker.exited, false);
  await worker.stop();
  await until('worker lock release', () => query(lab.db, lock) === 'NULL', 20);
  return {
    complete,
    report: {
      generation: state.generation,
      recoveredAfterMs,
      state: state.state,
      lag: state.lag,
      admission: 'RELEASED',
      dispatch: 'COMMITTED',
      exportStatus: 'EXPORTED',
      rows: current.outcomes.length,
      verifiedObjects: total * 3,
      kafka: complete.offsets,
    },
  };
}

const result = await withLab(async (lab) => {
  let api = await startApi();
  let previous = { jobs: [] };
  let generation = 0;
  const cases = [];
  for (const [index, [barrier, id]] of scenarios.entries()) {
    console.error('Waiting for ' + barrier + ' on ' + id);
    const worker = launch('worker', { barrier });
    const initial = await idle(api, worker, generation, index);
    await worker.waitFor('worker active', () => active(worker, initial.generation));
    if (index === 0) api = await checkOwnership(lab.db, api, worker, initial);
    const originalOwner = query(lab.db, lock);
    assert.match(originalOwner, /^\d+$/);
    const standby = launch('worker');
    await standby.waitFor('standby ready', () => standby.stdout.includes('LAB_WORKER_STANDBY'));
    await submit(id);
    const marker = 'LAB_BARRIER ' + barrier + ' ' + id;
    await worker.waitFor(marker, () => worker.stdout.split(/\r?\n/).includes(marker));
    const interrupted = await checkInterrupted(lab, api, id, barrier, index);
    assert.equal(query(lab.db, lock), originalOwner);
    assert.equal(standby.exited, false);
    assert.equal(standby.stdout.includes('LAB_WORKER_ACTIVE'), false);
    const killedAt = performance.now();
    assert.ok(killedAt - worker.barrierAt < 80_000, 'worker may have left the test barrier');
    await worker.stop(true);
    console.error('Confirmed ' + barrier + ' and forced exit. Waiting for standby…');
    await standby.waitFor('standby ownership', () => active(standby, initial.generation + 1), 30);
    const nextOwner = query(lab.db, lock);
    assert.match(nextOwner, /^\d+$/);
    assert.notEqual(nextOwner, originalOwner);
    const promotedAfterMs = Math.round(standby.activeAt - killedAt);
    assert.ok(promotedAfterMs >= 0);
    const recovered = await recover(
      lab,
      api,
      standby,
      id,
      interrupted,
      initial.generation,
      previous,
      killedAt,
    );
    cases.push({
      id,
      barrier,
      originalGeneration: initial.generation,
      standbyReadyBeforeSubmit: true,
      forcedExit: true,
      promotedAfterMs,
      sameStandbyPromoted: true,
      lockOwnerChanged: true,
      interrupted: interrupted.report,
      recovered: recovered.report,
    });
    previous = recovered.complete;
    generation = recovered.report.generation;
  }
  await api.stop();
  return {
    kind: 'local-worker-recovery',
    schemaVersion: 1,
    jarSha256: lab.jarSha256,
    ownership: { secondRejected: true, survivedApiRestart: true, heartbeatAdvanced: true, lockSessionActive: true },
    cases,
  };
});
console.log(JSON.stringify({ ...result, evidenceRecordedAt: new Date().toISOString() }, null, 2));

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { launch, objectNames, query, records, startApi, until } from '../fixture.mjs';
import { ready, submit } from '../worker-steps.mjs';
import { verifyTopology } from './nodes.mjs';

import { inputs, verifyJob, verifyCounts } from './fleet.mjs';
export { inputs };
export const elapsed = (start) => Math.round(performance.now() - start);
export const all = [1, 2, 3];

export async function pair(db) {
  const api = await startApi();
  const active = launch('worker');
  await ready(api, active, 0, 1);
  const standby = launch('worker');
  await standby.waitFor('standby', () => standby.stdout.includes('LAB_WORKER_STANDBY'));
  const lock = () => query(db, "SELECT IS_USED_LOCK('devdooly_lab_worker_v1')");
  const owner = lock();
  assert.match(owner, /^\d+$/);
  function unchanged() {
    for (const app of [api, active, standby]) if (app.exited) throw app.failure();
    assert.equal(lock(), owner, 'Active DB session changed');
    assert.ok(!standby.stdout.includes('LAB_WORKER_ACTIVE'));
  }
  async function completed(count) {
    await ready(api, active, count, 1);
    unchanged();
  }
  async function send(count) {
    await submit(inputs[count - 1]);
    await completed(count);
  }
  return { api, active, unchanged, completed, send };
}

// Retain topic IDs privately and compare them at each observation. Reports never include endpoint
// addresses, credentials or the Kafka records themselves.
export function observe(ha) {
  let identity;
  return async function inspect(available, count, op = 'status') {
    const state = await until(
      'Kafka leadership, ISR, replicas and group position',
      async () => {
        const view = await ha.probe(op);
        verifyTopology(view, ha.cluster, available);
        if (op !== 'topology') {
          assert.deepEqual(view.position, { committed: count, end: count, lag: 0 });
        }
        return view;
      },
      100,
    );
    const ids = [state.data.id, state.offsets.id];
    identity ??= ids;
    assert.deepEqual(ids, identity, 'Topic replaced');
    return state;
  };
}

export function publicState({ brokers, voters, controller, epoch, data, offsets, position }) {
  function topic({ leader, isr, replicas, minIsr, unclean, replicaLag }) {
    return { leader, replicas, isr, minIsr, uncleanElection: unclean === 'true', replicaLag };
  }
  return { brokers, voters, controller, epoch, data: topic(data), offsets: topic(offsets), position };
}

export async function audit(lab, db, inspect, available, count, previous, plan = inputs) {
  const view = await inspect(available, count, 'audit');
  const state = await records(lab.api.get, count, plan);
  const expectedLog = plan.slice(0, count).map((id, offset) => {
    const job = state.jobs.find((row) => row.id === id);
    return [offset, id, job.sourceHash];
  });
  assert.deepEqual(view.records, expectedLog, 'Log order, key or payload changed');
  assert.deepEqual(
    objectNames().sort(),
    plan
      .slice(0, count)
      .flatMap((id) => ['raw.ndjson', 'result.json', 'failures.json'].map((name) => id + '/' + name))
      .sort(),
  );
  for (const job of state.jobs) verifyJob(job, state.outcomes[job.id]);
  // Uniqueness is per run. The intentionally reused input IDs must not inflate accepted writes.
  const [events, jobs, uniqueSequences, success, uniqueSuccessIds, failed, duplicateInputs] = query(
    db,
    `
    SELECT COUNT(*), COUNT(DISTINCT run_id), COUNT(DISTINCT run_id,seq_no),
           SUM(verdict='SUCCESS'), COUNT(DISTINCT run_id, IF(verdict='SUCCESS',event_id,NULL)),
           SUM(verdict='FAILED'),SUM(verdict='DUPLICATE') FROM lab_event`,
  )
    .split(/\s+/)
    .map(Number);
  const integrity = { jobs, uniqueSequences, success, uniqueSuccessIds, failed, duplicateInputs };
  verifyCounts(integrity, count);
  assert.equal(events, uniqueSequences);
  if (previous) {
    for (const kind of ['jobs', 'runs']) {
      for (const row of previous[kind]) {
        assert.deepEqual(
          state[kind].find((r) => r.id === row.id),
          row,
        );
      }
    }
    for (const [id, outcomes] of Object.entries(previous.outcomes))
      assert.deepEqual(state.outcomes[id], outcomes);
  }
  lab.unchanged();
  return {
    state,
    stage: publicState(view),
    proof: {
      events,
      integrity,
      verifiedObjects: count * 3,
      records: expectedLog.length,
      logSha256: createHash('sha256').update(JSON.stringify(view.records)).digest('hex'),
    },
  };
}

export function printReport(result) {
  console.log(JSON.stringify({ ...result, recordedAt: new Date().toISOString() }, null, 2));
}

// The failover and blank-disk drills deliberately take the first seed offline and read
// from it after return. Establish the preferred assignment explicitly before the cut.
export async function preferWorkLeader(ha) {
  await until('first seed leads the fully replicated work partition', async () => {
    const state = await ha.probe();
    verifyTopology(state, ha.cluster);
    if (state.data.leader === all[0]) return true;
    await ha.probe('prefer');
    return false;
  });
}

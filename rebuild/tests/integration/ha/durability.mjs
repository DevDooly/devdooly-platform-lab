// Keep the metadata quorum test independent of broker availability, then lose two brokers.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { objectNames, query, readObject, until, withLab } from '../fixture.mjs';
import { jobs, submit, view } from '../worker-steps.mjs';
import { verifyTopology } from './nodes.mjs';
import { all, audit, elapsed, inputs, observe, pair, printReport, publicState } from './checks.mjs';

async function controllerDrill(ha, lab, db, inspect, previous) {
  const before = await inspect(all, 1);
  const target = before.controller;
  console.error('Stopping active KRaft controller ' + target + ' while all brokers remain up.');
  const started = ha.crash(target);
  const elected = await until('KRaft majority election', async () => {
    const next = await ha.probe();
    return next.controller !== target && next.epoch > before.epoch && next;
  });
  const replacementAfterMs = elapsed(started);
  assert.ok(before.voters.includes(elected.controller));
  let attempts = 0;
  const marker = await until(
    'fully replicated marker on the new controller',
    async () => {
      attempts++;
      return ha.probe('marker');
    },
    80,
  );
  assert.equal(marker.markerReplicas, 3);
  assert.equal(marker.controller, elected.controller);
  // New topic metadata is committed by the two survivors. Wait for the watermark to reflect it.
  const advanced = await until('new committed metadata', async () => {
    const next = await ha.probe();
    return next.highWatermark > elected.highWatermark && next.highWatermark > next.voterEnds[target] && next;
  });
  await lab.send(2);
  const serving = await audit(lab, db, inspect, all, 2, previous);
  assert.equal(serving.stage.controller, elected.controller);
  ha.down(target);
  const rejoining = ha.restart(target);
  const caughtUp = await until('original voter replayed new metadata', async () => {
    const observed = await inspect(all, 2);
    return observed.voterEnds[target] >= advanced.highWatermark && observed;
  });
  const catchUpMs = elapsed(rejoining);
  console.error(
    'Controller leader changed, metadata advanced, job 2 completed, original controller caught up.',
  );
  return {
    state: serving.state,
    evidence: {
      target,
      markerAttempts: attempts,
      markerReplicas: marker.markerReplicas,
      replacement: elected.controller,
      epochBefore: before.epoch,
      epochAfter: elected.epoch,
      replacementAfterMs,
      catchUpMs,
      whileDown: serving.stage,
      metadataCommittedWhileDown: advanced.highWatermark,
      isolatedVoterEnd: advanced.voterEnds[target],
      returnedVoterEnd: caughtUp.voterEnds[target],
      sameLogDirectory: true,
    },
  };
}

const report = await withLab(
  async ({ db, ha, jarSha256 }) => {
    const lab = await pair(db);
    const inspect = observe(ha);
    await lab.send(1);
    const initial = await audit(lab, db, inspect, all, 1);
    const controller = await controllerDrill(ha, lab, db, inspect, initial.state);
    const before = await inspect(all, 2);
    const survivor = before.data.leader;
    const [first, second] = all.filter((id) => id !== survivor);
    console.error('Keeping the current work leader ' + survivor + ' online.');
    ha.crash(first);
    const two = await inspect(
      all.filter((id) => id !== first),
      2,
    );
    ha.down(first);
    ha.crash(second);
    const one = await inspect([survivor], 2, 'topology');
    console.error('Both topics are down to one synchronized replica. Checking the exact broker rejection.');
    const rejected = await ha.probe('reject');
    verifyTopology(rejected, ha.cluster, [survivor]);
    assert.equal(rejected.refusal, 'NotEnoughReplicasException');
    const id = inputs[2];
    await submit(id);
    const blocked = await lab.active.waitFor('retry at ISR 1', async () => {
      const status = await lab.api.get(view);
      return status.state === 'RETRYING' && status.stage === 'DISPATCH' && status;
    });
    const held = blocked.items.find((w) => w.id === id);
    assert.deepEqual(
      [blocked.generation, blocked.activeRunId, blocked.lag, blocked.lagObservedAt],
      [1, id, null, null],
    );
    assert.deepEqual([held.admission, held.dispatch, held.exportStatus], ['ACTIVE', 'PENDING', 'WAITING']);
    const pending = (await lab.api.get(jobs)).items.find((row) => row.id === id);
    assert.equal(pending.completedAt, null);
    assert.equal(pending.exportedAt, null);
    assert.equal(
      createHash('sha256')
        .update(readObject(id + '/raw.ndjson'))
        .digest('hex'),
      pending.sourceHash,
    );
    assert.equal(objectNames().length, 7);
    assert.equal(query(db, "SELECT COUNT(*) FROM lab_event WHERE run_id='synthetic-v2-seed-42'"), '0');
    assert.deepEqual((await lab.api.get('/api/demo/runs')).items, controller.state.runs);
    lab.unchanged();
    ha.down(first);
    ha.down(second);
    console.error('No new decisions or export at ISR 1. Restarting only one broker without resubmitting.');
    const restart = ha.restart(first);
    await lab.completed(3);
    const workResumedAfterMs = elapsed(restart);
    const resumed = await audit(
      lab,
      db,
      inspect,
      all.filter((n) => n !== second),
      3,
      controller.state,
    );
    const job = resumed.state.jobs.find((row) => row.id === id);
    assert.equal(job.startedAt, pending.startedAt);
    assert.equal(job.sourceHash, pending.sourceHash);
    ha.down(second);
    const rejoin = ha.restart(second);
    await inspect(all, 3);
    const fullIsrAfterMs = elapsed(rejoin);
    const complete = await audit(lab, db, inspect, all, 3, resumed.state);
    assert.deepEqual(complete.proof, resumed.proof);
    console.error('The same job resumed at ISR 2. Both replicas rejoined. No extra Kafka message.');
    return {
      kind: 'kafka-ha-durability',
      schemaVersion: 1,
      jarSha256,
      controller: controller.evidence,
      firstLoss: publicState(two),
      blocked: {
        ...publicState(one),
        rejection: rejected.refusal,
        workerState: blocked.state,
        stage: blocked.stage,
        lag: blocked.lag,
        dispatch: held.dispatch,
        exportStatus: held.exportStatus,
        newOutcomes: 0,
        retainedObjects: 7,
      },
      workResumedAfterMs,
      resumed: resumed.stage,
      fullIsrAfterMs,
      recovered: complete.stage,
      sameWorkerSession: true,
      sameJobAndSource: true,
      sameTopicIds: true,
      ...complete.proof,
    };
  },
  { multiBroker: true },
);
printReport(report);

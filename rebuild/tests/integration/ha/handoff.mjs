// Crash the current data leader and the active JVM at the DB/offset boundary.
// The original standby must finish the pending job before this test restarts the broker.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { launch, objectNames, query, readObject, startApi, until, withLab } from '../fixture.mjs';
import { dbState, ready, submit } from '../worker-steps.mjs';
import { all, audit, elapsed, inputs, observe, printReport, publicState } from './checks.mjs';
import { verifyTopology } from './nodes.mjs';

const report = await withLab(
  async ({ db, ha, jarSha256 }) => {
    const api = await startApi();
    const [first, second, last] = inputs;
    const owner = () => query(db, "SELECT IS_USED_LOCK('devdooly_lab_worker_v1')");
    const slots = () => query(db, 'SELECT COUNT(*) FROM lab_work WHERE slot_no IS NOT NULL');
    const warm = launch('worker');
    await ready(api, warm, 0, 1);
    await submit(first);
    await ready(api, warm, 1, 1);
    await submit(second);
    await ready(api, warm, 2, 1);
    const inspect = observe(ha);
    const prepared = await inspect(all, 2);
    await warm.stop();
    await until('first lock released', () => owner() === 'NULL');

    const barrier = 'AFTER_DB_COMMIT';
    const active = launch('worker', { barrier });
    await ready(api, active, 2, 2);
    const previousOwner = owner();
    assert.match(previousOwner, /^\d+$/);
    const standby = launch('worker');
    await standby.waitFor('existing standby', () => standby.stdout.includes('LAB_WORKER_STANDBY'));
    await submit(last);
    await active.waitFor('before offset commit', () =>
      active.stdout.split(/\r?\n/).includes('LAB_BARRIER ' + barrier + ' ' + last),
    );
    const saved = await dbState(api);
    const job = saved.jobs.find((item) => item.id === last);
    assert.ok(job.completedAt && !job.exportedAt);
    assert.equal(saved.outcomes[last].length, 20_000);
    const files = new Map(objectNames().map((name) => [name, readObject(name)]));
    assert.ok(files.size === 7 && files.has(last + '/raw.ndjson'));
    assert.equal(slots(), '1');
    const cut = await ha.probe('audit');
    verifyTopology(cut, ha.cluster);
    assert.deepEqual([cut.data.id, cut.offsets.id], [prepared.data.id, prepared.offsets.id]);
    assert.deepEqual(cut.position, { committed: 2, end: 3, lag: 1 });
    assert.deepEqual(
      cut.records,
      inputs.map((id, offset) => [offset, id, saved.jobs.find((j) => j.id === id).sourceHash]),
    );
    const beforeHash = createHash('sha256').update(JSON.stringify(cut.records)).digest('hex');
    const target = cut.data.leader;
    const others = all.filter((n) => n !== target);
    assert.equal(owner(), previousOwner);
    assert.ok(!standby.exited && !standby.stdout.includes('LAB_WORKER_ACTIVE'));
    console.error('DB committed, Kafka 2/3. Stopping leader ' + target + ' and active worker.');
    const outage = ha.crash(target);
    assert.ok(elapsed(active.barrierAt) < 80_000, 'Worker left the commit barrier');
    const killed = performance.now();
    await active.stop(true);
    await standby.waitFor(
      'standby promotion',
      () => standby.stdout.includes('LAB_WORKER_ACTIVE generation=3'),
      30,
    );
    const promotedAfterMs = Math.round(standby.activeAt - killed);
    assert.ok(promotedAfterMs > 0);
    const currentOwner = owner();
    assert.match(currentOwner, /^\d+$/);
    assert.notEqual(currentOwner, previousOwner);
    function unchanged() {
      for (const app of [api, standby]) if (app.exited) throw app.failure();
      assert.equal(owner(), currentOwner);
      assert.equal(slots(), '0');
    }
    const resumed = await ready(api, standby, 3, 3);
    const workCompletedAfterMs = elapsed(outage);
    ha.down(target);
    const lab = { api, unchanged };
    // Retry the exact same ID after promotion. No new dispatch, row or file is permitted.
    await submit(last);
    await ready(api, standby, 3, 3);
    const live = await audit(lab, db, inspect, others, 3);
    assert.equal(live.proof.logSha256, beforeHash);
    assert.deepEqual(live.state.runs, saved.runs);
    assert.deepEqual(live.state.outcomes, saved.outcomes);
    for (const before of saved.jobs) {
      const after = live.state.jobs.find((j) => j.id === before.id);
      if (before.id !== last) assert.deepEqual(after, before);
      else
        for (const key of ['startedAt', 'completedAt', 'sourceHash']) assert.equal(after[key], before[key]);
    }
    for (const [name, bytes] of files) assert.ok(readObject(name).equals(bytes));
    ha.down(target);
    console.error('Standby committed 3/3 and verified all nine objects before broker restart.');
    const restart = ha.restart(target);
    await inspect(all, 3);
    const fullIsrAfterMs = elapsed(restart);
    const final = await audit(lab, db, inspect, all, 3, live.state);
    assert.deepEqual(final.proof, live.proof);
    return {
      kind: 'kafka-ha-handoff',
      schemaVersion: 2,
      jarSha256,
      barrier,
      target,
      before: publicState(cut),
      beforeHash,
      brokerForcedExit: true,
      activeForcedExit: true,
      standbyReadyBeforeSubmit: true,
      originalGeneration: 2,
      finalGeneration: resumed.generation,
      promotedAfterMs,
      workCompletedAfterMs,
      whileDown: live.stage,
      sameCompletionTimestamps: true,
      sameOutcomes: true,
      retriedRunId: last,
      preservedObjects: files.size,
      fullIsrAfterMs,
      recovered: final.stage,
      sameTopicIds: true,
      sameWorkerSession: false,
      sameStandbyThroughRecovery: true,
      ...final.proof,
    };
  },
  { multiBroker: true },
);

printReport(report);

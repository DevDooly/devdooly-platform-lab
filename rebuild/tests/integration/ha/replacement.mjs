// A fresh disk for an existing broker ID. No copying of logs or offset snapshots.
import assert from 'node:assert/strict';
import { withLab, until } from '../fixture.mjs';
import { all, audit, elapsed, observe, pair, preferWorkLeader, printReport } from './checks.mjs';

const report = await withLab(
  async ({ db, ha, jarSha256 }) => {
    const lab = await pair(db);
    const inspect = observe(ha);
    await lab.send(1);
    await preferWorkLeader(ha);
    const before = await audit(lab, db, inspect, all, 1);
    const target = before.stage.data.leader;
    assert.equal(target, 1);
    const others = all.filter((id) => id !== target);
    console.error('Stopping the preferred broker. The original volume will stay offline.');
    ha.crash(target);
    await lab.send(2);
    const live = await audit(lab, db, inspect, others, 2, before.state);
    ha.down(target);

    const blank = await ha.replace(target);
    const back = await inspect(all, 2);
    const provisionAndSyncMs = elapsed(blank.started);
    blank.verifyIsolation();
    console.error('New empty volume joined the same cluster, both logs are now in ISR 3.');
    if (back.data.leader !== target) await ha.probe('prefer');
    await until('preferred leader on new volume', async () => (await ha.probe()).data.leader === target);
    const rebuilt = await audit(lab, db, inspect, all, 2, live.state);
    assert.equal(rebuilt.stage.data.leader, target);
    assert.deepEqual(rebuilt.proof, live.proof);
    await lab.send(3);
    const final = await audit(lab, db, inspect, all, 3, rebuilt.state);
    assert.equal(final.stage.data.leader, target);
    blank.verifyIsolation();
    console.error('Read the interrupted history from the new leader, then committed new work through it.');
    return {
      kind: 'kafka-ha-replacement',
      schemaVersion: 1,
      jarSha256,
      target,
      originalStayedOffline: true,
      newContainer: true,
      verifiedEmptyVolume: true,
      newDirectory: true,
      sameBrokerId: true,
      sameTopicIds: true,
      sameWorkerSession: true,
      before: before.stage,
      whileDown: live.stage,
      beforeHash: live.proof.logSha256,
      provisionAndSyncMs,
      preferredElectionRequested: back.data.leader !== target,
      rebuilt: rebuilt.stage,
      rebuiltHash: rebuilt.proof.logSha256,
      afterWrite: final.stage,
      ...final.proof,
    };
  },
  { multiBroker: true },
);

printReport(report);

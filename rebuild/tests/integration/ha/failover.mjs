// Two independent leader losses, with a full return to ISR 3 between them.
import assert from 'node:assert/strict';
import { withLab, until } from '../fixture.mjs';
import { all, audit, elapsed, observe, pair, printReport, publicState } from './checks.mjs';

const report = await withLab(
  async ({ db, ha, jarSha256 }) => {
    const lab = await pair(db);
    const inspect = observe(ha);
    await lab.send(1);
    const initial = await audit(lab, db, inspect, all, 1);
    assert.equal(initial.stage.data.leader, 1, 'First bootstrap seed must lead the work partition');
    const cases = [];
    let last = initial;
    for (const [topic, count] of [
      ['data', 2],
      ['offsets', 3],
    ]) {
      const before = publicState(await inspect(all, count - 1));
      const target = before[topic].leader;
      const survivors = all.filter((n) => n !== target);
      console.error(
        'Stopping the ' + topic + ' leader ' + target + ' and immediately submitting job ' + count,
      );
      const start = ha.crash(target);
      // Do not wait for an election before accepting new work. The active JVM must bootstrap
      // against the survivors and commit through the group coordinator with this node down.
      const [work, election] = await Promise.allSettled([
        lab.send(count).then(() => elapsed(start)),
        inspect(survivors, count - 1, 'topology').then((state) => ({
          leader: state[topic].leader,
          observedAfterMs: elapsed(start),
        })),
      ]);
      if (work.status === 'rejected') throw work.reason;
      if (election.status === 'rejected') throw election.reason;
      const serving = await audit(lab, db, inspect, survivors, count, last.state);
      assert.notEqual(election.value.leader, target);
      assert.equal(serving.stage[topic].leader, election.value.leader);
      ha.down(target);
      console.error('Survivors accepted, committed and exported the job before restart. Both ISRs are 2.');
      const rejoining = ha.restart(target);
      const back = await inspect(all, count);
      const fullIsrAfterMs = elapsed(rejoining);
      if (topic === 'data' && back.data.leader !== target) {
        // Read the records from the previously failed replica after automatic catch-up.
        // This deliberate preferred election is separate from automatic failover.
        await ha.probe('prefer');
        await until('restored preferred leader', async () => (await ha.probe()).data.leader === target);
      }
      const recovered = await audit(lab, db, inspect, all, count, serving.state);
      if (topic === 'data') assert.equal(recovered.stage.data.leader, target);
      assert.deepEqual(recovered.proof, serving.proof);
      assert.deepEqual(recovered.stage.position, serving.stage.position);
      console.error('Original log rejoined. Both ISRs are 3. Record order, outcomes and timestamps match.');
      cases.push({
        topic,
        target,
        before,
        exitCode: 137,
        replacement: election.value.leader,
        electionObservedAfterMs: election.value.observedAfterMs,
        workCompletedAfterMs: work.value,
        whileDown: serving.stage,
        whileDownProof: serving.proof,
        fullIsrAfterMs,
        beforePreferredElection: publicState(back),
        preferredElectionRequested: topic === 'data' && back.data.leader !== target,
        recovered: recovered.stage,
        sameLogDirectory: true,
        sameRecordsAndTimestamps: true,
      });
      last = recovered;
    }
    return {
      kind: 'kafka-ha-failover',
      schemaVersion: 1,
      jarSha256,
      cases,
      sameWorkerSession: true,
      sameTopicIds: true,
      ...last.proof,
    };
  },
  { multiBroker: true },
);

printReport(report);

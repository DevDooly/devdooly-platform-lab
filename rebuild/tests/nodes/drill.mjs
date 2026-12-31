import assert from 'node:assert/strict';
import { until } from '../integration/fixture.mjs';
import { submit } from '../integration/worker-steps.mjs';
import { all, audit, elapsed, inputs, observe, pair } from '../integration/ha/checks.mjs';

// Two admissions during each incident and one confirmed write through the recovered node.
// IDs follow the round number so the log digest stays comparable across leadership layouts.
const fleet = inputs[0];
const plan = [
  ...inputs,
  ...[1, 2, 3].flatMap((n) => [
    fleet + '-job-aftercut' + n,
    fleet + '-job-unreachable' + n,
    fleet + '-job-return' + n,
  ]),
];

async function align(ha, inspect, target, count) {
  return until(
    'both preferred leaders on the selected fully synchronized node',
    async () => {
      const view = await inspect(all, count);
      if (view.data.leader === target && view.offsets.leader === target) return view;
      await ha.probe('node-align-' + target);
      return false;
    },
    120,
  );
}

export async function marker(ha, target, previous, inspect, count) {
  // A fresh admin connection can still drop after the consumer committed.
  // Take the baseline through the same bounded, topology-checked reader.
  const before = await inspect(
    all.filter((n) => n !== target),
    count,
  );
  const replacement = await until(
    'metadata commit on both surviving controller replicas',
    async () => {
      const result = await ha.probe('node-write-' + target);
      assert.equal(result.markerReplicas, 2);
      const committed = await ha.probe();
      const floor = Math.max(previous.highWatermark, result.highWatermark);
      const members = all.filter((n) => n !== target).map((n) => 100 + n);
      if (floor <= Math.max(before.highWatermark, previous.highWatermark) || committed.highWatermark < floor)
        return false;
      if (!members.every((n) => committed.voterEnds[n] >= floor)) return false;
      if (!members.includes(committed.controller)) return false;
      if (committed.voterEnds[100 + target] >= floor) return false;
      return {
        committed: floor,
        stoppedEnd: committed.voterEnds[100 + target],
        activeEnds: members.map((id) => committed.voterEnds[id]),
        markerReplicas: result.markerReplicas,
        active: members,
        leader: committed.controller,
        epoch: committed.epoch,
        observedBeforeWrite: before.highWatermark,
      };
    },
    120,
  );
  if (previous.controller === target + 100) {
    assert.notEqual(replacement.leader, previous.controller);
    assert.ok(replacement.epoch > previous.epoch);
  }
  return replacement;
}

export async function drill({ db, ha, jarSha256 }, control) {
  const lab = await pair(db);
  const inspect = observe(ha);
  let last;
  for (const sample of [1, 2, 3]) {
    await lab.send(sample);
    last = await audit(lab, db, inspect, all, sample, last?.state, plan);
  }
  let count = 3;
  const baseline = { jarSha256, stage: last.stage, ...last.proof };
  await control('baseline', 0);
  const firstTarget = last.stage.controller - 100;
  assert.ok(all.includes(firstTarget));
  const cycles = [];
  const admit = async (available) => {
    await submit(plan[count]);
    await lab.completed(++count);
    return audit(lab, db, inspect, available, count, last.state, plan);
  };
  for (const target of [firstTarget, ...all.filter((i) => i !== firstTarget)]) {
    const survivors = all.filter((n) => n !== target);
    await align(ha, inspect, target, count);
    await control('prepare', target);
    last = await audit(lab, db, inspect, all, count, last.state, plan);
    const initial = await inspect(all, count);
    const before = last.stage;
    const beforeProof = last.proof;
    assert.equal(before.data.leader, target);
    assert.equal(before.offsets.leader, target);
    if (!cycles.length) assert.equal(before.controller, target + 100);
    assert.equal(initial.controller, before.controller);
    lab.unchanged();
    console.error('Both partition leaders on', target, 'KRaft leader', before.controller);
    await control('cut', target);
    const start = performance.now();
    await submit(plan[count]);
    await lab.completed(++count);
    const firstJobMs = elapsed(start);
    last = await audit(lab, db, inspect, survivors, count, last.state, plan);
    const immediateMs = elapsed(start);
    const immediate = last.stage;
    const firstProof = last.proof;
    assert.equal(immediate.position.committed, before.position.committed + 1);
    console.error('First request while down committed. Checking metadata and Kubernetes node loss.');
    const metadata = await marker(ha, target, initial, inspect, count);
    await control('confirm', target);
    const second = performance.now();
    last = await admit(survivors);
    const afterUnknownMs = elapsed(second);
    const whileDown = last.stage;
    const outageProof = last.proof;
    assert.equal(whileDown.position.committed, before.position.committed + 2);
    assert.equal(whileDown.controller, metadata.leader);
    console.error('Second request while down committed. Verified pre-existing rows, objects and hashes.');
    const restart = performance.now();
    const infrastructure = await control('restart', target);
    const full = await until(
      'replicas, group and controller metadata caught up',
      async () => {
        const state = await inspect(all, count);
        return state.voterEnds[100 + target] >= metadata.committed && state;
      },
      150,
    );
    const restoredMs = elapsed(restart);
    last = await audit(lab, db, inspect, all, count, last.state, plan);
    assert.deepEqual(last.proof, outageProof);
    const automatic = last.stage;
    // No preferred election is issued during the outage. Only after both ISRs and
    // the voter are caught up do we direct an independent read and new job to this disk.
    await align(ha, inspect, target, count);
    last = await audit(lab, db, inspect, all, count, last.state, plan);
    assert.equal(last.stage.data.leader, target);
    assert.equal(last.stage.offsets.leader, target);
    assert.deepEqual(last.proof, outageProof);
    const readFromReturned = last;
    last = await admit(all);
    assert.equal(last.stage.data.leader, target);
    assert.equal(last.stage.offsets.leader, target);
    await control('complete', target);
    cycles.push({
      target,
      before,
      beforeProof,
      immediate,
      firstProof,
      firstJobMs,
      immediateMs,
      metadata,
      whileDown,
      afterUnknownMs,
      outageProof,
      ...infrastructure,
      restoredMs,
      returnedEnd: full.voterEnds[100 + target],
      recovered: automatic,
      recoveredProof: readFromReturned.proof,
      readFromReturned: readFromReturned.stage,
      newWrite: last.stage,
      newWriteProof: last.proof,
    });
    console.error('Both ISRs back to three and the returned voter passed the outage watermark.', count);
  }
  lab.unchanged();
  assert.equal(count, 12);
  return {
    baseline,
    outage: { jarSha256, cycles, sameWorkerSession: true, sameTopicIds: true, ...last.proof },
  };
}

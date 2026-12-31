import { expectedLog, inputs, verifyCounts } from './fleet.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const full = [1, 2, 3];
const voters = [101, 102, 103];
const reports = ['baseline', 'failover', 'durability', 'replacement', 'handoff'];

function check(condition) {
  assert.ok(condition, 'Incomplete or inconsistent Kafka evidence');
}

function state(s, ids, count, end = count) {
  assert.deepEqual(s.brokers, ids);
  assert.deepEqual(s.voters, voters);
  check(voters.includes(s.controller) && Number.isSafeInteger(s.epoch) && s.epoch > 0);
  for (const topic of [s.data, s.offsets]) {
    check(topic.minIsr === 2 && topic.uncleanElection === false && ids.includes(topic.leader));
    assert.deepEqual(topic.replicas, full);
    assert.deepEqual(topic.isr, ids);
    assert.deepEqual(topic.replicaLag, Object.fromEntries(ids.map((n) => [n, 0])));
  }
  if (count === null) assert.equal(s.position, undefined);
  else assert.deepEqual(s.position, { committed: count, end, lag: end - count });
}

function measured(...times) {
  for (const time of times) check(Number.isSafeInteger(time) && time > 0);
}

export function loadReports(folder) {
  return Object.fromEntries(
    reports.map((name) => {
      const file = folder
        ? join(folder, name + '.json')
        : resolve(import.meta.dirname, '../../../docs/evidence/kafka-ha-' + name + '.json');
      return [name, JSON.parse(readFileSync(file, 'utf8'))];
    }),
  );
}

export function verify(bundle, jar) {
  const { baseline, failover, durability } = bundle;
  const fleet = baseline.schemaVersion === 2;
  if (jar) check(fleet);
  for (const name of reports) {
    const item = bundle[name];
    check(item.kind === 'kafka-ha-' + name && item.schemaVersion === (fleet ? 2 : 1));
    check(/^[a-f0-9]{64}$/.test(item.jarSha256) && Number.isFinite(Date.parse(item.recordedAt)));
    if (jar) assert.equal(item.jarSha256, jar);
    check(item.events === (fleet ? 60000 : 1024) && item.records === 3 && item.verifiedObjects === 9);
    check(/^[a-f0-9]{64}$/.test(item.logSha256));
    assert.equal(item.logSha256, baseline.logSha256);
    if (fleet) {
      verifyCounts(item.integrity, 3);
      assert.equal(item.logSha256, expectedLog(3));
    }
    if (name !== 'baseline') check(item.sameTopicIds === true);
    if (name !== 'baseline' && name !== 'handoff') check(item.sameWorkerSession === true);
  }
  state(baseline.stage, full, 3);
  assert.equal(failover.cases.length, 2);
  for (const [index, topic] of ['data', 'offsets'].entries()) {
    const c = failover.cases[index];
    const n = index + 2;
    check(c.topic === topic && c.exitCode === 137 && c.target === c.before[topic].leader);
    check(c.replacement === c.whileDown[topic].leader && c.replacement !== c.target);
    state(c.before, full, n - 1);
    state(
      c.whileDown,
      full.filter((id) => id !== c.target),
      n,
    );
    state(c.beforePreferredElection, full, n);
    state(c.recovered, full, n);
    check(c.sameLogDirectory === true && c.sameRecordsAndTimestamps === true);
    const proof = c.whileDownProof;
    check(
      proof.records === n &&
        proof.verifiedObjects === n * 3 &&
        proof.events === (fleet ? n * 20000 : n === 2 ? 24 : 1024),
    );
    if (fleet) {
      verifyCounts(proof.integrity, n);
      assert.equal(proof.logSha256, expectedLog(n));
    }
    if (n === 2) check(c.target === 1 && c.recovered.data.leader === c.target);
    else assert.equal(proof.logSha256, failover.logSha256);
    measured(c.electionObservedAfterMs, c.workCompletedAfterMs, c.fullIsrAfterMs);
  }
  const controller = durability.controller;
  check(voters.includes(controller.target) && controller.target !== controller.replacement);
  check(
    controller.epochAfter > controller.epochBefore &&
      controller.whileDown.controller === controller.replacement,
  );
  check(
    controller.markerReplicas === 3 && controller.markerAttempts >= 1 && controller.sameLogDirectory === true,
  );
  check(controller.isolatedVoterEnd < controller.metadataCommittedWhileDown);
  check(
    controller.metadataCommittedWhileDown > 0 &&
      controller.returnedVoterEnd >= controller.metadataCommittedWhileDown,
  );
  state(controller.whileDown, full, 2);
  measured(controller.replacementAfterMs, controller.catchUpMs);
  const blocked = durability.blocked;
  const survivor = blocked.data.leader;
  check(full.includes(survivor));
  const [first, second] = full.filter((id) => id !== survivor);
  state(
    durability.firstLoss,
    full.filter((id) => id !== first),
    2,
  );
  state(blocked, [survivor], null);
  check(blocked.rejection === 'NotEnoughReplicasException' && blocked.workerState === 'RETRYING');
  check(blocked.stage === 'DISPATCH' && blocked.lag === null && blocked.dispatch === 'PENDING');
  check(blocked.exportStatus === 'WAITING' && blocked.newOutcomes === 0 && blocked.retainedObjects === 7);
  state(
    durability.resumed,
    full.filter((id) => id !== second),
    3,
  );
  state(durability.recovered, full, 3);
  check(durability.sameJobAndSource === true);
  measured(durability.workResumedAfterMs, durability.fullIsrAfterMs);
  const r = bundle.replacement;
  check(r.originalStayedOffline === true && r.newContainer === true && r.verifiedEmptyVolume === true);
  check(r.newDirectory === true && r.sameBrokerId === true && r.target === r.before.data.leader);
  check(r.target === r.rebuilt.data.leader && r.target === r.afterWrite.data.leader);
  measured(r.provisionAndSyncMs);
  state(r.before, full, 1);
  state(
    r.whileDown,
    full.filter((n) => n !== r.target),
    2,
  );
  state(r.rebuilt, full, 2);
  state(r.afterWrite, full, 3);
  assert.equal(r.beforeHash, failover.cases[0].whileDownProof.logSha256);
  assert.equal(r.beforeHash, r.rebuiltHash);
  const h = bundle.handoff;
  check(h.barrier === 'AFTER_DB_COMMIT' && h.brokerForcedExit === true && h.activeForcedExit === true);
  check(h.target === h.before.data.leader && h.target !== h.whileDown.data.leader);
  check(h.standbyReadyBeforeSubmit === true && h.sameStandbyThroughRecovery === true);
  check(h.originalGeneration === 2 && h.finalGeneration === 3 && h.sameWorkerSession === false);
  check(h.sameOutcomes === true && h.sameCompletionTimestamps === true && h.preservedObjects === 7);
  if (fleet) assert.equal(h.retriedRunId, inputs[2]);
  assert.equal(h.beforeHash, h.logSha256);
  state(h.before, full, 2, 3);
  state(
    h.whileDown,
    full.filter((id) => id !== h.target),
    3,
  );
  state(h.recovered, full, 3);
  measured(h.promotedAfterMs, h.workCompletedAfterMs, h.fullIsrAfterMs);
  check(h.promotedAfterMs <= h.workCompletedAfterMs);
}

if (import.meta.main) {
  const folder = process.argv[2];
  const sample = loadReports();
  verify(sample);
  if (folder) {
    const jar = readFileSync(join(folder, 'jar.sha256'), 'utf8').trim().split(/\s+/)[0];
    assert.match(jar, /^[a-f0-9]{64}$/);
    const run = loadReports(folder);
    verify(run, jar);
    assert.equal(run.baseline.logSha256, expectedLog(3));
  }
  console.log('Verified Kafka topology, independent log audit and recovery evidence.');
}

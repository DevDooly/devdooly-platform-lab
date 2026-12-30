import { test } from 'node:test';
import assert from 'node:assert/strict';
import rollout from '../../../docs/evidence/k3s-rollback.json' with { type: 'json' };

test('공개 기록에서 Git·이미지·JAR·서비스와 영속 데이터의 실제 복귀를 교차 확인한다', () => {
  assert.equal(rollout.kind, 'isolated-k3s-rollout');
  assert.deepEqual(
    rollout.jenkins.jobs.map((j) => [j.candidate, j.result]),
    [
      ['A', 'SUCCESS'],
      ['wrong-digest', 'FAILURE'],
      ['B', 'SUCCESS'],
    ],
  );
  assert.ok(rollout.sameClaim && rollout.sameGitTreeAfterRevert);
  assert.equal(rollout.distinctPods, 4);
  assert.equal(new Set(rollout.stages.map((s) => s.gitRevision)).size, 4);
  assert.deepEqual(
    rollout.stages.map((s) => [s.step, s.release, s.sync, s.health, s.readyEndpoints]),
    [
      ['deploy', 'A', 'Synced', 'Healthy', 1],
      ['upgrade', 'B', 'Synced', 'Healthy', 1],
      ['bad-readiness', 'B', 'Synced', 'Degraded', 0],
      ['rollback', 'A', 'Synced', 'Healthy', 1],
    ],
  );
  assert.equal(rollout.stages[2].failure, 'ProgressDeadlineExceeded');
  assert.notEqual(rollout.releases.A.imageDigest, rollout.releases.B.imageDigest);
  assert.ok(
    rollout.serviceProbe.failedSamples > 0 && rollout.serviceProbe.firstFailureToRestoredResponseMs > 0,
  );
  assert.equal(rollout.events, 1024);
  assert.equal(rollout.files, 9);
  for (const stage of rollout.stages) {
    const release = rollout.releases[stage.release as keyof typeof rollout.releases];
    assert.match(release.source, /^[a-f0-9]{40}$/);
    assert.match(stage.gitRevision, /^[a-f0-9]{40}$/);
    assert.match(stage.runtimeDigest, /^sha256:[a-f0-9]{64}$/);
    assert.ok([release.imageDigest, release.configDigest].includes(stage.runtimeDigest));
    assert.equal(release.jarSha256, stage.jarSha256);
    if (stage.readyEndpoints) {
      assert.match(stage.dataSha256 ?? '', /^[a-f0-9]{64}$/);
      assert.equal(stage.dataSha256, rollout.stages[0].dataSha256);
    }
  }
});

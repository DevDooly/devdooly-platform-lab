import combined from '../../../docs/evidence/combined-recovery.json' with { type: 'json' };
import linux from '../../../docs/evidence/intervals-linux.json' with { type: 'json' };
import windows from '../../../docs/evidence/intervals-windows.json' with { type: 'json' };
import lake from '../../../docs/evidence/lakehouse.json' with { type: 'json' };
import broker from '../../../docs/evidence/kafka-recovery.json' with { type: 'json' };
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

test('Kafka 미관측 상태를 구분하고 새 브로커에 남은 한 건의 복원을 확인한다', () => {
  assert.equal(broker.kind, 'kafka-recovery');
  const { restart, coldRestore: restore } = broker;
  assert.ok(restart.forcedExit && restart.sameWorker && restart.recoveredAfterMs > 0);
  assert.deepEqual(restart.whileOffline, {
    state: 'RETRYING',
    stage: 'DISPATCH',
    lag: null,
    dispatch: 'PENDING',
    exportStatus: 'WAITING',
    persistedOutcomes: 0,
  });
  assert.deepEqual(restart.kafka, { committed: 2, end: 2, lag: 0 });
  assert.ok(restore.originalVolumeRemoved && restore.sameClusterDirectoryAndTopic);
  assert.ok(restore.archiveBytes > 0 && restore.resumedAfterMs > 0);
  assert.ok(restore.sameLogEnd && restore.sameOutcomes && restore.sameCompletionTimestamps);
  for (const digest of [broker.jarSha256, restore.archiveSha256, restore.dbDumpSha256])
    assert.match(digest, /^[a-f0-9]{64}$/);
  assert.deepEqual(restore.beforeStop, { committed: 2, end: 3, lag: 1 });
  assert.deepEqual(restore.beforeWorker, restore.beforeStop);
  assert.deepEqual(restore.afterWorker, { committed: 3, end: 3, lag: 0 });
  assert.deepEqual([restore.events, restore.preservedObjects, restore.verifiedObjects], [1024, 7, 9]);
});

test('독립 판정과 Iceberg 파일 병합 전후·만료 후 조회 결과가 일치한다', () => {
  assert.equal(lake.kind, 'lakehouse');
  assert.deepEqual(lake.baseline, { SUCCESS: 7, FAILED: 3, DUPLICATE: 2 });
  assert.deepEqual(lake.compaction, { before: [6, 6, 12, 1000], after: [12, 12, 1000] });
  assert.equal(lake.history.length, 5);
  assert.equal(new Set(lake.history).size, 5);
  lake.history.forEach((id) => assert.match(id, /^[0-9]+$/));
  assert.deepEqual(lake.expiration, { removed: 2, shared: 2, live: 3, remaining: lake.history.slice(-1) });
  const total = Object.values(lake.runs).reduce((a, b) => a + b);
  assert.equal(total, 1024);
  assert.deepEqual(lake.rowsCompared, {
    spark: total,
    trinoBaseline: 12,
    trinoBefore: total,
    trinoAfter: total,
    trinoAfterExpiration: total,
  });
  for (const digest of [lake.sourceSha256, lake.outcomesSha256, lake.jarSha256])
    assert.match(digest, /^[0-9a-f]{64}$/);
});

test('JMH 비교에 입력·환경·독립 JVM 세 개의 반복 측정값이 모두 있다', () => {
  assert.deepEqual([windows.environment.os, linux.environment.os], ['Windows', 'Linux']);
  assert.deepEqual(windows.settings, linux.settings);
  for (const report of [windows, linux]) {
    assert.equal(report.kind, 'interval-jmh');
    assert.match(report.jarSha256, /^[a-f0-9]{64}$/);
    assert.match(report.sourceSha256, /^[a-f0-9]{64}$/);
    assert.equal(report.sourceSha256, windows.sourceSha256);
    assert.ok(
      report.environment.os && report.environment.cpu && report.environment.jdkVersion.startsWith('21.'),
    );
    assert.equal(report.settings.forks, 3);
    assert.equal(report.settings.threads, 1);
    assert.equal(report.settings.warmupIterations, 4);
    assert.equal(report.settings.measurementIterations, 5);
    assert.equal(report.unit, 'us/op');
    assert.equal(report.results.length, 12);
    for (const size of [64, 512, 4096]) {
      for (const shape of ['spread', 'stacked']) {
        for (const algo of ['scan', 'sweep']) {
          const record = report.results.find(
            (r) => r.size === size && r.shape === shape && r.algorithm === algo,
          );
          assert.ok(record);
          assert.ok(record.error >= 0 && Number.isFinite(record.error));
          assert.deepEqual(
            record.samples.map((f) => f.length),
            [5, 5, 5],
          );
          const samples = record.samples.flat();
          assert.ok(samples.every((x) => x > 0 && Number.isFinite(x)));
          const mean = samples.reduce((a, b) => a + b, 0) / samples.length;
          assert.ok(Math.abs(mean - record.mean) / mean < 1e-9);
        }
      }
    }
  }
});

test('브로커가 멈춘 동안 대기 워커가 인계하고 기존 한 건만 커밋한다', () => {
  assert.equal(combined.kind, 'combined-recovery');
  assert.equal(combined.barrier, 'AFTER_DB_COMMIT');
  assert.ok(combined.brokerForcedExit && combined.activeForcedExit && combined.standbyReadyBeforeSubmit);
  assert.ok(
    combined.sameStandbyThroughRecovery &&
      combined.sameLogEnd &&
      combined.sameCompletionTimestamps &&
      combined.sameOutcomes,
  );
  assert.equal(combined.whileOffline.generation, combined.originalGeneration + 1);
  assert.equal(combined.finalGeneration, combined.whileOffline.generation);
  assert.deepEqual(combined.whileOffline, {
    generation: 3,
    state: 'RETRYING',
    stage: 'DISPATCH',
    lag: null,
    slot: 'ACTIVE',
    dispatch: 'PENDING',
    exportStatus: 'PENDING',
  });
  assert.deepEqual(combined.before, { committed: 2, end: 3, lag: 1 });
  assert.deepEqual(combined.after, { committed: 3, end: 3, lag: 0 });
  assert.ok(
    combined.promotedAfterMs >= 0 &&
      combined.restartToReadyMs > 0 &&
      combined.promotedAfterMs + combined.restartToReadyMs <= combined.crashToReadyMs,
  );
  assert.deepEqual([combined.events, combined.preservedObjects, combined.verifiedObjects], [1024, 7, 9]);
});

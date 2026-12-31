import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// 고정 합성 데이터의 outcomes·series·failureReasons 전체를 검토한 뒤 계산한 JSON 지문.
// 판정이나 필드가 바뀐 경우 게시 전에 시나리오 버전과 공개 범위를 다시 확인한다.
const samples = [
  {
    id: 'synthetic-v1-seed-42',
    name: '기준 데이터',
    scenario: 'sensor-validation-v1',
    seed: 42,
    description: '두 센서의 입력에서 중복 ID와 시각·범위 오류를 찾습니다.',
    counts: [12, 7, 3, 2],
    digest: '04cab4c7b05432984d2645cab9c0695fe54811c9d22ab170b2c67d112142e88a',
  },
  {
    id: 'synthetic-v1-seed-43',
    name: '오류 교정',
    scenario: 'sensor-corrected-v1',
    seed: 43,
    description: '기준 데이터에서 실패하거나 중복된 다섯 행만 교정했습니다.',
    counts: [12, 12, 0, 0],
    digest: '00b15512506dcb2197ceec7f351432e3cca3bfed4c71708211c0f392023af6b8',
  },
  {
    id: 'synthetic-v2-seed-42',
    name: '센서 100개',
    scenario: 'sensor-validation-v2',
    seed: 42,
    description: '센서마다 같은 열 가지 입력을 반복해 센서 간 판정이 독립적인지 확인합니다.',
    counts: [1000, 500, 300, 200],
    digest: '0867b7f07c4638ead07dbc6f918e44ddc81785e92be13d33fcaac4cb6f2ce9f1',
  },
  {
    id: 'synthetic-v3-seed-42',
    name: '센서 1만 대',
    scenario: 'sensor-validation-v3',
    seed: 42,
    description: '센서 10,000대가 두 번씩 보낸 20,000건에서 중복 ID와 시각·범위 오류를 찾습니다.',
    counts: [20000, 15000, 3000, 2000],
    digest: '7191f6f449dfe5e326696a2545d5c31cf929e01eca0171aa273d513c04f5e43e',
  },
];

export const fleetPath = 'demo/runs/synthetic-v3-seed-42';
export const paths = [
  'demo/runs',
  ...samples.map(({ id }) => 'demo/runs/' + id),
  'jobs/observation',
  'platform/summary',
  'platform/releases',
];

function utc(value) {
  assert.match(value, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/);
  assert(Number.isFinite(Date.parse(value)));
  return value;
}

function sha(value) {
  assert.match(value, /^[a-f0-9]{64}$/);
  return value;
}

function checkPlatform(summary, releases) {
  assert.match(summary.sourceCommit, /^(unknown|[a-f0-9]{7,40})$/);
  const { sourceCommit } = summary;
  assert.deepEqual(summary, {
    sourceCommit,
    environment: 'local',
    status: 'UP',
    service: 'devdooly-platform-lab-api',
    synthetic: true,
    publicExecutionEnabled: false,
    observedAt: utc(summary.observedAt),
    components: [
      { name: 'API', status: 'RUNNING', detail: 'Spring Boot' },
      { name: 'DATABASE', status: 'RUNNING', detail: 'H2' },
      { name: 'KAFKA', status: 'NOT_CONFIGURED', detail: '로컬 호출' },
      { name: 'S3', status: 'NOT_CONFIGURED', detail: '로컬 파일' },
    ],
  });
  assert.deepEqual(releases, {
    observedAt: utc(releases.observedAt),
    items: [
      {
        service: 'api',
        version: '0.2.0',
        sourceCommit,
        imageDigest: null,
        deploymentStatus: 'LOCAL_RUNTIME',
        startedAt: utc(releases.items[0].startedAt),
      },
    ],
  });
}

export function validateRecording(record) {
  const { capturedAt, responses } = record;
  assert.deepEqual(Object.keys(record).sort(), ['capturedAt', 'responses']);
  assert.deepEqual(Object.keys(responses).sort(), [...paths].sort());
  utc(capturedAt);
  for (const response of Object.values(responses)) {
    assert(Date.parse(utc(response.observedAt)) <= Date.parse(capturedAt));
  }
  checkPlatform(responses['platform/summary'], responses['platform/releases']);
  const list = responses['demo/runs'];
  const jobs = responses['jobs/observation'];
  assert.deepEqual(list, { observedAt: list.observedAt, items: list.items });
  assert.deepEqual(jobs, {
    kind: 'lab-batch',
    schemaVersion: 1,
    synthetic: true,
    mode: 'local',
    observedAt: jobs.observedAt,
    items: jobs.items,
  });
  for (const items of [list.items, jobs.items]) {
    assert.deepEqual(items.map((r) => r.id).sort(), samples.map((s) => s.id).sort());
  }

  for (const { id, name, scenario, description, seed, counts, digest } of samples) {
    const run = responses['demo/runs/' + id];
    const job = jobs.items.find((j) => j.id === id);
    const startedAt = utc(job.startedAt),
      completedAt = utc(job.completedAt),
      exportedAt = utc(job.exportedAt);
    assert(
      Date.parse(startedAt) <= Date.parse(completedAt) && Date.parse(completedAt) <= Date.parse(exportedAt),
    );
    assert(Date.parse(exportedAt) <= Date.parse(jobs.observedAt));
    assert.deepEqual(job, {
      id,
      startedAt,
      completedAt,
      exportedAt,
      sourceHash: sha(job.sourceHash),
      resultHash: sha(job.resultHash),
      failuresHash: sha(job.failuresHash),
    });
    const [inputCount, successCount, failureCount, duplicateCount] = counts;
    const entry = {
      id,
      name,
      status: 'COMPLETED',
      synthetic: true,
      seed,
      startedAt,
      completedAt,
      inputCount,
      successCount,
      failureCount,
      duplicateCount,
      pendingCount: 0,
    };
    assert.deepEqual(
      list.items.find((r) => r.id === id),
      entry,
    );
    const { observedAt, outcomes, series, failureReasons } = run;
    assert.deepEqual(run, { ...entry, scenario, description, observedAt, outcomes, series, failureReasons });
    const data = JSON.stringify([outcomes, series, failureReasons]);
    assert.equal(createHash('sha256').update(data).digest('hex'), digest);
  }
  return record;
}

// 빌드는 저장된 JSON만 읽는다. 발행 단계에서 로컬 서버나 운영 API에 연결하지 않는다.
export function pagesRecording() {
  const text = readFileSync(new URL('./recording.json', import.meta.url), 'utf8');
  const record = JSON.parse(text);
  const fleet = gunzipSync(readFileSync(new URL('./fleet.json.gz', import.meta.url)), {
    maxOutputLength: 8 * 1024 * 1024,
  });
  record.responses[fleetPath] = JSON.parse(fleet.toString('utf8'));
  const { capturedAt, responses } = validateRecording(record);
  return {
    capturedAt,
    integration: {
      name: 'lab-recording',
      hooks: {
        'astro:build:done': ({ dir }) => {
          for (const path of paths) {
            const file = join(fileURLToPath(dir), 'snapshots', path + '.json');
            mkdirSync(dirname(file), { recursive: true });
            writeFileSync(file, JSON.stringify(responses[path]) + '\n');
          }
        },
      },
    },
  };
}

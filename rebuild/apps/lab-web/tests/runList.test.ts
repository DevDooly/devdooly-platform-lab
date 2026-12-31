import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { endpoint, load, runLabel, type Job, type Run } from '../src/model.ts';

const recording = JSON.parse(readFileSync(new URL('../scripts/recording.json', import.meta.url), 'utf8'));
const base = 'synthetic-v1-seed-42';
const sample: Run = recording.responses['demo/runs/' + base];
const template: Job = recording.responses['jobs/observation'].items.find((j: Job) => j.id === base);
const signal = new AbortController().signal;

function api(t: TestContext) {
  const list = { items: [] as Run[], observedAt: sample.observedAt };
  const jobs = { ...recording.responses['jobs/observation'], items: [] as Job[], mode: 'integration' };
  const details: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url === '/api/demo/runs') return Response.json(list);
    if (url === '/api/jobs/observation') return Response.json(jobs);
    details.push(url);
    return Response.json({ ...sample, id: url.split('/').at(-1) });
  });
  function add(id: string) {
    list.items.push({ ...sample, id });
    jobs.items.push({ ...template, id });
  }
  return { add, list, jobs, details };
}

test('워커에 대기 작업만 있으면 상세 요청 없이 빈 실행 목록을 반환한다', async (t) => {
  const { details, jobs } = api(t);
  assert.deepEqual((await load(signal)).runs, []);
  jobs.items.push({ ...template, completedAt: null, exportedAt: null, resultHash: null, failuresHash: null });
  assert.deepEqual((await load(signal)).runs, []);
  assert.deepEqual(details, []);
  jobs.mode = 'local';
  await assert.rejects(load(signal));
});

test('반복 실행 20개의 ID와 조회 순서를 보존하고 21개는 거부한다', async (t) => {
  const { add, details } = api(t);
  const ids = Array.from({ length: 20 }, (_, n) => base + '-job-try' + (20 - n));
  ids.forEach(add);
  const result = await load(signal);
  assert.deepEqual(
    result.runs.map((r) => r.id),
    ids,
  );
  assert.deepEqual(
    details,
    ids.map((id) => '/api/demo/runs/' + id),
  );
  assert.equal(runLabel(result.runs[0]), sample.name + ' · try20');
  add(base);
  await assert.rejects(load(signal));
  assert.equal(details.length, 20);
});

test('허용한 시나리오와 영문 소문자·숫자 1~20자리의 반복 접미사만 상세 조회한다', async (t) => {
  const { add, details } = api(t);
  const prefix = 'demo/runs/' + base + '-job-';
  assert.equal(endpoint(prefix + 'a'.repeat(20)), '/api/' + prefix + 'a'.repeat(20));
  for (const value of ['', 'a'.repeat(21), 'A', 'x-y', '../', 'abc?raw', 'abc#', 'xyz%2F']) {
    assert.throws(() => endpoint(prefix + value));
  }
  assert.throws(() => endpoint('demo/runs/synthetic-v2-seed-43-job-x'));
  add(base);
  add(base + '-job-../outside');
  await assert.rejects(load(signal));
  assert.deepEqual(details, []);
});

test('중복 ID·작업 기록 불일치·요약 합계 차이는 검증에 실패한다', async (t) => {
  const { add, jobs, list } = api(t);
  add(base);
  add(base);
  await assert.rejects(load(signal));
  jobs.items.pop();
  list.items.pop();
  jobs.items[0].id = base + '-job-other';
  await assert.rejects(load(signal));
  jobs.items[0] = { ...template };
  list.items[0].failureCount++;
  await assert.rejects(load(signal));
});

test('로컬과 게시본은 고정 실행 4개의 기존 순서를 유지하고 게시본은 워커 조회를 허용하지 않는다', async (t) => {
  const responses = structuredClone(recording.responses);
  responses['demo/runs/synthetic-v3-seed-42'] = JSON.parse(
    gunzipSync(readFileSync(new URL('../scripts/fleet.json.gz', import.meta.url))).toString('utf8'),
  );
  const ids = [base, 'synthetic-v1-seed-43', 'synthetic-v2-seed-42', 'synthetic-v3-seed-42'];
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    Response.json(responses[url.replace(/^\/(?:api|snapshots)\//, '').replace(/\.json$/, '')]),
  );
  assert.deepEqual(
    (await load(signal)).runs.map((run) => run.id),
    ids,
  );
  Object.defineProperty(globalThis, '__LAB_CAPTURED_AT__', {
    configurable: true,
    value: recording.capturedAt,
  });
  t.after(() => {
    Reflect.deleteProperty(globalThis, '__LAB_CAPTURED_AT__');
  });
  const pages = (await import('../src/model.ts' + '?pages')) as typeof import('../src/model.ts');
  assert.equal(pages.endpoint('demo/runs'), '/snapshots/demo/runs.json');
  assert.throws(() => pages.endpoint('worker/observation'));
  assert.throws(() => pages.endpoint('demo/runs/' + base + '-job-1'));
  assert.deepEqual(
    (await pages.load(signal)).runs.map((run) => run.id),
    ids,
  );
  responses['jobs/observation'].mode = 'integration';
  await assert.rejects(pages.load(signal));
});

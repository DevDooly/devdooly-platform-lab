import test from 'node:test';
import assert from 'node:assert/strict';
import {
  freshness,
  pollWorker,
  validateWorker,
  workerLabel,
  type Observation,
  type WorkerJob,
  type WorkerRead,
} from '../src/worker.ts';

const at = '2026-12-30T04:00:00.123456Z';
const now = Date.parse(at);
const active: WorkerJob = {
  id: 'synthetic-v1-seed-42',
  admission: 'ACTIVE',
  dispatch: 'PENDING',
  exportStatus: 'PENDING',
  submittedAt: '2026-12-30T03:59:59Z',
};
const current: Observation = {
  kind: 'lab-worker',
  schemaVersion: 1,
  enabled: true,
  state: 'WORKING',
  stage: 'DISPATCH',
  generation: 2,
  heartbeatAt: at,
  observedAt: at,
  lag: 0,
  lagObservedAt: at,
  activeRunId: active.id,
  items: [
    active,
    { ...active, id: 'next', admission: 'QUEUED', exportStatus: 'WAITING' },
    { ...active, id: 'previous', admission: 'RELEASED', dispatch: 'COMMITTED', exportStatus: 'EXPORTED' },
  ],
};

test('단발 실행과 아직 시작 전인 워커, 정지를 처리 중으로 표시하지 않는다', () => {
  const local = validateWorker({
    ...current,
    enabled: false,
    state: 'WAITING',
    stage: 'IDLE',
    generation: 0,
    heartbeatAt: null,
    lag: null,
    lagObservedAt: null,
    activeRunId: null,
    items: [],
  });
  assert.equal(workerLabel({ data: local }, now), '단발 실행');
  assert.equal(workerLabel({ data: { ...local, enabled: true } }, now), '시작 대기');
  assert.equal(workerLabel({ data: { ...current, state: 'STOPPED' } }, now), '정지');
  for (const bad of [
    { state: 'IDLE' },
    { generation: 1 },
    { heartbeatAt: at },
    { lag: 0, lagObservedAt: at },
  ]) {
    assert.throws(() => validateWorker({ ...local, ...bad }));
  }
});

test('처리 결과 저장 후 offset 커밋 전과 후를 구분하고 슬롯·작업 상태를 대조한다', () => {
  assert.deepEqual(validateWorker(current), current);
  for (const change of [{ dispatch: 'COMMITTED' }, { exportStatus: 'WAITING' }]) {
    validateWorker({ ...current, stage: 'IDLE', items: [{ ...active, ...change }] });
  }
  for (const items of [
    [],
    [active, active],
    [active, { ...active, id: 'other' }],
    [{ ...active, dispatch: 'COMMITTED', exportStatus: 'WAITING' }],
    [{ ...active, exportStatus: 'EXPORTED' }],
    [{ ...active, extra: true }],
    [active, { ...active, id: 'x', admission: 'QUEUED' }],
    [active, { ...active, id: 'x', admission: 'RELEASED' }],
  ])
    assert.throws(() => validateWorker({ ...current, items }));
  for (const id of ['../../file', 'a/b', 'X', 'a'.repeat(65), '']) {
    assert.throws(() => validateWorker({ ...current, activeRunId: id, items: [{ ...active, id }] }));
  }
});

test('추가·누락 필드, 잘못된 날짜·숫자·상태와 20건 초과 응답을 거부한다', () => {
  const over = Array.from({ length: 21 }, (_, i) => ({ ...current.items[1], id: 'task-' + i }));
  for (const bad of [
    { privateData: 'hidden' },
    { kind: 'lab-batch' },
    { schemaVersion: 2 },
    { enabled: 'true' },
    { state: '__proto__' },
    { stage: 'constructor' },
    { generation: -1 },
    { lag: 0.5 },
    { lag: Number.MAX_SAFE_INTEGER + 1 },
    { lag: null },
    { lagObservedAt: null },
    { heartbeatAt: '2026-02-30T12:00:00Z' },
    { observedAt: '2026-12-30T12:00:00' },
    { activeRunId: null },
    { activeRunId: 'another' },
    { activeRunId: null, items: over },
  ])
    assert.throws(() => validateWorker({ ...current, ...bad }));
  const { generation: _, ...incomplete } = current;
  assert.throws(() => validateWorker(incomplete));
});

test('heartbeat와 lag는 각각 30초에 만료되며 방금 수신한 응답도 만료될 수 있다', () => {
  const clock = now + 30_000;
  const later = new Date(clock).toISOString();
  assert.equal(freshness(at, clock - 1), 'fresh');
  assert.equal(freshness(at, clock), 'expired');
  assert.equal(freshness(null, clock), 'unknown');
  assert.equal(freshness(later, now), 'clock');
  assert.equal(workerLabel({ data: current }, now), '처리 중');
  assert.equal(workerLabel({ data: current }, now - 6000), '시계 확인 필요');
  const old = { ...current, observedAt: later, lagObservedAt: later };
  assert.equal(workerLabel({ data: old, receivedAt: clock }, clock), '관측 만료');
  assert.equal(freshness(old.lagObservedAt, clock), 'fresh');
  const delayedLag = { ...current, observedAt: later, heartbeatAt: later };
  assert.equal(workerLabel({ data: delayedLag }, clock), '처리 중');
  assert.equal(freshness(delayedLag.lagObservedAt, clock), 'expired');
});

test('조회 실패와 잘못된 본문은 마지막 정상 수신 시각을 보존하고 다음 정상 응답에서 회복한다', async (t) => {
  const replies = [
    Response.json(current),
    new Response('unavailable', { status: 503 }),
    Response.json({ ...current, debug: 'private' }),
    new Response(JSON.stringify(current).replace('"kind"', '"k\\u0069nd":"other","kind"'), {
      headers: { 'content-type': 'application/json' },
    }),
    Response.json({ ...current, generation: 3 }),
  ];
  const fetcher = t.mock.method(globalThis, 'fetch', async () => replies.shift());
  const signal = new AbortController().signal;
  const first = await pollWorker({}, signal);
  assert.deepEqual(first.data, current);
  const [url, options] = fetcher.mock.calls[0]!.arguments;
  assert.equal(url, '/api/worker/observation');
  assert.equal(options?.cache, 'no-store');
  assert.equal(options?.credentials, 'omit');
  assert.equal(options?.redirect, 'error');
  let previous: WorkerRead = { ...first, receivedAt: now - 9000 };
  for (let i = 0; i < 3; i++) {
    const failed = await pollWorker(previous, signal);
    assert.equal(workerLabel(failed, now), '조회 실패');
    assert.equal(failed.data, first.data);
    assert.equal(failed.receivedAt, previous.receivedAt);
    previous = failed;
  }
  const next = await pollWorker(previous, signal);
  assert.equal(next.data?.generation, 3);
  assert.equal(next.failedAt, undefined);
});

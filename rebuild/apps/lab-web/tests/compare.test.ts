import assert from 'node:assert/strict';
import test from 'node:test';
import type { Outcome, Run } from '../src/model.ts';
import {
  compareEvents,
  compareSensors,
  comparisonReport,
  filterGroups,
  readRun,
} from '../src/compare/comparison.ts';

const time = '2026-01-01T00:00:00Z';
const row = (sequence: number, change: Partial<Outcome> = {}): Outcome => ({
  sequence,
  eventId: 'evt-001',
  sensorId: 'sensor-A',
  eventTime: time,
  value: 10,
  status: 'SUCCESS',
  reason: 'ACCEPTED',
  ...change,
});
const failed = { status: 'FAILED', reason: 'OUT_OF_ORDER' } as const;
const run = (outcomes: Outcome[]): Run => ({
  id: 'run-42',
  name: '테스트',
  seed: 42,
  status: 'COMPLETED',
  synthetic: true,
  scenario: 'sensor-validation-v1',
  description: '합성 입력',
  inputCount: outcomes.length,
  successCount: outcomes.length,
  failureCount: 0,
  duplicateCount: 0,
  pendingCount: 0,
  observedAt: time,
  startedAt: time,
  completedAt: time,
  outcomes,
  series: outcomes.map(() => ({ eventTime: time, sensorId: 'sensor-A', value: 10 })),
  failureReasons: [],
});

test('같은 이벤트 ID를 순번으로 구분하고 다섯 분류를 숫자 순서로 표시한다', () => {
  const a = [row(10), row(7), row(2), row(3), row(1), row(7, { eventId: 'second' })];
  const b = [row(3, failed), row(2, { ...failed, value: null }), row(1)];
  const groups = compareEvents(a, b);
  assert.deepEqual(
    groups.map((g) => [g.sequence, g.kind]),
    [
      [1, 'same'],
      [2, 'input'],
      [3, 'decision'],
      [7, 'ambiguous'],
      [10, 'missing'],
    ],
  );
  assert.deepEqual(groups[0]?.inputDiff, []);
  assert.deepEqual(groups[1]?.inputDiff, ['value']);
  assert.deepEqual(groups[1]?.decisionDiff, ['status', 'reason']);
  assert.deepEqual(groups[2]?.inputDiff, []);
  assert.equal(groups[3]?.inputDiff, null);
  assert.equal(groups[4]?.decisionDiff, null);
  assert.equal(filterGroups(groups, 'changed', '').length, 4);
});

test('같은 시각의 다른 표기, 숫자 0과 null, 원문 공백·대소문자를 구분한다', () => {
  const groups = compareEvents(
    [row(1, { value: 0 })],
    [
      row(1, {
        sensorId: 'sensor-a',
        eventId: ' evt-001',
        eventTime: time.replace('Z', '+00:00'),
        value: null,
      }),
    ],
  );
  assert.deepEqual(groups[0]?.inputDiff, ['eventId', 'sensorId', 'eventTime', 'value']);
  assert.deepEqual(groups[0]?.decisionDiff, []);
});

test('한쪽 후보가 검색되면 모호한 순번의 모든 후보와 반대쪽을 보존한다', () => {
  const right = [row(2), row(2, { sensorId: 'B-only' })];
  const groups = compareEvents([row(2)], right);
  const matches = filterGroups(groups, 'ambiguous', ' b-ONLY ');
  assert.equal(matches[0]?.a.length, 1);
  assert.deepEqual(matches[0]?.b, right);
  assert.deepEqual(filterGroups(groups, 'input', 'b-only'), []);
});

test('센서는 ID 원문으로 집계하고 미관측과 실패 0건을 구별한다', () => {
  const sensors = compareSensors(
    [row(1), row(1, failed), row(2, { sensorId: 'sensor-A ' })],
    [row(1), row(2, { sensorId: 'sensor-a' })],
  );
  assert.deepEqual(
    sensors.map((item) => item.sensorId),
    ['sensor-A', 'sensor-A ', 'sensor-a'],
  );
  assert.equal(sensors[0]?.a?.inputCount, 2);
  assert.equal(sensors[0]?.a?.failureCount, 1);
  assert.equal(sensors[0]?.b?.failureCount, 0);
  assert.equal(sensors[1]?.b, null);
  assert.equal(sensors[2]?.a, null);
});

test('보고서는 화면의 20개 제한과 무관하게 조건에 맞는 순번과 공개 필드만 저장한다', () => {
  const a = run(Array.from({ length: 24 }, (_, i) => ({ ...row(i + 1), extra: 'hidden' })));
  const b = run([row(1)]);
  const report = comparisonReport(a, b, '로컬 파일 기록', 'changed', ' EVT ');
  assert.deepEqual(report.view, { query: ' EVT ', filter: 'changed', totalGroups: 24, matchedGroups: 23 });
  assert.equal(report.groups.length, 23);
  assert.equal(report.groups.at(-1)?.sequence, 24);
  assert.equal(JSON.stringify(report).includes('hidden'), false);
  assert.equal(report.a.observedAt, time);
  assert.equal(report.b.outcomeCount, 1);
  assert.deepEqual(comparisonReport(a, b, 'test', 'all', '없음').groups, []);
});

test('두 파일은 각각 UTF-8·크기·JSON 문법·실행 형식·행 수 검사를 거친다', async () => {
  const sample = run([row(1)]);
  const blob = new Blob(['\uFEFF', JSON.stringify(sample)]);
  assert.equal(
    await readRun(blob, (input) => {
      assert.deepEqual(input, sample);
      return sample;
    }),
    sample,
  );
  for (const invalid of [
    new Blob([new Uint8Array(8_388_609)]),
    new Blob([new Uint8Array([0xff])]),
    new Blob(['{']),
  ]) {
    await assert.rejects(readRun(invalid, () => sample));
  }
  await assert.rejects(
    readRun(blob, () => {
      throw new Error('schema');
    }),
    /schema/,
  );
  await assert.rejects(
    readRun(blob, () => run(Array.from({ length: 20_001 }, (_, i) => row(i + 1)))),
    /rows/,
  );
});

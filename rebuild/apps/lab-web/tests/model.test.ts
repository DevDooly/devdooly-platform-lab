import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateRun, type Run } from '../src/model.ts';
import { csv, eventFile } from '../src/export.ts';

const when = '2026-01-01T00:00:00Z';
const point = { sensorId: 'sensor-a', eventTime: when, value: 0 };
const fixture: Run = {
  id: 'run',
  seed: 42,
  name: 'test',
  synthetic: true,
  scenario: 'example',
  description: 'test',
  startedAt: when,
  completedAt: when,
  observedAt: when,
  status: 'COMPLETED',
  inputCount: 2,
  successCount: 1,
  failureCount: 1,
  duplicateCount: 0,
  pendingCount: 0,
  outcomes: [
    { sequence: 1, eventId: 'evt-1', ...point, status: 'SUCCESS', reason: 'ACCEPTED' },
    { sequence: 2, eventId: 'evt-2', ...point, status: 'FAILED', value: 120, reason: 'OUT_OF_RANGE' },
  ],
  series: [point],
  failureReasons: [{ reason: 'OUT_OF_RANGE', count: 1 }],
};

test('판정 합계와 성공 차트, 실패 사유를 모두 검증한다', () => {
  assert.equal(validateRun(fixture).series[0].value, 0);
  for (const bad of [
    { successCount: 2 },
    { failureReasons: [] },
    { pendingCount: 1 },
    { synthetic: false },
    { outcomes: [] },
    { series: [{ ...point, value: 42 }] },
    { startedAt: 'invalid' },
    { inputCount: 20_001 },
  ]) {
    assert.throws(() => validateRun({ ...fixture, ...bad }));
  }
});
test('검색 결과가 비어도 조건과 건수를 남기고 CSV의 수식 문자열을 보호한다', () => {
  const file = eventFile(fixture, { status: 'ALL', query: '=1+2', reason: null }, []);
  assert.equal(file.schemaVersion, 1);
  assert.equal(file.counts.matchedOutcomes, 0);
  assert.equal(file.counts.availableOutcomes, 2);
  assert.ok(csv(file).includes("'=1+2"));
  assert.equal(csv(file).trim().split('\r\n').length, 2);
  assert.equal(csv(file).split('\r\n')[0].split(',').length, 21);
});
test('센서 필터가 있으면 v2의 23개 열과 원래 순번을 보존한다', () => {
  const file = eventFile(
    fixture,
    { status: 'FAILED', query: '', reason: null, sensorId: 'sensor-a' },
    fixture.outcomes.slice(1),
  );
  assert.equal(file.schemaVersion, 2);
  assert.equal(file.outcomes[0].sequence, 2);
  for (const row of csv(file).trim().split('\r\n')) assert.equal(row.split(',').length, 23);
});

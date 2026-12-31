import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compareEvents } from '../src/compare/comparison.ts';
import { parseUniqueJson, readEventFile, selectRows } from '../src/compare/eventFile.ts';

const file = (json: string) => new File([json], 'saved.json');
const sampleA = readFileSync(new URL('./fixtures/offline-events-a-v1.json', import.meta.url), 'utf8');
const sampleB = readFileSync(new URL('./fixtures/offline-events-b-v2.json', import.meta.url), 'utf8');
const original = JSON.parse(sampleA);
const open = (value: unknown) => readEventFile(file(JSON.stringify(value)));

test('원본 v1·v2 예제의 다섯 순번과 중복 후보를 유지한다', async () => {
  const a = await readEventFile(file(sampleA));
  const b = await readEventFile(file(sampleB));
  assert.equal(a.source.observedAt, null);
  assert.equal(b.filters.sensorId, 'sample-sensor');
  assert.equal(b.counts.reportedInputCount, 6);
  assert.equal(b.outcomes.length, 4);
  const groups = compareEvents(a.outcomes, b.outcomes);
  assert.deepEqual(
    groups.map((g) => g.kind),
    ['same', 'decision', 'input', 'missing', 'ambiguous'],
  );
  assert.deepEqual(
    groups[4]?.a.map((x) => x.eventId),
    ['sample-005-a', 'sample-005-b'],
  );
  assert.equal(groups[4]?.b.length, 1);
  assert.equal(
    selectRows(a.outcomes, { status: 'FAILED', reason: 'OUT_OF_RANGE', query: ' SAMPLE-003 ' }).length,
    1,
  );
});

test('문자열 속 구두점은 보존하고, 이스케이프 표기가 다른 중복 키를 거부한다', async () => {
  const object = { 'a:b': [{ '""': '":\\"' }, { '""': '\\' }] };
  assert.deepEqual(parseUniqueJson(JSON.stringify(object)), object);
  assert.throws(() => parseUniqueJson('{"a":0,"a":1}'));
  assert.throws(() => parseUniqueJson('{"a":[{"\\u0061":42,"a":3}]}'));
  await assert.rejects(readEventFile(file(sampleA.replace('"mode"', '"\\u006dode":"live","mode"'))));
});

test('유효한 UTF-8과 단일 BOM, 바이트 상한, 실제 읽은 크기를 검증한다', async () => {
  const bytes = 8_388_608;
  const padded = '\uFEFF' + sampleA + ' '.repeat(bytes - file(sampleA).size - 3);
  assert.equal((await readEventFile(file(padded))).bytes, bytes);
  await assert.rejects(readEventFile(file(padded + ' ')));
  await assert.rejects(readEventFile(file('\uFEFF\uFEFF' + sampleA)));
  await assert.rejects(readEventFile(new File([new Uint8Array([255])], 'bad.json')));
  const larger = file(padded + ' ');
  Object.defineProperty(larger, 'size', { value: 1 });
  await assert.rejects(readEventFile(larger));
});

test('빈 사유와 센서도 정확히 검사하며 실패 시각과 순번 0을 유지한다', async () => {
  const row = {
    ...original.outcomes[0],
    sequence: 0,
    sensorId: '',
    reason: '',
    eventTime: 'wrong',
    value: null,
  };
  const doc = {
    ...original,
    schemaVersion: 2,
    filters: { query: 'SAMPLE-00', sensorId: '', status: 'SUCCESS', reason: '' },
    counts: { reportedInputCount: 0, availableOutcomes: 1, matchedOutcomes: 1 },
    outcomes: [row],
  };
  assert.deepEqual((await open(doc)).outcomes[0], row);
  for (const different of [
    { sensorId: ' ' },
    { reason: 'ACCEPTED' },
    { query: 'other' },
    { status: 'FAILED' },
  ]) {
    await assert.rejects(open({ ...doc, filters: { ...doc.filters, ...different } }));
  }
});

test('필수·추가 필드, 버전, 출처, 세 건수, 원시 필드가 맞지 않으면 거부한다', async () => {
  for (const changed of [
    { extra: 1 },
    { source: null },
    { schemaVersion: 0 },
    { schemaVersion: 2 },
    { filters: { ...original.filters, sensorId: '' } },
    { filters: { status: 'ALL', query: '' } },
    { source: { ...original.source, observedAt: 'not-a-date' } },
    { source: { ...original.source, mode: 'unknown' } },
    { counts: { ...original.counts, reportedInputCount: Number.MAX_SAFE_INTEGER + 1 } },
    { counts: { ...original.counts, availableOutcomes: 5 } },
    { counts: { ...original.counts, matchedOutcomes: 0 } },
  ])
    await assert.rejects(open({ ...original, ...changed }));
  for (const changed of [
    { sequence: -1 },
    { eventId: null },
    { status: 'ALL' },
    { value: '3' },
    { other: 'x' },
  ]) {
    const [first, ...rest] = original.outcomes;
    await assert.rejects(open({ ...original, outcomes: [{ ...first, ...changed }, ...rest] }));
  }
});

test('최대 20,000행과 빈 검색 결과를 읽고 초과분은 거부한다', async () => {
  const batch = (length: number) =>
    open({
      ...original,
      counts: { reportedInputCount: 20_001, availableOutcomes: 20_001, matchedOutcomes: length },
      outcomes: Array.from({ length }, () => original.outcomes[0]),
    });
  assert.equal((await batch(0)).outcomes.length, 0);
  assert.equal((await batch(20_000)).outcomes.length, 20_000);
  await assert.rejects(batch(20_001));
});

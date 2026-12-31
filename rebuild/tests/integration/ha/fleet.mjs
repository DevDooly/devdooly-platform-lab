import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

export const sample = 'synthetic-v3-seed-42';
export const inputs = [sample, sample + '-job-base2', sample + '-job-base3'];
const scripts = new URL('../../../apps/lab-web/scripts/', import.meta.url);
const reference = JSON.parse(readFileSync(new URL('recording.json', scripts), 'utf8')).responses[
  'jobs/observation'
].items.find((j) => j.id === sample);
const expected = JSON.parse(
  gunzipSync(readFileSync(new URL('fleet.json.gz', scripts)), { maxOutputLength: 8 * 1024 * 1024 }),
).outcomes;
assert.equal(expected.length, 20_000);
const reasons = [
  'ACCEPTED',
  'ACCEPTED',
  'ACCEPTED',
  'ACCEPTED',
  'ACCEPTED',
  'INVALID_TIMESTAMP',
  'OUT_OF_ORDER',
  'OUT_OF_RANGE',
  'DUPLICATE_EVENT_ID',
  'DUPLICATE_EVENT_ID',
];
for (const [i, row] of expected.entries()) {
  assert.equal(row.sequence, i + 1);
  assert.equal(row.sensorId, 'sensor-' + String(i % 10000).padStart(4, '0'));
  assert.equal(row.reason, i < 10000 ? 'ACCEPTED' : reasons[i % 10]);
}

export function verifyJob(job, rows) {
  assert.equal(job.id.split('-job-')[0], sample);
  for (const key of ['sourceHash', 'resultHash', 'failuresHash']) assert.equal(job[key], reference[key], key);
  assert.equal(rows.length, expected.length);
  for (let i = 0; i < rows.length; i++)
    assert.deepEqual(rows[i], expected[i], 'Wrong verdict at ' + job.id + ' #' + (i + 1));
}

export function expectedLog(count) {
  const log = inputs.slice(0, count).map((id, i) => [i, id, reference.sourceHash]);
  return createHash('sha256').update(JSON.stringify(log)).digest('hex');
}

export function verifyCounts(measured, count) {
  assert.deepEqual(measured, {
    jobs: count,
    uniqueSequences: count * 20000,
    success: count * 15000,
    uniqueSuccessIds: count * 15000,
    failed: count * 3000,
    duplicateInputs: count * 2000,
  });
}

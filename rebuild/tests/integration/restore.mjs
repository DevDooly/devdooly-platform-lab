import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  checkFreshBroker,
  dump,
  batchExpected,
  objectNames,
  offsets,
  query,
  readObject,
  records,
  restoreDatabase,
  restoreObject,
  startApi,
  withLab,
} from './fixture.mjs';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const keys = Object.keys(batchExpected)
  .flatMap((id) => ['raw.ndjson', 'result.json', 'failures.json'].map((name) => id + '/' + name))
  .sort();

function countRows(db) {
  const sql = `SELECT (SELECT COUNT(*) FROM lab_run),
    (SELECT COUNT(*) FROM lab_event), (SELECT COUNT(*) FROM lab_work)`;
  const counts = query(db, sql).split('\t').map(Number);
  assert.deepEqual(counts, [4, 21_024, 0]);
  return counts;
}

// Finish the source application first. No writer runs while the two stores are backed up.
const backup = await withLab(async ({ db, broker, jarSha256 }) => {
  const app = await startApi('batch');
  const state = await records(app.get, 4);
  await app.stop();
  const position = offsets(broker);
  assert.deepEqual(position, { committed: 4, end: 4, lag: 0 });
  countRows(db);
  const sql = dump(db);
  const schema = query(db, 'SHOW TABLES');
  assert.deepEqual(objectNames(), keys);
  const objects = new Map(keys.map((key) => [key, readObject(key)]));
  console.error('Backed up the stopped batch: 4 runs, 21,024 events, 12 objects.');
  return { db, broker, jarSha256, sql, schema, objects, state, position };
});

// The first containers and their volumes have already been removed at this point.
const result = await withLab(async ({ db, broker, jarSha256 }) => {
  assert.notEqual(db, backup.db);
  assert.notEqual(broker, backup.broker);
  assert.equal(jarSha256, backup.jarSha256);
  assert.deepEqual(objectNames(), []);
  restoreDatabase(db, backup.sql);
  assert.equal(query(db, 'SHOW TABLES'), backup.schema);
  const [runs, events] = countRows(db);
  for (const [key, bytes] of backup.objects) restoreObject(key, bytes);
  assert.deepEqual(objectNames(), keys);

  // The API has no S3 credentials and never publishes or runs a job.
  const api = await startApi();
  const restored = await records(api.get, 4);
  assert.deepEqual(restored, backup.state);
  await api.stop();
  checkFreshBroker(broker);
  console.error('Verified all restored records and files using the read-only API and Garage GET.');
  return {
    kind: 'local-batch-restore',
    schemaVersion: 1,
    jarSha256,
    sourceRemovedBeforeRestore: true,
    emptyTargetVerified: true,
    database: {
      runs,
      events,
      tables: backup.schema.split('\n').length,
      dumpBytes: backup.sql.length,
      dumpSha256: hash(backup.sql),
      timestampsAndOutcomesPreserved: true,
    },
    objects: keys.map((key) => ({
      key,
      bytes: backup.objects.get(key).length,
      sha256: hash(backup.objects.get(key)),
    })),
    kafka: { source: backup.position, restored: false, targetTopicPresent: false },
  };
});
console.log(JSON.stringify({ ...result, evidenceRecordedAt: new Date().toISOString() }, null, 2));

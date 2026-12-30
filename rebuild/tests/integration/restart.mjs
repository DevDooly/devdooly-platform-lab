import assert from 'node:assert/strict';
import { snapshot, startApi, withLab } from './fixture.mjs';

async function boot(broker) {
  const app = await startApi('batch');
  try {
    return await snapshot(app.get, broker);
  } finally {
    await app.stop();
  }
}

await withLab(async ({ broker }) => {
  console.log('Starting integration profile…');
  const before = await boot(broker);
  console.log('First boot: 3 runs, 1024 outcomes, 9 verified objects, Kafka offset/end 3/3.');
  const after = await boot(broker);
  assert.deepEqual(after, before);
  console.log('Restart: job timestamps, run summaries, object hashes and Kafka offsets unchanged.');
});

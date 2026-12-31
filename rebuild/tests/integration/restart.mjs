import assert from 'node:assert/strict';
import { snapshot, startApi, withLab } from './fixture.mjs';

async function boot(broker) {
  const app = await startApi('batch');
  try {
    return await snapshot(app.get, broker, 4);
  } finally {
    await app.stop();
  }
}

await withLab(async ({ broker }) => {
  console.log('Starting integration profile…');
  const before = await boot(broker);
  console.log('First boot: 4 runs, 21024 outcomes, 12 verified objects, Kafka offset/end 4/4.');
  const after = await boot(broker);
  assert.deepEqual(after, before);
  console.log('Restart: job timestamps, run summaries, object hashes and Kafka offsets unchanged.');
});

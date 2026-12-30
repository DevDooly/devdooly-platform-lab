import assert from 'node:assert/strict';
import { launch, until } from './fixture.mjs';

export const view = '/api/worker/observation';
export const jobs = '/api/jobs/observation';

export async function submit(id) {
  const child = launch('submit', { id });
  await until('submit exit', () => child.exited);
  if (child.code !== 0) throw child.failure();
  assert.ok(child.stdout.includes('LAB_SUBMITTED'));
}

export async function ready(api, worker, count, generation) {
  return worker.waitFor('work delivered, exported and committed', async () => {
    const o = await api.get(view);
    return (
      o.generation === generation &&
      o.state === 'IDLE' &&
      !o.activeRunId &&
      o.items.length === count &&
      o.items.every(
        (w) => w.admission === 'RELEASED' && w.dispatch === 'COMMITTED' && w.exportStatus === 'EXPORTED',
      ) &&
      (count === 0 || (o.lag === 0 && Date.parse(o.lagObservedAt) >= Date.parse(o.items[0].submittedAt))) &&
      o
    );
  });
}

export async function dbState(api) {
  const observations = (await api.get(jobs)).items;
  const runs = (await api.get('/api/demo/runs')).items;
  const outcomes = {};
  for (const { id } of runs) outcomes[id] = (await api.get('/api/demo/runs/' + id)).outcomes;
  return { jobs: observations, runs, outcomes };
}

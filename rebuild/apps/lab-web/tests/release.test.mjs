import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hash, identity, isNewer, readBundle } from '../worker/release.mjs';

const repo = 'DevDooly/devdooly-platform-lab';
const ref = 'refs/heads/main';
const source = {
  repository: repo,
  repository_id: '1414206687',
  repository_owner_id: '20290608',
  ref,
  environment: 'cloudflare-demo',
  workflow_ref: repo + '/.github/workflows/cloudflare-demo.yml@' + ref,
  event_name: 'push',
  sha: 'a'.repeat(40),
  run_number: '17',
  run_attempt: '1',
};

test('only the protected main deployment workflow is accepted', () => {
  const next = identity(source);
  for (const key of Object.keys(source)) assert.throws(() => identity({ ...source, [key]: 'wrong' }));
  assert.throws(() => identity({ ...source, event_name: 'pull_request_target' }));
  assert.ok(isNewer(next, undefined));
  assert.ok(isNewer({ ...next, attempt: 2 }, next));
  assert.ok(!isNewer(next, next));
  assert.ok(!isNewer({ ...next, run: 16, attempt: 7 }, next));
  assert.ok(!isNewer({ ...next, commit: 'b'.repeat(40), attempt: 2 }, next));
});

test('check signed manifest, commit, path, content and completeness before publication', async () => {
  const data = new FormData();
  const assets = {};
  const commit = source.sha;
  for (const name of [
    'index.html',
    'logo.svg',
    'snapshots/demo/runs.json',
    'snapshots/jobs/observation.json',
    'snapshots/platform/summary.json',
    'snapshots/platform/releases.json',
    '_astro/file.js',
  ]) {
    const blob = new Blob([name]);
    data.set(name, blob);
    assets[name] = await hash(await blob.arrayBuffer());
  }
  async function pack() {
    const manifest = new Blob([JSON.stringify({ commit, assets })]);
    data.set('release.json', manifest);
    return hash(await manifest.arrayBuffer());
  }
  const digest = await pack();
  assert.equal((await readBundle(data, digest, commit)).size, 8);
  await assert.rejects(readBundle(data, digest, 'b'.repeat(40)));
  await assert.rejects(readBundle(data, '0'.repeat(64), commit));
  assets['.env'] = assets['logo.svg'];
  data.set('.env', data.get('logo.svg'));
  await assert.rejects(readBundle(data, await pack(), commit));
  delete assets['.env'];
  data.set('logo.svg', new Blob(['changed']));
  await assert.rejects(readBundle(data, await pack(), commit));
  delete assets['logo.svg'];
  await assert.rejects(readBundle(data, await pack(), commit));
});

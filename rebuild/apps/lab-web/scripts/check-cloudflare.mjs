import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { paths } from './recording.mjs';

const origin = 'https://devdooly-platform-lab.devdooly.workers.dev/';
const commit = process.env.GITHUB_SHA;
assert.match(commit, /^[a-f0-9]{40}$/);

async function get(path, status = 200) {
  const response = await fetch(origin + path + '?commit=' + commit, {
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(response.status, status, path + ' returned ' + response.status);
  return response;
}

async function verify() {
  const release = await (await get('release.json')).json();
  assert.equal(release.commit, commit, 'Waiting for ' + commit + ', found ' + release.commit);
  const expected = new Set(['index.html', 'logo.svg', ...paths.map((path) => 'snapshots/' + path + '.json')]);
  const entries = Object.entries(release.assets);
  assert(entries.length <= 100);
  for (const [path, hash] of entries) {
    assert(expected.delete(path) || /^_astro\/[\w.-]+\.(?:js|css)$/.test(path), 'Unexpected asset');
    const bytes = new Uint8Array(await (await get(path === 'index.html' ? '' : path)).arrayBuffer());
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, 'SHA-256 mismatch for ' + path);
    if (path === 'index.html') {
      const refs = [...new TextDecoder().decode(bytes).matchAll(/["']\/(_astro\/[\w.-]+\.(?:js|css))["']/g)];
      assert(
        refs.length > 0 && refs.every(([, name]) => Object.hasOwn(release.assets, name)),
        'Missing HTML dependency',
      );
    }
  }
  assert.equal(expected.size, 0, 'Incomplete release');
  await get('api/jobs/observation', 404);
  console.log(origin, commit, entries.length, 'assets verified. API returned 404.');
}

const until = Date.now() + 10 * 60_000;
for (;;) {
  try {
    await verify();
    break;
  } catch (error) {
    if (Date.now() >= until || !process.env.GITHUB_ACTIONS) throw error;
    console.log(error.message);
    await delay(15000);
  }
}

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const target = 'https://devdooly-platform-lab.devdooly.workers.dev/__release';
const manifest = await readFile('dist-cloudflare/release.json');
const { commit, assets } = JSON.parse(manifest);
assert.equal(commit, process.env.GITHUB_SHA);
const files = new FormData();
files.set('release.json', new Blob([manifest]), 'release.json');
for (const [path, hash] of Object.entries(assets)) {
  assert.match(path, /^(index\.html|logo\.svg|_astro\/[\w.-]+\.(js|css)|snapshots\/[\w/-]+\.json)$/);
  const file = await readFile('dist-cloudflare/' + path);
  assert.equal(createHash('sha256').update(file).digest('hex'), hash);
  files.set(path, new Blob([file]), 'asset');
}

const digest = createHash('sha256').update(manifest).digest('hex');
const request = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
request.searchParams.set('audience', target + '/' + digest);
const id = await fetch(request, {
  redirect: 'error',
  headers: { Authorization: 'Bearer ' + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
});
assert.equal(id.status, 200, 'GitHub OIDC request failed');
const { value } = await id.json();
assert(value);
const result = await fetch(target, {
  method: 'POST',
  redirect: 'error',
  headers: { Authorization: 'Bearer ' + value, 'X-Manifest': digest },
  body: files,
  signal: AbortSignal.timeout(90000),
});
if (!result.ok) throw Error('Cloudflare publish failed, HTTP ' + result.status);
assert.equal((await result.json()).commit, commit);
console.log('Published', commit, Object.keys(assets).length, 'files');

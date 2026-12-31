import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'astro';
import { paths } from './recording.mjs';

// Workers serves these static files at /. Never publish the live API build.
process.env.LAB_CLOUDFLARE = '1';
await build({});
const out = new URL('../dist-cloudflare/', import.meta.url);
const files = await readdir(out, { recursive: true, withFileTypes: true });
const expected = new Set(['index.html', 'logo.svg', ...paths.map((name) => 'snapshots/' + name + '.json')]);
for (const file of files) {
  if (file.isDirectory()) continue;
  assert.ok(file.isFile(), 'Only static files may be published');
  const name = relative(fileURLToPath(out), join(file.parentPath, file.name)).replaceAll('\\', '/');
  assert.ok(expected.delete(name) || /^_astro\/[\w.-]+\.(?:js|css)$/.test(name), 'Unexpected asset ' + name);
}
assert.equal(expected.size, 0, 'Missing public snapshot or entry file');
const html = await readFile(new URL('index.html', out), 'utf8');
assert.ok(html.includes('/_astro/') && !html.includes('/devdooly-platform-lab/rebuild/'), 'Wrong base URL');

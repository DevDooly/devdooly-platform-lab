import { createRemoteJWKSet, jwtVerify } from 'jose';

const issuer = 'https://token.actions.githubusercontent.com';
const keys = createRemoteJWKSet(new URL(issuer + '/.well-known/jwks'));
const repo = 'DevDooly/devdooly-platform-lab';
const ref = 'refs/heads/main';
export const target = 'https://devdooly-platform-lab.devdooly.workers.dev/__release';

export function identity(payload) {
  const { sha, run_number, run_attempt } = payload;
  if (
    payload.repository !== repo ||
    payload.repository_id !== '1414206687' ||
    payload.repository_owner_id !== '20290608' ||
    payload.ref !== ref ||
    payload.environment !== 'cloudflare-demo' ||
    payload.workflow_ref !== repo + '/.github/workflows/cloudflare-demo.yml@' + ref ||
    !['push', 'workflow_dispatch'].includes(payload.event_name) ||
    !/^[a-f0-9]{40}$/.test(sha) ||
    ![run_number, run_attempt].every((n) => /^[1-9]\d{0,12}$/.test(n))
  )
    throw Error('Wrong workflow identity');
  return { commit: sha, run: Number(run_number), attempt: Number(run_attempt) };
}

export async function authenticate(token, digest) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('Invalid manifest ID');
  const { payload } = await jwtVerify(token, keys, {
    issuer,
    audience: target + '/' + digest,
    algorithms: ['RS256'],
    requiredClaims: ['exp', 'iat', 'nbf'],
    maxTokenAge: '5m',
  });
  return identity(payload);
}

export async function hash(bytes) {
  const result = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(result), (n) => n.toString(16).padStart(2, '0')).join('');
}

export function isNewer(next, current) {
  return (
    !current ||
    next.run > current.run ||
    (next.run === current.run && next.commit === current.commit && next.attempt > current.attempt)
  );
}

export async function readBundle(form, digest, commit) {
  const manifest = await form.get('release.json').arrayBuffer();
  if (manifest.byteLength > 16384 || (await hash(manifest)) !== digest) throw Error('Unverified manifest');
  const release = JSON.parse(new TextDecoder().decode(manifest));
  const entries = Object.entries(release.assets);
  if (release.commit !== commit || entries.length > 100) throw Error('Wrong release');
  const files = new Map([['release.json', manifest]]);
  for (const [name, expected] of entries) {
    if (!/^(index\.html|logo\.svg|_astro\/[\w.-]+\.(js|css)|snapshots\/[\w/-]+\.json)$/.test(name))
      throw Error('Invalid path');
    const bytes = await form.get(name).arrayBuffer();
    if (!bytes.byteLength || bytes.byteLength > 7 * 1024 * 1024 || (await hash(bytes)) !== expected)
      throw Error('Invalid file');
    files.set(name, bytes);
  }
  for (const required of [
    'index.html',
    'logo.svg',
    'snapshots/demo/runs.json',
    'snapshots/jobs/observation.json',
    'snapshots/platform/summary.json',
    'snapshots/platform/releases.json',
  ]) {
    if (!files.has(required)) throw Error('Incomplete demo');
  }
  return files;
}

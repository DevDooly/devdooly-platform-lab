import { DurableObject } from 'cloudflare:workers';
import { authenticate, isNewer, readBundle, target } from './release.mjs';

const types = {
  html: 'text/html; charset=utf-8',
  svg: 'image/svg+xml',
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json',
};
const reject = (status) => new Response(null, { status });

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const demo = env.DEMO.getByName('production');
    if (request.method === 'POST' && request.url === target) {
      const token = request.headers.get('Authorization')?.match(/^Bearer (\S+)$/)?.[1];
      if (!token) return reject(401);
      const digest = request.headers.get('X-Manifest');
      const identity = await authenticate(token, digest).catch(() => null);
      if (!identity) return reject(403);
      const size = Number(request.headers.get('Content-Length'));
      if (!size || size > 20 * 1024 * 1024) return reject(413);
      // Send only verified release metadata and files across the binding.
      return demo.fetch(target, {
        method: 'POST',
        headers: {
          'Content-Type': request.headers.get('Content-Type'),
          'X-Release': JSON.stringify(identity),
          'X-Manifest': digest,
        },
        body: request.body,
      });
    }
    if (!['GET', 'HEAD'].includes(request.method)) return reject(405);
    const path = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (
      !/^(index\.html|logo\.svg|release\.json|_astro\/[\w.-]+\.(js|css)|snapshots\/[\w/-]+\.json)$/.test(path)
    )
      return reject(404);
    const response = await demo.fetch(url.origin + '/' + path, { method: request.method });
    return response.status === 204 ? env.BOOTSTRAP.fetch(request) : response;
  },
};

export class Demo extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(
      'CREATE TABLE IF NOT EXISTS active (id INTEGER PRIMARY KEY, revision TEXT, run INTEGER, attempt INTEGER)',
    );
    this.sql.exec('CREATE TABLE IF NOT EXISTS assets (path TEXT PRIMARY KEY, data BLOB, previous INTEGER)');
  }
  current() {
    const row = this.sql.exec('SELECT * FROM active WHERE id=1').toArray()[0];
    return row && { commit: row.revision, run: row.run, attempt: row.attempt };
  }
  async fetch(request) {
    if (request.method === 'POST') {
      const next = JSON.parse(request.headers.get('X-Release'));
      let files;
      try {
        files = await readBundle(await request.formData(), request.headers.get('X-Manifest'), next.commit);
      } catch {
        return reject(422);
      }
      // No await between comparing the revision and replacing the complete set.
      if (!isNewer(next, this.current())) return reject(409);
      this.ctx.storage.transactionSync(() => {
        this.sql.exec("DELETE FROM assets WHERE previous=1 OR path NOT GLOB '_astro/*'");
        this.sql.exec('UPDATE assets SET previous=1');
        for (const [name, data] of files)
          this.sql.exec('INSERT OR REPLACE INTO assets VALUES (?, ?, 0)', name, data);
        this.sql.exec('INSERT OR REPLACE INTO active VALUES(1,?,?,?)', next.commit, next.run, next.attempt);
      });
      return Response.json(next);
    }
    const active = this.current();
    if (!active) return reject(204);
    const name = new URL(request.url).pathname.slice(1);
    const asset = this.sql.exec('SELECT data FROM assets WHERE path=?', name).toArray()[0];
    if (!asset) return reject(404);
    return new Response(request.method === 'HEAD' ? null : asset.data, {
      headers: {
        'Content-Type': types[name.split('.').pop()],
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': name.startsWith('_astro/') ? 'public, max-age=31536000, immutable' : 'no-store',
        'X-Lab-Commit': active.commit,
      },
    });
  }
}

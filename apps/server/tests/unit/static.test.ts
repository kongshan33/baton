import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { serveStatic } from '../../src/server/static.js';
const original = process.cwd();
/** Runs `fn` against a tiny HTTP server that only serves static files, from a temp "installation". */
async function withSite(
  files: Record<string, string>,
  fn: (get: (path: string) => Promise<Response>) => Promise<void>,
) {
  const root = mkdtempSync(resolve(tmpdir(), 'baton-static-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(resolve(root, name, '..'), { recursive: true });
    writeFileSync(resolve(root, name), text);
  }
  writeFileSync(resolve(root, 'secret.txt'), 'outside the web root');
  process.chdir(root);
  const server = createServer((req, res) => {
    if (!serveStatic(new URL(req.url!, 'http://x').pathname, res)) {
      res.writeHead(404);
      res.end('not static');
    }
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as { port: number }).port;
  try {
    await fn((path) => fetch('http://127.0.0.1:' + port + path));
  } finally {
    process.chdir(original);
    await new Promise((ok) => server.close(ok));
  }
}
const site = {
  'apps/web/dist/index.html': '<!doctype html><title>今天 · Baton 任务工作台</title>',
  'apps/web/dist/assets/index-AbC123_-.js': 'console.log(1)',
  'apps/web/dist/assets/style-XyZ.css': 'body{}',
  'apps/web/dist/assets/logo-Q1.svg': '<svg/>',
  'apps/web/dist/assets/notes.txt': 'not an allowed type',
  'apps/server/src/web/index.html': '<title>workspace</title>',
  'apps/server/src/web/app.js': 'legacy',
  'apps/server/src/web/style.css': 'legacy css',
  'apps/server/src/web/client.js': 'legacy client',
  'apps/server/src/web/today.js': 'removed page script',
};
test('the console page is never cached and carries the right type', async () => {
  await withSite(site, async (get) => {
    const r = await get('/');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.match(await r.text(), /任务工作台/);
  });
});
test('hashed assets are immutable and typed by extension', async () => {
  await withSite(site, async (get) => {
    for (const [path, type] of [
      ['/assets/index-AbC123_-.js', 'text/javascript; charset=utf-8'],
      ['/assets/style-XyZ.css', 'text/css; charset=utf-8'],
      ['/assets/logo-Q1.svg', 'image/svg+xml'],
    ]) {
      const r = await get(path);
      assert.equal(r.status, 200, path);
      assert.equal(r.headers.get('content-type'), type);
      assert.equal(r.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    }
  });
});
test('asset paths cannot leave the assets directory', async () => {
  // URL parsing already collapses `..` segments, so the handler is also exercised with raw strings:
  // whatever reaches it must be rejected by its own check, not by the caller's normalisation.
  const raw = [
    '/assets/../../secret.txt',
    '/assets/..',
    '/assets/../secret.txt',
    '/assets/..%2f..%2fsecret.txt',
    '/assets/%2e%2e/secret.txt',
    '/assets/.hidden.js',
    '/assets/sub/index-AbC123_-.js',
    '/assets/index-AbC123_-.js/',
    '/assets/index-AbC123_-.js\\0',
    '/assets/..\\secret.txt',
    '/assets/',
    '/assets',
  ];
  await withSite(site, async () => {
    for (const path of raw) {
      let written = false;
      const res = { writeHead: () => (written = true), end: () => (written = true) };
      assert.equal(serveStatic(path, res as never), false, path);
      assert.equal(written, false, path + ' must not write a response');
    }
  });
  // And over HTTP, where the client and server both normalise: the odd forms stay inside the site.
  await withSite(site, async (get) => {
    for (const path of ['/assets/..%2f..%2fsecret.txt', '/assets/.hidden.js', '/assets/']) {
      const r = await get(path);
      assert.equal(r.status, 404, path);
      assert.notEqual(await r.text(), 'outside the web root', path);
    }
  });
});
test('only known asset types are served, and missing files fall through', async () => {
  await withSite(site, async (get) => {
    assert.equal((await get('/assets/notes.txt')).status, 404);
    assert.equal((await get('/assets/missing-1.js')).status, 404);
    assert.equal(await (await get('/assets/missing-1.js')).text(), 'not static');
  });
});
test('the legacy workspace keeps its files and the removed page script is gone', async () => {
  await withSite(site, async (get) => {
    assert.equal(await (await get('/workspace')).text(), '<title>workspace</title>');
    assert.equal(await (await get('/app.js')).text(), 'legacy');
    assert.equal(await (await get('/style.css')).text(), 'legacy css');
    assert.equal(await (await get('/client.js')).text(), 'legacy client');
    assert.equal((await get('/workspace')).headers.get('cache-control'), 'no-store');
    for (const gone of ['/today.js', '/today.css', '/today.html']) {
      assert.equal(await (await get(gone)).text(), 'not static', gone);
    }
  });
});
test('an unbuilt console answers 503 with the fix, not a broken page', async () => {
  await withSite({ 'apps/server/src/web/index.html': 'x' }, async (get) => {
    const r = await get('/');
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.match(await r.text(), /npm run build/);
  });
});

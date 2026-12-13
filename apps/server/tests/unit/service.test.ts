import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:net';
import { get } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Store } from '../../src/store/store.js';
import { App } from '../../src/server/app.js';
import { draftExamples } from '../fixtures/draft-handoff.js';
import { serve } from '../../src/server/server.js';
import { provision } from '../../src/server/auth.js';
import {
  PROTOCOL_VERSION,
  findService,
  readDiscovery,
  removeDiscovery,
  writeDiscovery,
} from '../../src/server/discovery.js';
function stateDir() {
  const base = resolve('work/p4');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(resolve(base, 'service-'));
  provision(dir, [
    { id: 'owner', role: 'owner', projects: ['p'] },
    { id: 'worker', role: 'reviewer', projects: ['p'], taskIds: ['t'] },
  ]);
  return dir;
}
const token = (dir: string, id: string) =>
  readFileSync(resolve(dir, 'tokens', id + '.token'), 'utf8').trim();
const noDriver = () => {
  throw new Error('no driver in service tests');
};
async function withService(
  fn: (h: { dir: string; store: Store; host: Awaited<ReturnType<typeof serve>> }) => Promise<void>,
  options: Parameters<typeof serve>[2] = {},
) {
  const dir = stateDir(),
    store = new Store(resolve(dir, 'control.sqlite')),
    host = await serve(new App(store, dir, noDriver), 0, options);
  try {
    await fn({ dir, host, store });
  } finally {
    await host.close();
    store.close();
  }
}
const mint = (url: string, bearer?: string, cookie?: string) =>
  fetch(url + '/exchange', {
    method: 'POST',
    headers: {
      ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}),
      ...(cookie ? { Cookie: cookie, Origin: url } : {}),
    },
    body: '{}',
  });
const visit = (link: string) => fetch(link, { redirect: 'manual' });
test('42.2.2 quick input is versioned, tab-bound, single-use and cannot launch a task', async () => {
  let now = Date.now();
  await withService(
    async ({ dir, host, store }) => {
      store.put('projects', 'p', { id: 'p', name: 'Demo', repo: dir });
      const { exchange, unsupported } = draftExamples;
      const bearer = { Authorization: 'Bearer ' + token(dir, 'owner') };
      const issue = (payload: unknown) =>
        fetch(host.url + '/exchange', {
          method: 'POST',
          headers: bearer,
          body: JSON.stringify(payload),
        });
      const rpc = (cookie: string, method: string, params: unknown) =>
        fetch(host.url + '/api', {
          method: 'POST',
          headers: cookie ? { Cookie: cookie, Origin: host.url } : bearer,
          body: JSON.stringify({ method, params }),
        });
      for (const payload of [
        unsupported,
        { ...exchange, draftPrefillVersion: 2 },
        { ...exchange, protocolVersion: 1 },
      ])
        assert.equal((await issue(payload)).status, 409);
      assert.equal((await issue({ ...exchange, target: '/?view=tasks' })).status, 400);
      assert.equal(
        (await issue({ ...exchange, prefill: { ...exchange.prefill, projectId: 'foreign' } }))
          .status,
        403,
      );
      const link = (await (await issue(exchange)).json()) as { url: string };
      const query = { projectId: 'p', source: 'quick', inputId: exchange.prefill.inputId };
      assert.deepEqual(await (await rpc('', 'baton_task_status', query)).json(), {
        found: false,
        pending: true,
      });
      assert.equal((await issue(exchange)).status, 409);
      const opened = await visit(link.url);
      assert.equal(opened.status, 302);
      assert.equal((await visit(link.url)).status, 401);
      const redirect = opened.headers.get('location')!;
      assert.match(redirect, /^\/\?project=p&prefill=[0-9a-f]{64}$/);
      assert.ok(!link.url.includes(exchange.prefill.inputId));
      const cookie = opened.headers.get('set-cookie')!.split(';')[0];
      const marker = new URL(redirect, host.url).searchParams.get('prefill')!;
      const take = (key: string, tab = marker) =>
        rpc(key, 'draft_prefill_take', { projectId: 'p', marker: tab });
      const other = await visit(
        ((await (await mint(host.url, token(dir, 'owner'))).json()) as { url: string }).url,
      );
      assert.equal((await take(other.headers.get('set-cookie')!.split(';')[0])).status, 410);
      assert.equal((await take(cookie, 'wrong-tab')).status, 410);
      assert.equal((await take('')).status, 403);
      assert.deepEqual(await (await take(cookie)).json(), exchange.prefill);
      assert.equal((await take(cookie)).status, 410);
      const another = (await (await issue(exchange)).json()) as { url: string };
      now += 61000;
      assert.equal((await visit(another.url)).status, 401);
      assert.deepEqual(await (await rpc('', 'baton_task_status', query)).json(), {
        found: false,
        pending: false,
      });
      assert.equal(store.all('tasks').length, 0);
      assert.equal(store.all('submissions').length, 0);
      // An explicit confirmation binds the visible input to the session that took it.
      const submit = { projectId: 'p', inputId: query.inputId, goal: 'Reviewed playback goal' };
      const foreign = other.headers.get('set-cookie')!.split(';')[0];
      assert.equal((await rpc(foreign, 'tasks_submit', submit)).status, 403);
      assert.equal((await rpc(cookie, 'tasks_submit', { ...submit, start: true })).status, 400);
      const first = (await (await rpc(cookie, 'tasks_submit', submit)).json()) as {
        id: string;
        status: string;
      };
      assert.equal(first.status, 'DRAFT');
      const receipt = (await (await rpc('', 'baton_task_status', query)).json()) as {
        found: boolean;
        handoff: { taskId: string };
      };
      assert.equal(receipt.found, true);
      assert.equal(receipt.handoff.taskId, first.id);
      assert.equal((await rpc(cookie, 'tasks_submit', submit)).status, 200);
      assert.equal(
        (await rpc(cookie, 'tasks_submit', { ...submit, goal: 'different' })).status,
        409,
      );
      assert.equal((await issue(exchange)).status, 409);
      assert.equal(store.all('tasks').length, 1);
      assert.equal(store.db.prepare('SELECT count(*) AS n FROM authorizations').get()?.n, 0);
    },
    { now: () => now },
  );
});

test('one-time open link signs the browser in once', async () => {
  await withService(async ({ dir, host }) => {
    const r = await mint(host.url, token(dir, 'owner'));
    assert.equal(r.status, 200);
    const { url, expiresAt } = (await r.json()) as { url: string; expiresAt: number };
    assert.ok(url.startsWith(host.url + '/open?code='));
    assert.ok(expiresAt > Date.now());
    const first = await visit(url);
    assert.equal(first.status, 302);
    assert.equal(first.headers.get('location'), '/');
    assert.equal(first.headers.get('cache-control'), 'no-store');
    const cookie = first.headers.get('set-cookie')!.split(';')[0];
    assert.match(cookie, /^baton_session=/);
    const identity = await fetch(host.url + '/api', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: host.url },
      body: JSON.stringify({ method: 'identity' }),
    });
    assert.equal(identity.status, 200);
    assert.equal(((await identity.json()) as { id: string }).id, 'owner');
    // Reuse and unknown codes are rejected without a session.
    for (const again of [url, host.url + '/open?code=forged', host.url + '/open']) {
      const r2 = await visit(again);
      assert.equal(r2.status, 401);
      assert.equal(r2.headers.get('set-cookie'), null);
    }
  });
});
test('open links expire and only the local owner credential can mint them', async () => {
  await withService(
    async ({ dir, host }) => {
      const { url } = (await (await mint(host.url, token(dir, 'owner'))).json()) as {
        url: string;
      };
      await new Promise((ok) => setTimeout(ok, 80));
      assert.equal((await visit(url)).status, 401);
      assert.equal((await mint(host.url)).status, 401);
      assert.equal((await mint(host.url, token(dir, 'worker'))).status, 403);
      // A browser session cannot mint further links.
      const login = await fetch(host.url + '/login', {
        method: 'POST',
        headers: { Origin: host.url },
        body: JSON.stringify({ token: token(dir, 'owner') }),
      });
      const cookie = login.headers.get('set-cookie')!.split(';')[0];
      assert.equal((await mint(host.url, undefined, cookie)).status, 403);
      // Host checks still apply to the unauthenticated open route (DNS rebinding).
      const { url: fresh } = (await (await mint(host.url, token(dir, 'owner'))).json()) as {
        url: string;
      };
      const target = new URL(fresh);
      const status = await new Promise<number>((ok, fail) =>
        get(
          {
            host: '127.0.0.1',
            port: target.port,
            path: target.pathname + target.search,
            headers: { Host: 'evil.invalid:' + target.port },
          },
          (r) => {
            r.resume();
            ok(r.statusCode!);
          },
        ).on('error', fail),
      );
      assert.equal(status, 403);
    },
    { openLinkTtlMs: 20 },
  );
});
test('health reports pid and protocol version', async () => {
  await withService(async ({ host }) => {
    const health = (await (await fetch(host.url + '/health')).json()) as Record<string, unknown>;
    assert.deepEqual(health, {
      ok: true,
      pid: process.pid,
      protocolVersion: PROTOCOL_VERSION,
      draftPrefillVersion: 1,
      draftIntents: ['complete'],
      lifecycle: 'running',
    });
  });
});
test('requested port falls back to a random port only when allowed', async () => {
  const blocker: Server = createServer();
  await new Promise<void>((ok) => blocker.listen(0, '127.0.0.1', ok));
  const busy = (blocker.address() as { port: number }).port;
  const dir = stateDir(),
    store = new Store(resolve(dir, 'control.sqlite')),
    app = new App(store, dir, noDriver);
  try {
    await assert.rejects(serve(app, busy), { code: 'EADDRINUSE' });
    const host = await serve(app, busy, { fallbackToRandomPort: true });
    assert.notEqual(new URL(host.url).port, String(busy));
    await host.close();
  } finally {
    store.close();
    blocker.close();
  }
});
test('discovery file is private, atomic and only removed by its owner process', async () => {
  const dir = stateDir();
  assert.deepEqual(await findService(dir), { status: 'stopped' });
  const d = { url: 'http://127.0.0.1:1', pid: process.pid, protocolVersion: 1, startedAt: 1 };
  writeDiscovery(dir, d);
  assert.equal(statSync(resolve(dir, 'service.json')).mode & 0o777, 0o600);
  assert.deepEqual(readDiscovery(dir), d);
  removeDiscovery(dir, process.pid + 1);
  assert.ok(existsSync(resolve(dir, 'service.json')));
  removeDiscovery(dir, process.pid);
  assert.equal(existsSync(resolve(dir, 'service.json')), false);
  writeFileSync(resolve(dir, 'service.json'), '{"url":');
  assert.equal(readDiscovery(dir), null);
});
test('findService distinguishes running, stale, unreachable and mismatched services', async () => {
  await withService(async ({ dir, host }) => {
    const live = {
      url: host.url,
      pid: process.pid,
      protocolVersion: PROTOCOL_VERSION,
      startedAt: Date.now(),
    };
    writeDiscovery(dir, live);
    assert.deepEqual(await findService(dir), {
      status: 'running',
      discovery: live,
      lifecycle: 'running',
    });
    writeDiscovery(dir, { ...live, protocolVersion: PROTOCOL_VERSION + 1 });
    assert.equal((await findService(dir)).status, 'mismatch');
    // A record older than the process now holding the pid describes a reused pid.
    writeDiscovery(dir, { ...live, startedAt: 1 });
    assert.deepEqual(await findService(dir), { status: 'stopped' });
    // Recorded process is gone.
    const exited = spawn(process.execPath, ['-e', '']);
    await new Promise((ok) => exited.on('exit', ok));
    writeDiscovery(dir, { ...live, pid: exited.pid! });
    assert.deepEqual(await findService(dir), { status: 'stopped' });
    writeDiscovery(dir, { ...live, url: 'http://example.com:80' });
    assert.deepEqual(await findService(dir), { status: 'stopped' });
    // Live pid, nothing listening: unreachable, never treated as safe to replace.
    const closed: Server = createServer();
    await new Promise<void>((ok) => closed.listen(0, '127.0.0.1', ok));
    const port = (closed.address() as { port: number }).port;
    await new Promise((ok) => closed.close(ok));
    writeDiscovery(dir, { ...live, url: 'http://127.0.0.1:' + port });
    assert.equal((await findService(dir)).status, 'unreachable');
  });
});
function start(args: string[]) {
  const p = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  p.stdout!.on('data', (x) => (out += x));
  p.stderr!.on('data', (x) => (out += x));
  return {
    p,
    lines: () => out,
    async waitFor(pattern: RegExp, ms = 15000) {
      for (let t = 0; t < ms; t += 50) {
        const m = out.match(pattern);
        if (m) return m;
        if (p.exitCode !== null) break;
        await new Promise((ok) => setTimeout(ok, 50));
      }
      throw new Error('timed out waiting for ' + pattern + ':\n' + out);
    },
  };
}
const exited = (p: ChildProcess) =>
  new Promise<number | null>((ok) => (p.exitCode !== null ? ok(p.exitCode) : p.on('exit', ok)));
test('serve --open signs in, ui open reuses it, and exit removes discovery', async () => {
  const dir = stateDir();
  const server = start(['apps/server/build/src/cli/serve.js', dir, '--open', '--print-url']);
  try {
    const [link] = await server.waitFor(/http:\/\/127\.0\.0\.1:\d+\/open\?code=\S+/);
    const d = readDiscovery(dir)!;
    assert.equal(d.pid, server.p.pid);
    assert.equal(d.protocolVersion, PROTOCOL_VERSION);
    assert.ok(link.startsWith(d.url));
    assert.equal((await visit(link)).status, 302);
    // A second open attaches to the running service instead of starting another one.
    const second = start(['apps/server/build/src/cli/ui.js', 'open', dir, '--print-url']);
    assert.equal(await exited(second.p), 0, second.lines());
    const [link2] = second.lines().match(/http:\/\/\S+\/open\?code=\S+/)!;
    assert.equal((await visit(link2)).status, 302);
    const third = start(['apps/server/build/src/cli/serve.js', dir, '--open', '--print-url']);
    assert.equal(await exited(third.p), 0, third.lines());
    const plain = start(['apps/server/build/src/cli/serve.js', dir]);
    assert.equal(await exited(plain.p), 1);
    assert.match(plain.lines(), /already running at http:\/\/127\.0\.0\.1:\d+/);
  } finally {
    server.p.kill('SIGTERM');
    await exited(server.p);
  }
  assert.equal(existsSync(resolve(dir, 'service.json')), false);
  const stopped = start(['apps/server/build/src/cli/ui.js', 'open', dir, '--print-url']);
  assert.equal(await exited(stopped.p), 1);
  assert.match(stopped.lines(), /not running/);
});

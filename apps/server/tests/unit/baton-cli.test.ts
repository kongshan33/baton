import { tickAndWait } from '../support/tick.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:net';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { Store } from '../../src/store/store.js';
import { App } from '../../src/server/app.js';
import { serve } from '../../src/server/server.js';
import { provision } from '../../src/server/auth.js';
import {
  PROTOCOL_VERSION,
  alive,
  readDiscovery,
  writeDiscovery,
} from '../../src/server/discovery.js';
import { harnessPython } from '../../src/domain/harness-python.js';
import { resolveState } from '../../src/cli/state.js';
import { scenario } from '../support/scenario.js';
const CLI = resolve('apps/server/build/src/cli/baton.js');
function base() {
  const dir = resolve('work/p4');
  mkdirSync(dir, { recursive: true });
  return dir;
}
function initializedState() {
  const dir = mkdtempSync(resolve(base(), 'cli-'));
  provision(dir, [{ id: 'owner', role: 'owner', projects: ['p'] }]);
  return dir;
}
const freshPath = () => resolve(mkdtempSync(resolve(base(), 'cli-empty-')), 'state');
const token = (dir: string) => readFileSync(resolve(dir, 'tokens/owner.token'), 'utf8').trim();
function baton(args: string[], env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    timeout: 60000,
    env: { ...process.env, BATON_STATE_DIR: '', BATON_BROWSER: '/usr/bin/true', ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}
async function batonAsync(args: string[], env: Record<string, string> = {}) {
  return new Promise<{ code: number | null; out: string; err: string }>((ok) => {
    const p = spawn(process.execPath, [CLI, ...args], {
      env: { ...process.env, BATON_STATE_DIR: '', BATON_BROWSER: '/usr/bin/true', ...env },
    });
    let out = '',
      err = '';
    p.stdout.on('data', (x) => (out += x));
    p.stderr.on('data', (x) => (err += x));
    p.on('exit', (code) => ok({ code, out, err }));
  });
}
/** Stops any service left behind in `dir`, without touching unrelated processes. */
async function cleanup(dir: string) {
  const d = readDiscovery(dir);
  if (d && d.pid !== process.pid && alive(d.pid)) {
    process.kill(d.pid, 'SIGTERM');
    for (let i = 0; i < 50 && alive(d.pid); i++) await new Promise((ok) => setTimeout(ok, 100));
  }
}
test('help, version, bare non-TTY invocation and usage errors', () => {
  const help = baton(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.out, /baton open/);
  assert.match(baton(['stop', '--help']).out, /--cancel-running/);
  assert.match(baton(['--version']).out, /^baton \d+\.\d+\.\d+/);
  const state = freshPath();
  const bare = baton([], { BATON_STATE_DIR: state });
  assert.equal(bare.code, 0);
  assert.match(bare.out, /Usage: baton/);
  assert.equal(existsSync(state), false);
  assert.equal(baton(['launch']).code, 2);
  assert.equal(baton(['status', '--cancel-running']).code, 2);
  assert.equal(baton(['logs', '--lines']).code, 2);
});
test('state directory follows option, environment, then the main Git worktree', () => {
  const saved = process.env.BATON_STATE_DIR;
  delete process.env.BATON_STATE_DIR;
  try {
    const outside = realpathSync(mkdtempSync(resolve(tmpdir(), 'baton-nogit-')));
    assert.deepEqual(resolveState('rel', outside), {
      ok: true,
      dir: resolve(outside, 'rel'),
      source: 'option',
    });
    process.env.BATON_STATE_DIR = 'env-state';
    assert.equal(
      (resolveState(undefined, outside) as { dir: string }).dir,
      resolve(outside, 'env-state'),
    );
    delete process.env.BATON_STATE_DIR;
    assert.deepEqual(resolveState(undefined, outside), {
      ok: false,
      reason: 'not inside a Git repository',
    });
    const repo = realpathSync(mkdtempSync(resolve(base(), 'cli-repo-')));
    const git = (cwd: string, args: string[]) =>
      assert.equal(spawnSync('git', ['-C', cwd, ...args]).status, 0, args.join(' '));
    git(repo, ['init', '-q']);
    writeFileSync(resolve(repo, 'a.txt'), 'a');
    git(repo, ['add', 'a.txt']);
    git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init']);
    mkdirSync(resolve(repo, 'sub'));
    const main = resolveState(undefined, resolve(repo, 'sub'));
    assert.deepEqual(main, {
      ok: true,
      dir: resolve(repo, '.baton'),
      source: 'git',
      hint: undefined,
    });
    const linked = resolve(repo + '-wt');
    git(repo, ['worktree', 'add', '-q', '--detach', linked]);
    assert.equal((resolveState(undefined, linked) as { dir: string }).dir, resolve(repo, '.baton'));
    // A state directory at the old cwd-relative location is reported, not moved.
    mkdirSync(resolve(linked, '.baton'));
    writeFileSync(resolve(linked, '.baton/auth.json'), '[]');
    assert.match(String((resolveState(undefined, linked) as { hint?: string }).hint), /--state/);
    const bare = realpathSync(mkdtempSync(resolve(tmpdir(), 'baton-bare-')));
    git(bare, ['init', '-q', '--bare']);
    assert.deepEqual(resolveState(undefined, bare), {
      ok: false,
      reason: 'bare repository has no main worktree',
    });
  } finally {
    if (saved === undefined) delete process.env.BATON_STATE_DIR;
    else process.env.BATON_STATE_DIR = saved;
  }
});
test('uninitialized state: open, start and serve explain the gap; status and doctor create nothing', () => {
  const state = freshPath();
  for (const cmd of ['open', 'start', 'serve']) {
    const r = baton([cmd, '--state', state]);
    assert.equal(r.code, 1, cmd);
    assert.match(r.err, /not initialized/);
    assert.match(r.err, /ui -- init/);
  }
  const status = baton(['status', '--json', '--state', state]);
  assert.equal(status.code, 0);
  const s = JSON.parse(status.out);
  assert.equal(s.schemaVersion, 1);
  assert.equal(s.ok, true);
  assert.equal(s.data.initialized, false);
  assert.equal(s.data.service.status, 'stopped');
  assert.equal(s.data.openTasks, null);
  const doctor = baton(['doctor', '--json', '--state', state]);
  assert.equal(doctor.code, 1);
  const d = JSON.parse(doctor.out);
  assert.equal(d.ok, false);
  assert.equal(d.data.checks.find((c: { id: string }) => c.id === 'state').status, 'fail');
  assert.equal(existsSync(state), false);
});
test('start runs a detached service; open, status, logs and stop use it', async () => {
  const dir = initializedState();
  try {
    const started = baton(['start', '--state', dir]);
    assert.equal(started.code, 0, started.err);
    assert.match(started.out, /Baton started at http:\/\/127\.0\.0\.1:\d+/);
    const d = readDiscovery(dir)!;
    assert.equal(d.protocolVersion, PROTOCOL_VERSION);
    assert.equal(d.managedBy, 'cli');
    // The service outlives the CLI and leads its own process group (no controlling terminal).
    assert.ok(alive(d.pid));
    // Darwin denies exec of the setuid ps binary in a sandbox. Query getpgid(2) directly.
    const pgid = execFileSync(
      harnessPython(),
      ['-I', '-c', 'import os, sys; print(os.getpgid(int(sys.argv[1])))', String(d.pid)],
      { encoding: 'utf8', timeout: 5_000 },
    );
    assert.equal(Number(pgid.trim()), d.pid);
    assert.match(baton(['start', '--state', dir]).out, /already running/);
    const status = baton(['status', '--json', '--state', dir]);
    assert.equal(status.code, 0);
    const s = JSON.parse(status.out).data;
    assert.equal(s.service.status, 'running');
    assert.equal(s.service.lifecycle, 'running');
    assert.equal(s.service.managedBy, 'cli');
    assert.deepEqual([s.openTasks, s.waitingQuestions, s.activeExecutions], [0, 0, 0]);
    assert.ok(!status.out.includes(token(dir)));
    const human = baton(['status', '--state', dir]);
    assert.match(human.out, /0 open · 0 waiting for you · 0 executing/);
    const printed = baton(['open', '--print-url', '--state', dir]);
    assert.equal(printed.code, 0);
    const link = printed.out.trim();
    assert.ok(link.startsWith(d.url + '/open?code='));
    assert.match(printed.err, /60 seconds/);
    assert.equal((await fetch(link, { redirect: 'manual' })).status, 302);
    const opened = baton(['--web', '--state', dir]);
    assert.equal(opened.code, 0, opened.err);
    assert.ok(!opened.out.includes('code='));
    // Browser launcher failure: non-zero, retry command, service untouched, no login code printed.
    const failed = baton(['open', '--state', dir], { BATON_BROWSER: '/usr/bin/false' });
    assert.equal(failed.code, 1);
    assert.match(failed.err, /baton open --print-url/);
    assert.ok(!(failed.out + failed.err).includes('code='));
    assert.ok(alive(d.pid));
    appendFileSync(
      resolve(dir, 'logs/service.log'),
      'probe ' + d.url + '/open?code=secretcode Bearer ' + token(dir) + ' ' + token(dir) + '\n',
    );
    const logs = baton(['logs', '--state', dir]);
    assert.equal(logs.code, 0);
    assert.match(logs.out, /listening at http:\/\/127\.0\.0\.1/);
    assert.match(logs.out, /code=\[REDACTED\]/);
    assert.ok(!logs.out.includes('secretcode'));
    assert.ok(!logs.out.includes(token(dir)));
    const stopped = baton(['stop', '--state', dir]);
    assert.equal(stopped.code, 0, stopped.err);
    assert.match(stopped.out, /Baton stopped/);
    assert.doesNotMatch(stopped.out, /launchd|menu bar/i);
    assert.equal(alive(d.pid), false);
    assert.equal(existsSync(resolve(dir, 'service.json')), false);
    assert.match(baton(['status', '--state', dir]).out, /not running/);
    assert.equal(baton(['stop', '--state', dir]).code, 0);
  } finally {
    await cleanup(dir);
  }
});
test('CLI reuses a menu bar service and gives restart guidance only after a clean stop', async () => {
  const dir = initializedState();
  const child = spawn(
    process.execPath,
    [CLI, 'serve', '--managed-by', 'launchd', '--state', dir, '--port', '0'],
    {
      stdio: 'ignore',
      env: { ...process.env, BATON_NO_MENUBAR: '1' },
    },
  );
  const exited = new Promise((done) => child.once('exit', done));
  try {
    for (let i = 0; i < 150 && !readDiscovery(dir) && child.exitCode === null; i++)
      await new Promise((done) => setTimeout(done, 100));
    const record = readDiscovery(dir)!;
    assert.equal(record?.pid, child.pid);
    assert.equal(record.managedBy, 'launchd');
    const start = baton(['start', '--no-menubar', '--state', dir]);
    assert.equal(start.code, 0, start.err);
    assert.match(start.out, /already running/);
    assert.match(start.out, /menu bar \(launchd\)/);
    assert.deepEqual(readDiscovery(dir), record);
    const status = baton(['status', '--json', '--state', dir]);
    assert.equal(JSON.parse(status.out).data.service.managedBy, 'launchd');
    assert.match(baton(['status', '--state', dir]).out, /menu bar \(launchd\)/);

    // Older v2 records and unrecognized managers still identify the healthy instance.
    for (const managedBy of [undefined, 'future-manager']) {
      writeFileSync(resolve(dir, 'service.json'), JSON.stringify({ ...record, managedBy }));
      const legacy = JSON.parse(baton(['status', '--json', '--state', dir]).out);
      assert.equal(legacy.data.service.managedBy, null);
      assert.equal(legacy.data.service.pid, child.pid);
      assert.equal(legacy.data.service.status, 'running');
    }
    writeDiscovery(dir, record);
    const stopped = await batonAsync(['stop', '--state', dir]);
    assert.equal(stopped.code, 0, stopped.err);
    assert.match(stopped.out, /Start Service in the Baton menu bar/);
    assert.equal(await exited, 0);
    assert.equal(existsSync(resolve(dir, 'service.json')), false);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  }
});
test('concurrent starts leave exactly one controller', async () => {
  const dir = initializedState();
  try {
    const results = await Promise.all([1, 2, 3].map(() => batonAsync(['start', '--state', dir])));
    for (const r of results) assert.equal(r.code, 0, r.err);
    const urls = results.map((r) => r.out.match(/http:\/\/127\.0\.0\.1:\d+/)![0]);
    assert.equal(new Set(urls).size, 1);
    assert.equal(results.filter((r) => /Baton started/.test(r.out)).length <= 1, true);
    const d = readDiscovery(dir)!;
    // Losing children exit once they fail to take the controller lock.
    const servers = () =>
      spawnSync('pgrep', ['-f', 'serve --state ' + dir], { encoding: 'utf8' })
        .stdout.trim()
        .split('\n')
        .filter(Boolean)
        .map(Number);
    for (let i = 0; i < 50 && servers().length > 1; i++)
      await new Promise((ok) => setTimeout(ok, 100));
    assert.deepEqual(servers(), [d.pid]);
    assert.equal(baton(['stop', '--state', dir]).code, 0);
  } finally {
    await cleanup(dir);
  }
});
test('mismatched or unreachable records are reported and never replaced', async () => {
  const dir = initializedState();
  try {
    assert.equal(baton(['start', '--state', dir]).code, 0);
    const d = readDiscovery(dir)!;
    writeDiscovery(dir, { ...d, protocolVersion: 1 });
    const status = baton(['status', '--state', dir]);
    assert.equal(status.code, 1);
    assert.match(status.out, /protocol 1/);
    const start = baton(['start', '--state', dir]);
    assert.equal(start.code, 1);
    assert.match(start.err, /mismatch/);
    assert.equal(readDiscovery(dir)!.protocolVersion, 1);
    writeDiscovery(dir, d);
    assert.equal(baton(['stop', '--state', dir]).code, 0);
    // Live pid (this test process) on a port that does not answer.
    const closed: Server = createServer();
    await new Promise<void>((ok) => closed.listen(0, '127.0.0.1', ok));
    const port = (closed.address() as { port: number }).port;
    await new Promise((ok) => closed.close(ok));
    const record = {
      url: 'http://127.0.0.1:' + port,
      pid: process.pid,
      protocolVersion: PROTOCOL_VERSION,
      startedAt: Date.now(),
    };
    writeDiscovery(dir, record);
    const blocked = baton(['start', '--state', dir]);
    assert.equal(blocked.code, 1);
    assert.match(blocked.err, /unreachable/);
    assert.deepEqual(readDiscovery(dir), record);
    const doctor = JSON.parse(baton(['doctor', '--json', '--state', dir]).out);
    assert.equal(doctor.data.checks.find((c: { id: string }) => c.id === 'service').status, 'fail');
  } finally {
    await cleanup(dir);
  }
});
test('start that misses the health deadline cleans up only its own unpublished child', async () => {
  const dir = initializedState();
  try {
    const r = baton(['start', '--state', dir], { BATON_START_TIMEOUT_MS: '1' });
    assert.equal(r.code, 1);
    assert.match(r.err, /did not become healthy|exited during startup/);
    await new Promise((ok) => setTimeout(ok, 1500));
    assert.equal(baton(['status', '--state', dir]).code, 0);
    assert.match(baton(['status', '--state', dir]).out, /not running/);
  } finally {
    await cleanup(dir);
  }
});
test('foreground serve stops on Ctrl-C when idle and removes discovery', async () => {
  const dir = initializedState();
  const p = spawn(process.execPath, [CLI, 'serve', '--port', '0', '--state', dir], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  p.stdout.on('data', (x) => (out += x));
  for (let i = 0; i < 150 && !/listening/.test(out); i++)
    await new Promise((ok) => setTimeout(ok, 100));
  assert.match(out, /Baton listening at/);
  assert.equal(readDiscovery(dir)?.pid, p.pid);
  p.kill('SIGINT');
  const code = await new Promise((ok) => p.on('exit', ok));
  assert.equal(code, 0);
  assert.equal(existsSync(resolve(dir, 'service.json')), false);
});
async function stopRequest(url: string, dir: string, body: unknown, path = '/stop') {
  const r = await fetch(url + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token(dir) },
    body: JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
}
const lifecycle = async (url: string) =>
  ((await (await fetch(url + '/health')).json()) as { lifecycle: string }).lifecycle;
test('stop is refused with active executions; cancel drains and closes only after stop confirmation', async () => {
  const dir = initializedState(),
    store = new Store(resolve(dir, 'control.sqlite')),
    host = await serve(
      new App(store, dir, () => {
        throw new Error('no driver');
      }),
    );
  const task = { id: 't-active', projectId: 'p', status: 'RUNNING', activeRun: 'run-1' };
  try {
    store.tx(() => store.put('tasks', task.id, task));
    for (const path of ['/stop', '/shutdown']) {
      const refused = await stopRequest(host.url, dir, { cancelRunning: false }, path);
      assert.equal(refused.status, 409);
      assert.deepEqual(refused.body, { status: 'refused', activeExecutions: 1 });
    }
    assert.equal(await lifecycle(host.url), 'running');
    // Cancellation cannot be confirmed (no driver): the service keeps draining instead of closing.
    const draining = await stopRequest(host.url, dir, { cancelRunning: true });
    assert.equal(draining.status, 202);
    assert.equal(draining.body.cancelFailures, 1);
    await new Promise((ok) => setTimeout(ok, 700));
    assert.equal(await lifecycle(host.url), 'draining');
    const status = (await (
      await fetch(host.url + '/status', { headers: { Authorization: 'Bearer ' + token(dir) } })
    ).json()) as Record<string, unknown>;
    assert.equal(status.activeExecutions, 1);
    assert.equal(status.lifecycle, 'draining');
    // Once the execution is confirmed stopped, the next scheduler pass closes the service.
    store.tx(() => store.put('tasks', task.id, { ...task, activeRun: null, status: 'CANCELLED' }));
    let closed = false;
    for (let i = 0; i < 40 && !closed; i++) {
      await new Promise((ok) => setTimeout(ok, 100));
      closed = await fetch(host.url + '/health').then(
        () => false,
        () => true,
      );
    }
    assert.ok(closed);
  } finally {
    await host.close();
    store.close();
  }
});
test('draining scheduler advances existing runs but launches nothing new', async () => {
  const h = scenario();
  try {
    h.store.tx(() =>
      h.store.put('projects', 'p', {
        id: 'p',
        name: 'p',
        repo: h.workspace,
        workflow: {
          developer: 'author',
          reviewers: ['reviewer'],
          checks: [],
          humanRequired: false,
        },
      }),
    );
    const app = new App(h.store, h.dir, h.factory);
    const attempts = () => {
      const { core, driver } = h.core();
      try {
        return core.facts(h.id).attempts.length;
      } finally {
        driver.close();
      }
    };
    app.draining = true;
    for (let i = 0; i < 5; i++) app.tick();
    assert.equal(attempts(), 0);
    assert.equal(h.store.get<{ activeRun: string | null }>('tasks', h.id)!.activeRun, null);
    app.draining = false;
    for (let i = 0; i < 5 && !attempts(); i++) await tickAndWait(app);
    assert.ok(attempts() > 0);
  } finally {
    h.close();
  }
});
test('start launches matching macOS menu bar app and respects --no-menubar / state mismatch', async () => {
  const dir = initializedState();
  const appDir = resolve(mkdtempSync(resolve(base(), 'menubar-app-')), 'Baton.app');
  mkdirSync(resolve(appDir, 'Contents'), { recursive: true });
  const writePlist = (statePath: string) =>
    writeFileSync(
      resolve(appDir, 'Contents/Info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>BatonStateDirectory</key>
<string>${statePath}</string>
</dict></plist>`,
    );
  try {
    writePlist(dir);
    const launched = baton(['start', '--state', dir], {
      BATON_MENUBAR_APP: appDir,
      BATON_MENUBAR_LAUNCHER: '/usr/bin/true',
    });
    assert.equal(launched.code, 0, launched.err);
    assert.match(launched.out, /menubar started/);

    const skippedFlag = baton(['start', '--no-menubar', '--state', dir], {
      BATON_MENUBAR_APP: appDir,
      BATON_MENUBAR_LAUNCHER: '/usr/bin/true',
    });
    assert.equal(skippedFlag.code, 0, skippedFlag.err);
    assert.doesNotMatch(skippedFlag.out, /menubar started/);

    const failedLauncher = baton(['start', '--state', dir], {
      BATON_MENUBAR_APP: appDir,
      BATON_MENUBAR_LAUNCHER: '/usr/bin/false',
    });
    assert.equal(failedLauncher.code, 0, failedLauncher.err);
    assert.match(failedLauncher.err, /could not start menu bar app/);

    writePlist(freshPath());
    const mismatch = baton(['start', '--state', dir], {
      BATON_MENUBAR_APP: appDir,
      BATON_MENUBAR_LAUNCHER: '/usr/bin/false',
    });
    assert.equal(mismatch.code, 0, mismatch.err);
    assert.doesNotMatch(mismatch.out, /menubar started/);
    assert.doesNotMatch(mismatch.err, /could not start menu bar app/);

    assert.equal(baton(['stop', '--state', dir]).code, 0);
  } finally {
    await cleanup(dir);
  }
});

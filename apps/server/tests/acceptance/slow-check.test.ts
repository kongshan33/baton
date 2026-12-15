import { commandCenterRpc } from '../support/draft-rpc.js';
// 41.3.1. Standalone until the normal service can pass this test.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { request } from 'node:http';
import { json } from 'node:stream/consumers';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { CheckRun, Pipeline, Task } from '../../src/domain/types.js';
import { App } from '../../src/server/app.js';
import { provision } from '../../src/server/auth.js';
import { serve } from '../../src/server/server.js';
import type { Principal } from '../../src/server/types.js';
import { checkerRuntime } from '../../src/workspace/offline-check.js';
import { git } from '../../src/workspace/workspace.js';
import { confirmFixtureCheck } from '../support/confirmed-check.js';
import { scenario } from '../support/scenario.js';

// Trial and baseline see the original code. Only the implementation waits. Signal in the
// existing sandbox TMPDIR. The release file belongs to the observer outside the sandbox.
const probe = `
import os, sys, time
from pathlib import Path
sys.path.insert(0, os.getcwd())
from calc import multiply
if multiply(2, 3) == 6:
    marker = Path(os.environ["TMPDIR"]) / "slow-start"
    marker.write_text(str(os.getpid()))
    marker.replace(marker.with_suffix(".ready"))
    deadline = time.monotonic() + 30
    while not Path(__file__).with_name("release").exists():
        if time.monotonic() >= deadline:
            raise SystemExit("missing explicit release")
        time.sleep(.02)
    print("released")
`;

// An independent watchdog survives a wedged service or a failed observer. TreeGuard tracks
// creation times, including descendants in separate sessions. No signalling by bare PID.
const watchdog = `
import json, subprocess, sys, time
from pathlib import Path
sys.path.insert(0, "packages/harness")
from supervisor import TreeGuard
root = Path(sys.argv[-1])
proc = subprocess.Popen(sys.argv[1:], start_new_session=True)
guard = TreeGuard(proc)
try:
    deadline = time.monotonic() + 70
    while proc.poll() is None and time.monotonic() < deadline:
        if (root / "shutdown").exists():
            break
        time.sleep(.05)
finally:
    (root / "release").touch()
    (root / "shutdown").touch()
    try:
        proc.wait(timeout=6)
    except subprocess.TimeoutExpired:
        pass
    cleanup = guard.stop()
    (root / "tree.json").write_text(json.dumps(cleanup))
sys.exit(proc.returncode or 0)
`;

async function until(predicate: () => boolean, ms: number) {
  const deadline = performance.now() + ms;
  while (!predicate()) {
    if (performance.now() >= deadline) return false;
    await delay(20);
  }
  return true;
}

interface Fixture {
  url: string;
  dir: string;
  slow: string;
  peer: string;
  pid: number;
}

async function runService(root: string) {
  const h = scenario('normal', { soloDeveloper: true, fixtureRoot: root });
  const app = new App(h.store, h.dir, h.factory);
  provision(h.dir, [{ id: 'owner', role: 'owner', projects: ['p', 'peer'] }]);
  const owner: Principal = { id: 'owner', role: 'owner', projects: ['p', 'peer'], tokenHash: '' };
  const rpc = (method: string, params: Record<string, unknown>) =>
    commandCenterRpc(app, owner, method, params);
  const other = join(h.dir, 'peer');
  git(h.workspace, ['clone', '-q', '--no-hardlinks', h.workspace, other]);
  const { core, driver } = h.core();
  try {
    core.policy('peer', 'isolated peer fixture', [other], ['launch', 'deliver']);
  } finally {
    driver.close();
  }
  const script = join(root, 'hold.py');
  writeFileSync(script, probe);
  async function draft(projectId: string, repo: string, command: string): Promise<string> {
    git(repo, ['config', '--local', 'user.name', 'Baton fixture']);
    git(repo, ['config', '--local', 'user.email', 'test@example.invalid']);
    h.store.put('projects', projectId, {
      id: projectId,
      name: projectId,
      repo,
      workflow: { developer: 'author', reviewers: ['reviewer'], checks: [], humanRequired: false },
    });
    rpc('target_branch_set', { projectId, branch: git(repo, ['branch', '--show-current']) });
    rpc('git_settings_set', { projectId, pushAfterMerge: false });
    rpc('checks_detect', { projectId });
    await confirmFixtureCheck(app, owner, projectId, command);
    const { id } = rpc('tasks_submit', {
      projectId,
      inputId: projectId,
      goal: 'Implement multiply',
      scope: 'calc.py',
      acceptance: ['multiplies'],
      start: false,
    });
    rpc('draft_edit', {
      taskId: id,
      patch: { acceptanceItems: [{ id: 'AC-1', text: 'multiplies', verify: { kind: 'review' } }] },
    });
    return id;
  }
  const slow = await draft(
    'p',
    h.workspace,
    "exec /usr/local/bin/python3 -B '" + script.replaceAll("'", "'\\''") + "'",
  );
  const peer = await draft('peer', other, 'test -f calc.py');
  rpc('tasks_cancel', { taskId: h.id }); // scenario's unused seed
  await app.recoverChecks();
  const server = await serve(app);
  try {
    const ready: Fixture = { url: server.url, dir: h.dir, pid: process.pid, slow, peer };
    writeFileSync(join(root, 'ready.tmp'), JSON.stringify(ready));
    renameSync(join(root, 'ready.tmp'), join(root, 'ready.json'));
    const closing = () => existsSync(join(root, 'shutdown'));
    // The observer starts A over HTTP. Queue B between candidate freeze and the next
    // check, before either operation can block. Only serve's 250 ms timer drives App.tick.
    const frozen = () => h.store.get<Pipeline>('pipelines', slow)?.stage === 'check';
    assert.ok(await until(() => closing() || frozen(), 15000), 'slow candidate not frozen');
    if (closing()) return;
    rpc('tasks_draft_start', { taskId: peer, mode: 'confirm' });
    assert.equal(h.store.get<Task>('tasks', peer)?.status, 'QUEUED');
    const agent = rpc('agents_list', { taskId: peer }).find(
      (i: { id: string }) => i.id === 'author',
    );
    assert.equal(agent.routing.selected, true);
    assert.deepEqual(agent.routing.rejected, []);
    assert.equal(agent.routing.queueWait, null);
    assert.ok(agent.activeRuns < agent.maxConcurrency);
    writeFileSync(
      join(root, 'slots.json'),
      JSON.stringify({
        integration: agent.id,
        used: agent.activeRuns,
        capacity: agent.maxConcurrency,
        selected: agent.routing.selected,
      }),
    );
    assert.ok(await until(closing, 45000));
  } finally {
    await server.close();
    h.store.close();
  }
}

interface Cleanup {
  quiescent: boolean;
  tracked: { pid: number }[];
  remaining: number[];
  errors: string[];
}

function live(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ESRCH') return false;
    throw e;
  }
}

function started(dir: string) {
  const artifacts = join(dir, 'artifacts');
  for (const name of readdirSync(artifacts)) {
    if (!name.startsWith('check-')) continue;
    const path = join(artifacts, name, 'tmp', 'slow-start.ready');
    if (existsSync(path)) return Number(readFileSync(path, 'utf8'));
  }
  return 0;
}

async function observe(
  root: string,
  fixture: Fixture,
  record: (event: string, data?: object) => void,
) {
  const { url, slow, peer, dir } = fixture;
  const session = await fetch(url + '/session', {
    method: 'POST',
    headers: { Origin: url },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(session.status, 200);
  const cookie = session.headers.get('set-cookie')?.split(';')[0];
  assert.ok(cookie);
  await session.arrayBuffer();
  const db = new DatabaseSync(join(dir, 'control.sqlite'), { readOnly: true });
  const controller = new AbortController();
  let released = false;
  const release = () => {
    if (released) return;
    writeFileSync(join(root, 'release'), '');
    released = true;
    record('release');
  };
  try {
    const read = (id: string): Task =>
      JSON.parse(String(db.prepare('SELECT doc FROM tasks WHERE id=?').get(id)!.doc));
    const launch = db.prepare("SELECT 1 FROM events WHERE task_id=? AND kind='attempt.started'");
    const peerStarted = () => !!launch.get(peer);
    const cancelled = db.prepare(
      "SELECT 1 FROM events WHERE task_id=? AND kind='stop.requested' AND json_extract(body,'$.reason')='cancel'",
    );
    const owners = () => db.prepare('SELECT count(*) AS n FROM ownership').get()!.n;
    const headers = { Origin: url, Cookie: cookie, 'Content-Type': 'application/json' };
    const draft = await fetch(url + '/api', {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({ method: 'draft_get', params: { projectId: 'p', taskId: slow } }),
    });
    assert.equal(draft.status, 200);
    const { revision } = (await draft.json()) as { revision: string };
    const start = await fetch(url + '/api', {
      method: 'POST',
      headers,
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({
        method: 'tasks_draft_start',
        params: {
          projectId: 'p',
          taskId: slow,
          mode: 'confirm',
          expectedRevision: revision,
          idempotencyKey: 'start-slow',
        },
      }),
    });
    assert.equal(start.status, 200);
    await start.arrayBuffer();
    let pid = 0;
    assert.ok(
      (await until(() => (pid = started(dir)) > 0 || existsSync(join(root, 'tree.json')), 15000)) &&
        pid > 0,
      'candidate did not signal start',
    );
    const initial = read(slow),
      other = read(peer);
    const candidate = db
      .prepare("SELECT json_extract(doc,'$.candidateId') AS id FROM pipelines WHERE id=?")
      .get(slow)?.id;
    assert.ok(typeof candidate === 'string');
    const receipts = db.prepare("SELECT doc FROM checks WHERE json_extract(doc,'$.candidateId')=?");
    const checks = () => receipts.all(candidate).map((r) => JSON.parse(String(r.doc)) as CheckRun);
    const status = (t: Task) => ({
      status: t.status,
      phase: t.phase,
      stopRequested: t.stopRequested,
    });
    const blocked = db
      .prepare('SELECT count(*) AS n FROM blocked_by WHERE task_id=? AND cleared_at IS NULL')
      .get(peer)!.n;
    record('check.started', {
      pid,
      slot: JSON.parse(readFileSync(join(root, 'slots.json'), 'utf8')),
      slow: status(initial),
      peer: status(other),
      owners: owners(),
      blocked,
      distinctWorkspaces: other.workspace !== initial.workspace,
    });
    assert.ok(live(pid) && !peerStarted());
    assert.equal(initial.phase, 'VERIFY');
    assert.equal(other.status, 'QUEUED');
    assert.notEqual(other.projectId, initial.projectId);
    assert.ok(other.workspace && other.workspace !== initial.workspace);
    assert.equal(blocked, 0);
    assert.equal(initial.activeRun, null);
    assert.equal(other.activeRun, null);
    assert.equal(checks().length, 0);

    // These are observation times. Event cursors below give the service's commit order.
    const seen = new Set<string>();
    function observeProgress() {
      const first = (name: string, observed: boolean) => {
        if (observed && !seen.has(name)) {
          seen.add(name);
          record(name, { beforeRelease: !released });
        }
      };
      first('check.pidGone', !live(pid));
      first('check.receipt', checks().length > 0);
      first('peer.started', peerStarted());
      first('cancel.recorded', !!cancelled.get(slow));
    }
    const responses = new Map<string, boolean>();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]);
    async function send<T>(name: string, params: object, summarize: (value: T) => object | false) {
      const start = performance.now();
      try {
        const health = name === '/health';
        const req = request(url + (health ? name : '/api'), {
          method: health ? 'GET' : 'POST',
          headers: health ? {} : headers,
          agent: false,
          signal,
        });
        const response = once(req, 'response');
        req.once('finish', () =>
          record('sent', { name, beforeRelease: !released, checkAlive: live(pid) }),
        );
        req.end(health ? undefined : JSON.stringify({ method: name, params }));
        const [res] = await response;
        const body = await json(res);
        const summary = res.statusCode === 200 && summarize(body as T);
        const checkAlive = live(pid);
        record('response', {
          name,
          code: res.statusCode,
          ms: Math.round(performance.now() - start),
          beforeRelease: !released,
          checkAlive,
          valid: !!summary,
          ...summary,
        });
        responses.set(name, !!summary && !released && (checkAlive || name === 'tasks_cancel'));
      } catch (error) {
        record('request.error', { name, error: (error as Error).name });
        responses.set(name, false);
      }
    }
    const reads = [
      send(
        '/health',
        {},
        (b: { ok: boolean; pid: number; lifecycle: string }) =>
          b.ok && b.pid === fixture.pid && b.lifecycle === 'running' && { lifecycle: b.lifecycle },
      ),
      send(
        'tasks_get',
        { taskId: slow },
        (b: { task: Task }) => b.task?.id === slow && status(b.task),
      ),
      send(
        'needs_you_list',
        { projectId: 'p' },
        (b: { items: unknown[] }) => Array.isArray(b.items) && { count: b.items.length },
      ),
    ];
    // Watchdogs bound a stalled run. Success depends on event order, not a latency sample.
    await until(() => {
      observeProgress();
      return responses.size === 3 && peerStarted();
    }, 6000);
    const peerDuring = peerStarted() && live(pid);
    record('before.cancel', { peerStarted: peerDuring, checkAlive: live(pid) });
    const cancel = send(
      'tasks_cancel',
      { taskId: slow },
      (b: Task) =>
        b.id === slow &&
        (b.status === 'CANCELLED' ? !live(pid) : b.stopRequested === 'cancel') &&
        status(b),
    );
    await until(() => {
      observeProgress();
      return responses.size === 4 && peerStarted() && !!cancelled.get(slow);
    }, 4000);
    const before = read(slow);
    const alive = live(pid);
    const peerBeforeRelease = peerDuring || (peerStarted() && alive);
    const cancelRecorded = !!cancelled.get(slow);
    record('before.release', {
      ...status(before),
      checkAlive: alive,
      receipts: checks().length,
      peerStarted: peerBeforeRelease,
      cancelRecorded,
    });
    release();
    const settled = await until(() => {
      observeProgress();
      return (
        read(slow).status === 'CANCELLED' &&
        checks().length > 0 &&
        !live(pid) &&
        peerStarted() &&
        !read(peer).activeRun &&
        owners() === 0
      );
    }, 10000);
    await Promise.all([...reads, cancel]);
    const [run] = checks();
    const cleanup = run?.cleanup as Cleanup | undefined;
    const events = db
      .prepare(
        `SELECT cursor,kind,CASE WHEN task_id=? THEN 'peer' ELSE 'slow' END AS task,
        json_extract(body,'$.reason') AS reason, json_extract(body,'$.runId') IS NOT NULL AS hasRun
      FROM events WHERE task_id IN (?,?) AND kind IN ('attempt.started','execution.stopped','stop.requested') ORDER BY cursor`,
      )
      .all(peer, slow, peer);
    const attempts = db
      .prepare(
        `SELECT a.id AS run, d.id AS decision, d.chosen_integration_id AS chosen
      FROM attempts a JOIN routing_decisions d ON d.id=json_extract(a.doc,'$.routingDecisionId')
      JOIN effects e ON e.id='launch:'||a.id AND json_extract(e.doc,'$.payload.routingDecisionId')=d.id
      WHERE d.task_id=? AND d.phase='IMPLEMENT' AND json_extract(d.doc,'$.runId')=a.id`,
      )
      .all(peer);
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0].chosen, 'author');
    record('settled', {
      peerLaunch: attempts[0],
      settled,
      ...status(read(slow)),
      checkAlive: live(pid),
      peer: status(read(peer)),
      owners: owners(),
      events,
      check: {
        item: run?.itemKey,
        candidateId: candidate,
        checkId: run?.id,
        version: run?.checkSetVersion,
        runner: run?.platform?.runner,
        exitCode: run?.exitCode,
        error: run?.error,
        releaseObserved: run?.stdout.trim() === 'released',
        cleanup,
      },
    });
    assert.ok(settled, 'expected peer launch, cancellation and check stop evidence');
    assert.equal(checks().length, 1);
    assert.equal(run.taskId, slow);
    assert.equal(run.itemKey, 'user:fixture');
    assert.equal(run.checkSetVersion, 1);
    assert.ok(cleanup?.quiescent && cleanup.tracked.some((p) => p.pid === pid));
    assert.deepEqual(cleanup.remaining, []);
    assert.deepEqual(cleanup.errors, []);
    assert.ok(
      events.some((e) => e.kind === 'stop.requested' && e.reason === 'cancel' && e.task === 'slow'),
    );
    assert.ok(
      !alive || before.status !== 'CANCELLED',
      'terminal cancellation while check is alive',
    );
    assert.ok(
      (run.exitCode === 0 && run.stdout.trim() === 'released') || run.error === 'interrupted',
    );
    const expected = {
      '/health': true,
      tasks_get: true,
      needs_you_list: true,
      tasks_cancel: true,
      peerStarted: true,
      cancelRecorded: true,
    };
    const actual = {
      ...Object.fromEntries(responses),
      peerStarted: peerBeforeRelease,
      cancelRecorded,
    };
    record('before.release.verdict', { expected, actual });
    assert.deepEqual(actual, expected, 'valid responses and independent work must precede release');
  } finally {
    release();
    controller.abort();
    db.close();
  }
}

if (process.argv[2] === '--slow-check-service') {
  await runService(process.argv[3]);
} else {
  test('41.3.1 service responds and independent work proceeds before check release', async (t) => {
    mkdirSync('work/p0', { recursive: true });
    const root = mkdtempSync(resolve('work/p0/slow-check-'));
    const start = performance.now();
    const timeline: object[] = [];
    const record = (event: string, data: object = {}) =>
      timeline.push({ msFromStart: Math.round(performance.now() - start), event, ...data });
    const python = checkerRuntime().python;
    const guard = spawn(
      python,
      [
        '-I',
        '-c',
        watchdog,
        process.execPath,
        fileURLToPath(import.meta.url),
        '--slow-check-service',
        root,
      ],
      {
        env: {
          PATH: process.env.PATH,
          HOME: root,
          TMPDIR: root,
          BATON_PYTHON: python,
          BATON_CHECK_PEER: process.env.BATON_CHECK_PEER,
          GIT_ALLOW_PROTOCOL: 'file',
        },
        stdio: ['ignore', 'ignore', 'inherit'],
        timeout: 85000,
      },
    );
    const exit = once(guard, 'close').catch(() => [null]);
    try {
      assert.ok(
        await until(
          () => existsSync(join(root, 'ready.json')) || !guard.pid || guard.exitCode !== null,
          20000,
        ),
        'service setup timed out',
      );
      assert.ok(existsSync(join(root, 'ready.json')), 'service setup failed');
      const fixture: Fixture = JSON.parse(readFileSync(join(root, 'ready.json'), 'utf8'));
      assert.notEqual(process.pid, fixture.pid);
      record('ready', { observerPid: process.pid, servicePid: fixture.pid });
      await observe(root, fixture, record);
    } finally {
      writeFileSync(join(root, 'release'), '');
      writeFileSync(join(root, 'shutdown'), '');
      const [code] = await exit;
      if (!guard.pid) {
        rmSync(root, { recursive: true, force: true });
        assert.fail('cannot start supervisor, check BATON_PYTHON and packages/harness/SETUP.md');
      }
      const cleanup: Cleanup = JSON.parse(readFileSync(join(root, 'tree.json'), 'utf8'));
      if (cleanup.quiescent) rmSync(root, { recursive: true, force: true });
      record('cleanup', {
        serviceExit: code,
        quiescent: cleanup.quiescent,
        tracked: cleanup.tracked.length,
        remaining: cleanup.remaining,
        errors: cleanup.errors,
        removed: !existsSync(root),
      });
      t.diagnostic(JSON.stringify({ case: '41.3.1', node: process.version, timeline }));
      assert.equal(code, 0);
      assert.ok(cleanup.quiescent && !existsSync(root), 'fixture cleanup not confirmed');
    }
  });
}

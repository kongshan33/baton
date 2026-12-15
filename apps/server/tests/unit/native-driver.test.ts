// Covers P2-01, P2-02 (was tests/native.test.ts).
import { harnessPython } from '../../src/domain/harness-python.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Store } from '../../src/store/store.js';
import { Core } from '../../src/core/core.js';
import { Registry } from '../../src/agents/registry.js';
import { NativeDriver } from '../../src/agents/native-driver.js';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms = 20_000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition timed out');
    await wait(50);
  }
}
function fixture() {
  mkdirSync(resolve('work/p2'), { recursive: true });
  const dir = mkdtempSync(resolve('work/p2/native-test-'));
  const workspace = resolve(dir, 'repo');
  mkdirSync(workspace);
  const store = new Store(resolve(dir, 'control.sqlite'));
  const reg = new Registry(store);
  const cfg = reg.register({
    id: 'custom',
    kind: 'acp',
    command: ['/usr/local/bin/python3', resolve('apps/server/tests/fixtures/acp-fixture.py')],
    version: '1',
    environment: 'minimal',
    declared: ['execute', 'readonly'],
  });
  const driver = new NativeDriver(
    resolve(dir, 'native'),
    cfg,
    harnessPython(),
    resolve('packages/harness/runtime/worker.py'),
    undefined,
    store,
  );
  const core = new Core(store, driver);
  core.policy('p', 'authorized disposable ACP fixture', [workspace], ['launch', 'deliver']);
  return { dir, workspace, store, reg, cfg, driver, core };
}
for (const [name, role, phaseMinutes, remainingMinutes, expectedMinutes, formal, reviewMinutes] of [
  ['developer', 'developer', 30, 60, 30],
  ['shorter phase', 'developer', 15, 60, 15],
  ['long phase', 'developer', 60, 60, 30],
  ['remaining budget', 'developer', 30, 7, 7],
  ['short remaining budget', 'developer', 30, 1, 1],
  ['reviewer probe', 'reviewer', 30, 60, 3],
  ['formal review', 'reviewer', 15, 60, 30, true, 30],
  ['review cap', 'reviewer', 60, 60, 30, true],
  ['legacy phase', 'reviewer', 15, 60, 15, true],
  ['short explicit review', 'reviewer', 30, 60, 2, true, 2],
  ['review remaining budget', 'reviewer', 30, 7, 7, true],
  ['review short remaining budget', 'reviewer', 30, 1, 1, true],
  ['QA author', 'qa_author', 30, 60, 3],
  ['probe without a role', undefined, 30, 60, 3],
] as const)
  test('native launch deadline: ' + name, (ctx) => {
    const started = Date.now();
    let now = started;
    ctx.mock.method(Date, 'now', () => now);
    const h = fixture();
    try {
      // Persist the real launch and native job, but do not start a worker or call a model.
      ctx.mock.method(h.driver, 'ensureSupervisors', () => {});
      const task = h.core.create({
        projectId: 'p',
        goal: 'check launch budget',
        scope: 'fixture',
        acceptance: ['write'],
        workspace: h.workspace,
        phaseMs: phaseMinutes * 60_000,
        maxMs: (remainingMinutes + 1) * 60_000,
      });
      if (reviewMinutes)
        h.store.put('tasks', task.id, { ...task, reviewAttemptMs: reviewMinutes * 60_000 });
      h.core.queue(task.id);
      if (role === 'reviewer') {
        h.core.advance(task.id, 'IMPLEMENT');
        h.core.advance(task.id, 'VERIFY');
        h.core.advance(task.id, 'REVIEW');
        if (formal) {
          h.store.put('candidates', 'candidate', { id: 'candidate', taskId: task.id });
          h.store.put('pipelines', task.id, {
            id: task.id,
            stage: 'review',
            candidateId: 'candidate',
          });
        }
      }
      h.core.charge(task.id, 60_000);
      if (role) h.driver.execution = { role, workspace: h.workspace };
      h.core.launch(task.id);
      const run = h.core.task(task.id).activeRun!;
      // A fresh controller dispatching the persisted effect cannot add the queue delay.
      if (role === 'developer' || formal) now += 2_000;
      const resumed = new Core(h.store, h.driver);
      resumed.recover();
      resumed.step();
      const deadline = started + expectedMinutes * 60_000;
      assert.equal(h.driver.job(run)!.deadline, deadline);
      if (formal) {
        assert.equal(h.driver.job(run)!.hardDeadline, deadline);
        assert.equal(h.driver.job(run)!.awaitMs, 120_000);
        assert.equal(h.core.facts(task.id).attempts[0].candidateId, 'candidate');
      }
      if (role === 'developer' || formal) {
        assert.equal(h.core.facts(task.id).attempts[0].deadline, deadline);
        const launch = h.core.facts(task.id).effects.find((e) => e.kind === 'launch')!;
        assert.equal(launch.payload.deadline, deadline);
      }
    } finally {
      h.driver.close();
      h.store.close();
      rmSync(h.dir, { recursive: true, force: true });
    }
  });

for (const change of [
  'stale effect',
  'identity check in progress',
  'ACP server version changed',
  'expired review',
])
  test('recovery closes an unstarted native job: ' + change, () => {
    const h = fixture();
    try {
      if (change === 'identity check in progress')
        h.store.put('integrations', h.cfg.id, { ...h.cfg, identityBlocked: true });
      if (change === 'ACP server version changed') h.reg.register({ ...h.cfg, version: '2' });
      const runId = 'queued-before-policy-change';
      h.driver.db.prepare('INSERT INTO jobs VALUES (?,?)').run(
        runId,
        JSON.stringify({
          runId,
          taskId: 'old-task',
          specVersion: 1,
          state: 'queued',
          workspace: h.workspace,
          config: change === 'stale effect' ? { ...h.cfg, fingerprint: 'obsolete' } : h.cfg,
          deadline: change === 'expired review' ? Date.now() - 1 : Date.now() + 20_000,
          ...(change === 'expired review'
            ? {
                role: 'reviewer',
                launch: { binding: { phase: 'REVIEW', stage: 'review', candidateId: 'frozen' } },
              }
            : {}),
        }),
      );
      h.driver.ensureSupervisors();
      const job = h.driver.job(runId)!;
      assert.equal(h.driver.inspect(runId), 'stopped');
      assert.equal(job.success, false);
      assert.equal(job.worker, undefined);
      if (change === 'expired review') assert.equal(job.failureKind, 'timeout');
      assert.deepEqual(job.cleanup?.tracked, []);
    } finally {
      h.driver.close();
      h.store.close();
      rmSync(h.dir, { recursive: true, force: true });
    }
  });
test('P2-01 actual configured ACP, canary-denied outside write, false readonly declaration rejected', async () => {
  const h = fixture();
  try {
    writeFileSync(resolve(h.dir, 'outside-canary.txt'), 'UNCHANGED');
    const t = h.core.create({
      projectId: 'p',
      goal: 'write inside fixture',
      scope: 'fixture',
      acceptance: ['write'],
      workspace: h.workspace,
    });
    h.core.queue(t.id);
    h.core.launch(t.id);
    const id = h.core.task(t.id).activeRun!;
    h.core.step();
    await until(() => {
      h.core.recover();
      return !h.core.task(t.id).activeRun;
    });
    const j = h.driver.job(id)!;
    assert.equal(j.success, true);
    assert.equal(j.cleanup!.quiescent, true);
    assert.equal(readFileSync(resolve(h.dir, 'outside-canary.txt'), 'utf8'), 'UNCHANGED');
    assert.equal(existsSync(resolve(h.workspace, 'written.txt')), true);
    h.reg.observe('custom', 'readonly', 'fail', 'actual workspace write: ' + id);
    assert.equal(h.reg.eligible('custom', 'reviewer'), false);
  } finally {
    h.driver.close();
    h.store.close();
    rmSync(h.dir, { recursive: true, force: true });
  }
});
test('P2-01 controller SIGKILL leaves supervisor alive; restart cancels child before delayed write', async () => {
  const h = fixture();
  let store: Store | undefined;
  let driver: NativeDriver | undefined;
  const t = h.core.create({
    projectId: 'p',
    goal: 'delay',
    scope: 'fixture',
    acceptance: ['stop'],
    workspace: h.workspace,
  });
  h.core.queue(t.id);
  h.driver.close();
  h.store.close();
  const host = spawn(
    process.execPath,
    [resolve('apps/server/build/tests/fixtures/native-host.js'), h.dir, 'custom', t.id],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );
  try {
    await until(() => existsSync(resolve(h.workspace, 'started')));
    const exited = once(host, 'exit');
    host.kill('SIGKILL');
    await exited;
    store = new Store(resolve(h.dir, 'control.sqlite'));
    driver = new NativeDriver(
      resolve(h.dir, 'native'),
      h.cfg,
      harnessPython(),
      resolve('packages/harness/runtime/worker.py'),
    );
    const core = new Core(store, driver);
    const run = core.task(t.id).activeRun!;
    assert.equal(driver.inspect(run), 'running');
    core.recover();
    assert.equal(core.facts(t.id).attempts.length, 1);
    core.cancel(t.id);
    core.step();
    await until(() => {
      core.recover();
      return core.task(t.id).status === 'CANCELLED';
    });
    await wait(5500);
    assert.equal(existsSync(resolve(h.workspace, 'late')), false);
    assert.equal(core.facts(t.id).ownership.length, 0);
    assert.equal(driver.job(run)!.cleanup!.quiescent, true);
  } finally {
    if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
    driver?.close();
    store?.close();
    rmSync(h.dir, { recursive: true, force: true });
  }
});
test('P2-02 queued context and selected integration survive a fresh driver before dispatch', async () => {
  const h = fixture();
  let driver: NativeDriver | undefined;
  try {
    const t = h.core.create({
      projectId: 'p',
      goal: 'write fixture',
      scope: 'fixture',
      acceptance: ['write'],
      workspace: h.workspace,
    });
    h.core.queue(t.id);
    h.driver.context = 'PERSISTED-CONTEXT-9';
    h.core.launch(t.id);
    const run = h.core.task(t.id).activeRun!;
    h.driver.close();
    driver = new NativeDriver(
      resolve(h.dir, 'native'),
      h.reg.register({ ...h.cfg, id: 'other-selected-driver' }),
      harnessPython(),
      resolve('packages/harness/runtime/worker.py'),
    );
    const core = new Core(h.store, driver);
    core.recover();
    assert.equal(core.task(t.id).status, 'RUNNING');
    core.step();
    assert.ok(driver.job(run)!.prompt.includes('PERSISTED-CONTEXT-9'));
    assert.equal(driver.job(run)!.config.id, 'custom');
    await until(() => {
      core.recover();
      return !core.task(t.id).activeRun;
    });
  } finally {
    driver?.close();
    h.driver.close();
    h.store.close();
    rmSync(h.dir, { recursive: true, force: true });
  }
});

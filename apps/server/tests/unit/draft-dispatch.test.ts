import { commandCenterRpc } from '../support/draft-rpc.js';
import { tickAndWait } from '../support/tick.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { git } from '../../src/workspace/workspace.js';
import { tmpdir } from 'node:os';
import { scenario } from '../support/scenario.js';
import { configureLocalDelivery, confirmFixtureCheck } from '../support/confirmed-check.js';
import { Store } from '../../src/store/store.js';
import { App } from '../../src/server/app.js';
import { previewProjectRemove } from '../../src/projects/projects.js';
import { Reviews } from '../../src/workflow/reviews.js';
import { Registry } from '../../src/agents/registry.js';
import { Scheduler } from '../../src/workflow/scheduler.js';
import type { IntegrationSnapshot } from '../../src/workflow/router.js';
import type { InputRequest, Pipeline, Task } from '../../src/domain/types.js';
import type { Principal, Project } from '../../src/server/types.js';

async function importedDraft(t: test.TestContext, inheritedReviewLink = false) {
  const h = scenario('normal', { soloDeveloper: true, inheritedReviewLink });
  t.after(() => h.close());
  const drivers: string[] = [];
  const app = new App(
    h.store,
    h.dir,
    (id) => {
      drivers.push(id);
      return h.factory(id); // Like the service, this requires a registered integration.
    },
    { issueCredentials: () => {} },
  );
  const owner: Principal = { id: 'owner', role: 'owner', projects: ['*'], tokenHash: '' };
  const rpc = (method: string, args: Record<string, unknown>) =>
    commandCenterRpc(app, owner, method, args);
  const { projectId } = rpc('projects_add', { path: h.workspace });
  rpc('wizard_advance', { projectId, from: 'setup', action: 'skip', idempotencyKey: 'skip' });
  assert.equal(app.project(owner, projectId).workflow.developer, '');
  configureLocalDelivery(app, owner, projectId);
  await confirmFixtureCheck(app, owner, projectId, 'test -f calc.py');
  const { id: taskId } = rpc('tasks_submit', {
    projectId,
    goal: 'Keep calculator available',
    manual: true,
    inputId: 'new-project',
  });
  rpc('draft_edit', {
    taskId,
    patch: {
      scopePaths: ['calc.py'],
      acceptanceItems: [
        {
          id: 'AC-1',
          text: 'calc.py exists',
          verify: { kind: 'command', checkId: 'user:fixture' },
        },
      ],
    },
  });
  rpc('tasks_draft_start', { taskId, mode: 'confirm' });
  assert.equal(app.task(owner, taskId).status, 'QUEUED');
  return { h, app, drivers, taskId, rpc, owner };
}

test('imported project without a default developer dispatches only the scheduler allocation', async (t) => {
  const { h, app, drivers, taskId, rpc, owner } = await importedDraft(t);
  const allocation = new Scheduler(h.store).allocation(app.task(owner, taskId));
  assert.equal(allocation?.integrationId, 'author');
  assert.equal(rpc('tasks_get', { taskId }).task.status, 'QUEUED');
  assert.equal(rpc('tasks_get', { taskId }).branch, null);
  assert.equal(git(h.workspace, ['branch', '--list', 'baton/*']), '');
  rpc('tasks_pause', { taskId });
  app.tick();
  assert.equal(rpc('tasks_get', { taskId }).task.status, 'PAUSED');
  rpc('tasks_resume', { taskId });
  assert.deepEqual(drivers, []);
  for (let i = 0; i < 8 && !app.task(owner, taskId).activeRun; i++) await tickAndWait(app);
  const result = rpc('tasks_get', { taskId });
  assert.equal(result.task.status, 'RUNNING');
  assert.ok(result.task.activeRun);
  assert.ok(existsSync(result.task.workspace));
  assert.equal(basename(result.task.workspace), 'keep-calculator-available');
  assert.equal(result.branch, 'baton/keep-calculator-available');
  assert.equal(git(result.task.workspace, ['branch', '--show-current']), result.branch);
  assert.equal(
    git(h.workspace, ['rev-parse', result.branch]),
    git(h.workspace, ['rev-parse', 'HEAD']),
  );
  git(h.workspace, ['branch', 'baton/unrelated-user-work']);
  const preview = previewProjectRemove(h.store, h.dir, result.task.projectId);
  assert.deepEqual(preview.branches, [{ name: result.branch, kept: true }]);
  assert.ok(preview.worktrees.some((row) => row.path === result.task.workspace));
  assert.equal(h.store.get<Pipeline>('pipelines', taskId)?.checkSetVersion, 1);
  assert.equal(h.store.get<Pipeline>('pipelines', taskId)?.developer, allocation.integrationId);
  assert.equal(result.attempts[0].driver.name, allocation.integrationId);
  assert.deepEqual([...new Set(drivers)], [allocation.integrationId]);
  drivers.length = 0;
  assert.deepEqual(app.cancelActiveExecutions(), []);
  assert.equal(rpc('tasks_get', { taskId }).task.status, 'CANCELLED');
  assert.deepEqual(drivers, [allocation.integrationId]);
});

test('imported project records a single routing request when the developer loses eligibility', async (t) => {
  const { h, app, drivers, taskId, owner } = await importedDraft(t);
  new Registry(h.store).observe('author', 'check', 'fail', 'eligibility revoked before dispatch');
  app.tick();
  app.tick();
  assert.equal(app.task(owner, taskId).status, 'WAITING_INPUT');
  const requests = h.store
    .all<InputRequest>('requests')
    .filter((r) => r.taskId === taskId && r.status === 'open');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].meta?.action, 'retry_routing');
  assert.equal(h.store.get('pipelines', taskId), undefined);
  assert.equal(app.task(owner, taskId).workspace, '');
  assert.deepEqual(drivers, []);
});

test('tasks_draft_start -> App.tick() lazily creates worktree and Pipeline and advances QUEUED -> RUNNING', async () => {
  const h = scenario();
  try {
    // Finish the default fixture task so it does not compete for slots.
    assert.equal(h.run().status, 'DONE');

    const project: Project = {
      id: 'p',
      name: 'Draft dispatch fixture',
      repo: h.workspace,
      workflow: {
        developer: 'author',
        reviewers: ['reviewer'],
        humanRequired: false,
        checks: [
          {
            id: 'adds',
            argv: ['/bin/sh', '-c', 'test -f calc.py'],
            timeoutMs: 3000,
          },
        ],
      },
    };
    h.store.put('projects', 'p', project);
    const app = new App(h.store, h.dir, h.factory);
    const owner: Principal = { id: 'owner', role: 'owner', projects: ['p'], tokenHash: '' };

    configureLocalDelivery(app, owner, 'p');
    await confirmFixtureCheck(app, owner, 'p', 'test -f calc.py');

    const blank = app.submit(owner, {
      projectId: 'p',
      inputId: 'manual-empty',
      goal: '',
      manual: true,
    });
    assert.throws(
      () => app.dispatch(owner, 'tasks_start', { taskId: blank.id }, 'command_center'),
      (err: unknown) => err instanceof Error && 'code' in err && err.code === 'incomplete_contract',
    );
    assert.equal(h.store.get<Task>('tasks', blank.id)?.workspace, '');
    app.dispatch(
      owner,
      'tasks_cancel',
      { taskId: blank.id, expectedStatus: 'DRAFT' },
      'command_center',
    );

    // Create a DRAFT task (no worktree, no pipeline).
    const draft = app.submit(
      owner,
      {
        projectId: 'p',
        inputId: 'draft-1',
        goal: 'Implement add',
        scope: 'calc.py',
        acceptance: ['calc.py exists'],
        start: false,
      },
      undefined,
      'command_center',
    );
    assert.equal(draft.status, 'DRAFT');
    assert.equal(draft.workspace, '');
    assert.equal(h.store.get<Pipeline>('pipelines', draft.id), undefined);

    // A chat draft saved before formal review had a separate budget.
    h.store.put('tasks', draft.id, {
      ...h.store.get<Task>('tasks', draft.id)!,
      phaseMs: 900_000,
      maxMs: 3_600_000,
      developerAttemptMs: 1_800_000,
    });
    // Start via tasks_draft_start: transitions DRAFT -> QUEUED, binds check_set_version, still no Pipeline.
    commandCenterRpc(app, owner, 'tasks_draft_start', { taskId: draft.id, mode: 'confirm' });
    const queued = h.store.get<Task>('tasks', draft.id)!;
    assert.equal(queued.status, 'QUEUED');
    assert.equal(queued.reviewAttemptMs, 1_800_000);
    assert.equal(queued.phaseMs, 900_000);
    assert.equal(queued.workspace, '');
    assert.equal(h.store.get<Pipeline>('pipelines', draft.id), undefined);

    const control = (method: string) =>
      app.dispatch(owner, method, { taskId: draft.id }, 'command_center');
    control('tasks_pause');
    app.tick();
    assert.equal(h.store.get<Task>('tasks', draft.id)?.status, 'PAUSED');
    assert.equal(h.store.get<Pipeline>('pipelines', draft.id), undefined);
    control('tasks_resume');
    assert.equal(h.store.get<Task>('tasks', draft.id)?.status, 'QUEUED');

    // First tick lazily creates worktree + Pipeline and runs baseline check;
    // subsequent ticks launch the developer and advance QUEUED -> RUNNING.
    for (let i = 0; i < 6; i++) {
      await tickAndWait(app);
      const cur = h.store.get<Task>('tasks', draft.id)!;
      if (cur.status === 'RUNNING' && cur.activeRun) break;
    }

    const pipeline = h.store.get<Pipeline>('pipelines', draft.id);
    assert.ok(pipeline, 'App.tick() must lazily create a Pipeline for QUEUED draft-started task');
    assert.equal(pipeline.checkSetVersion, 1);
    assert.equal(pipeline.developer, 'author');
    assert.ok(pipeline.reviewers.includes('reviewer'));

    const running = h.store.get<Task>('tasks', draft.id)!;
    assert.ok(running.workspace && existsSync(running.workspace), 'worktree must be created');
    assert.equal(running.status, 'RUNNING');
    assert.ok(running.activeRun, 'developer run must be active');
    control('tasks_pause');
    for (let i = 0; i < 10 && h.store.get<Task>('tasks', draft.id)?.status !== 'PAUSED'; i++)
      app.tick();
    assert.equal(h.store.get<Task>('tasks', draft.id)?.status, 'PAUSED');
    control('tasks_resume');
    assert.equal(h.store.get<Pipeline>('pipelines', draft.id)?.runId, null);
    app.tick();
    const resumed = h.store.get<Task>('tasks', draft.id)!;
    assert.ok(resumed.activeRun);
    assert.notEqual(resumed.activeRun, running.activeRun);
  } finally {
    h.close();
  }
});

test('Scheduler.evaluate() ignores orphan RUNNING/RECOVERING tasks whose projectId is missing or inactive', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-orphan-sched-'));
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    store.put('projects', 'active-proj', {
      id: 'active-proj',
      name: 'Active',
      repo: dir,
      createdAt: 1,
    });
    store.put('projects', 'removing-proj', {
      id: 'removing-proj',
      name: 'Removing',
      repo: dir,
      createdAt: 1,
    });
    store.sql("UPDATE projects SET lifecycle='removing' WHERE id=?", 'removing-proj');

    const baseTask = (
      id: string,
      projectId: string,
      status: Task['status'],
      activeRun: string | null,
    ) => ({
      id,
      projectId,
      goal: 'g',
      scope: 'src/a.ts',
      scopePaths: ['src/a.ts'],
      acceptance: ['AC-1'],
      workspace: '/tmp/shared-ws',
      status,
      phase: 'IMPLEMENT',
      version: 1,
      specVersion: 1,
      authorization: { version: 1, source: 'u', workspaces: [], actions: [] },
      activeRun,
      stopRequested: null,
      inputSeq: 0,
      spentMs: 0,
      accountedAt: 0,
      maxMs: 60000,
      phaseMs: 30000,
      maxAttempts: 3,
      repairRounds: 0,
      maxRepairs: 2,
      maxUnits: null,
      units: 0,
      error: null,
    });

    // Orphan certification tasks (project_id not in projects table) in RUNNING and RECOVERING.
    store.put(
      'tasks',
      'orphan-1',
      baseTask('orphan-1', 'tiko-certify-developer-codex', 'RUNNING', 'run-o1'),
    );
    store.put(
      'tasks',
      'orphan-2',
      baseTask('orphan-2', 'baton-certify-developer-claude', 'RECOVERING', 'run-o2'),
    );
    // Task in a non-active project.
    store.put('tasks', 'removing-run', baseTask('removing-run', 'removing-proj', 'RUNNING', 'r-3'));
    // Legitimate QUEUED task in active project (even sharing the same workspace path as orphans).
    store.put('tasks', 'active-q', baseTask('active-q', 'active-proj', 'QUEUED', null));
    store.sql('UPDATE tasks SET queue_key=? WHERE id=?', 100, 'active-q');

    const sched = new Scheduler(store);
    const snap = sched.snapshot([
      {
        id: 'dev-1',
        kind: 'codex',
        roleVerified: true,
        quota: 'ok',
        runtimeStatus: 'idle',
        maxConcurrency: 1,
        activeRuns: 0,
        recentVerifiedSuccesses: 1,
      },
    ]);
    assert.equal(snap.runningTasks.length, 0, 'orphan/inactive tasks must not appear as holders');

    const plan = sched.evaluate([
      {
        id: 'dev-1',
        kind: 'codex',
        roleVerified: true,
        quota: 'ok',
        runtimeStatus: 'idle',
        maxConcurrency: 1,
        activeRuns: 0,
        recentVerifiedSuccesses: 1,
      },
    ]);
    assert.deepEqual(
      plan.dispatches.map((d) => d.taskId),
      ['active-q'],
    );
    assert.equal(plan.scopeOverlapBlocks.length, 0);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('App.tick() pauses workspace setup faults without creating user decisions', async (t) => {
  const { h, app, taskId, drivers } = await importedDraft(t);
  // Keep routing eligible. Fail at the actual worktree creation after dispatch.
  writeFileSync(join(h.dir, 'workspaces'), 'not a directory', { flag: 'wx' });

  assert.doesNotThrow(() => app.tick());
  const reqs = h.store
    .all<InputRequest>('requests')
    .filter((r) => r.taskId === taskId && r.status === 'open');
  assert.equal(reqs.length, 0);
  const task = h.store.get<Task>('tasks', taskId)!;
  assert.equal(task.status, 'PAUSED');
  assert.equal(task.workflowFault, 'workspace');
  assert.deepEqual(drivers, []);
});

test('Scheduler.evaluate() and App.tick() respect project.workflow.developer when task has no developerPreference', async () => {
  const h = scenario();
  try {
    // Finish the default fixture task so it does not compete for slots.
    assert.equal(h.run().status, 'DONE');

    // Replace fixture integrations with antigravity (lexicographically first) and codex (project default).
    h.store.sql('DELETE FROM capability_observations');
    h.store.sql('DELETE FROM integrations');
    const registry = new Registry(h.store);
    const caps = ['execute', 'stop', 'workspace_write', 'check', 'readonly', 'review_contract'];
    for (const [id, kind, command] of [
      ['antigravity', 'acp', '/bin/echo'],
      ['codex', 'codex', '/usr/local/bin/python3'],
    ] as const) {
      registry.register({
        id,
        kind,
        command: [command],
        version: 'fixture-1',
        environment: 'builtin',
        declared: [],
      });
      for (const cap of caps) {
        registry.observe(id, cap, 'pass', 'explicit synthetic fixture proof');
      }
    }

    const project: Project = {
      id: 'p',
      name: 'Baton project default developer fixture',
      repo: h.workspace,
      workflow: {
        developer: 'codex',
        reviewers: ['antigravity'],
        humanRequired: false,
        checks: [
          {
            id: 'adds',
            argv: ['/bin/sh', '-c', 'test -f calc.py'],
            timeoutMs: 3000,
          },
        ],
      },
    };
    h.store.put('projects', 'p', project);
    const app = new App(h.store, h.dir, h.factory);
    const owner: Principal = { id: 'owner', role: 'owner', projects: ['p'], tokenHash: '' };

    configureLocalDelivery(app, owner, 'p');
    await confirmFixtureCheck(app, owner, 'p', 'test -f calc.py');

    const draft = app.submit(
      owner,
      {
        projectId: 'p',
        inputId: 'draft-pref-1',
        goal: 'Prefer project default developer',
        scope: 'calc.py',
        acceptance: ['calc.py exists'],
        start: false,
      },
      undefined,
      'command_center',
    );
    commandCenterRpc(app, owner, 'tasks_draft_start', { taskId: draft.id, mode: 'confirm' });

    const antigravitySnap: IntegrationSnapshot = {
      id: 'antigravity',
      kind: 'acp',
      executable: '/bin/echo',
      roleVerified: true,
      quota: 'ok',
      runtimeStatus: 'idle',
      maxConcurrency: 1,
      activeRuns: 0,
      recentVerifiedSuccesses: 5,
    };
    const codexSnap: IntegrationSnapshot = {
      id: 'codex',
      kind: 'codex',
      executable: '/usr/local/bin/python3',
      roleVerified: true,
      quota: 'ok',
      runtimeStatus: 'idle',
      maxConcurrency: 1,
      activeRuns: 0,
      recentVerifiedSuccesses: 1,
    };

    const sched = new Scheduler(h.store);
    const reviewerSnap: IntegrationSnapshot = {
      ...codexSnap,
      id: 'independent',
      kind: 'claude',
      executable: '/bin/cat',
      roleVerified: false,
      reviewerVerified: true,
    };
    const planAB = sched.evaluate([antigravitySnap, codexSnap, reviewerSnap]);
    const planBA = sched.evaluate([reviewerSnap, codexSnap, antigravitySnap]);

    assert.equal(planAB.dispatches.length, 1);
    assert.equal(planAB.dispatches[0].taskId, draft.id);
    assert.equal(planAB.dispatches[0].integrationId, 'codex');
    assert.equal(planAB.dispatches[0].decision.requestedPreference, null);
    assert.equal(planAB.dispatches[0].decision.deviatedFromUserChoice, false);
    assert.equal(planAB.dispatches[0].decision.effectiveModel, null);

    // Order-independent (Property 10).
    assert.equal(planBA.dispatches[0].integrationId, 'codex');
    assert.equal(
      planBA.dispatches[0].decision.inputDigest,
      planAB.dispatches[0].decision.inputDigest,
    );

    // Fallback when project default developer is unavailable does not flag user-choice deviation (Property 113).
    const fallbackPlan = sched.evaluate([
      reviewerSnap,
      antigravitySnap,
      { ...codexSnap, runtimeStatus: 'offline' },
    ]);
    assert.equal(fallbackPlan.dispatches.length, 1);
    assert.equal(fallbackPlan.dispatches[0].integrationId, 'antigravity');
    assert.equal(fallbackPlan.dispatches[0].decision.requestedPreference, null);
    assert.equal(fallbackPlan.dispatches[0].decision.deviatedFromUserChoice, false);

    // App.tick() materializes Pipeline with developer='codex' and reviewers=['antigravity'].
    for (let i = 0; i < 6; i++) {
      await tickAndWait(app);
      const cur = h.store.get<Task>('tasks', draft.id)!;
      if (cur.status === 'RUNNING' && cur.activeRun) break;
    }

    const pipeline = h.store.get<Pipeline>('pipelines', draft.id);
    assert.ok(pipeline, 'App.tick() must lazily create a Pipeline for QUEUED task');
    assert.equal(pipeline.developer, 'codex');
    assert.deepEqual(pipeline.reviewers, ['antigravity']);
  } finally {
    h.close();
  }
});

for (const legacy of [false, true]) {
  test(
    'review dispatch fault preserves the candidate without a decision, legacy=' + legacy,
    async (t) => {
      const { h, app, taskId, rpc, owner } = await importedDraft(t, legacy);
      const read = () => rpc('tasks_get', { taskId });
      for (let i = 0; i < 40 && app.task(owner, taskId).phase !== 'REVIEW'; i++)
        await tickAndWait(app);
      const before = app.flow.get(taskId);
      assert.equal(before.stage, 'review', JSON.stringify(read().requests));
      assert.ok(before.candidateId && before.checkIds.length && !before.runId);
      const projectId = app.task(owner, taskId).projectId;
      if (legacy) {
        assert.throws(
          () =>
            h.store.tx(() => {
              app.withCore(projectId, (core) => {
                core.ask(taskId, 'Please confirm a real review decision', 'blocker');
                assert.equal(core.retireReviewFault(taskId), false);
                assert.ok(read().requests.some((r: InputRequest) => r.status === 'open'));
              });
              throw new Error('restore decision fixture');
            }),
          /restore decision fixture/,
        );
        app.withCore(projectId, (core) =>
          core.ask(
            taskId,
            'Background workflow requires attention; inspect candidate and integration evidence.',
            'blocker',
          ),
        );
        assert.equal(read().task.status, 'WAITING_INPUT');
      } else {
        t.mock.method(
          Reviews.prototype,
          'prepare',
          () => {
            throw new Error('fixture-private-error');
          },
          { times: 1 },
        );
      }
      await tickAndWait(app);
      const detail = read();
      assert.equal(detail.task.status, 'PAUSED', JSON.stringify(detail.requests));
      assert.equal(detail.task.workflowFault, 'review_dispatch');
      assert.equal(detail.requests.length, legacy ? 1 : 0);
      if (legacy) assert.equal(detail.requests[0].status, 'superseded');
      assert.ok(
        !rpc('needs_you_list', { projectId }).items.some(
          (i: { taskId: string }) => i.taskId === taskId,
        ),
      );
      const today = rpc('today_get', { projectId }).projection.sections;
      assert.ok(today.processing.items.some((i: { taskId: string }) => i.taskId === taskId));
      assert.ok(!today.decisions.items.some((i: { taskId: string }) => i.taskId === taskId));
      const faults = h.store.db
        .prepare("SELECT body FROM events WHERE task_id=? AND kind='workflow.fault'")
        .all(taskId);
      assert.equal(faults.length, 1);
      assert.ok(!JSON.stringify([detail, faults]).includes('fixture-private-error'));
      app.tick();
      assert.equal(read().task.version, detail.task.version);
      assert.equal(app.flow.get(taskId).candidateId, before.candidateId);
      assert.deepEqual(app.flow.get(taskId).checkIds, before.checkIds);
      assert.equal(read().attempts.length, 1);
      rpc('tasks_resume', { taskId });
      assert.equal(read().task.workflowFault, undefined);
      await tickAndWait(app);
      assert.equal(read().attempts.length, 2);
      assert.equal(read().attempts[1].phase, 'REVIEW');
      assert.equal(app.flow.get(taskId).candidateId, before.candidateId);
      assert.deepEqual(app.flow.get(taskId).checkIds, before.checkIds);
      app.cancelActiveExecutions();
    },
  );
}

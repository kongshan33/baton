import { reportVersions } from '../support/draft-rpc.js';
import { tickAndWait } from '../support/tick.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { scenario } from '../support/scenario.js';
import { confirmFixtureCheck } from '../support/confirmed-check.js';
import { App } from '../../src/server/app.js';
import { ApiError, type Principal, type Project } from '../../src/server/types.js';
import type { Approval, Attempt, Candidate, Pipeline, Task } from '../../src/domain/types.js';

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

function makeFixture() {
  const h = scenario();
  assert.equal(h.run().status, 'DONE');

  // Ensure a clean separate target branch repo for merge tests
  const repoDir = mkdtempSync(join(tmpdir(), 'baton-p0-rpc-repo-'));
  git(repoDir, ['init', '-b', 'main']);
  git(repoDir, ['config', 'user.name', 'Test User']);
  git(repoDir, ['config', 'user.email', 'test@example.com']);
  writeFileSync(join(repoDir, 'README.md'), '# init\n');
  git(repoDir, ['add', 'README.md']);
  git(repoDir, ['commit', '-m', 'chore: init']);
  // Detach HEAD or checkout another branch so main is not checked out in repoDir
  git(repoDir, ['checkout', '-b', 'scratch']);

  const project: Project = {
    id: 'p-rpc',
    name: 'RPC Wiring Fixture',
    repo: repoDir,
    workflow: {
      developer: 'author',
      reviewers: ['reviewer'],
      humanRequired: false,
      checks: [
        {
          id: 'ok-check',
          argv: ['/bin/sh', '-c', 'true'],
          timeoutMs: 3000,
        },
      ],
    },
  };
  h.store.put('projects', project.id, project);
  h.store.put('policies', project.id, {
    version: 1,
    source: 'test',
    workspaces: [repoDir],
    actions: ['launch', 'deliver'],
  });
  h.store.sql(
    `UPDATE projects SET repo_path=?, target_branch='main', lifecycle='active', repo_status='ok',
     push_remote=NULL, push_after_merge=0, require_signing=0 WHERE id=?`,
    repoDir,
    project.id,
  );
  const app = new App(h.store, h.dir, h.factory);
  const owner: Principal = {
    id: 'owner-1',
    role: 'owner',
    projects: ['*'],
    tokenHash: '',
  };
  const cleanup = () => {
    h.close();
    rmSync(repoDir, { recursive: true, force: true });
  };
  return { h, app, owner, project, repoDir, cleanup };
}

function createRealCandidate(
  repoDir: string,
  fileName: string,
  content: string,
): { base: string; tree: string } {
  const base = git(repoDir, ['rev-parse', 'refs/heads/main']);
  const tmpWt = mkdtempSync(join(tmpdir(), 'baton-p0-rpc-wt-'));
  try {
    git(repoDir, ['worktree', 'add', '--detach', tmpWt, base]);
    writeFileSync(join(tmpWt, fileName), content);
    git(tmpWt, ['add', fileName]);
    const tree = git(tmpWt, ['write-tree']);
    return { base, tree };
  } finally {
    try {
      git(repoDir, ['worktree', 'remove', '--force', tmpWt]);
    } catch {
      rmSync(tmpWt, { recursive: true, force: true });
    }
  }
}

function seedDoneTask(
  h: ReturnType<typeof scenario>,
  projectId: string,
  repoDir: string,
  taskId: string,
  base: string,
  tree: string,
): { task: Task; candidate: Candidate } {
  const task: Task = {
    id: taskId,
    projectId,
    title: 'Implement feature X',
    goal: 'Implement feature X cleanly',
    scope: 'feature.txt',
    scopePaths: ['feature.txt'],
    acceptance: ['feature.txt exists and contains expected text'],
    acceptanceIds: ['AC-1'],
    workspace: repoDir,
    status: 'DONE',
    phase: 'FINALIZE',
    version: 3,
    specVersion: 1,
    authorization: {
      version: 1,
      source: 'user',
      workspaces: [repoDir],
      actions: ['launch', 'deliver'],
    },
    activeRun: null,
    stopRequested: null,
    inputSeq: 0,
    spentMs: 1000,
    accountedAt: Date.now(),
    maxMs: 600_000,
    phaseMs: 300_000,
    maxAttempts: 4,
    repairRounds: 0,
    maxRepairs: 2,
    maxUnits: null,
    units: 0,
    error: null,
    riskLevel: 'standard',
    minReviewerIndependence: 'L2',
    fieldSources: { goal: 'user', scope: 'user', acceptance: 'user' },
  };
  const candidate: Candidate = {
    id: `cand-${taskId}`,
    taskId,
    projectId,
    specVersion: 1,
    tree,
    base,
    archive: '',
    sha256: 'abc',
    createdAt: Date.now(),
    inputSeq: 0,
    policyVersion: 1,
    purpose: 'implementation',
  };
  h.store.put('tasks', task.id, task);
  h.store.put('candidates', candidate.id, candidate);
  h.store.sql(
    "INSERT INTO events(id,task_id,version,kind,body) VALUES(?,?,?,'task.completed',?)",
    'completed-' + task.id,
    task.id,
    task.version,
    JSON.stringify({
      gate: { candidateId: candidate.id, specVersion: task.specVersion, inputSeq: task.inputSeq },
    }),
  );
  return { task, candidate };
}

test('tasks_get projects full runtime facts including routingDecisions, authorTests, activeRevision, and humanAcceptance', async () => {
  const { h, app, owner, project, cleanup } = makeFixture();
  try {
    await confirmFixtureCheck(app, owner, project.id, 'true');
    const draft = app.submit(
      owner,
      {
        projectId: project.id,
        inputId: 'tasks-get-1',
        goal: 'Test rich projection',
        scope: 'src/a.ts',
        acceptance: ['works'],
        start: false,
      },
      undefined,
      'command_center',
    );
    const t = h.store.get<Task>('tasks', draft.id)!;
    t.status = 'WAITING_INPUT';
    t.phase = 'FINALIZE';
    t.riskLevel = 'high';
    t.authorTestsEnabled = true;
    t.authorTestsLock = {
      specVersion: t.specVersion,
      acceptanceTestPaths: ['tests/acceptance/**'],
      lockedFiles: [{ path: 'tests/acceptance/a.test.ts', sha256: '1234' }],
      lockedAt: Date.now(),
      qaIntegrationId: 'reviewer',
      qaRunId: 'qa-1',
      redEvidenceId: 'red-1',
      quiescentConfirmed: true,
    };
    h.store.put('tasks', t.id, t);

    const candBase: Candidate = {
      id: 'cand-base',
      taskId: t.id,
      projectId: project.id,
      specVersion: t.specVersion,
      tree: 'base-tree-sha',
      base: 'base-commit-sha',
      archive: '',
      sha256: 'b0',
      createdAt: 1000,
      purpose: 'baseline',
    };
    const candImpl: Candidate = {
      id: 'cand-impl',
      taskId: t.id,
      projectId: project.id,
      specVersion: t.specVersion,
      tree: 'impl-tree-sha',
      base: 'impl-base-sha',
      archive: '',
      sha256: 'b1',
      createdAt: 2000,
      purpose: 'implementation',
      excluded_generated: ['__pycache__/a.pyc'],
      scopeViolations: ['outside.ts'],
    };
    h.store.put('candidates', candBase.id, candBase);
    h.store.put('candidates', candImpl.id, candImpl);

    const pipeline: Pipeline = {
      id: t.id,
      developer: 'author',
      reviewers: ['reviewer'],
      checks: project.workflow.checks,
      humanRequired: true,
      specVersion: t.specVersion,
      policyVersion: 1,
      inputSeq: t.inputSeq,
      stage: 'finalize',
      candidateId: candImpl.id,
      runId: null,
      reviewId: null,
      checkIds: [],
      baselineIds: [],
      baselineCandidateId: candBase.id,
      reviewWorkspace: null,
      snapshotHash: null,
      maxInfraRetries: 1,
      infraFailures: {},
      formatRetries: {},
      developerHistory: [
        {
          integrationId: 'author',
          runId: 'run-1',
          failureKind: 'quota',
          replacedBy: 'reviewer',
          at: 1500,
        },
      ],
      failures: [],
      createdAt: 1000,
    };
    h.store.put('pipelines', t.id, pipeline);

    const attempt: Attempt = {
      runId: 'run-1',
      taskId: t.id,
      phase: 'IMPLEMENT',
      specVersion: t.specVersion,
      policyVersion: 1,
      status: 'stopped',
      startedAt: 1000,
      endedAt: 1500,
      outcome: 'failed',
      deadline: 5000,
      units: 1,
      sessionId: null,
      driver: { name: 'author', version: '1.0', provider: 'test', model: 'm1' },
      failureKind: 'quota',
    };
    h.store.put('attempts', attempt.runId, attempt);

    h.store.sql(
      `INSERT INTO routing_decisions(id,task_id,phase,rule_version,chosen_integration_id,input_digest,doc,created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      'rd-1',
      t.id,
      'IMPLEMENT',
      'v1',
      'author',
      'digest',
      JSON.stringify({
        chosen: 'author',
        effectiveModel: 'gpt-x',
        requestedPreference: { integrationId: 'other', model: 'gpt-y' },
        deviatedFromUserChoice: true,
        deviationReason: 'quota_limited',
        candidates: [{ id: 'author', eligible: true, rejected: [] }],
      }),
      1200,
    );

    // Create a pending contract revision
    app.dispatch(
      owner,
      'contract_revision_create',
      { taskId: t.id, diff: { goal: 'Updated goal' } },
      'command_center',
    );

    const detail = app.dispatch(owner, 'tasks_get', { taskId: t.id }, 'command_center');
    assert.equal(t.workspace, '');
    assert.equal(detail.branch, null, 'a task without a workspace has no branch yet');
    assert.equal(detail.baseCommit, 'impl-base-sha');
    assert.equal(detail.attempts[0].failureKind, 'quota');
    assert.equal(detail.attempts[0].error, null);
    assert.equal(detail.candidates.length, 2);
    assert.deepEqual(detail.candidates[1].scopeViolations, ['outside.ts']);
    assert.equal(detail.candidates[1].tree, 'impl-tree-sha');
    assert.equal(detail.routingDecisions.length, 1);
    assert.equal(detail.routingDecisions[0].chosen, 'author');
    assert.equal(detail.routingDecisions[0].deviatedFromUserChoice, true);
    assert.equal(detail.routingDecisions[0].deviationReason, 'quota_limited');
    assert.deepEqual(detail.routingDecisions[0].requestedPreference, {
      integrationId: 'other',
      model: 'gpt-y',
    });
    assert.equal(detail.developerHistory.length, 1);
    assert.deepEqual(detail.authorTests, { enabled: true, status: 'locked' });
    assert.ok(detail.activeRevision);
    assert.equal(detail.activeRevision.revision.state, 'pending');
    assert.deepEqual(detail.humanAcceptance, {
      required: true,
      candidateId: candImpl.id,
      approved: false,
    });

    // Record valid approval and re-verify humanAcceptance.approved === true
    const approval: Approval = {
      id: 'app-1',
      taskId: t.id,
      candidateId: candImpl.id,
      specVersion: t.specVersion,
      inputSeq: t.inputSeq,
      policyVersion: pipeline.policyVersion,
      source: 'command_center',
      requestId: 'req-1',
      createdAt: Date.now(),
    };
    h.store.put('approvals', approval.id, approval);
    const afterApprove = app.dispatch(owner, 'tasks_get', { taskId: t.id }, 'command_center');
    assert.equal(afterApprove.humanAcceptance.approved, true);
  } finally {
    cleanup();
  }
});

test('draft_investigate_retry enforces channel check, DRAFT-only guard, and re-enqueues investigation', () => {
  const { h, app, owner, project, cleanup } = makeFixture();
  try {
    const draft = app.submit(
      owner,
      {
        projectId: project.id,
        inputId: 'retry-1',
        goal: 'Retry me',
        start: false,
      },
      undefined,
      'command_center',
    );
    const stored = h.store.get<Task>('tasks', draft.id)!;
    h.store.put('tasks', draft.id, {
      ...stored,
      coordinatorPending: [],
      coordinatorStatus: { state: 'unavailable', reason: 'no_coordinator' },
    });

    // CLI / non-command_center rejected with 403
    assert.throws(
      () => app.dispatch(owner, 'draft_investigate_retry', { taskId: draft.id }, 'cli'),
      (err: unknown) => err instanceof ApiError && err.status === 403,
    );

    const res = app.dispatch(
      owner,
      'draft_investigate_retry',
      { taskId: draft.id },
      'command_center',
    );
    assert.deepEqual(res, { taskId: draft.id, status: 'running' });
    const updated = h.store.get<Task>('tasks', draft.id)!;
    assert.equal(updated.coordinatorStatus?.state, 'running');
    assert.equal(updated.coordinatorStatus?.reason, undefined);

    // Non-DRAFT task rejected with 409
    h.store.put('tasks', draft.id, { ...updated, status: 'RUNNING' });
    assert.throws(
      () => app.dispatch(owner, 'draft_investigate_retry', { taskId: draft.id }, 'command_center'),
      (err: unknown) => err instanceof ApiError && err.status === 409,
    );
  } finally {
    cleanup();
  }
});

test('merge_queue_list, merge_cancel, merge_revert, HIGH_RISK audit project_id, and App.tick() merge auto-progression', async () => {
  const { h, app, owner, project, repoDir, cleanup } = makeFixture();
  try {
    // Task 1: enqueue -> cancel -> verify permission.denied records project_id via entryId
    const c1 = createRealCandidate(repoDir, 'a.txt', 'hello a\n');
    const { task: t1, candidate: cand1 } = seedDoneTask(
      h,
      project.id,
      repoDir,
      't-merge-1',
      c1.base,
      c1.tree,
    );
    const enq1 = app.dispatch(
      owner,
      'merge_enqueue',
      {
        projectId: project.id,
        taskId: t1.id,
        candidateId: cand1.id,
        specVersion: t1.specVersion,
        ...reportVersions(
          app.dispatch(
            owner,
            'task_report_get',
            { taskId: t1.id },
            'command_center',
            'fixture-session',
          ),
        ),
        idempotencyKey: 'enq-1',
        commitMessage: 'feat: add a.txt',
      },
      'command_center',
      'fixture-session',
    );

    const list1 = app.dispatch(
      owner,
      'merge_queue_list',
      { projectId: project.id },
      'command_center',
    );
    assert.equal(list1.targetBranch, 'main');
    assert.equal(list1.queue.length, 1);
    assert.equal(list1.queue[0].id, enq1.id);
    assert.equal(list1.queue[0].execution, null);
    assert.equal(list1.queue[0].canCancel, true);
    assert.equal(list1.queue[0].cancelDisabledReason, null);

    const other = { ...owner, projects: ['different-project'] };
    const coordinator: Principal = { ...owner, identity: 'coordinator' };
    for (const [principal, via] of [
      [owner, 'cli'],
      [coordinator, 'command_center'],
    ] as const) {
      const { queue } = app.dispatch(principal, 'merge_queue_list', { projectId: project.id }, via);
      assert.equal(queue[0].execution, null);
      assert.equal(queue[0].canCancel, false);
      assert.equal(queue[0].cancelDisabledReason, 'command_center_required');
    }
    assert.throws(
      () => app.dispatch(other, 'merge_queue_list', { projectId: project.id }, 'command_center'),
      (err: unknown) => err instanceof ApiError && err.status === 403,
    );
    for (const principal of [other, coordinator]) {
      assert.throws(
        () => app.dispatch(principal, 'merge_cancel', { entryId: enq1.id }, 'command_center'),
        (err: unknown) => err instanceof ApiError && err.status === 403,
      );
    }

    // Non-command_center merge_cancel must 403 and log project_id resolved from merge_entries
    assert.throws(
      () => app.dispatch(owner, 'merge_cancel', { entryId: enq1.id }, 'cli'),
      (err: unknown) => err instanceof ApiError && err.status === 403,
    );
    const deniedRow = h.store.db
      .prepare(
        "SELECT project_id FROM feed WHERE kind='permission.denied' ORDER BY cursor DESC LIMIT 1",
      )
      .get() as { project_id: string } | undefined;
    assert.equal(deniedRow?.project_id, project.id);

    // Cancel via command_center
    const cancelled = app.dispatch(owner, 'merge_cancel', { entryId: enq1.id }, 'command_center');
    assert.equal(cancelled.cancelled, true);
    assert.equal(cancelled.entry.state, 'cancelled');

    // Task 2: enqueue -> App.tick() automatically advances queued -> merged
    const c2 = createRealCandidate(repoDir, 'b.txt', 'hello b\n');
    const { task: t2, candidate: cand2 } = seedDoneTask(
      h,
      project.id,
      repoDir,
      't-merge-2',
      c2.base,
      c2.tree,
    );
    const enq2 = app.dispatch(
      owner,
      'merge_enqueue',
      {
        projectId: project.id,
        taskId: t2.id,
        candidateId: cand2.id,
        specVersion: t2.specVersion,
        ...reportVersions(
          app.dispatch(
            owner,
            'task_report_get',
            { taskId: t2.id },
            'command_center',
            'fixture-session',
          ),
        ),
        idempotencyKey: 'enq-2',
        commitMessage: 'feat: add b.txt',
      },
      'command_center',
      'fixture-session',
    );
    assert.equal(enq2.state, 'queued');

    for (let i = 0; i < 12; i++) {
      await tickAndWait(app);
      if (
        app.store.db
          .prepare("SELECT 1 FROM merge_entries WHERE state='merged' AND id=?")
          .get(enq2.id)
      )
        break;
    }

    const list2 = app.dispatch(
      owner,
      'merge_queue_list',
      { projectId: project.id },
      'command_center',
    );
    assert.equal(list2.queue.length, 0);
    assert.equal(list2.merged.length, 1);
    assert.equal(list2.merged[0].id, enq2.id);
    assert.equal(list2.merged[0].state, 'merged');
    assert.equal(list2.merged[0].canCancel, false);
    assert.equal(list2.merged[0].cancelDisabledReason, 'protected_state');
    assert.throws(
      () => app.dispatch(owner, 'merge_cancel', { entryId: enq2.id }, 'command_center'),
      (err: unknown) => err instanceof ApiError && err.status === 409,
    );

    // merge_revert rejected on cli, succeeds on command_center
    assert.throws(
      () => app.dispatch(owner, 'merge_revert', { entryId: enq2.id }, 'cli'),
      (err: unknown) => err instanceof ApiError && err.status === 403,
    );
    const revRes = app.dispatch(
      owner,
      'merge_revert',
      { entryId: enq2.id, idempotencyKey: 'rev-2' },
      'command_center',
    );
    assert.equal(revRes.entryId, enq2.id);
    assert.ok(revRes.revertTaskId);
    assert.equal(revRes.hasConflict, false);
  } finally {
    cleanup();
  }
});

test('task_rework enforces HIGH_RISK, preserves DONE immutability, cancels queued merge, and auto-starts follow-up task', async () => {
  const { h, app, owner, project, repoDir, cleanup } = makeFixture();
  try {
    await confirmFixtureCheck(app, owner, project.id, 'true');
    const c = createRealCandidate(repoDir, 'feature.txt', 'v1\n');
    const { task: doneTask, candidate } = seedDoneTask(
      h,
      project.id,
      repoDir,
      't-done-rework',
      c.base,
      c.tree,
    );
    const enq = app.dispatch(
      owner,
      'merge_enqueue',
      {
        projectId: project.id,
        taskId: doneTask.id,
        candidateId: candidate.id,
        specVersion: doneTask.specVersion,
        ...reportVersions(
          app.dispatch(
            owner,
            'task_report_get',
            { taskId: doneTask.id },
            'command_center',
            'fixture-session',
          ),
        ),
        idempotencyKey: 'enq-rework',
        commitMessage: 'feat: feature v1',
      },
      'command_center',
      'fixture-session',
    );
    assert.equal(enq.state, 'queued');

    // Non-command_center rejected with 403
    assert.throws(
      () =>
        app.dispatch(
          owner,
          'task_rework',
          { taskId: doneTask.id, reason: 'Missing edge case' },
          'cli',
        ),
      (err: unknown) => err instanceof ApiError && err.status === 403,
    );

    const previous = app.dispatch(
      owner,
      'task_report_get',
      { taskId: doneTask.id },
      'command_center',
      'fixture-session',
    );
    const input = {
      ...previous.decision.locator,
      idempotencyKey: 'return-done',
      reason: 'Missing edge case',
    };
    const send = () =>
      app.dispatch(owner, 'task_rework', input, 'command_center', 'fixture-session');
    const res = send();
    assert.equal(send().taskId, res.taskId);
    const returned = app.dispatch(
      owner,
      'task_report_get',
      { taskId: doneTask.id },
      'command_center',
      'fixture-session',
    );
    assert.equal(returned.decision.disposition.returned.taskId, res.taskId);
    assert.equal(returned.decision.locator.resultVersion, previous.decision.locator.resultVersion);
    assert.throws(
      () =>
        app.dispatch(
          owner,
          'task_rework',
          { ...input, reason: 'different' },
          'command_center',
          'fixture-session',
        ),
      { status: 409 },
    );
    assert.equal(res.parentTaskId, doneTask.id);
    assert.ok(res.taskId && res.taskId !== doneTask.id);
    assert.equal(res.status, 'QUEUED');

    // Original DONE task remains immutable
    assert.equal(h.store.get<Task>('tasks', doneTask.id)!.status, 'DONE');
    // Queued merge entry was cancelled
    const mergeRow = h.store.db
      .prepare('SELECT state FROM merge_entries WHERE id=?')
      .get(enq.id) as { state: string };
    assert.equal(mergeRow.state, 'cancelled');
    // Relation points to parent
    const rel = h.store.get<{ id: string; parentId: string; needsDefinition: boolean }>(
      'relations',
      res.taskId,
    );
    assert.equal(rel?.parentId, doneTask.id);
    assert.equal(rel?.needsDefinition, false);
    // New follow-up task preserved scope & acceptance
    const followUp = h.store.get<Task>('tasks', res.taskId)!;
    assert.equal(followUp.scope, doneTask.scope);
    assert.deepEqual(followUp.acceptance, doneTask.acceptance);
    assert.ok(followUp.goal.includes('Missing edge case'));
  } finally {
    cleanup();
  }
});

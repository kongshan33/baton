import test from 'node:test';
import { tickAndWait } from '../support/tick.js';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { App } from '../../src/server/app.js';
import { confirmFixtureCheck } from '../support/confirmed-check.js';
import { Store } from '../../src/store/store.js';
import {
  cancelMergeEntry,
  enqueueMerge,
  listMergeQueue,
  processMergeEntry,
  revertMergeEntry,
  tickProjectMergeQueue,
} from '../../src/workflow/merge.js';
import { prepareTaskRework } from '../../src/workflow/rework.js';
import { createSequentialMission } from '../../src/workflow/mission.js';
import { appendGateCheckResults } from '../../src/gate/evidence-chain.js';
import { trustBasePolicy } from '../../src/server/policy.js';
import { hash } from '../../src/domain/hash.js';
import { Conflict, type Candidate, type InputRequest, type Task } from '../../src/domain/types.js';

function gitIn(cwd: string, args: string[]): string {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function makeTempRepo(prefix = 'baton-p0-merge-') {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const repo = join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  gitIn(repo, ['init', '-b', 'main']);
  gitIn(repo, ['config', 'user.name', 'Alice']);
  gitIn(repo, ['config', 'user.email', 'alice@example.com']);
  mkdirSync(join(repo, '.baton'), { recursive: true });
  mkdirSync(join(repo, 'src'), { recursive: true });
  const policyRaw = JSON.stringify({ immutableEvalPaths: ['tests/eval/**'] }, null, 2);
  writeFileSync(join(repo, '.baton/policy.json'), policyRaw);
  writeFileSync(join(repo, 'src/a.ts'), 'export const a = 1;\n');
  writeFileSync(join(repo, 'src/b.ts'), 'export const b = 1;\n');
  gitIn(repo, ['add', '.']);
  gitIn(repo, ['commit', '-m', 'init']);
  const baseSha = gitIn(repo, ['rev-parse', 'HEAD']);
  const store = new Store(join(dir, 'control.sqlite'));
  store.put('projects', 'p1', { id: 'p1', name: 'P1', repo, createdAt: 1 });
  store.sql(
    "UPDATE projects SET repo_path=?, target_branch='main', lifecycle='active' WHERE id='p1'",
    repo,
  );
  store.put('policies', 'p1', {
    version: 1,
    source: 'user',
    workspaces: [repo],
    actions: ['launch', 'deliver'],
  });
  trustBasePolicy(store, 'p1', hash(policyRaw), 'user-local');
  return { dir, repo, store, baseSha, policyHash: hash(policyRaw) };
}

async function confirmReplayChecks(store: Store, dir: string) {
  const app = new App(store, dir, () => {
    throw new Error('unexpected agent launch');
  });
  await confirmFixtureCheck(
    app,
    { id: 'owner', role: 'owner', projects: ['p1'], tokenHash: '' },
    'p1',
    'test -f src/b.ts',
  );
  return async (id: string, expected: string) => {
    const state = () =>
      store.db.prepare('SELECT state FROM merge_entries WHERE id=?').get(id)?.state;
    for (let n = 0; n < 24 && state() !== expected; n++) await tickAndWait(app);
    assert.equal(state(), expected);
  };
}

function buildTree(
  dir: string,
  repo: string,
  baseSha: string,
  files: Record<string, string>,
): string {
  const wt = join(dir, `wt-${Math.random().toString(36).slice(2, 8)}`);
  gitIn(repo, ['worktree', 'add', '--detach', wt, baseSha]);
  try {
    for (const [rel, content] of Object.entries(files)) {
      writeFileSync(join(wt, rel), content);
      gitIn(wt, ['add', rel]);
    }
    return gitIn(wt, ['write-tree']);
  } finally {
    gitIn(repo, ['worktree', 'remove', '--force', wt]);
  }
}

function seedDoneTask(
  store: Store,
  repo: string,
  opts: {
    taskId: string;
    candId: string;
    title: string;
    baseSha: string;
    treeSha: string;
    scopePaths: string[];
    changedDefault?: string;
    policyHash?: string;
    status?: Task['status'];
  },
) {
  const task: Task = {
    id: opts.taskId,
    projectId: 'p1',
    title: opts.title,
    goal: opts.title,
    scope: opts.scopePaths.join(', '),
    scopePaths: opts.scopePaths,
    acceptance: ['AC-1: pass'],
    acceptanceIds: ['AC-1'],
    changePlan: opts.changedDefault
      ? {
          specVersion: 1,
          authorizedBy: 'user',
          maintenance: [],
          surfaces: [{ file: 'src/b.ts', key: 'default:b', target: opts.changedDefault }],
        }
      : undefined,
    workspace: repo,
    status: opts.status ?? 'DONE',
    phase: 'FINALIZE',
    version: 1,
    specVersion: 1,
    authorization: {
      version: 1,
      source: 'user',
      workspaces: [repo],
      actions: ['launch', 'deliver'],
    },
    activeRun: null,
    stopRequested: null,
    inputSeq: 0,
    spentMs: 0,
    accountedAt: 0,
    maxMs: 60_000,
    phaseMs: 30_000,
    maxAttempts: 3,
    repairRounds: 0,
    maxRepairs: 2,
    maxUnits: null,
    units: 0,
    error: null,
    riskLevel: 'standard',
    minReviewerIndependence: 'L2',
    developerPreference: { integrationId: 'codex', model: 'gpt-6' },
  };
  store.put('tasks', opts.taskId, task);
  const cand: Candidate = {
    id: opts.candId,
    taskId: opts.taskId,
    projectId: 'p1',
    specVersion: 1,
    tree: opts.treeSha,
    base: opts.baseSha,
    archive: '/tmp/a',
    sha256: hash(opts.treeSha),
    createdAt: Date.now(),
    purpose: 'implementation',
  };
  store.put('candidates', opts.candId, cand);
  if (opts.policyHash) {
    appendGateCheckResults(store, opts.taskId, [
      {
        taskId: opts.taskId,
        attemptId: `att-${opts.taskId}`,
        candidateId: opts.candId,
        candidateTreeHash: opts.treeSha,
        specVersion: 1,
        policyHash: opts.policyHash,
        rulePackVersion: 'v0.8.0',
        checkSetVersion: 0,
        gateLevel: 'GATE_1_BOUNDARY',
        ruleId: 'gate1.anti_sabotage',
        status: 'PASS',
        blocking: false,
        summary: 'clean',
        evidenceRef: `ev-${opts.taskId}`,
        startedAt: '2026-12-11T00:00:00Z',
        durationMs: 5,
        budgetMs: 1000,
      },
    ]);
  }
}

test('listMergeQueue enriches queue and merged entries matching MergeQueueView contract', async () => {
  const { dir, repo, store, baseSha, policyHash } = makeTempRepo();
  try {
    const reach = await confirmReplayChecks(store, dir);
    // Configure remote so not_pushed maps to 'unpushed'
    store.sql("UPDATE projects SET push_remote='origin', push_after_merge=0 WHERE id='p1'");

    const tree1 = buildTree(dir, repo, baseSha, { 'src/a.ts': 'export const a = 2;\n' });
    const tree2 = buildTree(dir, repo, baseSha, { 'src/b.ts': 'export const b = 2;\n' });
    const tree3 = buildTree(dir, repo, baseSha, { 'src/a.ts': 'export const a = 3;\n' });

    seedDoneTask(store, repo, {
      taskId: 't-1',
      candId: 'c-1',
      title: 'Update module A',
      baseSha,
      treeSha: tree1,
      scopePaths: ['src/a.ts'],
      policyHash,
    });
    seedDoneTask(store, repo, {
      taskId: 't-2',
      candId: 'c-2',
      title: 'Update module B',
      changedDefault: 'b = 2',
      baseSha,
      treeSha: tree2,
      scopePaths: ['src/b.ts'],
      policyHash,
    });
    seedDoneTask(store, repo, {
      taskId: 't-3',
      candId: 'c-3',
      title: 'Follow-up A',
      baseSha,
      treeSha: tree3,
      scopePaths: ['src/a.ts'],
      policyHash,
    });

    createSequentialMission(store, {
      projectId: 'p1',
      taskIds: ['t-2', 't-3'],
      createdBy: 'user',
    });

    const e1 = enqueueMerge(store, {
      projectId: 'p1',
      taskId: 't-1',
      candidateId: 'c-1',
      idempotencyKey: 'k-1',
    });
    await reach(e1.id, 'merged');

    // Enqueue t-2 and put worktree dirty so it enters waiting_clean_worktree
    const e2 = enqueueMerge(store, {
      projectId: 'p1',
      taskId: 't-2',
      candidateId: 'c-2',
      idempotencyKey: 'k-2',
    });
    writeFileSync(join(repo, 'src/b.ts'), '// dirty\n');
    for (const state of ['verifying', 'merging', 'waiting_clean_worktree'])
      await reach(e2.id, state);

    const res = listMergeQueue(store, { projectId: 'p1', repoPath: repo });
    assert.equal(res.targetBranch, 'main');
    assert.equal(res.queue.length, 1);
    assert.equal(res.merged.length, 1);

    // Queue entry assertions
    const q0 = res.queue[0];
    assert.equal(q0.id, e2.id);
    assert.equal(q0.title, 'Update module B');
    assert.equal(q0.state, 'waiting_clean_worktree');
    assert.equal(q0.worktreePath, realpathSync(repo));
    assert.ok(q0.blockingReasons?.some((r) => r.kind === 'dirty_tracked'));
    assert.deepEqual(q0.waitReasons, q0.blockingReasons);
    assert.equal(q0.nextMissionTaskTitle, 'Follow-up A');
    assert.deepEqual(res.missionPrompt, {
      currentTitle: 'Update module B',
      nextTitle: 'Follow-up A',
    });

    // Merged entry assertions
    const m0 = res.merged[0];
    assert.equal(m0.id, e1.id);
    assert.equal(m0.title, 'Update module A');
    assert.equal(m0.commitHash, gitIn(repo, ['rev-parse', 'HEAD']));
    assert.equal(m0.pushStatus, 'unpushed');
    assert.deepEqual(m0.files, ['src/a.ts']);
    assert.ok(m0.trailers);
    assert.equal(m0.trailers?.taskId, 't-1');
    assert.equal(m0.policyRecheck?.status, 'passed');
    assert.ok(m0.mergedAt);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('cancelMergeEntry cancels queued/waiting entries idempotently and refuses merging/pushing/merged/reverted', () => {
  const { dir, repo, store, baseSha, policyHash } = makeTempRepo();
  try {
    const tree1 = buildTree(dir, repo, baseSha, { 'src/a.ts': 'export const a = 2;\n' });
    const tree2 = buildTree(dir, repo, baseSha, { 'src/b.ts': 'export const b = 2;\n' });
    seedDoneTask(store, repo, {
      taskId: 't-1',
      candId: 'c-1',
      title: 'Task 1',
      baseSha,
      treeSha: tree1,
      scopePaths: ['src/a.ts'],
      policyHash,
    });
    seedDoneTask(store, repo, {
      taskId: 't-2',
      candId: 'c-2',
      title: 'Task 2',
      baseSha,
      treeSha: tree2,
      scopePaths: ['src/b.ts'],
      policyHash,
    });

    const e1 = enqueueMerge(store, {
      projectId: 'p1',
      taskId: 't-1',
      candidateId: 'c-1',
      idempotencyKey: 'c-k1',
    });

    const cancelled1 = cancelMergeEntry(store, { entryId: e1.id, actor: 'user-1', now: 1000 });
    assert.equal(cancelled1.cancelled, true);
    assert.equal(cancelled1.entry.state, 'cancelled');

    // Idempotent second cancel writes no duplicate feed event
    const feedBefore = (
      store.db.prepare("SELECT count(*) AS c FROM feed WHERE kind='merge.cancelled'").get() as {
        c: number;
      }
    ).c;
    assert.equal(feedBefore, 1);
    const cancelled2 = cancelMergeEntry(store, { entryId: e1.id, actor: 'user-1', now: 2000 });
    assert.equal(cancelled2.cancelled, true);
    const feedAfter = (
      store.db.prepare("SELECT count(*) AS c FROM feed WHERE kind='merge.cancelled'").get() as {
        c: number;
      }
    ).c;
    assert.equal(feedAfter, 1);

    // Merged entry cannot be cancelled
    const e2 = enqueueMerge(store, {
      projectId: 'p1',
      taskId: 't-2',
      candidateId: 'c-2',
      idempotencyKey: 'c-k2',
    });
    processMergeEntry(store, { entryId: e2.id, repoPath: repo });
    assert.throws(() => cancelMergeEntry(store, { entryId: e2.id, actor: 'user-1' }), Conflict);

    // Missing entry throws Conflict
    assert.throws(
      () => cancelMergeEntry(store, { entryId: 'missing-id', actor: 'user-1' }),
      Conflict,
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('revertMergeEntry creates mechanical revert task cleanly, handles idempotency, blocks duplicates, and detects overlapping later merges', () => {
  const { dir, repo, store, baseSha, policyHash } = makeTempRepo();
  try {
    // Merge t-1 touching src/a.ts
    const tree1 = buildTree(dir, repo, baseSha, { 'src/a.ts': 'export const a = 2;\n' });
    seedDoneTask(store, repo, {
      taskId: 't-1',
      candId: 'c-1',
      title: 'Change A to 2',
      baseSha,
      treeSha: tree1,
      scopePaths: ['src/a.ts'],
      policyHash,
    });
    const e1 = enqueueMerge(store, {
      projectId: 'p1',
      taskId: 't-1',
      candidateId: 'c-1',
      idempotencyKey: 'rk-1',
    });
    const m1 = processMergeEntry(store, { entryId: e1.id, repoPath: repo });
    assert.equal(m1.state, 'merged');

    // Clean revert with no later overlaps -> mechanical candidate + QUEUED/VERIFY
    const rev1 = revertMergeEntry(store, {
      entryId: e1.id,
      repoPath: repo,
      actor: 'user-1',
      idempotencyKey: 'rev-idem-1',
      now: 5000,
    });
    assert.equal(rev1.hasConflict, false);
    assert.equal(rev1.overlappingLaterMerges.length, 0);
    assert.ok(rev1.candidateId);

    const revTask = store.get<Task>('tasks', rev1.revertTaskId)!;
    assert.equal(revTask.status, 'QUEUED');
    assert.equal(revTask.workspace, '');
    assert.equal(revTask.phase, 'VERIFY');
    assert.deepEqual(revTask.scopePaths, ['src/a.ts']);
    const revCand = store.get<Candidate>('candidates', rev1.candidateId!)!;
    assert.equal(gitIn(repo, ['show', `${revCand.tree}:src/a.ts`]), 'export const a = 1;');

    // Idempotent repeat with same idempotencyKey returns same result
    const rev1Repeat = revertMergeEntry(store, {
      entryId: e1.id,
      repoPath: repo,
      actor: 'user-1',
      idempotencyKey: 'rev-idem-1',
    });
    assert.equal(rev1Repeat.revertTaskId, rev1.revertTaskId);

    // Different idempotencyKey while revert task is in progress -> Conflict('revert_already_in_progress')
    assert.throws(
      () =>
        revertMergeEntry(store, {
          entryId: e1.id,
          repoPath: repo,
          actor: 'user-1',
          idempotencyKey: 'rev-idem-other',
        }),
      /revert_already_in_progress/,
    );

    // Now test overlapping later merge: merge t-2 and t-3 both touching src/b.ts
    const headNow = gitIn(repo, ['rev-parse', 'HEAD']);
    const tree2 = buildTree(dir, repo, headNow, { 'src/b.ts': 'export const b = 2;\n' });
    seedDoneTask(store, repo, {
      taskId: 't-2',
      candId: 'c-2',
      title: 'Change B to 2',
      baseSha: headNow,
      treeSha: tree2,
      scopePaths: ['src/b.ts'],
      policyHash,
    });
    const e2 = enqueueMerge(store, {
      projectId: 'p1',
      taskId: 't-2',
      candidateId: 'c-2',
      idempotencyKey: 'rk-2',
    });
    const m2 = processMergeEntry(store, { entryId: e2.id, repoPath: repo });
    assert.equal(m2.state, 'merged');

    const headAfter2 = gitIn(repo, ['rev-parse', 'HEAD']);
    const tree3 = buildTree(dir, repo, headAfter2, { 'src/b.ts': 'export const b = 3;\n' });
    seedDoneTask(store, repo, {
      taskId: 't-3',
      candId: 'c-3',
      title: 'Change B to 3',
      baseSha: headAfter2,
      treeSha: tree3,
      scopePaths: ['src/b.ts'],
      policyHash,
    });
    const e3 = enqueueMerge(store, {
      projectId: 'p1',
      taskId: 't-3',
      candidateId: 'c-3',
      idempotencyKey: 'rk-3',
    });
    const m3 = processMergeEntry(store, { entryId: e3.id, repoPath: repo });
    assert.equal(m3.state, 'merged');

    // listMergeQueue reports overlappingLaterMerges on e2
    const listRes = listMergeQueue(store, { projectId: 'p1', repoPath: repo });
    const e2View = listRes.merged.find((m) => m.id === e2.id)!;
    assert.equal(e2View.overlappingLaterMerges?.length, 1);
    assert.equal(e2View.overlappingLaterMerges?.[0].taskId, 't-3');
    assert.deepEqual(e2View.overlappingLaterMerges?.[0].files, ['src/b.ts']);

    // Reverting e2 puts revert task in WAITING_INPUT with open InputRequest
    const rev2 = revertMergeEntry(store, {
      entryId: e2.id,
      repoPath: repo,
      actor: 'user-1',
      idempotencyKey: 'rev-idem-2',
    });
    assert.equal(rev2.overlappingLaterMerges.length, 1);
    assert.equal(rev2.hasConflict, true);
    const revTask2 = store.get<Task>('tasks', rev2.revertTaskId)!;
    assert.equal(revTask2.status, 'WAITING_INPUT');
    const reqs = store
      .all<InputRequest>('requests')
      .filter((r) => r.taskId === rev2.revertTaskId && r.status === 'open');
    assert.equal(reqs.length, 1);
    assert.deepEqual(reqs[0].options, ['cascade_revert', 'manual']);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tickProjectMergeQueue advances FIFO head and rechecks waiting_clean_worktree when clean', async () => {
  const { dir, repo, store, baseSha, policyHash } = makeTempRepo();
  try {
    const reach = await confirmReplayChecks(store, dir);
    const tree1 = buildTree(dir, repo, baseSha, { 'src/a.ts': 'export const a = 10;\n' });
    const tree2 = buildTree(dir, repo, baseSha, { 'src/b.ts': 'export const b = 20;\n' });
    seedDoneTask(store, repo, {
      taskId: 't-1',
      candId: 'c-1',
      title: 'Head task',
      baseSha,
      treeSha: tree1,
      scopePaths: ['src/a.ts'],
      policyHash,
    });
    seedDoneTask(store, repo, {
      taskId: 't-2',
      candId: 'c-2',
      title: 'Second task',
      changedDefault: 'b = 20',
      baseSha,
      treeSha: tree2,
      scopePaths: ['src/b.ts'],
      policyHash,
    });

    const e1 = enqueueMerge(store, {
      projectId: 'p1',
      taskId: 't-1',
      candidateId: 'c-1',
      idempotencyKey: 'tk-1',
    });
    const e2 = enqueueMerge(store, {
      projectId: 'p1',
      taskId: 't-2',
      candidateId: 'c-2',
      idempotencyKey: 'tk-2',
    });

    // Make worktree dirty so head enters waiting_clean_worktree and blocks e2 (FIFO)
    writeFileSync(join(repo, 'src/a.ts'), '// dirty user edit\n');
    const tick1 = tickProjectMergeQueue(store, {
      projectId: 'p1',
      repoPath: repo,
      remoteName: null,
      autoPush: false,
      requireSigning: false,
    });
    assert.equal(tick1.progressed, true);
    assert.equal(tick1.entry?.id, e1.id);
    await reach(e1.id, 'waiting_clean_worktree');

    // Second tick while still dirty + recheckDue=true does NOT advance e1 or e2
    const tick2 = tickProjectMergeQueue(store, {
      projectId: 'p1',
      repoPath: repo,
      remoteName: null,
      autoPush: false,
      requireSigning: false,
      recheckDue: true,
    });
    assert.equal(tick2.progressed, false);
    assert.equal(tick2.entry?.id, e1.id);
    const e2State = (
      store.db.prepare('SELECT state FROM merge_entries WHERE id=?').get(e2.id) as {
        state: string;
      }
    ).state;
    assert.equal(e2State, 'queued');

    // Clean worktree -> recheckDue=true merges e1!
    gitIn(repo, ['checkout', '--', 'src/a.ts']);
    const tick3 = tickProjectMergeQueue(store, {
      projectId: 'p1',
      repoPath: repo,
      remoteName: null,
      autoPush: false,
      requireSigning: false,
      recheckDue: true,
    });
    assert.equal(tick3.progressed, true);
    assert.equal(tick3.entry?.id, e1.id);
    await reach(e1.id, 'merged');
    assert.equal(readFileSync(join(repo, 'src/a.ts'), 'utf8'), 'export const a = 10;\n');

    // The new head must verify a replay on top of e1 before writing.
    const next = () =>
      tickProjectMergeQueue(store, {
        projectId: 'p1',
        repoPath: repo,
        remoteName: null,
        autoPush: false,
        requireSigning: false,
      });
    await reach(e2.id, 'verifying');
    await reach(e2.id, 'merging');
    const tick4 = next();
    assert.equal(tick4.progressed, true);
    assert.equal(tick4.entry?.id, e2.id);
    await reach(e2.id, 'merged');
    assert.equal(readFileSync(join(repo, 'src/b.ts'), 'utf8'), 'export const b = 20;\n');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('prepareTaskRework cancels queued merge entries, preserves DONE immutability, and refuses non-DONE or merged tasks', () => {
  const { dir, repo, store, baseSha, policyHash } = makeTempRepo();
  try {
    const tree1 = buildTree(dir, repo, baseSha, { 'src/a.ts': 'export const a = 2;\n' });
    const tree2 = buildTree(dir, repo, baseSha, { 'src/b.ts': 'export const b = 2;\n' });
    seedDoneTask(store, repo, {
      taskId: 't-done-queued',
      candId: 'c-1',
      title: 'Fix login',
      baseSha,
      treeSha: tree1,
      scopePaths: ['src/a.ts'],
      policyHash,
    });
    seedDoneTask(store, repo, {
      taskId: 't-done-merged',
      candId: 'c-2',
      title: 'Merged feature',
      baseSha,
      treeSha: tree2,
      scopePaths: ['src/b.ts'],
      policyHash,
    });
    seedDoneTask(store, repo, {
      taskId: 't-running',
      candId: 'c-3',
      title: 'Still running',
      baseSha,
      treeSha: tree1,
      scopePaths: ['src/a.ts'],
      status: 'RUNNING',
    });

    const queuedEntry = enqueueMerge(store, {
      projectId: 'p1',
      taskId: 't-done-queued',
      candidateId: 'c-1',
      idempotencyKey: 'rw-1',
    });
    const draft = prepareTaskRework(store, {
      taskId: 't-done-queued',
      reason: 'Need null check on empty email',
      actor: 'user-1',
      now: 9000,
    });

    assert.equal(draft.parentTaskId, 't-done-queued');
    assert.equal(draft.projectId, 'p1');
    assert.equal(draft.title, '返工：Fix login');
    assert.match(draft.goal, /Need null check on empty email/);
    assert.deepEqual(draft.scopePaths, ['src/a.ts']);
    assert.deepEqual(draft.acceptance, ['AC-1: pass']);
    assert.equal(draft.reworkNote, 'Need null check on empty email');
    assert.deepEqual(draft.cancelledMergeEntryIds, [queuedEntry.id]);

    // Original DONE task stays DONE (terminal immutability) and merge entry is cancelled
    assert.equal(store.get<Task>('tasks', 't-done-queued')?.status, 'DONE');
    const entryState = (
      store.db.prepare('SELECT state FROM merge_entries WHERE id=?').get(queuedEntry.id) as {
        state: string;
      }
    ).state;
    assert.equal(entryState, 'cancelled');

    // Non-DONE task rejected
    assert.throws(
      () => prepareTaskRework(store, { taskId: 't-running', reason: 'retry', actor: 'user-1' }),
      Conflict,
    );

    // Already-merged task rejected
    const eMerged = enqueueMerge(store, {
      projectId: 'p1',
      taskId: 't-done-merged',
      candidateId: 'c-2',
      idempotencyKey: 'rw-2',
    });
    processMergeEntry(store, { entryId: eMerged.id, repoPath: repo });
    assert.throws(
      () =>
        prepareTaskRework(store, {
          taskId: 't-done-merged',
          reason: 'too late',
          actor: 'user-1',
        }),
      /cannot rework a task that is signing, pushing, or already merged/,
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

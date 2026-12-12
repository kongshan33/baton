// Covers design.md Property 59: 存在活动 MergeEntry 时拒绝修改目标分支 (Task 16.19, R20.21, R20.22, R25.33).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import fc from 'fast-check';
import { CheckSetError, CheckSets } from '../../src/checks/sets.js';
import { Core } from '../../src/core/core.js';
import type { Driver } from '../../src/domain/types.js';
import { countProjectBusy } from '../../src/projects/projects.js';
import { createPurgeJob, runPurge } from '../../src/store/retention.js';
import { Store } from '../../src/store/store.js';

const BLOCKING_STATES = [
  'queued',
  'rebasing',
  'verifying',
  'merging',
  'waiting_clean_worktree',
  'signing_wait',
  'message_wait',
  'pushing',
] as const;

const NON_BLOCKING_STATES = ['conflict', 'failed', 'merged', 'reverted', 'cancelled'] as const;
const ALL_STATES = [...BLOCKING_STATES, ...NON_BLOCKING_STATES] as const;

const noDriver = {
  inspect: () => 'stopped' as const,
  close() {},
} as unknown as Driver;

function setupRepo() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, 'prop-59-')));
  const repo = join(root, 'repo');
  const state = join(root, 'state');
  mkdirSync(repo);
  mkdirSync(state);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), 'hello\n');
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init');
  git('branch', 'release');
  const rev = git('rev-parse', 'HEAD');
  const store = new Store(join(state, 'control.sqlite'));
  store.tx(() => {
    store.put('projects', 'p', { id: 'p', name: 'P', repo, workflow: {} });
    store.sql("UPDATE projects SET repo_path=?, target_branch='main' WHERE id='p'", repo);
  });
  const core = new Core(store, noDriver);
  core.policy('p', 'test', [repo], ['launch', 'deliver']);
  const taskA = core.create({
    projectId: 'p',
    goal: 'task a',
    scope: 'README.md',
    acceptance: ['ok'],
    workspace: repo,
  });
  const taskRevert = core.create({
    projectId: 'p',
    goal: 'revert task',
    scope: 'README.md',
    acceptance: ['ok'],
    workspace: repo,
  });
  return {
    root,
    repo,
    rev,
    store,
    taskId: taskA.id,
    revertTaskId: taskRevert.id,
    sets: new CheckSets(store),
    close() {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function insertMergeEntry(
  store: Store,
  pos: number,
  taskId: string,
  revertTaskId: string,
  rev: string,
  state: (typeof ALL_STATES)[number],
) {
  const needVersion = state === 'merging' || state === 'merged' || state === 'reverted' ? 1 : null;
  const needSquash = state === 'pushing' || state === 'merged' || state === 'reverted' ? rev : null;
  const mergedRev = state === 'merged' || state === 'reverted' ? rev : null;
  const preBase = state === 'merged' || state === 'reverted' ? rev : null;
  const pushStatus = state === 'pushing' ? 'pushing' : null;
  const signReason = state === 'signing_wait' ? 'locked' : null;
  const msgStage = state === 'message_wait' ? 'squash' : null;
  const msgWait = state === 'message_wait' ? '{"reason":"hook"}' : null;
  const revertedBy = state === 'reverted' ? revertTaskId : null;

  store.sql(
    `INSERT INTO merge_entries(
       id, project_id, task_id, candidate_id, position, state, idempotency_key, target_branch,
       check_set_version, squash_revision, merged_revision, pre_merge_base, push_status,
       sign_wait_reason, message_wait_stage, message_wait, reverted_by_task_id, created_at, updated_at
     ) VALUES (?,?,?,?,?,?,?,'main',?,?,?,?,?,?,?,?,?,1,1)`,
    `me-${pos}`,
    'p',
    taskId,
    `cand-${pos}`,
    pos,
    state,
    `idem-${pos}`,
    needVersion,
    needSquash,
    mergedRev,
    preBase,
    pushStatus,
    signReason,
    msgStage,
    msgWait,
    revertedBy,
  );
}

test('Property 59: target_branch_set rejects iff active MergeEntries exist, preserving existing entry target_branch', () => {
  const actor = { by: 'user.local', via: 'cli', identity: 'user' };
  const f = setupRepo();
  try {
    fc.assert(
      fc.property(fc.array(fc.constantFrom(...ALL_STATES), { maxLength: 6 }), (states) => {
        f.store.sql("DELETE FROM merge_entries WHERE project_id='p'");
        f.store.sql("DELETE FROM feed WHERE kind='target_branch.changed'");
        f.store.sql("UPDATE projects SET target_branch='main' WHERE id='p'");

        states.forEach((st, idx) =>
          insertMergeEntry(f.store, idx + 1, f.taskId, f.revertTaskId, f.rev, st),
        );

        const blockingCount = states.filter((s) =>
          (BLOCKING_STATES as readonly string[]).includes(s),
        ).length;

        if (blockingCount > 0) {
          assert.throws(
            () => f.sets.setBranch('p', 'release', actor),
            (e: unknown) =>
              e instanceof CheckSetError &&
              e.status === 409 &&
              e.message === 'active_merge_entries' &&
              e.details.count === blockingCount,
          );
          assert.equal(f.sets.get('p').targetBranch, 'main');
          assert.equal(
            (
              f.store.db
                .prepare("SELECT count(*) AS n FROM feed WHERE kind='target_branch.changed'")
                .get() as { n: number }
            ).n,
            0,
          );
        } else {
          const out = f.sets.setBranch('p', 'release', actor);
          assert.deepEqual(out, { branch: 'release' });
          assert.equal(f.sets.get('p').targetBranch, 'release');
          const feed = f.store.db
            .prepare("SELECT doc FROM feed WHERE kind='target_branch.changed'")
            .all() as { doc: string }[];
          assert.equal(feed.length, 1);
          assert.equal(JSON.parse(feed[0]!.doc).from, 'main');
          assert.equal(JSON.parse(feed[0]!.doc).to, 'release');

          // Existing conflict/failed/merged/reverted/cancelled entries retain their original target_branch.
          const entryBranches = f.store.db
            .prepare("SELECT target_branch FROM merge_entries WHERE project_id='p'")
            .all() as { target_branch: string }[];
          assert.ok(entryBranches.every((r) => r.target_branch === 'main'));
        }
      }),
      { numRuns: 200 },
    );

    // Invalid branch names or non-existent refs return 400.
    for (const bad of ['', '-dash', 'refs/heads/main', 'nonexistent-branch']) {
      assert.throws(
        () => f.sets.setBranch('p', bad, actor),
        (e: unknown) => e instanceof CheckSetError && e.status === 400,
      );
    }
  } finally {
    f.close();
  }
});

test('41.3.6 unconfirmed sync of a merged entry still holds the target and blocks purge', () => {
  const f = setupRepo();
  try {
    const actor = { by: 'user.local', via: 'cli', identity: 'user' };
    insertMergeEntry(f.store, 1, f.taskId, f.revertTaskId, f.rev, 'merged');
    f.store.sql(
      "INSERT INTO operations(id,task_id,owner,resource,step,doc,state,created_at) VALUES('sync',?,'merge:me-1','git:main','sync','{}','unknown',1)",
      f.taskId,
    );
    const purge = createPurgeJob(f.store, 'p', 1);
    assert.equal(countProjectBusy(f.store, 'p').activeMergeEntries, 1);
    assert.throws(() => runPurge(f.store, f.root, purge.id, 1), /stop confirmation/);
    assert.throws(() => f.sets.setBranch('p', 'release', actor), /active_merge_entries/);
    f.store.sql("UPDATE operations SET state='applied' WHERE id='sync'");
    assert.equal(countProjectBusy(f.store, 'p').activeMergeEntries, 0);
    assert.equal(f.sets.setBranch('p', 'release', actor).branch, 'release');
  } finally {
    f.close();
  }
});

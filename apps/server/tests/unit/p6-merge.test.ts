import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Store } from '../../src/store/store.js';
import {
  createMechanicalRevertTree,
  enqueueMerge,
  previewMerge,
  processMergeEntry,
  redirectMergeBranch,
} from '../../src/workflow/merge.js';
import { createSequentialMission, listActiveBlocks } from '../../src/workflow/mission.js';
import { verifyCommitOffline } from '../../src/cli/verify.js';
import { parseBatonTrailers } from '../../src/git/trailers.js';
import { appendGateCheckResults } from '../../src/gate/evidence-chain.js';
import { trustBasePolicy } from '../../src/server/policy.js';
import { hash } from '../../src/domain/hash.js';
import type { Candidate, Task } from '../../src/domain/types.js';

function gitIn(cwd: string, args: string[]): string {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function makeDoneTaskAndCand(
  store: Store,
  repo: string,
  taskId: string,
  candId: string,
  baseSha: string,
  treeSha: string,
) {
  store.put('tasks', taskId, {
    id: taskId,
    projectId: 'p1',
    title: 'update module',
    goal: 'update module',
    scope: 'src/app.ts',
    scopePaths: ['src/app.ts'],
    acceptance: ['AC-1'],
    workspace: repo,
    status: 'DONE',
    phase: 'FINALIZE',
    version: 1,
    specVersion: 1,
    authorization: { version: 1, source: 'u', workspaces: [repo], actions: ['launch', 'deliver'] },
    activeRun: null,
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
  } satisfies Task);
  store.put('candidates', candId, {
    id: candId,
    taskId,
    projectId: 'p1',
    specVersion: 1,
    tree: treeSha,
    base: baseSha,
    archive: '/tmp/a',
    sha256: 'sha',
    createdAt: Date.now(),
    purpose: 'implementation',
  } satisfies Candidate);
}

test('p6-merge: preview is read-only, dirty worktree waits without modifying user files, clean merge writes v0.8 trailers verified by baton verify, unlocks Mission, and supports mechanical revert', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-merge-int-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    gitIn(repo, ['init', '-b', 'main']);
    gitIn(repo, ['config', 'user.name', 'Alice']);
    gitIn(repo, ['config', 'user.email', 'alice@example.com']);
    mkdirSync(join(repo, '.baton'), { recursive: true });
    mkdirSync(join(repo, 'src'), { recursive: true });
    const policyRaw = JSON.stringify({ immutableEvalPaths: ['tests/eval/**'] }, null, 2);
    writeFileSync(join(repo, '.baton/policy.json'), policyRaw);
    writeFileSync(join(repo, 'src/app.ts'), 'export const val = 1;\n');
    gitIn(repo, ['add', '.']);
    gitIn(repo, ['commit', '-m', 'init']);
    const baseSha = gitIn(repo, ['rev-parse', 'HEAD']);

    // Build candidate tree in detached temp worktree without touching main worktree
    const candWt = join(dir, 'cand-wt');
    gitIn(repo, ['worktree', 'add', '--detach', candWt, baseSha]);
    writeFileSync(join(candWt, 'src/app.ts'), 'export const val = 2;\n');
    gitIn(candWt, ['add', 'src/app.ts']);
    const candTree = gitIn(candWt, ['write-tree']);
    const candCommit = gitIn(candWt, ['commit-tree', candTree, '-p', baseSha, '-m', 'cand']);
    gitIn(repo, ['worktree', 'remove', '--force', candWt]);

    store.put('projects', 'p1', { id: 'p1', name: 'P1', repo, createdAt: 1 });
    store.sql(
      "UPDATE projects SET repo_path=?, target_branch='main', lifecycle='active' WHERE id='p1'",
      repo,
    );
    trustBasePolicy(store, 'p1', hash(policyRaw), 'user-local');

    makeDoneTaskAndCand(store, repo, 't-1', 'c-1', baseSha, candTree);
    makeDoneTaskAndCand(store, repo, 't-2', 'c-2', baseSha, candTree);
    createSequentialMission(store, { projectId: 'p1', taskIds: ['t-1', 't-2'], createdBy: 'user' });
    assert.equal(listActiveBlocks(store, 't-2').length, 1);

    appendGateCheckResults(store, 't-1', [
      {
        taskId: 't-1',
        attemptId: 'att-1',
        candidateId: 'c-1',
        candidateTreeHash: candTree,
        specVersion: 1,
        policyHash: hash(policyRaw),
        rulePackVersion: 'v0.8.0',
        checkSetVersion: 0,
        gateLevel: 'GATE_1_BOUNDARY',
        ruleId: 'gate1.anti_sabotage',
        status: 'PASS',
        blocking: false,
        summary: 'clean',
        evidenceRef: 'e1',
        startedAt: '2026-12-03T00:00:00Z',
        durationMs: 5,
        budgetMs: 1000,
      },
    ]);

    // 1. Preview is strictly read-only
    const prev = previewMerge(store, {
      repoPath: repo,
      candidateId: 'c-1',
      targetRef: 'main',
      candidateCommitOrTree: candCommit,
    });
    assert.equal(prev.result, 'clean');
    assert.equal(gitIn(repo, ['rev-parse', 'main']), baseSha);

    // 2. Dirty main worktree -> waiting_clean_worktree, user file untouched byte-for-byte
    writeFileSync(join(repo, 'src/app.ts'), '// user dirty edit\nexport const val = 99;\n');
    const entry = enqueueMerge(store, {
      projectId: 'p1',
      taskId: 't-1',
      candidateId: 'c-1',
      idempotencyKey: 'idem-1',
    });
    const waiting = processMergeEntry(store, { entryId: entry.id, repoPath: repo });
    assert.equal(waiting.state, 'waiting_clean_worktree');
    assert.equal(
      readFileSync(join(repo, 'src/app.ts'), 'utf8'),
      '// user dirty edit\nexport const val = 99;\n',
    );
    assert.equal(gitIn(repo, ['rev-parse', 'main']), baseSha);

    // 3. Inject read-tree failure when clean -> CAS rolls ref back to baseSha
    gitIn(repo, ['checkout', '--', 'src/app.ts']);
    const rolledBack = processMergeEntry(store, {
      entryId: entry.id,
      repoPath: repo,
      injectReadTreeFail: true,
    });
    assert.equal(rolledBack.state, 'waiting_clean_worktree');
    assert.equal(gitIn(repo, ['rev-parse', 'main']), baseSha);

    // 4. Clean merge succeeds, writes v0.8 trailers, passes offline `baton verify`, and unlocks t-2!
    const merged = processMergeEntry(store, { entryId: entry.id, repoPath: repo });
    assert.equal(merged.state, 'merged');
    assert.ok(merged.mergedRevision);
    assert.equal(gitIn(repo, ['rev-parse', 'main']), merged.mergedRevision);
    assert.equal(readFileSync(join(repo, 'src/app.ts'), 'utf8'), 'export const val = 2;\n');

    // Verify 6 v0.8 trailers & offline baton verify
    const commitMsg = gitIn(repo, ['log', '-1', '--format=%B', merged.mergedRevision!]);
    const trailers = parseBatonTrailers(commitMsg);
    assert.equal(trailers.ok, true, `missing trailers: ${trailers.missing.join(', ')}`);
    const offline = verifyCommitOffline({
      repoPath: repo,
      commit: merged.mergedRevision!,
      baseRef: baseSha,
    });
    assert.equal(offline.ok, true, JSON.stringify(offline, null, 2));

    // Mission successor t-2 is unblocked
    assert.equal(listActiveBlocks(store, 't-2').length, 0);

    // 5. Mechanical revert restores src/app.ts back to val = 1
    const revTree = createMechanicalRevertTree({
      repoPath: repo,
      targetRevision: merged.mergedRevision!,
      mergedRevision: merged.mergedRevision!,
    });
    assert.equal(revTree.ok, true);
    if (revTree.ok) {
      const revertedContent = gitIn(repo, ['show', `${revTree.tree}:src/app.ts`]);
      assert.equal(revertedContent, 'export const val = 1;');
    }

    // 6. Redirect merge to separate branch leaves main unchanged
    const entry2 = enqueueMerge(store, {
      projectId: 'p1',
      taskId: 't-2',
      candidateId: 'c-2',
      idempotencyKey: 'idem-2',
    });
    assert.throws(() =>
      redirectMergeBranch(store, { entryId: entry2.id, repoPath: repo, newBranch: 'main' }),
    );
    const redir = redirectMergeBranch(store, {
      entryId: entry2.id,
      repoPath: repo,
      newBranch: 'baton/separate',
    });
    assert.equal(redir.targetBranch, 'baton/separate');
    const mergedSep = processMergeEntry(store, { entryId: entry2.id, repoPath: repo });
    assert.equal(mergedSep.state, 'merged');
    assert.equal(gitIn(repo, ['rev-parse', 'baton/separate']), mergedSep.mergedRevision);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

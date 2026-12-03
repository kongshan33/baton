// Feature: coordinator-command-center, Property 99: 创建检查点不改变 HEAD、分支与 index
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Store } from '../../src/store/store.js';
import { checkpointCapture, checkpointRef } from '../../src/workspace/checkpoints.js';
import type { Task } from '../../src/domain/types.js';

function gitIn(cwd: string, args: string[]): string {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

test('Property 99: checkpointCapture preserves HEAD, all refs/heads/*, and worktree git index', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-p99-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    gitIn(repo, ['init', '-b', 'main']);
    gitIn(repo, ['config', 'user.name', 'Test']);
    gitIn(repo, ['config', 'user.email', 'test@example.com']);
    writeFileSync(join(repo, 'a.txt'), 'v1\n');
    gitIn(repo, ['add', '.']);
    gitIn(repo, ['commit', '-m', 'init']);

    store.put('tasks', 't-99', {
      id: 't-99',
      projectId: 'p1',
      goal: 'g',
      scope: 'a.txt',
      acceptance: ['a'],
      workspace: repo,
      status: 'RUNNING',
      phase: 'IMPLEMENT',
      version: 1,
      specVersion: 1,
      authorization: { version: 1, source: 'u', workspaces: [repo], actions: [] },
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

    // Stage one file and leave another unstaged/untracked
    writeFileSync(join(repo, 'a.txt'), 'staged\n');
    gitIn(repo, ['add', 'a.txt']);
    writeFileSync(join(repo, 'untracked.txt'), 'hello\n');

    const headBefore = gitIn(repo, ['rev-parse', 'HEAD']);
    const headsBefore = gitIn(repo, ['for-each-ref', 'refs/heads']);
    const indexBefore = gitIn(repo, ['write-tree']);

    const ckpt = checkpointCapture(store, {
      taskId: 't-99',
      worktree: repo,
      kind: 'turn',
    });
    assert.equal(ckpt.status, 'ok');
    assert.ok(ckpt.commit);
    assert.equal(gitIn(repo, ['rev-parse', checkpointRef('t-99', ckpt.n)]), ckpt.commit);

    // HEAD, all refs/heads/*, and worktree index must be completely unchanged
    assert.equal(gitIn(repo, ['rev-parse', 'HEAD']), headBefore);
    assert.equal(gitIn(repo, ['for-each-ref', 'refs/heads']), headsBefore);
    assert.equal(gitIn(repo, ['write-tree']), indexBefore);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

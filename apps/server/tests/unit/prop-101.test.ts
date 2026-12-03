// Feature: coordinator-command-center, Property 101: 检查点 ref 不被推送
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Store } from '../../src/store/store.js';
import {
  checkpointCapture,
  deleteTaskCheckpointRefs,
  listCheckpoints,
} from '../../src/workspace/checkpoints.js';
import { executePush } from '../../src/git/push.js';
import { resolveHooksPath } from '../../src/git/hooks.js';
import type { Task } from '../../src/domain/types.js';

function gitIn(cwd: string, args: string[]): string {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

test('Property 101: refs/baton/checkpoints/* are never pushed to remote and can be cleanly deleted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-p101-'));
  const bare = join(dir, 'remote.git');
  const repo = join(dir, 'repo');
  mkdirSync(bare, { recursive: true });
  mkdirSync(repo, { recursive: true });
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    gitIn(bare, ['init', '--bare', '-b', 'main']);
    gitIn(repo, ['init', '-b', 'main']);
    gitIn(repo, ['config', 'user.name', 'Test']);
    gitIn(repo, ['config', 'user.email', 'test@example.com']);
    gitIn(repo, ['remote', 'add', 'origin', bare]);
    writeFileSync(join(repo, 'a.txt'), 'v1\n');
    gitIn(repo, ['add', '.']);
    gitIn(repo, ['commit', '-m', 'init']);
    gitIn(repo, ['push', '-u', 'origin', 'main']);

    store.put('tasks', 't-101', {
      id: 't-101',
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

    writeFileSync(join(repo, 'a.txt'), 'v2\n');
    const c1 = checkpointCapture(store, { taskId: 't-101', worktree: repo, kind: 'turn' });
    assert.equal(c1.status, 'ok');

    // Push main via executePush (explicit refspec) -> bare remote has ZERO refs/baton/checkpoints/*
    const head = gitIn(repo, ['rev-parse', 'HEAD']);
    const pRes = executePush({
      repoPath: repo,
      hooksPath: resolveHooksPath(repo),
      remote: 'origin',
      squashCommit: head,
      branch: 'main',
    });
    assert.equal(pRes.ok, true);
    const remoteCkpts = gitIn(bare, ['for-each-ref', 'refs/baton/checkpoints']);
    assert.equal(remoteCkpts, '');

    // Cleanup removes local checkpoint refs and marks rows deleted
    deleteTaskCheckpointRefs(store, repo, 't-101');
    assert.equal(gitIn(repo, ['for-each-ref', 'refs/baton/checkpoints']), '');
    assert.equal(listCheckpoints(store, 't-101')[0].status, 'deleted');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

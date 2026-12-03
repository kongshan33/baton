// Feature: coordinator-command-center, Property 100: 回滚可以撤销
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Store } from '../../src/store/store.js';
import { checkpointCapture, checkpointRollback } from '../../src/workspace/checkpoints.js';
import type { Task } from '../../src/domain/types.js';

function gitIn(cwd: string, args: string[]): string {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

test('Property 100: checkpointRollback creates pre_rollback checkpoint so rolling back to pre_rollback restores exact pre-rollback state', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-p100-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    gitIn(repo, ['init', '-b', 'main']);
    gitIn(repo, ['config', 'user.name', 'Test']);
    gitIn(repo, ['config', 'user.email', 'test@example.com']);
    writeFileSync(join(repo, 'app.ts'), 'export const v = 1;\n');
    gitIn(repo, ['add', '.']);
    gitIn(repo, ['commit', '-m', 'init']);

    store.put('tasks', 't-100', {
      id: 't-100',
      projectId: 'p1',
      goal: 'g',
      scope: 'app.ts',
      acceptance: ['a'],
      workspace: repo,
      status: 'PAUSED',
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

    // Checkpoint #1: v = 2
    writeFileSync(join(repo, 'app.ts'), 'export const v = 2;\n');
    const c1 = checkpointCapture(store, { taskId: 't-100', worktree: repo, kind: 'turn' });
    assert.equal(c1.status, 'ok');

    // Further edits before rollback: v = 3 + extra file
    writeFileSync(join(repo, 'app.ts'), 'export const v = 3;\n');
    writeFileSync(join(repo, 'extra.ts'), 'export const extra = true;\n');

    // Rollback to #1 -> file becomes v = 2, extra.ts removed, pre_rollback checkpoint created
    const rb = checkpointRollback(store, { taskId: 't-100', targetN: c1.n, actor: 'user-local' });
    assert.equal(readFileSync(join(repo, 'app.ts'), 'utf8'), 'export const v = 2;\n');
    assert.throws(() => readFileSync(join(repo, 'extra.ts'), 'utf8'));

    // Undo rollback by rolling back to preRollbackN -> exact v = 3 + extra.ts restored!
    checkpointRollback(store, { taskId: 't-100', targetN: rb.preRollbackN, actor: 'user-local' });
    assert.equal(readFileSync(join(repo, 'app.ts'), 'utf8'), 'export const v = 3;\n');
    assert.equal(readFileSync(join(repo, 'extra.ts'), 'utf8'), 'export const extra = true;\n');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

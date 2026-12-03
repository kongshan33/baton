// Feature: coordinator-command-center, Property 33: 越界文件列表
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Store } from '../../src/store/store.js';
import { Core } from '../../src/core/core.js';
import { FakeDriver } from '../../src/agents/fake-driver.js';
import { Workspaces } from '../../src/workspace/workspace.js';
import { covers, detectScopeViolations } from '../../src/workflow/scope.js';
import { rejectScopeViolation } from '../../src/workflow/contract.js';
import type { Task } from '../../src/domain/types.js';

const fileArb = fc
  .array(fc.constantFrom('src', 'tests', 'docs', 'a', 'b', 'index.ts', 'util.ts'), {
    minLength: 1,
    maxLength: 3,
  })
  .map((segs) => segs.join('/'));

const scopeArb = fc.array(
  fc.constantFrom('src/', 'src/a.ts', 'src/*.ts', 'tests/**', 'docs/index.ts'),
  { minLength: 1, maxLength: 3 },
);

test('Property 33: scopeViolations is exactly the sorted unique set of changed files not covered by scopePaths', () => {
  fc.assert(
    fc.property(
      fc.array(fileArb, { minLength: 0, maxLength: 8 }),
      scopeArb,
      (changed, scopePaths) => {
        const violations = detectScopeViolations(changed, scopePaths);
        const expected = Array.from(new Set(changed.filter((f) => !covers(scopePaths, f)))).sort();
        assert.deepEqual(violations, expected);
      },
    ),
    { numRuns: 100 },
  );
});

test('Property 33 (git): Workspaces.freeze records scopeViolations, moves task to WAITING_INPUT, and rejectScopeViolation preserves specVersion & scopePaths', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-p33-'));
  const repo = join(dir, 'repo');
  const artifacts = join(dir, 'artifacts');
  mkdirSync(repo, { recursive: true });
  mkdirSync(artifacts, { recursive: true });
  const git = (args: string[]) => {
    const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  };
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    git(['init', '-b', 'main']);
    git(['config', 'user.name', 'Test']);
    git(['config', 'user.email', 'test@example.com']);
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src/allowed.ts'), 'export const a = 1;\n');
    writeFileSync(join(repo, 'src/forbidden.ts'), 'export const b = 1;\n');
    git(['add', '.']);
    git(['commit', '-m', 'init']);

    const driver = new FakeDriver(join(dir, 'driver.sqlite'));
    const core = new Core(store, driver);
    core.policy('p1', 'user', [repo], ['launch', 'deliver']);
    const task = core.create({
      projectId: 'p1',
      goal: 'edit allowed only',
      scope: 'src/allowed.ts',
      acceptance: ['AC-1'],
      workspace: repo,
    });
    store.tx(() => {
      const t = store.get<Task>('tasks', task.id)!;
      t.scopePaths = ['src/allowed.ts'];
      store.put('tasks', t.id, t);
    });

    // Start, launch and complete one attempt so freeze has stop evidence
    core.queue(task.id);
    core.launch(task.id);
    core.step();
    const activeRun = core.task(task.id).activeRun!;
    driver.finish(activeRun);
    core.completed('complete-' + activeRun, activeRun, 1);

    // Modify both allowed and out-of-scope file
    writeFileSync(join(repo, 'src/allowed.ts'), 'export const a = 2;\n');
    writeFileSync(join(repo, 'src/forbidden.ts'), 'export const b = 2;\n');

    const ws = new Workspaces(core, artifacts);
    const cand = ws.freeze(task.id);
    assert.deepEqual(cand.scopeViolations, ['src/forbidden.ts']);
    assert.equal(core.task(task.id).status, 'WAITING_INPUT');

    const rej = rejectScopeViolation(store, {
      taskId: task.id,
      decidedBy: 'user-local',
      via: 'command_center',
    });
    assert.equal(rej.specVersion, 1);
    assert.deepEqual(rej.scopePaths, ['src/allowed.ts']);
    assert.equal(core.task(task.id).specVersion, 1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

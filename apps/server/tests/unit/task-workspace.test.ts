import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import test from 'node:test';
import { taskBranch, taskStem } from '../../src/domain/task-names.js';
import type { Task } from '../../src/domain/types.js';
import { updateTaskBranchCas } from '../../src/git/commit.js';
import { circuitBreakHandoff } from '../../src/workflow/circuit-breaker.js';
import { Router } from '../../src/workflow/router.js';
import {
  prepareDeveloperWorkspace,
  reserveTaskWorkspace,
} from '../../src/workspace/task-workspace.js';
import { git, Workspaces } from '../../src/workspace/workspace.js';
import { scenario } from '../support/scenario.js';

const goal = '精简任务汇报，默认隐藏哈希值';
const stem = 'simplify-task-report';
function fixture(t: test.TestContext) {
  const h = scenario();
  t.after(() => h.close());
  const repo = h.workspace;
  const root = join(h.dir, 'workspaces');
  const makeTask = (title = goal) => {
    const { core, driver } = h.core();
    try {
      const task = core.create({
        projectId: 'p',
        goal: title,
        scope: 'calc.py',
        acceptance: ['ok'],
        workspace: '',
      });
      task.status = 'QUEUED';
      h.store.put('tasks', task.id, task);
      return task;
    } finally {
      driver.close();
    }
  };
  const prepare = (task: Task) => {
    const { core, driver } = h.core();
    try {
      return prepareDeveloperWorkspace(
        new Workspaces(core, join(h.dir, 'artifacts')),
        task,
        root,
        repo,
      );
    } finally {
      driver.close();
    }
  };
  return { h, repo, root, makeTask, prepare, get: (id: string) => h.store.get<Task>('tasks', id)! };
}

test('semantic task names use intent, scope and safe bounded English words', () => {
  assert.equal(taskStem({ goal }), stem);
  assert.equal(taskStem({ title: '修复登录超时', goal: 'another goal' }), 'fix-login-timeout');
  assert.equal(
    taskStem({ goal: 'Fix OAuth login timeout for the web' }),
    'fix-oauth-login-timeout-web',
  );
  assert.equal(
    taskStem({ goal: '调整一下', scopePaths: ['apps/web/src/ReportView.tsx'] }),
    'adjust-report-view',
  );
  assert.equal(taskStem({ goal: '修复 #AA4C t-95cc996d 登录 7f7fd3be1390' }), 'fix-login');
  assert.equal(
    taskStem({ goal: 'fix Bearer ABCDEFGHIJKLMNOPQRSTUVWXYZ', scopePaths: ['app/Navbar.tsx'] }),
    'update-navbar',
  );
  for (const text of [
    '../@{1} ~ / ??',
    '123456789',
    '404',
    '🔥',
    'worktree/name: spaces',
    'long-word-'.repeat(200),
  ]) {
    assert.match(taskStem({ goal: text }), /^(?=.{1,48}$)[a-z]+(?:[a-z0-9]*)(?:-[a-z0-9]+)*$/);
  }
  assert.throws(() => taskStem({ goal, workspaceName: '../outside' }));
});

test('Router creates the requested local branch and worktree, leaving the original checkout untouched', (t) => {
  const { h, repo, root, makeTask, get } = fixture(t);
  const task = makeTask();
  const original = git(repo, ['symbolic-ref', 'HEAD']);
  const base = git(repo, ['rev-parse', 'HEAD']);
  const r = new Router(h.store).dispatch(task.id, {
    projectRepo: repo,
    workspacesDir: root,
    artifactsDir: join(h.dir, 'artifacts'),
    options: [{ id: 'author', verified: true, quota: 'ok', missing: [] }],
    driverFor: h.factory,
  });
  assert.equal(r.launched, true);
  const saved = get(task.id);
  assert.equal(saved.workspace, join(root, 'p', stem));
  assert.equal(taskBranch(saved), 'baton/' + stem);
  const receipt = updateTaskBranchCas(repo, saved.projectId, saved, base, base);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.ref, 'refs/heads/baton/' + stem);
  assert.equal(updateTaskBranchCas(repo, 'other', saved, base, base).ok, false);
  assert.equal(git(saved.workspace, ['branch', '--show-current']), 'baton/' + stem);
  assert.equal(git(repo, ['rev-parse', 'refs/heads/baton/' + stem]), base);
  assert.equal(git(repo, ['symbolic-ref', 'HEAD']), original);
  assert.equal(git(repo, ['status', '--porcelain']), '');
  assert.equal(git(repo, ['for-each-ref', '--format=%(upstream)', 'refs/heads/baton/' + stem]), '');
});

test('same-title worktrees skip existing branches, occupied directories and other reservations', (t) => {
  const { h, repo, root, makeTask, prepare } = fixture(t);
  git(repo, ['branch', 'baton/' + stem]);
  const base = git(repo, ['rev-parse', 'baton/' + stem]);
  const occupied = join(root, 'p', stem + '-2');
  mkdirSync(occupied, { recursive: true });
  writeFileSync(join(occupied, 'user.txt'), 'keep');
  symlinkSync(occupied, join(root, 'p', stem + '-3'));
  const reserved = makeTask();
  assert.equal(
    basename(reserveTaskWorkspace(h.store, reserved, root, repo).workspace),
    stem + '-4',
  );
  const ws = prepare(makeTask());
  assert.equal(basename(ws), stem + '-5');
  assert.equal(git(ws, ['branch', '--show-current']), 'baton/' + stem + '-5');
  assert.equal(basename(prepare(makeTask())), stem + '-6');
  assert.equal(readFileSync(join(occupied, 'user.txt'), 'utf8'), 'keep');
  assert.equal(git(repo, ['rev-parse', 'baton/' + stem]), base);
});

test('a restart between Git and workspace persistence reuses the binding even if the title changes', (t) => {
  const { h, repo, makeTask, prepare, get } = fixture(t);
  const task = makeTask();
  const path = prepare(task);
  h.restart();
  const next = get(task.id);
  assert.equal(next.workspace, '');
  assert.equal(next.workspaceName, stem);
  next.title = 'Rename the title';
  h.store.put('tasks', next.id, next);
  assert.equal(prepare(next), path);
  assert.equal(
    git(repo, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/baton']),
    'baton/' + stem,
  );
  git(path, ['switch', '--detach']);
  assert.throws(() => prepare(next));
});

test('handoff names follow the task, avoid collisions and never reset a user branch', (t) => {
  const { h, repo, makeTask, prepare, get } = fixture(t);
  const task = makeTask();
  const workspace = prepare(task);
  h.store.put('tasks', task.id, { ...get(task.id), workspace });
  const handoff = 'baton/handoff-' + stem;
  git(repo, ['branch', handoff]);
  assert.throws(() => circuitBreakHandoff(h.store, task.id, handoff, 'owner'));
  assert.equal(circuitBreakHandoff(h.store, task.id, '', 'owner').branch, handoff + '-2');
  assert.equal(git(workspace, ['branch', '--show-current']), 'baton/' + stem);
});

test('same tasks get sequential names and legacy checkouts remain in place', (t) => {
  const { h, repo, root, makeTask, prepare } = fixture(t);
  const legacy = makeTask();
  legacy.workspace = join(root, 'p', legacy.id);
  mkdirSync(join(root, 'p'), { recursive: true });
  git(repo, ['worktree', 'add', '--detach', legacy.workspace, 'HEAD']);
  h.store.put('tasks', legacy.id, legacy);
  assert.equal(prepare(legacy), legacy.workspace);
  assert.equal(git(legacy.workspace, ['branch', '--show-current']), '');
  for (const suffix of ['', '-2', '-3']) {
    const ws = prepare(makeTask());
    assert.equal(basename(ws), stem + suffix);
    assert.equal(git(ws, ['branch', '--show-current']), 'baton/' + stem + suffix);
  }
  assert.equal(prepare(legacy), legacy.workspace);
});

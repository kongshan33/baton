import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Store } from '../../src/store/store.js';
import { App } from '../../src/server/app.js';
import { classifyPickerResult } from '../../src/projects/picker.js';
import { scanRoots } from '../../src/projects/recent.js';
import type { DriverFactory } from '../../src/agents/types.js';
import type { OfflineCheckResult } from '../../src/workspace/offline-check.js';

const OWNER = { id: 'owner', role: 'owner' as const, projects: ['*'], tokenHash: '' };
const unusedFactory = (() => {
  throw new Error('import fixtures never launch task drivers');
}) as unknown as DriverFactory;

const passRun: OfflineCheckResult = {
  failureClass: null,
  infraReason: null,
  exitCode: 0,
  error: null,
  stdout: '',
  stderr: '',
  cleanup: { quiescent: true },
};

function fixture(t: test.TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'import-')));
  t.after(() => {
    execFileSync('chmod', ['-R', 'u+rwX', root]); // Built dependency caches are read-only.
    rmSync(root, { recursive: true, force: true });
  });
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const git = (args: string[], cwd = repo) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  return { root, repo, git };
}

function buildStore(stateDir: string, t: test.TestContext) {
  const store = new Store(join(stateDir, 'control.sqlite'));
  t.after(() => store.close());
  return store;
}

test('p6-import: projects_add rejects invalid paths and duplicate worktrees before any row exists', (t) => {
  const { root, repo, git } = fixture(t);
  const state = join(root, 'state');
  const store = buildStore(state, t);
  const app = new App(store, state, unusedFactory);
  git(['init', '-b', 'main']);
  for (const [path, code] of [
    [join(root, 'missing'), 'path_not_found'],
    [join(root, 'plain'), 'not_git_repo'],
  ] as const) {
    if (code === 'not_git_repo') mkdirSync(path);
    assert.throws(() => app.dispatch(OWNER, 'projects_add', { path }, 'command_center', 'cookie'), {
      status: 400,
      code,
    });
  }
  git(['init', '--bare', join(root, 'bare')]);
  assert.throws(
    () =>
      app.dispatch(OWNER, 'projects_add', { path: join(root, 'bare') }, 'command_center', 'cookie'),
    { status: 400, code: 'bare_repo' },
  );
  assert.throws(
    () => app.dispatch(OWNER, 'projects_add', { path: repo }, 'command_center', 'cookie'),
    {
      status: 400,
      code: 'no_commits',
    },
  );
  assert.equal(
    (store.db.prepare('SELECT COUNT(*) AS n FROM projects').get() as { n: number }).n,
    0,
  );
});

test('p6-import: setup confirm builds caches, runs two trials and enables only the passing check', async (t) => {
  const { root, repo, git } = fixture(t);
  const state = join(root, 'state');
  const store = buildStore(state, t);
  writeFileSync(
    join(repo, 'package.json'),
    JSON.stringify({
      name: 'fixture',
      scripts: { test: 'node -e "process.exit(0)"', lint: 'node -e "process.exit(1)"' },
    }),
  );
  writeFileSync(
    join(repo, 'package-lock.json'),
    JSON.stringify({ lockfileVersion: 3, packages: {} }),
  );
  writeFileSync(
    join(repo, '.commitlintrc.json'),
    JSON.stringify({ rules: { 'header-max-length': [2, 'always', 72] } }),
  );
  git(['init', '-b', 'main']);
  git(['add', '.']);
  git([
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=f@example.invalid',
    'commit',
    '-qm',
    'feat: fixture',
  ]);
  const runs: number[] = [];
  const app = new App(store, state, unusedFactory, {
    trialOptions: {
      run: async (o) => {
        runs.push(o.argv[2].includes('process.exit(1)') ? 1 : 0);
        return runs.at(-1) === 0 ? passRun : { ...passRun, exitCode: 1 };
      },
      onMissing: () => {},
    },
    cacheOptions: {
      runner: async (spec, onPid) => {
        onPid(999);
        mkdirSync(join(spec.buildDir, spec.ecosystem === 'npm' ? 'node_modules' : 'venv'));
        return { exitCode: 0, error: null, quiescent: true };
      },
    },
  });
  const added = app.dispatch(OWNER, 'projects_add', { path: repo }, 'command_center', 'cookie');
  const linked = join(root, 'second-worktree');
  git(['worktree', 'add', '--detach', linked, 'HEAD']);
  assert.throws(
    () => app.dispatch(OWNER, 'projects_add', { path: linked }, 'command_center', 'cookie'),
    { status: 409, code: 'already_added' },
  );
  // Business imports only run from the Command_Center (decision 0022).
  assert.throws(() => app.dispatch(OWNER, 'projects_add', { path: repo }, 'cli'), { status: 403 });
  assert.throws(
    () =>
      app.dispatch(
        OWNER,
        'wizard_advance',
        { projectId: added.projectId, from: 'setup', action: 'skip', idempotencyKey: 'x' },
        'cli',
      ),
    { status: 403 },
  );

  const confirmed = await app.dispatch(
    OWNER,
    'import_setup_confirm',
    { projectId: added.projectId, idempotencyKey: 'import-1' },
    'command_center',
  );
  assert.equal(confirmed.branch, 'main');
  await app.finishBackgroundWork();
  assert.deepEqual(runs.sort(), [0, 1]);
  const needsYou = app.dispatch(OWNER, 'needs_you_list', {}, 'command_center');
  assert.ok(
    needsYou.items.some(
      (item: { kind: string; summary: string }) =>
        item.kind === 'check_trial_baseline_fail' && item.summary.includes('npm:lint'),
    ),
  );

  const items = store.db
    .prepare('SELECT id, required FROM check_set_items WHERE project_id=?')
    .all(added.projectId);
  assert.deepEqual(
    items.map((row) => ({ ...row })),
    [{ id: 'npm:test', required: 1 }],
  );
  const lockfile = store.db
    .prepare('SELECT state, confirmed_via FROM dependency_caches WHERE project_id=?')
    .get(added.projectId) as { state: string; confirmed_via: string };
  assert.equal(lockfile.state, 'ready');
  assert.equal(lockfile.confirmed_via, 'command_center');

  // Commit-rule recognition covers commitlint config and recent subjects.
  const rules = store.db
    .prepare('SELECT path, kind FROM project_rules WHERE project_id=? ORDER BY path')
    .all(added.projectId);
  assert.ok(rules.some((r) => r.path === '.commitlintrc.json' && r.kind === 'commitlint'));
  assert.ok(rules.some((r) => r.path === '(recent commits)'));

  // Per-project MCP credentials are issued with the real issuer inside the temp state directory.
  const userToken = join(state, 'tokens', `user.${added.projectId}.token`);
  const coordinatorToken = join(state, 'tokens', `coordinator.${added.projectId}.token`);
  assert.ok(existsSync(userToken));
  assert.ok(existsSync(coordinatorToken));

  const counts = Object.fromEntries(
    (
      store.db
        .prepare('SELECT kind, COUNT(*) AS n FROM feed WHERE project_id=? GROUP BY kind')
        .all(added.projectId) as { kind: string; n: number }[]
    ).map((r) => [r.kind, Number(r.n)]),
  );
  assert.equal(counts['project.added'], 1);
  assert.equal(counts['project.activated'], 1);
  assert.equal(counts['import_wizard.advanced'], 1);
  assert.equal(counts['git_settings.changed'], 1);
  assert.equal(counts['check_set.proposed'], 1);
  assert.equal(counts['check_trial.completed'], 2);
  assert.equal(counts['dependency_cache.build_started'], 1);
  assert.equal(counts['project_rules.detected'], 1);
});

test('p6-import: picker result classification branches and the scan roots list', (t) => {
  const { root } = fixture(t);
  void root;
  assert.deepEqual(classifyPickerResult(1, '', 'execution error (-128)', false), {
    status: 'cancelled',
  });
  assert.equal(classifyPickerResult(null, '', '', true).status, 'timeout');
  assert.equal(classifyPickerResult(1, '', 'something failed', false).status, 'failed');
  assert.equal(classifyPickerResult(0, 'relative/path', '', false).status, 'failed');
  assert.deepEqual(classifyPickerResult(0, '/tmp/chosen/\n', '', false), {
    status: 'picked',
    path: '/tmp/chosen',
  });

  const home = join(root, 'home');
  mkdirSync(home);
  mkdirSync(join(home, 'Code'));
  mkdirSync(join(home, 'Projects'));
  const roots = scanRoots(home);
  assert.deepEqual(
    roots.map((r) => (r === home ? '' : resolve(r).slice(home.length + 1))),
    [
      '',
      'Code',
      'code',
      'Projects',
      'projects',
      'Developer',
      'dev',
      'src',
      'repos',
      'workspace',
      'GitHub',
      'Documents',
      'Documents/GitHub',
      'Desktop',
    ],
  );
});

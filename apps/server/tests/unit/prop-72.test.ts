import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../src/store/store.js';
import { App, type AppOptions } from '../../src/server/app.js';
import { addProject } from '../../src/projects/repo.js';
import type { DriverFactory } from '../../src/agents/types.js';
import type { OfflineCheckResult } from '../../src/workspace/offline-check.js';
import type { BuildRunner, BuildRunResult } from '../../src/checks/deps.js';
import { Registry } from '../../src/agents/registry.js';
import type { Integration } from '../../src/domain/types.js';
import type { DiscoveredHarness } from '../../src/projects/discover.js';

const OWNER = { id: 'owner', role: 'owner' as const, projects: ['*'], tokenHash: '' };
const unusedFactory = (() => {
  throw new Error('wizard fixtures never launch task drivers');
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

const fakeBuild: BuildRunner = async (spec, onPid) => {
  onPid(4242);
  mkdirSync(join(spec.buildDir, spec.ecosystem === 'npm' ? 'node_modules' : 'venv'));
  const result: BuildRunResult = { exitCode: 0, error: null, quiescent: true };
  return result;
};

function repoFixture(t: test.TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'wizard-fixture-')));
  t.after(() => {
    execFileSync('chmod', ['-R', 'u+rwX', root]); // Built dependency caches are read-only.
    rmSync(root, { recursive: true, force: true });
  });
  const repo = join(root, 'repo');
  const state = join(root, 'state');
  mkdirSync(repo);
  const git = (args: string[], opts: { cwd?: string } = {}) =>
    execFileSync('git', args, { cwd: opts.cwd ?? repo, stdio: 'pipe' });
  git(['init', '-b', 'main']);
  writeFileSync(
    join(repo, 'package.json'),
    JSON.stringify({
      name: 'fixture',
      scripts: {
        test: "node -e 'process.exit(0)'",
        lint: "node -e 'process.exit(1)'",
      },
    }),
  );
  writeFileSync(
    join(repo, 'package-lock.json'),
    JSON.stringify({ lockfileVersion: 3, packages: {} }),
  );
  writeFileSync(join(repo, 'AGENTS.md'), 'Use Conventional Commits.');
  git(['add', '.']);
  git([
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=fixture@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-qm',
    'feat: initial fixture',
  ]);
  return { root, repo, state };
}

function openStore(stateDir: string, t: test.TestContext) {
  const store = new Store(join(stateDir, 'control.sqlite'));
  t.after(() => {
    try {
      store.close();
    } catch {
      /* Already closed by the restart scenario. */
    }
  });
  return store;
}

function makeApp(store: Store, stateDir: string, options: AppOptions) {
  return new App(store, stateDir, unusedFactory, {
    trialOptions: {
      run: async () => passRun,
      onMissing: () => {},
    },
    cacheOptions: { runner: fakeBuild },
    certify: async () => {},
    discover: async () => [],
    issueCredentials: () => {},
    ...options,
  });
}

function feedCounts(store: Store, projectId: string) {
  const rows = store.db
    .prepare('SELECT kind, COUNT(*) AS n FROM feed WHERE project_id=? GROUP BY kind')
    .all(projectId) as { kind: string; n: number }[];
  return Object.fromEntries(rows.map((r) => [r.kind, Number(r.n)]));
}

test('Property 72: the setup confirm is one idempotent shot that only enables passing checks', async (t) => {
  const { repo, state } = repoFixture(t);
  const store = openStore(state, t);
  const trials: { exits: number[] } = { exits: [] };
  const credentials: string[] = [];
  const app = makeApp(store, state, {
    trialOptions: {
      run: async (o) => {
        trials.exits.push(o.argv[2].includes('process.exit(1)') ? 1 : 0);
        return trials.exits.at(-1) === 0 ? passRun : { ...passRun, exitCode: 1 };
      },
      onMissing: () => {},
    },
    issueCredentials: (_dir, projectId) => credentials.push(projectId),
  });
  const added = app.dispatch(OWNER, 'projects_add', { path: repo }, 'command_center', 'cookie');

  const pending = app.dispatch(OWNER, 'wizard_pending');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].projectId, added.projectId);
  assert.equal(pending[0].name, 'repo');
  assert.equal(pending[0].repoPath, repo);
  assert.equal(pending[0].lifecycle, 'importing');
  assert.equal(pending[0].step, 'setup');
  assert.deepEqual(pending[0].completed, []);
  assert.throws(
    () =>
      app.dispatch(
        OWNER,
        'wizard_advance',
        { projectId: added.projectId, from: 'agents', action: 'skip', idempotencyKey: 'k' },
        'command_center',
      ),
    { status: 409, code: 'step_changed' },
  );

  const key = 'setup-key-1';
  const confirm = () =>
    app.dispatch(
      OWNER,
      'import_setup_confirm',
      { projectId: added.projectId, branch: 'main', idempotencyKey: key },
      'command_center',
    );
  const [confirmed, concurrent] = await Promise.all([confirm(), confirm()]);
  assert.deepEqual(concurrent, confirmed);
  assert.equal(confirmed.to, 'agents');
  assert.equal(confirmed.lifecycle, 'active');
  assert.equal(confirmed.jobs.deps.length, 1);
  assert.ok(confirmed.jobs.trial);

  // Replaying the same key returns the first result without rerunning any side effect.
  const replay = await app.dispatch(
    OWNER,
    'import_setup_confirm',
    { projectId: added.projectId, branch: 'main', idempotencyKey: key },
    'command_center',
  );
  assert.deepEqual(replay, confirmed);
  assert.equal(credentials.length, 1);
  assert.equal(credentials[0], added.projectId);

  await app.finishBackgroundWork();
  assert.deepEqual(trials.exits.sort(), [0, 1]);

  const items = store.db
    .prepare('SELECT id, required FROM check_set_items WHERE project_id=?')
    .all(added.projectId) as { id: string; required: number }[];
  assert.deepEqual(
    items.map((row) => ({ ...row })),
    [{ id: 'npm:test', required: 1 }],
  );
  const sets = store.db
    .prepare('SELECT version FROM check_sets WHERE project_id=?')
    .get(added.projectId) as { version: number };
  assert.equal(sets.version, 1);

  const jobs = app.dispatch(
    OWNER,
    'project_jobs_list',
    { projectId: added.projectId },
    'command_center',
  );
  const trialJob = jobs.find((j: { kind: string }) => j.kind === 'trial');
  assert.equal(trialJob.state, 'passed');
  assert.equal(jobs.find((j: { kind: string }) => j.kind === 'detect').state, 'passed');
  assert.equal(jobs.find((j: { kind: string }) => j.kind === 'deps_build').state, 'passed');

  const counts = feedCounts(store, added.projectId);
  assert.equal(counts['project.added'], 1);
  assert.equal(counts['target_branch.changed'], 1);
  assert.equal(counts['project.activated'], 1);
  assert.equal(counts['import_wizard.advanced'], 1);
  assert.equal(counts['git_settings.changed'], 1);
  assert.equal(counts['dependency_cache.build_started'], 1);
  const events = store.db
    .prepare(
      "SELECT doc FROM feed WHERE project_id=? AND kind='project_job.progress' ORDER BY cursor",
    )
    .all(added.projectId);
  const last = new Map<string, number>();
  for (const event of events) {
    const { jobId, at } = JSON.parse(String(event.doc));
    assert.ok(at - (last.get(jobId) ?? -Infinity) >= 1000);
    last.set(jobId, at);
  }
  assert.equal(last.size, 3);
  assert.equal(counts['project_rules.detected'], 1);

  // The repository rules were detected on the target revision.
  const rules = store.db
    .prepare('SELECT path, kind FROM project_rules WHERE project_id=? ORDER BY path')
    .all(added.projectId);
  assert.ok(rules.some((r) => r.path === 'AGENTS.md'));
  assert.ok(rules.some((r) => r.path === '(recent commits)'));
});

test('Property 72: a crash before the trial completes recovers to step 3 with the trial interrupted', async (t) => {
  const { repo, state } = repoFixture(t);
  const store = openStore(state, t);
  const app = makeApp(store, state, {
    trialOptions: {
      run: async () => new Promise<never>(() => {}),
      onMissing: () => {},
    },
  });
  const added = app.dispatch(OWNER, 'projects_add', { path: repo }, 'command_center', 'cookie');
  await app.dispatch(
    OWNER,
    'import_setup_confirm',
    { projectId: added.projectId, branch: 'main', idempotencyKey: 'crash-key' },
    'command_center',
  );
  await app.wizard.drain();
  await app.caches.drain();

  const jobs = store.db
    .prepare('SELECT kind, state FROM project_jobs WHERE project_id=? ORDER BY kind')
    .all(added.projectId) as { kind: string; state: string }[];
  assert.ok(jobs.find((j) => j.kind === 'trial')?.state === 'running');
  assert.ok(jobs.find((j) => j.kind === 'detect')?.state === 'passed');

  // Simulate a service restart on the same state directory.
  store.close();
  const store2 = new Store(join(state, 'control.sqlite'));
  const app2 = makeApp(store2, state, {
    trialOptions: {
      run: async () => new Promise<never>(() => {}),
      onMissing: () => {},
    },
  });
  await app2.recoverChecks();

  const rows = store2.db
    .prepare('SELECT kind, state FROM project_jobs WHERE project_id=? ORDER BY kind')
    .all(added.projectId) as { kind: string; state: string }[];
  assert.deepEqual(
    rows.map((row) => ({ ...row })),
    [
      { kind: 'deps_build', state: 'passed' },
      { kind: 'detect', state: 'passed' },
      { kind: 'trial', state: 'interrupted' },
    ],
  );
  const trialRows = store2.db
    .prepare('SELECT result FROM check_trials WHERE project_id=?')
    .all(added.projectId) as { result: string }[];
  assert.deepEqual(
    trialRows.map((row) => ({ ...row })),
    [{ result: 'interrupted' }, { result: 'interrupted' }],
  );
  const pending = app2.dispatch(OWNER, 'wizard_pending');
  assert.equal(pending.length, 1);
  assert.equal(pending[0].projectId, added.projectId);
  assert.equal(pending[0].lifecycle, 'active');
  assert.equal(pending[0].step, 'agents');
  assert.deepEqual(pending[0].completed, ['setup:confirm']);
  const counts = feedCounts(store2, added.projectId);
  assert.equal(counts['project.activated'], 1);
  assert.equal(counts['import_wizard.advanced'], 1);
  store2.close();
});

test('Property 72: skip, agents confirm, knowledge advance and cancel keep one-step transitions', async (t) => {
  const { repo, state } = repoFixture(t);
  const store = openStore(state, t);
  const certifyCalls: { integration: string; role: string }[] = [];
  const discovered: DiscoveredHarness[] = [
    {
      kind: 'codex',
      path: process.execPath,
      config: {
        id: 'codex',
        kind: 'codex',
        command: [process.execPath],
        version: 'fixture-1',
        environment: 'builtin',
        declared: ['execute', 'stop', 'workspace_write', 'check', 'readonly', 'review_contract'],
      },
      fingerprint: 'fixture-fingerprint',
      reportedVersion: 'fixture-1',
      developer: false,
      reviewer: false,
    },
  ];
  discovered[0].fingerprint = Registry.signature(discovered[0].config);
  const app = makeApp(store, state, {
    certify: async (_registry: Registry, config: Integration, role, _signal) => {
      certifyCalls.push({ integration: config.id, role });
    },
    discover: async () => discovered,
  });
  const skipped = app.dispatch(OWNER, 'projects_add', { path: repo }, 'command_center', 'cookie');
  const advance = app.dispatch(
    OWNER,
    'wizard_advance',
    { projectId: skipped.projectId, from: 'setup', action: 'skip', idempotencyKey: 'skip-key' },
    'command_center',
  );
  assert.equal(advance.to, 'agents');
  // Skipping setup activates the project without a target branch, builds or trials.
  const row = store.db
    .prepare('SELECT lifecycle, target_branch FROM projects WHERE id=?')
    .get(skipped.projectId) as { lifecycle: string; target_branch: string | null };
  assert.equal(row.lifecycle, 'active');
  assert.equal(row.target_branch, null);
  assert.equal(
    (
      store.db
        .prepare('SELECT COUNT(*) AS n FROM project_jobs WHERE project_id=?')
        .get(skipped.projectId) as { n: number }
    ).n,
    1,
  );
  assert.equal(advance.action, 'skip');

  await assert.rejects(
    () =>
      app.dispatch(
        OWNER,
        'wizard_agents_confirm',
        { projectId: skipped.projectId, kinds: ['claude'], idempotencyKey: 'missing-kind' },
        'command_center',
      ),
    { status: 400, code: 'unknown_harness' },
  );
  const confirmAgents = () =>
    app.dispatch(
      OWNER,
      'wizard_agents_confirm',
      { projectId: skipped.projectId, idempotencyKey: 'agents-key' },
      'command_center',
    );
  const [agents, duplicate] = await Promise.all([confirmAgents(), confirmAgents()]);
  assert.deepEqual(duplicate, agents);
  assert.equal(agents.from, 'agents');
  assert.equal(agents.to, 'knowledge');
  assert.equal(agents.action, 'confirm');
  assert.deepEqual(agents.kinds, ['codex']);
  assert.equal(agents.jobs.length, 1);
  await app.wizard.drain();
  assert.deepEqual(certifyCalls, [
    { integration: 'codex', role: 'developer' },
    { integration: 'codex', role: 'reviewer' },
  ]);
  assert.equal(
    (
      store.db.prepare('SELECT COUNT(*) AS n FROM integrations WHERE id=?').get('codex') as {
        n: number;
      }
    ).n,
    1,
  );
  // Replaying the same key reuses the receipt: no second registration or certification.
  await app.dispatch(
    OWNER,
    'wizard_agents_confirm',
    { projectId: skipped.projectId, idempotencyKey: 'agents-key' },
    'command_center',
  );
  assert.equal(certifyCalls.length, 2);
  const certifyJob = store.db.prepare("SELECT * FROM project_jobs WHERE kind='certify'").get() as {
    state: string;
  };
  assert.equal(certifyJob.state, 'passed');

  app.dispatch(
    OWNER,
    'wizard_advance',
    {
      projectId: skipped.projectId,
      from: 'knowledge',
      action: 'advance',
      idempotencyKey: 'done-key',
    },
    'command_center',
  );
  assert.deepEqual(app.dispatch(OWNER, 'wizard_pending'), []);
  assert.equal(
    (
      store.db
        .prepare('SELECT step FROM import_wizards WHERE project_id=?')
        .get(skipped.projectId) as { step: string }
    ).step,
    'done',
  );

  // A cancelled importing project deletes its rows outright.
  const other = repoFixture(t);
  const cancelled = app.dispatch(
    OWNER,
    'projects_add',
    { path: other.repo },
    'command_center',
    'cookie',
  );
  app.dispatch(OWNER, 'wizard_cancel', { projectId: cancelled.projectId }, 'command_center');
  assert.equal(
    (
      store.db
        .prepare('SELECT COUNT(*) AS n FROM projects WHERE id=?')
        .get(cancelled.projectId) as { n: number }
    ).n,
    0,
  );
  assert.equal(
    (
      store.db
        .prepare('SELECT COUNT(*) AS n FROM import_wizards WHERE project_id=?')
        .get(cancelled.projectId) as { n: number }
    ).n,
    0,
  );
});

test('Property 72: git_settings_set validates and writes only changed columns', (t) => {
  const { repo, state } = repoFixture(t);
  const store = openStore(state, t);
  const app = makeApp(store, state, {});
  const added = addProject(store, repo);
  app.dispatch(
    OWNER,
    'wizard_advance',
    { projectId: added.projectId, from: 'setup', action: 'skip', idempotencyKey: 'g' },
    'command_center',
  );
  assert.throws(
    () =>
      app.dispatch(
        OWNER,
        'git_settings_set',
        { projectId: added.projectId, pushRemote: 'missing-remote' },
        'command_center',
      ),
    { status: 400, code: 'invalid_push_remote' },
  );
  assert.throws(
    () =>
      app.dispatch(
        OWNER,
        'git_settings_set',
        { projectId: added.projectId, signRetrySeconds: 5 },
        'command_center',
      ),
    { status: 400, code: 'invalid_sign_retry_seconds' },
  );
  const changed = app.dispatch(
    OWNER,
    'git_settings_set',
    { projectId: added.projectId, pushRemote: null, requireSigning: true },
    'command_center',
  );
  assert.equal(changed.changed, true);
  assert.equal(changed.pushRemote, null);
  assert.equal(changed.requireSigning, true);
  assert.equal(feedCounts(store, added.projectId)['git_settings.changed'], 1);
  const same = app.dispatch(
    OWNER,
    'git_settings_set',
    { projectId: added.projectId, requireSigning: true },
    'command_center',
  );
  assert.equal(same.changed, false);
  assert.equal(feedCounts(store, added.projectId)['git_settings.changed'], 1);
});

test('Property 72: setup validates the preview before authorizing work and retries credential issuance once', async (t) => {
  const { repo, state } = repoFixture(t);
  writeFileSync(join(repo, 'uv.lock'), 'version = 1\n');
  writeFileSync(join(repo, 'pyproject.toml'), '[project]\nname="fixture"\nversion="0.1.0"\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', [
    '-C',
    repo,
    '-c',
    'commit.gpgsign=false',
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=f@example.invalid',
    'commit',
    '-qm',
    'test: add uv fixture',
  ]);
  const store = openStore(state, t);
  let attempts = 0;
  const builds: string[] = [];
  const app = makeApp(store, state, {
    issueCredentials: () => {
      if (++attempts === 1) throw new Error('credential_io_error');
    },
    cacheOptions: {
      runner: async (spec, onPid) => {
        builds.push(spec.ecosystem);
        return fakeBuild(spec, onPid);
      },
    },
  });
  const { projectId } = app.dispatch(
    OWNER,
    'projects_add',
    { path: repo },
    'command_center',
    'cookie',
  );
  const preview = await app.dispatch(OWNER, 'wizard_detect', { projectId }, 'command_center');
  const args = {
    projectId,
    proposalId: preview.proposal.id,
    items: [],
    idempotencyKey: 'confirm-preview',
  };
  const confirm = (extra: Record<string, unknown> = {}) =>
    app.dispatch(OWNER, 'import_setup_confirm', { ...args, ...extra }, 'command_center');
  await assert.rejects(confirm({ ecosystems: ['bogus'] }), {
    status: 400,
    code: 'invalid_selection',
  });
  await assert.rejects(confirm({ pushRemote: 'missing' }), {
    status: 400,
    code: 'invalid_push_remote',
  });
  assert.equal(
    store.db.prepare('SELECT target_branch FROM projects WHERE id=?').get(projectId)?.target_branch,
    null,
  );
  assert.equal(app.wizard.jobs(projectId).length, 1);
  assert.equal(attempts, 0);
  await assert.rejects(confirm(), /credential_io_error/);
  const result = await confirm();
  assert.equal(result.jobs.trial, null);
  assert.equal(new Set(result.jobs.deps).size, 2);
  await app.finishBackgroundWork();
  assert.deepEqual(builds, ['npm', 'uv']);
  assert.deepEqual(
    app.wizard
      .jobs(projectId)
      .filter((j) => j.kind === 'deps_build')
      .map((j) => j.state),
    ['passed', 'passed'],
  );
  assert.equal(attempts, 2);
  assert.equal(feedCounts(store, projectId)['project.activated'], 1);
});

test('Property 72: selected documents become proposals and credential-like content rolls back the step', async (t) => {
  const { repo, state } = repoFixture(t);
  writeFileSync(join(repo, 'README.md'), 'Authorization: Bearer ' + 'x'.repeat(48));
  execFileSync('git', ['-C', repo, 'add', 'README.md']);
  execFileSync('git', [
    '-C',
    repo,
    '-c',
    'commit.gpgsign=false',
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=f@example.invalid',
    'commit',
    '-qm',
    'test: document fixture',
  ]);
  const store = openStore(state, t);
  const app = makeApp(store, state, {});
  const { projectId } = app.dispatch(
    OWNER,
    'projects_add',
    { path: repo },
    'command_center',
    'cookie',
  );
  for (const from of ['setup', 'agents'])
    app.dispatch(
      OWNER,
      'wizard_advance',
      { projectId, from, action: 'skip', idempotencyKey: from },
      'command_center',
    );
  const advance = (paths: string[]) =>
    app.dispatch(
      OWNER,
      'wizard_advance',
      { projectId, from: 'knowledge', action: 'advance', idempotencyKey: 'docs', paths },
      'command_center',
    );
  assert.throws(() => advance(['AGENTS.md', 'README.md']), {
    status: 400,
    code: 'document_contains_credentials',
  });
  assert.equal(store.all('knowledge').length, 0);
  const result = advance(['AGENTS.md']);
  assert.deepEqual(advance(['AGENTS.md']), result);
  const [entry] = store.all<import('../../src/knowledge/context.js').Memory>('knowledge');
  assert.equal(entry.status, 'proposed');
  assert.equal(entry.sources?.[0].ref, 'AGENTS.md');
  assert.equal(entry.sources?.[0].spanHash, entry.sourceHash);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM knowledge_index').get()?.n, 0);
  await app.finishBackgroundWork();
});

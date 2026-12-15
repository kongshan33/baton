import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Registry } from '../../src/agents/registry.js';
import { hash } from '../../src/domain/hash.js';
import { fingerprintMatches } from '../../src/domain/integration.js';
import type { Effect, ReviewOutput } from '../../src/domain/types.js';
import { App } from '../../src/server/app.js';
import { Auth, provision } from '../../src/server/auth.js';
import type {
  ConfirmInspection,
  InspectionReceipt,
  InspectionSources,
  InspectionView,
} from '../../src/server/types.js';
import { inspectionWork } from '../../src/store/inspections.js';
import { Store } from '../../src/store/store.js';
import { createNativeInspectionProvider } from '../../src/workflow/inspection.js';
import { git } from '../../src/workspace/workspace.js';
import { confirmFixtureCheck } from '../support/confirmed-check.js';
import { ScriptedDriver } from '../support/scenario.js';
import { prepare } from './inspection.js';

// The supervised trial passes on main. The same command must pass on topic and fail on
// regression. Neither the real index nor the dirty checkout contains a valid integer.
const command = 'test ! -e local.txt && test ! -e ignored.txt && test "$(cat value.txt)" -gt 0';
const marker = 'D5-UNSELECTED-';

function repositories(root: string, nested: boolean) {
  const repo = join(root, 'source');
  const remote = join(root, 'receiver.git');
  mkdirSync(repo);
  const g = (...args: string[]) => git(repo, args);
  g('init', '-q', '-b', 'main');
  g('config', 'user.name', 'External fixture');
  g('config', 'user.email', 'external@example.invalid');
  function commit(value: number, subject: string) {
    writeFileSync(join(repo, 'value.txt'), value + '\n');
    g('add', '--', 'value.txt');
    assert.match(g('diff', '--cached', '--stat'), /value\.txt/);
    assert.ok(g('diff', '--cached').includes('\n+' + value));
    g('commit', '-qm', subject);
    return g('rev-parse', 'HEAD');
  }
  writeFileSync(join(repo, '.gitignore'), 'ignored.txt\n');
  g('add', '--', '.gitignore');
  if (nested) {
    // Also exercise the private mode and Git executable bit below the root.
    mkdirSync(join(repo, 'src'));
    writeFileSync(join(repo, 'src', 'example'), 'example\n', { mode: 0o755 });
    g('add', '--', 'src/example');
  }
  const main = commit(1, 'test(inspection): seed a passing baseline');
  g('tag', 'baseline');
  g('clone', '--bare', '--quiet', '--no-hardlinks', repo, remote);
  g('remote', 'add', 'origin', remote);
  g('fetch', '--quiet', 'origin');
  g('update-ref', 'refs/fixture/keep', main);
  g('switch', '-qc', 'regression');
  const regression = commit(-1, 'test(inspection): introduce a negative value');
  g('switch', '-qc', 'topic', 'main');
  const topic = commit(2, 'test(inspection): increase the value');
  g('switch', '-q', 'main');
  assert.equal(g('remote', 'get-url', '--push', 'origin'), remote);
  assert.equal(git(remote, ['rev-parse', 'HEAD']), main);
  function dirty() {
    writeFileSync(join(repo, 'value.txt'), marker + 'staged');
    g('add', 'value.txt');
    writeFileSync(join(repo, 'value.txt'), marker + 'unstaged');
    writeFileSync(join(repo, 'local.txt'), marker + 'untracked');
    writeFileSync(join(repo, 'ignored.txt'), marker + 'ignored');
    assert.equal(g('show', ':value.txt'), marker + 'staged');
    assert.equal(g('check-ignore', 'ignored.txt'), 'ignored.txt');
    // A checkout using the original hook directory would leave a durable witness.
    writeFileSync(join(repo, '.git/hooks/post-checkout'), '#!/bin/sh\necho ran >> "$0.ran"\n', {
      mode: 0o755,
    });
  }
  return { repo, remote, g, main, topic, regression, dirty };
}

// Include empty directories, modes and symlink targets. Never follow links while comparing.
function manifest(root: string, omitGit = false) {
  const entries: Record<string, [number, string]> = {};
  function visit(path: string) {
    const absolute = join(root, path);
    const stat = lstatSync(absolute);
    if (stat.isDirectory()) {
      entries[path] = [stat.mode, 'directory'];
      for (const name of readdirSync(absolute).sort()) {
        if (!path && omitGit && name === '.git') continue;
        visit(join(path, name));
      }
    } else {
      assert.ok(stat.isFile() || stat.isSymbolicLink(), path);
      entries[path] = [
        stat.mode,
        hash(stat.isSymbolicLink() ? readlinkSync(absolute) : readFileSync(absolute)),
      ];
    }
  }
  visit('');
  return entries;
}

function refs(repo: string) {
  return {
    head: git(repo, ['rev-parse', 'HEAD']),
    all: git(repo, [
      'for-each-ref',
      '--sort=refname',
      '--format=%(refname) %(objectname) %(symref)',
    ]),
  };
}

// Inspection records, their own operations, notices and maintenance receipts can change.
// No task, delivery proof, write authorization or delivery metric may change with them.
function delivery(store: Store) {
  const tables = [
    'tasks',
    'submissions',
    'inputs',
    'relations',
    'pipelines',
    'attempts',
    'ownership',
    'effects',
    'events',
    'candidates',
    'checks',
    'reviews',
    'approvals',
    'decisions',
    'authorizations',
    'gate_check_results',
    'merge_entries',
    'merge_previews',
    'merge_entry_blocks',
    'delivery_audits',
    'delivery_repairs',
    'delivery_signals',
    'delivery_pending',
    'green_samples',
    'task_metrics',
    'check_sets',
    'check_set_items',
    'check_trials',
    'policies',
  ];
  return {
    ...Object.fromEntries(
      tables.map((name) => [
        name,
        store.db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all(),
      ]),
    ),
    taskOperations: store.db
      .prepare('SELECT * FROM operations WHERE task_id IS NOT NULL ORDER BY rowid')
      .all(),
    project: store.db
      .prepare(
        'SELECT doc,repo_path,git_common_dir,target_branch,push_remote,push_after_merge FROM projects ORDER BY id',
      )
      .all(),
  };
}

function snapshot(store: Store, repo: string, remote: string) {
  return {
    worktree: manifest(repo, true),
    index: {
      bytes: hash(readFileSync(join(repo, '.git/index'))),
      entries: git(repo, ['--no-optional-locks', 'ls-files', '--stage', '-z']),
    },
    refs: refs(repo),
    gitDirectory: manifest(join(repo, '.git')),
    remote: { refs: refs(remote), files: manifest(remote) },
    control: delivery(store),
  };
}

export function confirmation(view: InspectionView, idempotencyKey: string): ConfirmInspection {
  const { projectId, inspectionId, version, snapshotDigest } = view;
  return { projectId, inspectionId, version, snapshotDigest, idempotencyKey };
}

export async function inspectionFixture(t: TestContext, mode: 'scripted' | 'service' = 'scripted') {
  // Never redirect fixture setup to an inherited Git directory, worktree or index.
  for (const key of [
    'GIT_DIR',
    'GIT_COMMON_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ])
    assert.ok(!process.env[key], 'unexpected Git override: ' + key);
  const parent = resolve('work/p0/inspection-readonly');
  mkdirSync(parent, { recursive: true });
  const root = realpathSync(mkdtempSync(join(parent, 'case-')));
  const directory = join(root, 'service');
  const env = {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
  };
  const previous = Object.keys(env).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  let store: Store;
  let app: App;
  t.after(async () => {
    try {
      await app?.finishBackgroundWork();
      store?.close();
    } finally {
      for (const [key, value] of previous) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    rmSync(root, { recursive: true, force: true });
  });
  const source = repositories(root, mode === 'service');
  const { repo, remote, g } = source;
  const { projectId } = prepare;
  provision(directory, [{ id: 'owner', role: 'owner', projects: [projectId] }]);
  const owner = new Auth(directory).localOwner()!;
  const open = () => new Store(join(directory, 'control.sqlite'));
  store = open();
  store.put('projects', projectId, {
    id: projectId,
    name: 'Inspection fixture',
    repo,
    workflow: { developer: '', reviewers: ['reviewer'], checks: [], humanRequired: true },
  });
  store.sql(
    'UPDATE projects SET repo_path=?,git_common_dir=? WHERE id=?',
    repo,
    join(repo, '.git'),
    projectId,
  );
  const registry = new Registry(store);
  const reviewer = registry.register({
    id: 'reviewer',
    kind: 'claude',
    modelFamily: 'claude',
    command: ['/bin/echo'],
    version: 'fixture-1',
    environment: 'builtin',
    declared: [],
  });
  for (const cap of ['execute', 'stop', 'readonly', 'review_contract'])
    registry.observe(reviewer.id, cap, 'pass', 'synthetic inspection fixture only');
  function currentReviewer() {
    const current = new Registry(store);
    const config = current.get(reviewer.id);
    assert.equal(config.fingerprint, reviewer.fingerprint);
    assert.ok(fingerprintMatches(config));
    const route = current.routingSnapshot().find((row) => row.id === reviewer.id);
    assert.equal(route?.reviewerVerified, true);
    assert.equal(route?.identityChanged, false);
    return config;
  }
  currentReviewer();

  const reviews: { workspace: string; value: string }[] = [];
  let launches = 0;
  class Reader extends ScriptedDriver {
    override execute(effect: Effect) {
      if (effect.kind === 'launch') {
        launches++;
        const execution = effect.payload.execution as ScriptedDriver['execution'];
        assert.equal(execution?.role, 'reviewer');
        assert.ok(!JSON.stringify(effect.payload).includes(marker));
      }
      const receipt = super.execute(effect);
      if (effect.kind === 'launch') {
        const job = this.job(effect.runId!);
        assert.ok(job?.sessionId);
        assert.equal(job.sessionId, receipt.sessionId);
        assert.equal(job.config.fingerprint, reviewer.fingerprint);
        assert.equal(job.model, 'claude-fixture');
        assert.equal(job.readonlyEvidence?.denied, true);
        assert.equal(job.state, 'stopped');
        assert.equal(job.cleanup?.quiescent, true);
      }
      return receipt;
    }
    // ScriptedDriver parses the launch context. Its candidate fields bind this snapshot only.
    protected override reviewAnswer(
      packet: {
        candidate: { id: string; specVersion: number };
        contract: { acceptance: { id: string }[] };
      },
      workspace: string,
    ) {
      const path = realpathSync(workspace);
      assert.ok(path.startsWith(directory + '/'), 'review must run in a private copy');
      for (const name of ['local.txt', 'ignored.txt'])
        assert.equal(existsSync(join(path, name)), false);
      const value = readFileSync(join(path, 'value.txt'), 'utf8').trim();
      assert.ok(value === '2' || value === '-1');
      reviews.push({ workspace: path, value });
      const negative = value === '-1';
      const output: ReviewOutput = {
        candidate_id: packet.candidate.id,
        spec_version: packet.candidate.specVersion,
        verdict: negative ? 'changes_requested' : 'pass',
        acceptance_results: packet.contract.acceptance.map(({ id }) => ({
          id,
          status: negative ? 'fail' : 'pass',
          evidence: 'value.txt:1 contains ' + value + ', expected a positive integer',
        })),
        findings: negative
          ? [
              {
                id: 'negative-value',
                severity: 'high',
                path: 'value.txt',
                line: 1,
                trigger: 'Read the sole integer in value.txt',
                impact: 'The value is negative and fails the positive integer check',
                validation: command,
              },
            ]
          : [],
        rechecks: [],
      };
      return JSON.stringify(output);
    }
  }
  function drivers(id: string) {
    assert.equal(id, reviewer.id);
    return new Reader(join(directory, 'scripted.sqlite'), currentReviewer(), 'normal');
  }
  // Use the same workflow and real offline runner in both modes. The service
  // must not plan or launch even the fully qualified scripted reviewer.
  const openApp = () =>
    mode === 'service'
      ? new App(store, directory, drivers, {
          inspections: createNativeInspectionProvider(store, directory, drivers),
        })
      : new App(store, directory, drivers);
  app = openApp();
  const web = (name: string, args: Record<string, unknown>) =>
    app.dispatch(owner, name, args, 'command_center', 'inspection-fixture');
  await confirmFixtureCheck(app, owner, projectId, command);
  web('git_settings_set', { projectId, pushRemote: 'origin', pushAfterMerge: true });
  source.dirty();
  let before = snapshot(store, repo, remote);
  function unchanged(label: string) {
    const after = snapshot(store, repo, remote);
    const digest = (value: unknown) => hash(JSON.stringify(value)).slice(0, 16);
    const parts = (Object.keys(before) as (keyof typeof before)[]).map(
      (key) => key + '=' + digest(before[key]) + '/' + digest(after[key]),
    );
    t.diagnostic(label + ' before/after SHA-256 prefixes ' + parts.join(' '));
    assert.deepEqual(after, before, label);
  }
  function move(branch: 'main' | 'topic', next = source.regression) {
    unchanged('before external ' + branch + ' move');
    g('update-ref', 'refs/heads/' + branch, next, source[branch]);
    assert.equal(g('rev-parse', 'refs/heads/' + branch), next);
    before = snapshot(store, repo, remote);
  }
  const sources: InspectionSources = web('inspection_sources', { projectId });
  assert.equal(sources.available, true, 'I5 must install the fixed-commit provider in App');
  assert.deepEqual([...sources.branches].sort(), ['main', 'regression', 'topic']);
  assert.equal(sources.selectionEnabled, false);
  assert.equal(sources.repairEnabled, false);
  function read(inspectionId: string, reportVersion?: string): InspectionView {
    const view: InspectionView = web('inspection_get', {
      projectId,
      inspectionId,
      ...(reportVersion && { reportVersion }),
    });
    assert.equal(view.readOnly, true);
    assert.equal(view.canDeliver, false);
    assert.equal(view.canRepair, false);
    assert.ok(!JSON.stringify(view).includes(marker));
    return view;
  }
  function preview(sourceBranch: 'topic' | 'regression' = 'topic', idempotencyKey = 'prepare') {
    const receipt: InspectionReceipt = web('inspection_prepare', {
      ...prepare,
      sourceBranch,
      idempotencyKey,
    });
    const view = read(receipt.inspectionId);
    assert.equal(view.state, 'awaiting_confirmation');
    assert.equal(view.canStart, true);
    assert.equal(view.freshness, 'current');
    assert.equal(view.operationId, null);
    assert.ok(view.plan);
    assert.equal(view.plan.offline, true);
    assert.equal(view.plan.checkSetVersion, 1);
    assert.deepEqual(
      view.plan.checks.map((c) => c.id),
      ['user:fixture'],
    );
    for (const [name, branch] of [
      ['base', 'main'],
      ['source', sourceBranch],
    ] as const) {
      const commit = g('rev-parse', 'refs/heads/' + branch);
      assert.deepEqual(view.plan[name], {
        branch,
        commit,
        tree: g('rev-parse', commit + '^{tree}'),
      });
    }
    assert.deepEqual(view.plan.files, [
      { path: 'value.txt', change: 'modified', added: 1, removed: 1, binary: false },
    ]);
    for (const kind of ['staged', 'unstaged', 'untracked', 'ignored'])
      assert.ok(
        view.plan.excluded.some((item) => item.kind === kind && item.reason.trim()),
        kind,
      );
    assert.deepEqual(inspectionWork(store), []);
    return view;
  }
  function start(view: InspectionView) {
    const args = confirmation(view, 'start-' + view.inspectionId);
    const receipt: InspectionReceipt = web('inspection_start', args);
    assert.ok(receipt.operationId);
    const work = inspectionWork(store);
    assert.equal(work.length, 1);
    const [{ ticket, state }] = work;
    assert.equal(state, 'pending');
    assert.equal(ticket.id, receipt.operationId);
    assert.equal(ticket.inspectionId, view.inspectionId);
    assert.equal(ticket.snapshotDigest, view.snapshotDigest);
    return { args, receipt, ticket };
  }
  async function finish(id: string) {
    const deadline = Date.now() + 30000;
    do {
      app.tick();
      if (!inspectionWork(store).length) {
        await app.finishBackgroundWork();
        assert.ok(!store.operationOwners(projectId).has(id));
        return read(id);
      }
      await delay(25);
    } while (Date.now() < deadline);
    assert.fail('inspection did not settle within 30s: ' + read(id).execution);
  }
  async function restart() {
    await app.finishBackgroundWork();
    store.close();
    store = open();
    app = openApp();
  }
  function clean(label: string) {
    unchanged(label);
    assert.equal(launches, reviews.length, 'duplicate or rejected reviewer launch');
    for (const review of reviews)
      assert.equal(existsSync(review.workspace), false, 'review copy retained');
    const files = readdirSync(directory, { recursive: true, encoding: 'utf8' });
    assert.deepEqual(
      files.filter((name) => name.endsWith('/value.txt') || name === 'value.txt'),
      [],
      'private source copy retained',
    );
  }
  return {
    source,
    directory,
    reviewer,
    reviews,
    web,
    read,
    preview,
    start,
    finish,
    restart,
    move,
    unchanged,
    clean,
    tick: () => app.tick(),
    get store() {
      return store;
    },
  };
}

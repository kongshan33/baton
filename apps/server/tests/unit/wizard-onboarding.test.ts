import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { Registry } from '../../src/agents/registry.js';
import { hash } from '../../src/domain/hash.js';
import { REQUIRED_CAPABILITIES } from '../../src/domain/integration.js';
import type { WizardCheckpoint } from '../../src/domain/types.js';
import { classifyPickerResult } from '../../src/projects/picker.js';
import { readProjectRow } from '../../src/projects/projects.js';
import { scanRecent, scanRoots } from '../../src/projects/recent.js';
import { addProject } from '../../src/projects/repo.js';
import { insertPolicySnapshot } from '../../src/store/v08.js';
import {
  readWizardCheckpoint,
  wizardCheckpointKey,
  wizardReceiptKey,
} from '../../src/store/wizard-first.js';
import { actor, onboarding, requirement as row } from '../fixtures/wizard-onboarding.js';

test('42.7.1 invalid, empty and bare directories never create a project, job or wizard', (t) => {
  const f = onboarding(t);
  const { store, changes, wizard } = f.open();
  const plain = join(f.root, 'plain'),
    bare = join(f.root, 'bare');
  fs.mkdirSync(plain);
  f.write('file', 'not a directory');
  f.git('init', '-q', '--bare', bare);
  const before = changes();
  for (const [path, code] of [
    [join(f.root, 'missing'), 'path_not_found'],
    [plain, 'not_git_repo'],
    [join(f.repo, 'file'), 'not_git_repo'],
    [bare, 'bare_repo'],
    [f.repo, 'no_commits'],
  ]) {
    assert.throws(() => addProject(store, path), { status: 400, code });
  }
  assert.equal(changes(), before);
  assert.deepEqual(wizard.pending(), []);
});

test('42.7.1 concurrent adds via picker aliases and linked worktrees resolve one canonical project', async (t) => {
  const f = onboarding(t);
  f.seed();
  const nested = join(f.repo, 'nested'),
    alias = join(f.root, 'alias'),
    linked = join(f.root, 'linked');
  fs.mkdirSync(nested);
  fs.symlinkSync(f.repo, alias);
  f.git('worktree', 'add', '--detach', linked, 'HEAD');
  const { store, wizard } = f.open();
  const results = await Promise.allSettled(
    [nested, alias, linked, f.repo].map(async (path) => addProject(store, path)),
  );
  const [added] = wizard.pending();
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  for (const r of results)
    if (r.status === 'rejected') {
      assert.equal(r.reason.code, 'already_added');
      assert.equal(r.reason.details.projectId, added.projectId);
    }
  assert.equal(wizard.pending().length, 1);
  assert.equal(wizard.jobs(added.projectId).length, 1);
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM feed WHERE kind='project.added'").get()!.n,
    1,
  );
});

test('42.7.1 TCC denial prunes a nested explicit root and cancellation never falls back to a scan', (t) => {
  const f = onboarding(t);
  const denied = join(f.root, 'Documents');
  fs.mkdirSync(join(denied, 'GitHub', 'hidden', '.git'), { recursive: true });
  fs.mkdirSync(join(f.root, 'Projects', 'permitted', '.git'), { recursive: true });
  for (const code of ['EPERM', 'EACCES']) {
    const visited: string[] = [];
    const io = {
      ...fs,
      readdirSync: new Proxy(fs.readdirSync, {
        apply(fn, ctx, args) {
          visited.push(args[0]);
          if (args[0] === denied) throw Object.assign(new Error(), { code });
          return Reflect.apply(fn, ctx, args);
        },
      }),
    };
    const result = scanRecent(io, () => 0, scanRoots(f.root));
    assert.ok(!visited.some((p) => p.startsWith(denied + '/')));
    assert.deepEqual(result.skippedRoots, [{ root: denied, reason: 'tcc_denied' }]);
    assert.ok(result.items.some((p) => p.name === 'permitted'));
    assert.ok(!result.items.some((p) => p.name === 'hidden'));
  }
  assert.deepEqual(classifyPickerResult(1, '', 'cancelled (-128)', false), { status: 'cancelled' });
  assert.deepEqual(classifyPickerResult(1, '', 'Operation not permitted: private name', false), {
    status: 'failed',
    reason: 'tcc_denied',
  });
});

test('42.7.1 ambiguous branch, missing and redirected checkout cannot supply a replacement baseline', async (t) => {
  const f = onboarding(t);
  f.seed();
  f.git('branch', 'topic');
  const { store, wizard } = f.open();
  const { projectId: id, setup } = addProject(store, f.repo);
  assert.equal(setup.ambiguous, true);
  const view = wizard.firstPreparation(id, 'inspect');
  assert.equal(row(view, 'branch').code, 'ambiguous_branch');
  assert.equal(view.branch, null);
  assert.equal(view.revision, null);
  await assert.rejects(wizard.preview(id), { code: 'ambiguous_branch' });
  await wizard.preview(id, 'topic');
  assert.equal(readProjectRow(store, id)?.targetBranch, null);
  assert.equal(wizard.firstPreparation(id, 'complete').branch, null);
  const moved = join(f.root, 'moved');
  fs.renameSync(f.repo, moved);
  for (const redirect of [false, true]) {
    if (redirect) fs.symlinkSync(moved, f.repo);
    const invalid = wizard.firstPreparation(id, 'complete');
    assert.equal(row(invalid, 'repository').state, 'unavailable');
    await assert.rejects(wizard.preview(id, 'topic'), { code: 'repo_unavailable' });
    assert.throws(() => wizard.activateFirst(id, actor), { code: 'repo_unavailable' });
    assert.equal(readProjectRow(store, id)?.lifecycle, 'importing');
  }
});

test('42.7.1 a promisor remote cannot trigger lazy fetch via the original readers', async (t) => {
  const f = onboarding(t);
  f.seed();
  f.git('config', 'remote.origin.promisor', 'true');
  const { store, wizard, checks, changes } = f.open();
  const { projectId: id } = addProject(store, f.repo);
  const reads = t.mock.method(checks, 'get');
  const detection = t.mock.method(checks, 'detect');
  const before = changes();
  const view = wizard.firstPreparation(id, 'inspect');
  assert.equal(row(view, 'checks').code, 'offline_read_unavailable');
  assert.equal(changes(), before);
  await assert.rejects(wizard.preview(id), { code: 'detect_failed' });
  assert.equal(reads.mock.callCount(), 0);
  assert.equal(detection.mock.callCount(), 0);
  assert.equal(wizard.jobs(id)[0].error, 'offline_read_unavailable');
  assert.equal(wizard.pending()[0].projectId, id);
  assert.deepEqual(f.runs, []);
});

test('42.7.1 restoring the same goal only reads detection and never launches a command or grants consent', async (t) => {
  const f = onboarding(t);
  const head = f.seed();
  const { store, wizard, changes } = f.open();
  const { projectId: id } = addProject(store, f.repo);
  const queued = wizard.firstPreparation(id, 'inspect');
  assert.equal(queued.branch, 'main');
  assert.equal(queued.revision, head);
  assert.equal(row(queued, 'checks').state, 'preparing');
  assert.equal(row(queued, 'repository').state, 'detected');
  const proposal = await wizard.preview(id);
  const saved: WizardCheckpoint = {
    version: 1,
    projectId: id,
    inputId: 'original',
    revision: 2,
    intent: 'inspect',
    goal: 'private first goal',
    state: 'skipped',
    destination: null,
  };
  store.put('service_meta', wizardCheckpointKey(id, actor.by), saved);
  const index = fs.readFileSync(join(f.repo, '.git/index'));
  const before = changes();
  const view = wizard.firstPreparation(id, 'inspect');
  assert.equal(row(view, 'checks').state, 'detected');
  assert.equal(view.openProposalId, proposal.proposal.id);
  assert.notEqual(view.digest, queued.digest);
  assert.match(view.digest, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(
    JSON.stringify([view, wizard.pending()]),
    /private first goal|touch unexpected-command/,
  );
  assert.deepEqual(wizard.firstPreparation(id, 'inspect'), view);
  assert.equal(changes(), before);
  const restart = f.open();
  const reopened = restart.changes();
  assert.deepEqual(restart.wizard.firstPreparation(id, 'inspect'), view);
  assert.deepEqual(readWizardCheckpoint(restart.store, id, actor.by).checkpoint, saved);
  assert.deepEqual(restart.wizard.review(id).completed, []);
  assert.equal(restart.changes(), reopened);
  assert.deepEqual(f.runs, []);
  assert.deepEqual(fs.readFileSync(join(f.repo, '.git/index')), index);
  assert.equal(f.git('rev-parse', 'HEAD'), head);
  assert.equal(restart.store.db.prepare('SELECT count(*) n FROM tasks').get()!.n, 0);
});

test('42.7.2 activation is explicit, atomic and repeatable across all legacy steps', async (t) => {
  const f = onboarding(t);
  f.seed();
  const { store, wizard, changes } = f.open();
  const { projectId: id } = addProject(store, f.repo);
  await wizard.preview(id);
  const before = readProjectRow(store, id)!;
  const jobs = wizard.jobs(id);
  const legacy = wizard.review(id);
  for (const via of ['agent', 'cli', 'mcp'] as const)
    assert.throws(() => wizard.activateFirst(id, { ...actor, via }), { code: 'forbidden_channel' });
  assert.throws(() => wizard.activateFirst(id, { ...actor, identity: 'coordinator' }), {
    status: 403,
  });
  assert.throws(
    () =>
      store.tx(() => {
        wizard.activateFirst(id, actor);
        throw new Error('abort outer receipt');
      }),
    /abort outer/,
  );
  assert.deepEqual(readProjectRow(store, id), before);
  wizard.activateFirst(id, actor);
  assert.deepEqual(readProjectRow(store, id), { ...before, lifecycle: 'active' });
  assert.deepEqual(wizard.review(id), legacy);
  assert.deepEqual(wizard.jobs(id), jobs);
  for (const step of ['setup', 'agents', 'knowledge', 'done'] as const) {
    const n = changes();
    wizard.activateFirst(id, actor);
    const view = wizard.firstPreparation(id, 'complete');
    assert.equal(row(view, 'repository').state, 'ready');
    assert.equal(wizard.review(id).step, step);
    assert.equal(changes(), n);
    if (step !== 'done') wizard.advance(id, step, 'skip', step, actor);
  }
  const skipped = wizard.firstPreparation(id, 'complete');
  for (const kind of ['branch', 'checks', 'developer', 'knowledge'] as const)
    assert.equal(row(skipped, kind).state, 'skipped');
  assert.deepEqual(row(skipped, 'knowledge').requiredFor, []);
  assert.deepEqual(row(skipped, 'preferences').requiredFor, []);
  assert.equal(skipped.checkSetVersion, null);
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM feed WHERE kind='project.activated'").get()!.n,
    1,
  );
  assert.throws(() => wizard.cancel(id, actor), { code: 'project_not_importing' });
  assert.deepEqual(f.runs, []);
});

test('42.7.2 a legacy setup confirmation after activation keeps its own choices and receipt', async (t) => {
  const f = onboarding(t);
  f.seed();
  const issued: string[] = [];
  const { store, wizard } = f.open((_, id) => issued.push(id));
  const { projectId: id } = addProject(store, f.repo);
  const { proposal } = await wizard.preview(id);
  wizard.activateFirst(id, actor);
  assert.deepEqual(issued, []);
  const choice = {
    branch: 'main',
    proposalId: proposal.id,
    items: [],
    ecosystems: [],
    pushAfterMerge: false,
    idempotencyKey: 'legacy',
  };
  const receipt = await wizard.confirmSetup(id, choice, actor);
  await wizard.drain();
  assert.deepEqual(issued, [id]);
  const legacy = wizard.review(id);
  assert.equal(legacy.step, 'agents');
  assert.deepEqual(legacy.completed, ['setup:confirm']);
  assert.deepEqual(legacy.decision.keys, []);
  assert.deepEqual(legacy.decision.lockfiles, []);
  const restart = f.open();
  const restored = restart.wizard.firstPreparation(id, 'complete');
  assert.equal(row(restored, 'branch').state, 'ready');
  assert.equal(row(restored, 'push').state, 'skipped');
  assert.equal(restored.checkSetVersion, null);
  assert.deepEqual(restart.wizard.review(id), legacy);
  assert.deepEqual(await restart.wizard.confirmSetup(id, choice, actor), receipt);
  await assert.rejects(
    restart.wizard.confirmSetup(id, { ...choice, pushAfterMerge: true }, actor),
    { code: 'idempotency_conflict' },
  );
  assert.equal(
    restart.store.db.prepare("SELECT count(*) n FROM feed WHERE kind='project.activated'").get()!.n,
    1,
  );
  assert.deepEqual(f.runs, []);
});

test('42.7.1 cancelling an import removes only exact checkpoint and write receipt keys', (t) => {
  const f = onboarding(t);
  f.seed();
  const { store, wizard } = f.open();
  const { projectId: id } = addProject(store, f.repo);
  const keys = (p: string) => [
    wizardCheckpointKey(p, 'first'),
    wizardCheckpointKey(p, 'second'),
    wizardReceiptKey(p, 'first', 3, 'key'),
  ];
  const own = keys(id);
  const others = [
    ...keys(id + '2'),
    ...keys(id + ':child'),
    'wizard-first:' + id + ':not-a-hash',
    'ordinary',
  ];
  for (const key of [...own, ...others]) store.put('service_meta', key, { present: true });
  wizard.cancel(id, actor);
  for (const key of own) assert.equal(store.get('service_meta', key), undefined);
  for (const key of others) assert.deepEqual(store.get('service_meta', key), { present: true });
  assert.deepEqual(wizard.pending(), []);
  assert.throws(() => wizard.firstPreparation(id, 'inspect'), { code: 'project_not_found' });
});

test('42.7.2 a trial, a confirmed version and a changed manifest have distinct evidence', async (t) => {
  const f = onboarding(t);
  f.seed();
  const { store, wizard, checks, trials } = f.open();
  const { projectId: id } = addProject(store, f.repo);
  const inspect = () => wizard.firstPreparation(id, 'inspect');
  await wizard.preview(id);
  wizard.activateFirst(id, actor);
  checks.setBranch(id, 'main', actor);
  const selected = [{ key: 'user:verify', use: 'test' as const, command: 'true', required: true }];
  assert.deepEqual(f.runs, []);
  const target = await checks.trialPlan(id, selected);
  const job = trials.start(id, target, target.items);
  assert.equal(row(inspect(), 'trial').state, 'preparing');
  await trials.wait(job.id);
  const tested = inspect();
  assert.equal(row(tested, 'trial').state, 'ready');
  assert.equal(tested.checkSetVersion, null);
  assert.notEqual(row(tested, 'checks').state, 'ready');
  const { previewDigest } = checks.preview(id, 0, selected);
  checks.confirm(id, 0, selected, previewDigest, actor, 'v1');
  const approved = inspect();
  assert.equal(approved.checkSetVersion, 1);
  assert.equal(approved.openProposalId, null);
  assert.notEqual(approved.digest, tested.digest);
  assert.ok(
    approved.requirements
      .filter((r) => r.requiredFor.includes('inspect'))
      .every((r) => r.state === 'ready'),
  );
  f.git('branch', 'equivalent');
  checks.setBranch(id, 'equivalent', actor);
  const equivalent = checks.preview(id, 1, selected);
  const same = checks.confirm(id, 1, selected, equivalent.previewDigest, actor, 'same');
  assert.equal(same.changed, false);
  const switched = inspect();
  assert.notEqual(switched.digest, approved.digest);
  assert.equal(switched.checkSetVersion, 1);
  assert.equal(row(switched, 'checks').state, 'ready');
  checks.setBranch(id, 'main', actor);
  const next = [{ ...selected[0], key: 'user:another' }];
  const second = await checks.trialPlan(id, next);
  await trials.wait(trials.start(id, second, second.items).id);
  checks.confirm(id, 1, next, checks.preview(id, 1, next).previewDigest, actor, 'v2');
  const updated = inspect();
  assert.equal(updated.checkSetVersion, 2);
  assert.notEqual(updated.digest, approved.digest);
  assert.equal(row(updated, 'checks').state, 'ready');
  f.write('package.json', JSON.stringify({ name: 'fixture', scripts: { test: 'echo changed' } }));
  f.commit();
  const stale = inspect();
  assert.equal(stale.openProposalId, null);
  assert.equal(row(stale, 'checks').state, 'changed');
  assert.notEqual(stale.digest, updated.digest);
  await wizard.preview(id);
  const redetected = inspect();
  assert.ok(redetected.openProposalId);
  assert.equal(row(redetected, 'checks').state, 'changed');
  assert.equal(redetected.checkSetVersion, 2);
  assert.equal(f.runs.length, 2);
});

test('42.7.2 role evidence is independent and a changed executable invalidates only its role', async (t) => {
  const f = onboarding(t);
  f.seed();
  const { store, wizard } = f.open();
  const { projectId: id } = addProject(store, f.repo);
  await wizard.preview(id);
  wizard.activateFirst(id, actor);
  const start = () => wizard.firstPreparation(id, 'complete');
  const empty = start();
  assert.notEqual(row(empty, 'developer').state, 'ready');
  assert.deepEqual(row(empty, 'reviewer').requiredFor, ['start']);
  const inspect = wizard.firstPreparation(id, 'inspect');
  for (const kind of [
    'identity',
    'signing',
    'push',
    'developer',
    'reviewer',
    'target',
    'qa',
  ] as const)
    assert.ok(!inspect.requirements.some((r) => r.kind === kind && r.requiredFor.length));
  const repair = wizard.firstPreparation(id, 'repair');
  assert.deepEqual(row(repair, 'checks').requiredFor, ['inspect', 'start']);
  assert.deepEqual(row(repair, 'developer').requiredFor, ['start']);
  assert.notEqual(row(repair, 'authors').state, 'ready');
  const registry = new Registry(store);
  function qualify(kind: 'codex' | 'claude', role: 'developer' | 'reviewer') {
    const binary = join(f.root, kind);
    fs.writeFileSync(binary, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
    const key = 'fixture-' + kind;
    registry.register({
      id: key,
      kind,
      modelFamily: kind,
      command: [binary],
      version: '1',
      declared: [],
      environment: 'builtin',
    });
    for (const c of REQUIRED_CAPABILITIES[role])
      registry.observe(key, c, 'pass', 'synthetic fixture');
    return binary;
  }
  const dev = qualify('codex', 'developer');
  assert.equal(row(start(), 'developer').state, 'ready');
  assert.notEqual(row(start(), 'reviewer').state, 'ready');
  qualify('claude', 'reviewer');
  const paired = start();
  assert.equal(row(paired, 'reviewer').state, 'ready');
  assert.notEqual(paired.digest, empty.digest);
  fs.appendFileSync(dev, '# upgraded\n');
  const changed = start();
  assert.notEqual(changed.digest, paired.digest);
  assert.equal(row(changed, 'developer').state, 'changed');
  assert.equal(row(changed, 'reviewer').code, 'no_independent_reviewer');
  assert.equal(row(changed, 'checks').state, row(paired, 'checks').state);
  registry.register({
    id: 'fixture-codex',
    kind: 'codex',
    command: [dev],
    version: '2',
    declared: REQUIRED_CAPABILITIES.developer,
    environment: 'builtin',
  });
  const upgraded = start();
  assert.notEqual(upgraded.digest, changed.digest);
  assert.equal(row(upgraded, 'developer').state, 'changed');
  assert.deepEqual(f.runs, []);
});

test('42.7.2 target policy trust and Git preferences are distinct from offline inspection', async (t) => {
  const f = onboarding(t);
  f.seed();
  fs.mkdirSync(join(f.repo, '.baton'));
  const policy = '{}';
  f.write('.baton/policy.json', policy);
  const head = f.commit();
  const { store, wizard, checks } = f.open();
  const { projectId: id } = addProject(store, f.repo);
  wizard.activateFirst(id, actor);
  checks.setBranch(id, 'main', actor);
  await wizard.preview(id);
  const start = () => wizard.firstPreparation(id, 'complete');
  assert.equal(row(start(), 'policy').code, 'policy_untrusted');
  assert.deepEqual(row(wizard.firstPreparation(id, 'inspect'), 'policy').requiredFor, []);
  insertPolicySnapshot(store, {
    id: 'trusted',
    projectId: id,
    baseBranch: 'main',
    baseCommit: head,
    policyHash: hash(policy),
    policyJson: policy,
    trustedBy: actor.by,
    trustedVia: 'command_center',
    trustedAt: 1,
  });
  const approved = start();
  assert.equal(row(approved, 'policy').state, 'ready');
  f.write('.baton/policy.json', '{ "changed": true }');
  assert.equal(start().digest, approved.digest, 'uncommitted policy never supplies trust');
  f.commit();
  const after = start();
  assert.notEqual(after.digest, approved.digest);
  assert.equal(row(after, 'policy').state, 'changed');
  f.git('config', '--unset', 'user.email');
  wizard.setGitSettings(id, { pushAfterMerge: false, requireSigning: true }, actor);
  const configured = start();
  assert.equal(row(configured, 'push').state, 'skipped');
  assert.equal(row(configured, 'identity').code, 'git_identity_missing');
  assert.equal(row(configured, 'signing').state, 'empty');
  store.put('policies', id, { version: 1, source: 'fixture', workspaces: [], actions: [] });
  assert.deepEqual(row(wizard.firstPreparation(id, 'repair'), 'policy').requiredFor, [
    'inspect',
    'start',
  ]);
});

test('42.7.2 restart preserves partial failures and does not retry caches, trials or certification', async (t) => {
  const f = onboarding(t);
  f.seed();
  f.write('package-lock.json', '{"lockfileVersion":3,"packages":{}}');
  f.commit();
  const { store, wizard } = f.open();
  const { projectId: id } = addProject(store, f.repo);
  await wizard.preview(id);
  wizard.activateFirst(id, actor);
  const initial = wizard.firstPreparation(id, 'complete');
  assert.equal(row(initial, 'cache').state, 'detected');
  store.sql(
    "UPDATE dependency_caches SET state='failed',job_id='build',confirmed_via='command_center',failure='private log' WHERE project_id=?",
    id,
  );
  for (const kind of ['certify', 'trial'])
    store.sql(
      "INSERT INTO project_jobs(id,project_id,kind,state,created_at,updated_at) VALUES (?,?,?,'running',1,1)",
      kind,
      id,
      kind,
    );
  const partial = wizard.firstPreparation(id, 'complete');
  assert.equal(row(partial, 'cache').state, 'failed');
  assert.equal(row(partial, 'developer').state, 'preparing');
  assert.equal(row(partial, 'trial').state, 'preparing');
  const restart = f.open();
  await restart.wizard.recoverJobs();
  const before = restart.changes();
  const view = restart.wizard.firstPreparation(id, 'complete');
  for (const kind of ['trial', 'developer', 'cache'] as const)
    assert.equal(row(view, kind).state, 'failed');
  assert.notEqual(view.digest, partial.digest);
  assert.doesNotMatch(JSON.stringify(view), /private log/);
  assert.equal(restart.wizard.jobs(id).filter((j) => j.state === 'interrupted').length, 2);
  assert.deepEqual(restart.wizard.firstPreparation(id, 'complete'), view);
  assert.equal(restart.changes(), before);
  assert.deepEqual(f.runs, []);
});

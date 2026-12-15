import { commandCenterRpc } from '../support/draft-rpc.js';
// Covers design.md Property 67: 未确认的检查集合阻止授权，过期预览拒绝，缓存就绪只恢复同项目同 lockfileHash 的任务 (Tasks 16.15, 16.18, 16.21).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import fc from 'fast-check';
import { Registry } from '../../src/agents/registry.js';
import type { DriverFactory } from '../../src/agents/types.js';
import { checkSetGate } from '../../src/checks/sets.js';
import { hash } from '../../src/domain/hash.js';
import { App } from '../../src/server/app.js';
import { ApiError, type Principal } from '../../src/server/types.js';
import { Store } from '../../src/store/store.js';

const noDriver: DriverFactory = (() => ({
  inspect: () => 'stopped' as const,
  close() {},
})) as unknown as DriverFactory;

function createRepo(root: string, name: string) {
  const repo = join(root, name);
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  writeFileSync(
    join(repo, 'package.json'),
    JSON.stringify({ name, scripts: { test: 'node --test a.test.js' } }),
  );
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init');
  return { repo, revision: git('rev-parse', 'HEAD') };
}

test('Property 67a: checkSetGate pure predicate blocks iff currentVersion is null or openProposalId is non-null', () => {
  fc.assert(
    fc.property(
      fc.option(fc.integer({ min: 1, max: 50 }), { nil: null }),
      fc.option(fc.uuid(), { nil: null }),
      (currentVersion, openProposalId) => {
        const res = checkSetGate({ currentVersion, openProposalId });
        if (currentVersion === null) {
          assert.deepEqual(res, { ok: false, reason: 'check_set_missing' });
        } else if (openProposalId !== null) {
          assert.deepEqual(res, {
            ok: false,
            reason: 'check_set_proposal_open',
            proposalId: openProposalId,
          });
        } else {
          assert.deepEqual(res, { ok: true });
        }
      },
    ),
    { numRuns: 500 },
  );
});

test('Property 67b: unconfirmed check set and open proposals block authorization without side effects; stale previewDigest is rejected', async () => {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, 'prop-67-')));
  const { repo, revision } = createRepo(root, 'repo');
  const state = join(root, 'state');
  mkdirSync(state);
  const store = new Store(join(state, 'control.sqlite'));
  const owner: Principal = { id: 'user.local', role: 'owner', projects: ['*'], tokenHash: 'h' };
  store.tx(() => {
    store.put('projects', 'p', {
      id: 'p',
      name: 'P',
      repo,
      workflow: { developer: 'dev', reviewers: ['review'], checks: [], humanRequired: false },
    });
    store.sql("UPDATE projects SET repo_path=?, target_branch='main' WHERE id='p'", repo);
  });
  const reg = new Registry(store);
  reg.register({
    id: 'dev',
    kind: 'codex',
    command: ['/bin/echo'],
    version: 'fixture-1',
    environment: 'builtin',
    declared: [],
  });
  for (const cap of ['execute', 'stop', 'workspace_write', 'check'] as const)
    reg.observe('dev', cap, 'pass', 'fixture');
  const app = new App(store, state, noDriver);
  reg.register({
    id: 'review',
    kind: 'claude',
    command: ['/bin/cat'],
    version: 'fixture-1',
    environment: 'builtin',
    declared: [],
  });
  for (const cap of ['execute', 'stop', 'readonly', 'review_contract'])
    reg.observe('review', cap, 'pass', 'fixture');
  app.withCore('p', (c) => c.policy('p', 'initialized project', [], ['launch', 'deliver']));
  try {
    // 1. Missing check set blocks start: true with zero side effects.
    assert.throws(
      () =>
        app.dispatch(
          owner,
          'tasks_submit',
          {
            projectId: 'p',
            inputId: 'in-1',
            goal: 'g',
            scope: 'package.json',
            acceptance: ['ok'],
            start: true,
          },
          'command_center',
        ),
      (e: unknown) =>
        e instanceof ApiError &&
        e.status === 409 &&
        e.code === 'check_set_unconfirmed' &&
        e.details?.reason === 'check_set_missing',
    );
    assert.equal(store.all('submissions').length, 0);
    assert.equal(store.all('tasks').length, 0);
    assert.equal(existsSync(join(state, 'workspaces', 'p')), false);

    app.dispatch(
      owner,
      'git_settings_set',
      { projectId: 'p', pushAfterMerge: false },
      'command_center',
    );
    // 2. Submitting as DRAFT (start: false) is allowed, but tasks_start is blocked.
    const draft = app.dispatch(
      owner,
      'tasks_submit',
      {
        projectId: 'p',
        inputId: 'in-draft',
        goal: 'draft goal',
        scope: 'package.json',
        acceptance: ['ok'],
        start: false,
      },
      'command_center',
    );
    assert.equal(draft.status, 'DRAFT');
    assert.throws(
      () => app.dispatch(owner, 'tasks_start', { taskId: draft.id }, 'command_center'),
      (e: unknown) =>
        e instanceof ApiError && e.status === 409 && e.code === 'check_set_unconfirmed',
    );
    assert.equal(
      store.db.prepare('SELECT check_set_version AS v FROM tasks WHERE id=?').get(draft.id)?.v,
      null,
    );

    // 3. Detect creates an open proposal; stale previewDigest is rejected; confirming v1 unblocks.
    const proposal = await app.dispatch(
      owner,
      'checks_detect',
      { projectId: 'p' },
      'command_center',
    );
    store.sql(
      `INSERT INTO check_trials(id,project_id,item_key,resolved_command_hash,timeout_ms,target_branch,target_revision,manifest_digest,result,cleanup_quiescent,duration_ms,created_at)
       VALUES ('t1','p','npm:test',?,600000,'main',?,?,'pass',1,10,?)`,
      hash('node --test a.test.js'),
      revision,
      proposal.manifestDigest,
      Date.now(),
    );
    const items = [{ key: 'npm:test', required: true }];
    const { previewDigest } = app.dispatch(
      owner,
      'checks_get',
      { projectId: 'p', baseVersion: 0, items },
      'command_center',
    );
    assert.throws(
      () =>
        app.dispatch(
          owner,
          'checks_confirm',
          {
            projectId: 'p',
            baseVersion: 0,
            items,
            previewDigest: 'stale-digest',
            idempotencyKey: 'k-stale',
          },
          'command_center',
        ),
      (e: unknown) => e instanceof ApiError && e.status === 409 && e.code === 'preview_changed',
    );

    app.dispatch(
      owner,
      'checks_confirm',
      { projectId: 'p', baseVersion: 0, items, previewDigest, idempotencyKey: 'k-ok' },
      'command_center',
    );

    // 4. Re-detect opens a new proposal, which blocks tasks_start again until dismissed!
    const reopened = await app.dispatch(
      owner,
      'checks_detect',
      { projectId: 'p' },
      'command_center',
    );
    assert.throws(
      () => app.dispatch(owner, 'tasks_start', { taskId: draft.id }, 'command_center'),
      (e: unknown) =>
        e instanceof ApiError &&
        e.status === 409 &&
        e.code === 'check_set_unconfirmed' &&
        e.details?.reason === 'check_set_proposal_open' &&
        e.details?.proposalId === reopened.id,
    );
    app.dispatch(
      owner,
      'checks_proposal_dismiss',
      { projectId: 'p', proposalId: reopened.id },
      'command_center',
    );

    // Only an explicit Web confirmation can bind v1, even with a confirmed check set.
    assert.throws(
      () => app.dispatch(owner, 'tasks_start', { taskId: draft.id }, 'command_center', 'session'),
      { status: 409, code: 'draft_binding_required' },
    );
    commandCenterRpc(app, owner, 'tasks_draft_start', { taskId: draft.id, mode: 'confirm' });
    assert.equal(
      store.db.prepare('SELECT check_set_version AS v FROM tasks WHERE id=?').get(draft.id)?.v,
      1,
    );
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('Property 67c: resolveDependencyRequests only resumes tasks of the matching project and lockfileHash', () => {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, 'prop-67-deps-')));
  const r1 = createRepo(root, 'r1');
  const r2 = createRepo(root, 'r2');
  const state = join(root, 'state');
  mkdirSync(state);
  const store = new Store(join(state, 'control.sqlite'));
  store.tx(() => {
    for (const [id, r] of [
      ['p1', r1.repo],
      ['p2', r2.repo],
    ] as const) {
      store.put('projects', id, {
        id,
        name: id,
        repo: r,
        workflow: { developer: 'dev', reviewers: [], checks: [], humanRequired: false },
      });
      store.sql("UPDATE projects SET repo_path=?, target_branch='main' WHERE id=?", r, id);
    }
  });
  const app = new App(store, state, noDriver);
  try {
    const hashA = 'a'.repeat(64);
    const hashB = 'b'.repeat(64);
    let tMatch = '';
    let tWrongHash = '';
    let tWrongProject = '';

    app.withCore('p1', (c) => {
      c.policy('p1', 'test', [r1.repo], ['launch', 'deliver']);
      const a = c.create({
        projectId: 'p1',
        goal: 'match',
        scope: 'package.json',
        acceptance: ['ok'],
        workspace: r1.repo,
      });
      c.queue(a.id);
      c.ask(a.id, 'missing cache A', 'dependency_cache_missing', {
        lockfileHash: hashA,
      });
      tMatch = a.id;

      const b = c.create({
        projectId: 'p1',
        goal: 'other hash',
        scope: 'package.json',
        acceptance: ['ok'],
        workspace: r1.repo,
      });
      c.queue(b.id);
      c.ask(b.id, 'missing cache B', 'dependency_cache_missing', {
        lockfileHash: hashB,
      });
      tWrongHash = b.id;
    });

    app.withCore('p2', (c) => {
      c.policy('p2', 'test', [r2.repo], ['launch', 'deliver']);
      const d = c.create({
        projectId: 'p2',
        goal: 'other project',
        scope: 'package.json',
        acceptance: ['ok'],
        workspace: r2.repo,
      });
      c.queue(d.id);
      c.ask(d.id, 'missing cache A on p2', 'dependency_cache_missing', {
        lockfileHash: hashA,
      });
      tWrongProject = d.id;
    });

    app.withCore('p1', (c) => c.resolveDependencyRequests('p1', hashA, 'job-1'));

    assert.equal(store.get<{ status: string }>('tasks', tMatch)?.status, 'QUEUED');
    assert.equal(store.get<{ status: string }>('tasks', tWrongHash)?.status, 'WAITING_INPUT');
    assert.equal(store.get<{ status: string }>('tasks', tWrongProject)?.status, 'WAITING_INPUT');
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

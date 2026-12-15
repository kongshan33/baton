import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { App } from '../../src/server/app.js';
import type { Principal, WizardFirstView } from '../../src/server/types.js';
import { Store } from '../../src/store/store.js';
import {
  readWizardCheckpoint,
  wizardCheckpointKey,
  wizardReceiptKey,
} from '../../src/store/wizard-first.js';

const owner: Principal = { id: 'owner', role: 'owner', projects: ['*'], tokenHash: '' };
const stale = { status: 409, code: 'wizard_first_changed' };
function binding(v: WizardFirstView) {
  assert.ok(v.preparation && v.saved.checkpoint);
  return { expectedRevision: v.saved.checkpoint.revision, preparationDigest: v.preparation.digest };
}
async function imported(t: test.TestContext, withCheck = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'first-goal-')));
  const repo = join(root, 'source'),
    directory = join(root, 'state');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  git('init', '-qb', 'main');
  if (withCheck) {
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    git('add', 'package.json');
  }
  git(
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'test: create import baseline',
  );
  const store = new Store(join(directory, 'control.sqlite'));
  const app = new App(store, directory, () =>
    assert.fail('a first goal must never launch a driver'),
  );
  t.after(async () => {
    await app.finishBackgroundWork();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const { projectId } = app.dispatch(
    owner,
    'projects_add',
    { path: repo },
    'command_center',
    'web',
  );
  await app.wizard.drain();
  const web = (method: string, args: Record<string, unknown> = {}) =>
    app.dispatch(owner, method, { projectId, ...args }, 'command_center', 'web');
  const get = (): WizardFirstView => web('wizard_first_get');
  const write = (args: Record<string, unknown>) => web('wizard_first_set', args);
  return { app, store, projectId, directory, web, get, write };
}

test('42.7.1 saved first goal is owner-only, versioned and separate from the old wizard', async (t) => {
  const { app, store, projectId, web, get, write } = await imported(t);
  const before = web('wizard_get');
  assert.equal(get().saved.status, 'empty');
  const input = { intent: 'complete', goal: 'Change the first heading' };
  const command = { action: 'skip', input, expectedRevision: 0, idempotencyKey: 'keep' };
  for (const via of ['cli', 'mcp', 'command_center'] as const) {
    assert.throws(() => app.dispatch(owner, 'wizard_first_set', { ...command, projectId }, via), {
      status: 403,
    });
  }
  assert.throws(
    () =>
      app.dispatch(
        { ...owner, projects: [] },
        'wizard_first_get',
        { projectId },
        'command_center',
        'web',
      ),
    { status: 403 },
  );
  assert.throws(
    () =>
      app.dispatch(
        { ...owner, taskIds: ['task'] },
        'wizard_first_get',
        { projectId },
        'command_center',
        'web',
      ),
    { status: 403 },
  );
  assert.throws(() => write({ ...command, input: { ...input, start: true } }), { status: 400 });
  assert.throws(() => write({ ...command, approve: true }), { status: 400 });
  assert.deepEqual(write(command), { projectId, revision: 1, duplicate: false });
  assert.equal(
    write({ ...command, input: { goal: input.goal, intent: input.intent } }).duplicate,
    true,
  );
  assert.throws(() => write({ ...command, action: 'save' }), { code: 'idempotency_conflict' });
  assert.throws(() => write({ ...command, idempotencyKey: 'old' }), stale);
  assert.throws(
    () =>
      app.dispatch(
        { ...owner, projects: [] },
        'wizard_first_set',
        { ...command, projectId },
        'command_center',
        'web',
      ),
    { status: 403 },
  );
  assert.throws(
    () =>
      app.dispatch(
        { ...owner, generation: 1 },
        'wizard_first_set',
        { ...command, projectId },
        'command_center',
        'web',
      ),
    stale,
  );
  const view = get();
  assert.equal(view.saved.checkpoint?.state, 'skipped');
  assert.equal(view.canFill, true);
  assert.equal(view.canStart || view.canInspect, false);
  assert.equal(
    app.dispatch(
      { ...owner, id: 'other' },
      'wizard_first_get',
      { projectId },
      'command_center',
      'web',
    ).saved.status,
    'empty',
  );
  assert.deepEqual(web('wizard_get'), before);
  assert.doesNotMatch(JSON.stringify(web('wizard_pending')), /Change the first heading/);
  assert.equal(store.all('tasks').length, 0);
  const future = { ...view.saved.checkpoint, version: 2 };
  store.put('service_meta', wizardCheckpointKey(projectId, owner.id), future);
  assert.equal(get().saved.status, 'unsupported');
  assert.throws(() => write({ ...command, idempotencyKey: 'replace' }), stale);
  assert.deepEqual(store.get('service_meta', wizardCheckpointKey(projectId, owner.id)), future);
  web('wizard_cancel');
  assert.equal(readWizardCheckpoint(store, projectId, owner.id).status, 'empty');
  assert.equal(
    store.get('service_meta', wizardReceiptKey(projectId, owner.id, 0, 'keep')),
    undefined,
  );
});

test('42.7.2 separate activation and continuation preserve a single draft without setup side effects', async (t) => {
  const { store, web, get, write, directory } = await imported(t);
  const input = { intent: 'complete', goal: 'Update the local guide' };
  write({ action: 'save', input, expectedRevision: 0, idempotencyKey: 'first' });
  const before = get();
  const activate = { action: 'activate', ...binding(before), idempotencyKey: 'activate' };
  assert.throws(() => write({ ...activate, preparationDigest: '0'.repeat(64) }), stale);
  assert.equal(write(activate).revision, 2);
  assert.equal(write(activate).duplicate, true);
  assert.equal(store.all('tasks').length, 0);
  const next = { action: 'continue', ...binding(get()), idempotencyKey: 'once' };
  // A crash before commit must not strand a draft. A lost receipt after
  // commit must return the original handoff even if the client retries.
  for (const point of ['before_commit', 'after_commit']) {
    store.fault = (at) => {
      if (at === point) throw Error('interrupted');
    };
    try {
      assert.throws(() => write(next), /interrupted/);
    } finally {
      store.fault = undefined;
    }
    const committed = point === 'after_commit';
    assert.equal(store.all('tasks').length, committed ? 1 : 0);
    assert.equal(get().saved.checkpoint?.revision, committed ? 3 : 2);
  }
  assert.deepEqual(write(next), { projectId: before.projectId, revision: 3, duplicate: true });
  assert.throws(() => write({ ...next, idempotencyKey: 'late' }), stale);
  const view = get();
  assert.ok(view.handoff);
  const draft = web('draft_get', { taskId: view.handoff.taskId });
  assert.equal(view.handoff.revision, draft.revision);
  assert.equal(view.canStart || view.canInspect, false);
  assert.equal(view.saved.checkpoint?.inputId, before.saved.checkpoint?.inputId);
  assert.equal(draft.task.goal, input.goal);
  assert.equal(draft.task.status, 'DRAFT');
  assert.equal(draft.task.workspace, '');
  assert.equal(store.all('tasks').length, 1);
  for (const table of [
    'authorizations',
    'ownership',
    'check_trials',
    'dependency_caches',
    'operations',
  ])
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM ' + table).get()!.n, 0, table);
  assert.equal(existsSync(join(directory, 'tokens')), false);
  assert.equal(web('wizard_get').decision, null);
});

test('42.7.2 an unchanged check key cannot run a substituted command', async (t) => {
  const { app, web, store, get, write } = await imported(t, true);
  web('target_branch_set', { branch: 'main' });
  write({
    action: 'save',
    input: { intent: 'inspect', goal: '' },
    expectedRevision: 0,
    idempotencyKey: 'setup',
  });
  const proposal = web('checks_get').openProposal;
  assert.ok(proposal?.detection.candidates.some((c: { key: string }) => c.key === 'npm:test'));
  const launch = t.mock.method(app.trials, 'start', () =>
    assert.fail('stale command reached the trial runner'),
  );
  const wizard = { ...binding(get()), proposalId: proposal.id };
  const items = [
    {
      key: 'npm:test',
      command: proposal.detection.candidates.find((c: { key: string }) => c.key === 'npm:test')
        .resolvedCommand,
    },
  ];
  await assert.rejects(web('checks_trial', { wizard: undefined, items }), { status: 400 });
  await assert.rejects(
    web('checks_trial', { wizard: { ...wizard, proposalId: 'other' }, items }),
    stale,
  );
  await assert.rejects(
    web('checks_trial', { wizard, items: [{ key: 'npm:test', command: 'different command' }] }),
    { status: 409, code: 'check_set_changed' },
  );
  const plan = app.checks.trialPlan.bind(app.checks);
  t.mock.method(app.checks, 'trialPlan', async (...args: Parameters<typeof plan>) => {
    const result = await plan(...args);
    result.items[0].resolvedCommand = 'changed after preview';
    return result;
  });
  await assert.rejects(web('checks_trial', { wizard, items }), {
    status: 409,
    code: 'check_set_changed',
  });
  assert.equal(launch.mock.callCount(), 0);
  assert.equal(store.db.prepare('SELECT count(*) AS n FROM check_trials').get()!.n, 0);
  assert.equal(web('checks_get').currentVersion, null);
});

import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { Registry } from '../../src/agents/registry.js';
import type { DraftReadinessItem, Policy } from '../../src/domain/types.js';
import { App } from '../../src/server/app.js';
import type { Principal } from '../../src/server/types.js';
import { git } from '../../src/workspace/workspace.js';
import { confirmFixtureCheck } from '../support/confirmed-check.js';
import { scenario } from '../support/scenario.js';

async function draft(t: TestContext) {
  const h = scenario('normal', { soloDeveloper: true });
  t.after(() => h.close());
  const { store, workspace } = h;
  git(workspace, ['config', '--local', 'user.name', 'Draft fixture']);
  git(workspace, ['config', '--local', 'user.email', 'draft@example.invalid']);
  const projectId = 'p';
  store.put('projects', projectId, {
    id: projectId,
    name: 'Draft fixture',
    repo: workspace,
    workflow: { developer: 'author', reviewers: ['reviewer'], checks: [], humanRequired: false },
  });
  const app = new App(store, h.dir, h.factory);
  const owner: Principal = { id: 'owner', role: 'owner', projects: [projectId], tokenHash: '' };
  const rpc = (method: string, args: Record<string, unknown>) =>
    app.dispatch(owner, method, args, 'command_center', 'session');
  rpc('tasks_cancel', { taskId: h.id });
  rpc('git_settings_set', { projectId, pushAfterMerge: false });
  await confirmFixtureCheck(app, owner, projectId, 'test -f calc.py');
  const taskId: string = rpc('tasks_submit', {
    projectId,
    inputId: 'manual',
    manual: true,
    goal: 'Keep the calculator module available',
  }).id;
  const read = () => rpc('draft_get', { projectId, taskId });
  const bind = (revision: string, key: string) => ({
    projectId,
    taskId,
    expectedRevision: revision,
    idempotencyKey: key,
  });
  rpc('draft_edit', {
    ...bind(read().revision, 'save'),
    patch: {
      scopePaths: ['calc.py'],
      acceptanceItems: [
        {
          id: 'AC-1',
          text: 'calc.py exists',
          verify: { kind: 'command', checkId: 'user:fixture' },
        },
      ],
    },
  });
  const preview = read();
  assert.equal(preview.startAvailability.confirm.available, true);
  const request = { ...bind(preview.revision, 'start'), mode: 'confirm' };
  const authorizations = () =>
    store.db.prepare('SELECT count(*) AS n FROM authorizations WHERE task_id=?').get(taskId)?.n;
  assert.equal(authorizations(), 0);
  return { app, owner, rpc, store, taskId, read, bind, request, authorizations };
}

const stale = { status: 409, code: 'draft_revision_changed' };

test('42.3.3 Web confirmation accepts racing retries once and fences a second decision', async (t) => {
  const { app, owner, rpc, taskId, request, authorizations } = await draft(t);
  assert.throws(() => app.dispatch(owner, 'tasks_draft_start', request, 'command_center'), {
    status: 403,
  });
  assert.throws(() => app.dispatch(owner, 'tasks_draft_start', request, 'mcp'), { status: 403 });
  for (const method of [
    'draft_edit',
    'draft_message_send',
    'draft_answer',
    'draft_inferred_confirm',
    'draft_suggestion_accept',
    'draft_invariant_confirm',
    'draft_developer_preference_set',
    'tasks_draft_start',
    'tasks_define',
    'draft_import',
  ]) {
    assert.throws(() => rpc(method, { taskId, mode: 'confirm', projectId: 'p' }), {
      status: 409,
      code: 'draft_binding_required',
    });
  }
  assert.throws(() => rpc('tasks_start', { taskId }), {
    status: 409,
    code: 'draft_binding_required',
  });
  assert.throws(() => rpc('tasks_submit', { projectId: 'p', inputId: 'skip', start: true }), {
    status: 409,
    code: 'draft_binding_required',
  });
  assert.equal(authorizations(), 0);

  // Two callers submit the same displayed version before either processes its receipt.
  const click = () => Promise.resolve().then(() => rpc('tasks_draft_start', { ...request }));
  const receipts = await Promise.all([click(), click()]);
  assert.deepEqual(receipts, [
    { taskId, accepted: true, duplicate: false },
    { taskId, accepted: true, duplicate: true },
  ]);
  assert.throws(() => rpc('tasks_draft_start', { ...request, idempotencyKey: 'second' }), stale);
  assert.throws(() => rpc('tasks_draft_start', { ...request, mode: 'defaults' }), {
    status: 409,
    code: 'draft_command_conflict',
  });
  assert.equal(app.task(owner, taskId).status, 'QUEUED');
  assert.equal(authorizations(), 1);
  assert.equal(
    app.contracts.listDecisions(taskId).filter((d) => d.kind === 'confirm_start').length,
    1,
  );
});

test('42.3.3 Web start rejects late questions, superseded answers and a replaced policy', async (t) => {
  const { app, rpc, store, taskId, read, bind, request, authorizations } = await draft(t);
  const q = app.contracts.addOpenQuestion({
    taskId,
    blocking: true,
    affectsFields: ['scope'],
    prompt: 'Which files should change?',
    options: [
      { id: 'keep', label: 'Only calc.py', recommended: true },
      { id: 'expand', label: 'Also modify tests', patch: { scopePaths: ['calc.py', 'tests'] } },
    ],
  });
  assert.throws(() => rpc('tasks_draft_start', request), stale);
  const asked = read();
  assert.equal(asked.openQuestion.id, q.id);
  const answer = { ...bind(asked.revision, 'keep'), questionId: q.id, optionId: 'keep' };
  rpc('draft_answer', answer);
  assert.throws(
    () => rpc('draft_answer', { ...answer, idempotencyKey: 'late', optionId: 'expand' }),
    stale,
  );
  const answered = read();
  assert.deepEqual(answered.task.scopePaths, ['calc.py']);
  assert.equal(answered.startAvailability.confirm.available, true);
  // Replace the authorization policy without touching the task or advancing Git.
  const policy = store.get<Policy>('policies', request.projectId)!;
  store.put('policies', request.projectId, { ...policy, version: policy.version + 1, actions: [] });
  assert.throws(
    () => rpc('tasks_draft_start', { ...request, expectedRevision: answered.revision }),
    stale,
  );
  assert.equal(read().task.status, 'DRAFT');
  assert.equal(authorizations(), 0);
});

test('42.3.3 Web start rechecks reviewer evidence even when the draft revision is unchanged', async (t) => {
  const { store, rpc, read, request, authorizations } = await draft(t);
  const registry = new Registry(store);
  registry.observe('reviewer', 'readonly', 'fail', 'fixture lost read-only enforcement');
  assert.throws(() => rpc('tasks_draft_start', request), {
    status: 409,
    code: 'draft_preflight_unavailable',
  });
  const blocked = read();
  assert.equal(blocked.revision, request.expectedRevision);
  assert.equal(blocked.task.status, 'DRAFT');
  assert.equal(authorizations(), 0);
  const reviewer = blocked.readiness.find((item: DraftReadinessItem) => item.gate === 'reviewer');
  assert.deepEqual(reviewer.blocks, ['confirm', 'defaults']);
  assert.ok(reviewer.link);
  registry.observe('reviewer', 'readonly', 'pass', 'fixture reverified read-only enforcement');
  assert.equal(read().startAvailability.confirm.available, true);
  assert.equal(
    rpc('tasks_draft_start', { ...request, idempotencyKey: 'after-fix' }).duplicate,
    false,
  );
  assert.equal(authorizations(), 1);
});

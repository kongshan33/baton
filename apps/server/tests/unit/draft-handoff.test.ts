import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { App } from '../../src/server/app.js';
import type { DraftLookupReply, Principal } from '../../src/server/types.js';
import { Store } from '../../src/store/store.js';

test('42.2.1 and 42.3.3 scope the locator, retain short-code collisions and fence edits', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-draft-handoff-'));
  const store = new Store(join(dir, 'test.sqlite'));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const app = new App(store, dir, () => {
    throw new Error('unexpected launch');
  });
  const p: Principal = { id: 'owner', role: 'owner', projects: ['p'], tokenHash: '' };
  store.put('projects', 'p', { id: 'p', name: 'Demo', repo: dir });
  const call = (method: string, args: Record<string, unknown>, principal = p) =>
    app.dispatch(principal, method, args, 'command_center', 'session');
  const task = app.contracts.submitDraft({
    projectId: 'p',
    goal: 'private goal',
    inputId: 'manual',
    manual: true,
  });
  const taskId = task.id,
    projectId = 'p';
  const before = call('draft_get', { taskId });
  const { handoff, revision } = before;
  const locator = { taskId, projectId, revision };
  assert.deepEqual(call('draft_resolve', locator).handoff, handoff);
  assert.deepEqual(
    [...new URL(handoff.path, 'http://localhost').searchParams.keys()],
    ['project', 'handoff', 'revision'],
  );
  assert.ok(!JSON.stringify(handoff).includes('private'));
  assert.throws(() => call('draft_resolve', locator, { ...p, taskIds: [] }), { status: 403 });
  assert.throws(() => app.dispatch(p, 'draft_resolve', locator, 'cli'), { status: 403 });
  assert.throws(() => app.dispatch(p, 'draft_resolve', locator, 'command_center'), { status: 403 });
  assert.throws(() => call('draft_resolve', { ...locator, target: 'https://invalid.example/' }), {
    status: 400,
  });
  const write = {
    taskId,
    projectId,
    expectedRevision: revision,
    idempotencyKey: 'k',
    patch: { goal: 'updated goal' },
  };
  assert.equal(call('draft_edit', write).duplicate, false);
  assert.equal(call('draft_edit', write).duplicate, true);
  assert.throws(() => call('draft_edit', { ...write, patch: { goal: 'other' } }), {
    status: 409,
    code: 'draft_command_conflict',
  });
  assert.throws(() => call('draft_resolve', locator), {
    status: 409,
    code: 'draft_revision_changed',
  });
  assert.throws(
    () =>
      call('tasks_draft_start', {
        taskId,
        projectId,
        expectedRevision: revision,
        idempotencyKey: 'start',
        mode: 'confirm',
      }),
    { status: 409, code: 'draft_revision_changed' },
  );
  assert.equal(app.task(p, taskId).goal, 'updated goal');
  assert.equal(app.task(p, taskId).status, 'DRAFT');
  assert.equal(store.db.prepare('SELECT count(*) n FROM authorizations').get()?.n, 0);
  for (const id of ['task-11', 'task-46']) store.put('tasks', id, { ...task, id });
  const lookup = (taskIds: string[]) =>
    (
      call('draft_lookup', { projectId, shortId: '04a4' }, { ...p, taskIds }) as DraftLookupReply
    ).matches.map((m) => m.handoff.taskId);
  assert.deepEqual(lookup(['task-11', 'task-46']), ['task-11', 'task-46']);
  assert.deepEqual(lookup(['task-11']), ['task-11']);
  assert.deepEqual(lookup([]), []);

  const prior = call('draft_get', { taskId });
  store.tx(() =>
    store.sql("UPDATE projects SET repo_status = 'unavailable' WHERE id = ?", projectId),
  );
  const offline = call('draft_get', { taskId });
  assert.equal(offline.startFacts.missingIdentity, null);
  assert.notEqual(offline.revision, prior.revision);
  for (const mode of ['confirm', 'defaults']) {
    const gate = offline.startAvailability[mode];
    assert.equal(gate.available, false);
    assert.ok(gate.reasons.some((r: { code: string }) => r.code === 'git_identity_missing'));
  }
});

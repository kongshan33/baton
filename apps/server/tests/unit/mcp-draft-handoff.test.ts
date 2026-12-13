import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { callMcpTool } from '../../src/cli/mcp.js';
import { App } from '../../src/server/app.js';
import type { Principal } from '../../src/server/types.js';
import { Store } from '../../src/store/store.js';
import { proposeTask } from '../../src/workflow/propose.js';
import { draftExamples } from '../fixtures/draft-handoff.js';

const base = 'http://127.0.0.1:4111';
const propose = 'baton_propose_task';
const status = 'baton_task_status';
const proposal = {
  inputId: 'discussion:1',
  title: 'Private title',
  goal: 'Private goal',
  scope: [{ path: 'feature.ts', new: true }],
  acceptance: ['Private criterion'],
  open_questions: [],
  rejected_alternatives: [],
  source: { harness: 'external', session_hint: '' },
};
const lookup = { projectId: 'p', source: 'proposal', inputId: proposal.inputId };

function read(reply: Awaited<ReturnType<typeof callMcpTool>>) {
  assert.equal(reply.isError, false, reply.content[0].text);
  return JSON.parse(reply.content[0].text);
}

test('42.2.1 MCP keeps the original authorized task through merge, timeout and replay', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-mcp-draft-'));
  const store = new Store(join(dir, 'state.db'));
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const app = new App(store, dir, () => {
    throw new Error('unexpected launch');
  });
  store.put('projects', 'p', { id: 'p', name: 'Demo', repo: dir });
  const user: Principal = {
    id: 'user.p',
    role: 'owner',
    identity: 'user',
    channelClass: 'mcp',
    projects: ['p'],
    tokenHash: '',
  };
  const web: Principal = { ...user, id: 'local', channelClass: 'local' };
  const send = async (name: string, args: Record<string, unknown>) =>
    app.dispatch(user, name, args, 'mcp');
  const call = async (name: string, args: Record<string, unknown>) =>
    read(await callMcpTool(base, 'p', name, args, send));
  assert.deepEqual(await call(status, lookup), { found: false, pending: false });
  const created = await call(propose, {
    ...proposal,
    open_questions: [
      {
        target: 'authorization',
        text: 'Allow a new dependency?',
        options: [
          { text: 'Do not install', recommended: true },
          { text: 'Install', recommended: false },
        ],
      },
    ],
    rejected_alternatives: [{ option: 'Rewrite', reason: 'Too broad' }],
  });
  const { taskId, handoff } = created;
  assert.equal(created.merged, false);
  assert.equal(created.status, 'DRAFT');
  assert.equal(handoff.projectId, 'p');
  assert.equal(handoff.taskId, taskId);
  assert.equal(handoff.label, '查看草稿');
  assert.equal(handoff.url, base + handoff.path);
  assert.equal(typeof created.needsYou, 'boolean');
  assert.deepEqual(created.summary, { acceptanceCount: 1, scopePathCount: 1 });
  assert.ok(!JSON.stringify(created).includes('Private'));
  const locator = { taskId, projectId: 'p', revision: handoff.revision };
  const open = (cookie?: string) =>
    app.dispatch(web, 'draft_resolve', locator, 'command_center', cookie);
  assert.throws(() => open(), { status: 403 });
  assert.equal(open('session').handoff.taskId, taskId);
  const view = app.dispatch(
    web,
    'draft_get',
    { taskId, projectId: 'p', expectedRevision: handoff.revision },
    'command_center',
    'session',
  );
  assert.equal(view.openQuestion.prompt, 'Allow a new dependency?');
  assert.equal(view.openQuestion.options[0].label, 'Do not install');
  assert.equal(view.openQuestion.taskId, taskId);
  assert.equal(view.openQuestion.blocking, true);
  assert.deepEqual(view.openQuestion.fixedOptions, []);
  assert.equal(view.decisions[0].kind, 'rejected_alternative');
  assert.equal(view.startAvailability.defaults.available, false);
  const readSource = {
    projectId: 'p',
    taskId,
    expectedRevision: handoff.revision,
    importId: view.importedDiscussion.id,
  };
  const source = () =>
    app.dispatch(web, 'draft_import_read', readSource, 'command_center', 'session');
  assert.match(source().text, /Private goal/);
  assert.throws(() => app.dispatch(user, 'draft_import_read', readSource, 'mcp'), { status: 403 });
  assert.throws(
    () =>
      app.dispatch(
        { ...web, taskIds: [] },
        'draft_import_read',
        readSource,
        'command_center',
        'session',
      ),
    { status: 403 },
  );
  assert.equal(app.task(user, taskId).status, 'DRAFT');
  app.dispatch(
    web,
    'draft_edit',
    {
      projectId: 'p',
      taskId,
      expectedRevision: handoff.revision,
      idempotencyKey: 'edit',
      patch: { goal: 'Confirmed goal' },
    },
    'command_center',
    'session',
  );
  assert.throws(() => open('session'), { status: 409 });
  assert.throws(source, { status: 409 });
  const merge = { ...proposal, inputId: 'discussion:2', draftRef: 'draft:' + taskId };
  let sends = 0;
  const timeout = await callMcpTool(base, 'p', propose, merge, async (name, args) => {
    sends++;
    await send(name, args);
    throw new DOMException('response lost', 'TimeoutError');
  });
  assert.equal(sends, 1);
  assert.equal(timeout.isError, true);
  assert.match(timeout.content[0].text, /baton_task_status.*original inputId/);
  const mergedLookup = { ...lookup, inputId: merge.inputId };
  const progress = await call(status, mergedLookup);
  assert.equal(progress.found, true);
  assert.deepEqual(progress, await call(status, { projectId: 'p', taskId }));
  assert.notEqual(progress.handoff.revision, handoff.revision);
  assert.equal(app.task(user, taskId).goal, 'Confirmed goal');
  assert.ok(app.task(user, taskId).draftSuggestions?.some((s) => s.field === 'goal'));

  store.put('tasks', taskId, { ...app.task(user, taskId), status: 'CANCELLED' });
  const replay = await call(propose, { ...merge, draftRef: 'missing' });
  assert.equal(replay.deduplicated, true);
  assert.equal(replay.merged, true);
  assert.equal(replay.triggerVerify, false);
  assert.equal(replay.status, 'CANCELLED');
  assert.equal(replay.taskId, taskId);
  assert.equal(replay.handoff.label, '查看进度');
  assert.match(replay.handoff.fallback, /已离开草稿/);
  assert.ok(replay.handoff.fallback.includes(taskId));
  assert.deepEqual(replay.handoff, (await call(status, lookup)).handoff);
  assert.deepEqual(replay.handoff, (await call(status, mergedLookup)).handoff);
  for (const denied of [
    { ...user, taskIds: [] },
    { ...user, projects: ['other'] },
    { ...user, identity: 'coordinator' as const },
  ]) {
    assert.throws(() => app.dispatch(denied, status, lookup, 'mcp'), { status: 403 });
    assert.throws(() => app.dispatch(denied, propose, { ...merge, projectId: 'p' }, 'mcp'), {
      status: 403,
    });
  }
  assert.throws(() => app.dispatch(user, status, { ...lookup, source: 'quick' }, 'mcp'), {
    status: 403,
  });
  assert.throws(() => app.dispatch(user, status, { ...lookup, taskId }, 'mcp'), { status: 400 });
  assert.throws(
    () => app.dispatch(user, status, { projectId: 'p', shortId: handoff.shortId }, 'mcp'),
    { status: 400 },
  );
  assert.equal(store.all('tasks').length, 1);
  assert.equal(store.db.prepare('SELECT count(*) n FROM imported_discussions').get()?.n, 2);
  assert.equal(store.db.prepare('SELECT count(*) n FROM authorizations').get()?.n, 0);
  assert.equal(store.all('attempts').length, 0);

  const direct = (taskIds?: string[], inputId = merge.inputId) =>
    proposeTask(store, {
      stateDir: dir,
      repoRoot: dir,
      rawInput: { ...merge, inputId },
      actor: { id: user.id, identity: 'user', via: 'mcp', projectId: 'p', taskIds },
    });
  assert.equal(direct([taskId]).status, 'CANCELLED');
  assert.throws(() => direct([]), { status: 403 });
  assert.throws(() => direct([taskId], 'fresh'), { status: 403 });
  const longId = 'x'.repeat(201);
  assert.throws(() => direct(undefined, longId), { status: 400 });
  assert.equal(store.all('tasks').length, 1);
  const oldKey = 'propose:p:' + longId;
  store.put('submissions', oldKey, { id: oldKey, taskId, merged: true });
  assert.equal(direct(undefined, longId).taskId, taskId);
  const fresh = direct(undefined, 'fresh');
  assert.equal(fresh.unmergedReason, 'not_draft');
  assert.notEqual(fresh.taskId, taskId);
  assert.equal(direct(undefined, 'fresh').unmergedReason, 'not_draft');
});

test('42.2.1 only a canonical local locator can appear in an MCP link', async () => {
  const { found } = draftExamples;
  const { path, shortId } = found.handoff;
  const receipt = (url: string, handoff = found.handoff) =>
    callMcpTool(url, 'p', status, lookup, async () => ({ ...found, handoff }));
  assert.equal(read(await receipt(base + '/')).handoff.url, base + path);
  const unsafe = [
    'https://example.invalid',
    'http://127.1:4111',
    'http://127.0.0.1:0',
    'http://user@127.0.0.1:4111',
    base + '/open',
    base + '/?code=private',
    base + '#fragment',
  ].map((url) => receipt(url));
  for (const target of [
    '//example.invalid',
    'https://example.invalid',
    '/open',
    path + '&target=external',
    path + '#fragment',
    path + '&project=p',
    path.replace('project=p', 'project=q'),
    path.replace('task-1', 'task-2'),
  ])
    unsafe.push(receipt(base, { ...found.handoff, path: target }));
  for (const reply of await Promise.all(unsafe)) {
    const fallback = read(reply).handoff;
    assert.equal(fallback.url, undefined);
    assert.equal(fallback.path, undefined);
    assert.equal(fallback.shortId, shortId);
    assert.match(fallback.fallback, /菜单栏.*项目 p.*多条匹配/);
    assert.ok(fallback.fallback.includes(shortId));
  }
  assert.equal((await receipt(base, { ...found.handoff, projectId: 'q' })).isError, true);
  const mismatch = await callMcpTool(
    base,
    'p',
    status,
    { projectId: 'p', taskId: 'different' },
    async () => found,
  );
  assert.equal(mismatch.isError, true);
  const legacy = { taskId: 'old', status: 'DRAFT', merged: false };
  assert.deepEqual(
    read(await callMcpTool(base, 'p', propose, proposal, async () => legacy)),
    legacy,
  );
});

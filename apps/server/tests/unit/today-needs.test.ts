import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type { InputRequest, Status } from '../../src/domain/types.js';
import {
  handleNeedsYouList,
  projectNeeds,
  resolveNeed,
  visibleNeeds,
} from '../../src/server/needs-you.js';
import { todayRequestKey } from '../../src/server/today-shared.js';
import type { Principal } from '../../src/server/types.js';
import { recordMergeBlock } from '../../src/store/merge-blocks.js';
import { setup } from '../support/helpers.js';

const owner: Principal = { id: 'owner', role: 'owner', tokenHash: '', projects: ['*'] };
const query = (link: string) => new URL(link, 'http://localhost').searchParams;

function inbox(t: TestContext, status: Status = 'DONE') {
  const h = setup();
  t.after(() => h.close());
  const task = (id: string, projectId: string) =>
    h.store.put('tasks', id, { id, projectId, status, goal: id, specVersion: 1 });
  const request = (id: string, extra: Partial<InputRequest> = {}) =>
    h.store.put('requests', id, {
      id,
      taskId: 'blocked',
      question: id,
      createdAt: 10,
      status: 'open',
      answer: null,
      specVersion: 1,
      ...extra,
    });
  for (const id of ['p', 'private']) {
    h.store.put('projects', id, { id, name: id, repo: h.dir + '/' + id });
  }
  task('blocked', 'p');
  return { h, task, request, items: () => projectNeeds(h.store, owner, 'p') };
}

for (const status of ['DONE', 'WAITING_INPUT'] as const) {
  test(`42.4.1 ${status} keeps each original request across pages, restart and partial resolution`, (t) => {
    const { h, request, items } = inbox(t, status);
    request('r2', { kind: 'acceptance' });
    request('r1');
    request('old', { status: 'superseded' });
    const all = items();
    assert.deepEqual(
      all.map((n) => [n.requestId, n.kind]),
      [
        ['r1', 'question'],
        ['r2', 'human_acceptance'],
      ],
    );
    const [first, second] = all;
    assert.notEqual(first.itemId, second.itemId);
    assert.equal(query(first.link).get('running'), 'blocked');
    assert.equal(query(second.link).get('report'), 'blocked');
    const page = handleNeedsYouList(h.store, owner, { projectId: 'p', limit: 1 });
    assert.deepEqual(page.items, [first]);
    assert.ok(page.nextCursor);
    h.restart();
    assert.deepEqual(
      handleNeedsYouList(h.store, owner, { projectId: 'p', cursor: page.nextCursor }),
      {
        items: [second],
        nextCursor: null,
      },
    );
    assert.deepEqual(visibleNeeds(h.store, owner), all);
    const resolve = (id: string, link: string) =>
      resolveNeed(h.store, owner, 'p', 'blocked', id, query(link));
    assert.equal(resolve(second.itemId, second.link), second.link);
    assert.equal(resolve('r2', '/?project=p'), second.link);
    assert.equal(resolve('task:blocked', '/?project=p&requestId=r1'), first.link);
    request('r1', { status: 'answered' });
    assert.deepEqual(items().map(todayRequestKey), [todayRequestKey(second)]);
    assert.equal(query(resolve(first.itemId, first.link)).get('needKind'), 'expired');
    assert.equal(
      query(resolve('task:blocked', '/?project=p&requestId=r1')).get('needKind'),
      'expired',
    );
    assert.equal(resolve(second.itemId, second.link), second.link);
  });
}

test('42.4.1 answering the first task notice leaves the next request and the scoped audit intact', (t) => {
  const { h, request, items } = inbox(t, 'WAITING_INPUT');
  request('r1');
  const [first] = items();
  assert.equal(first.itemId, 'task:blocked');
  request('r2', { meta: { action: 'retry_routing', decisionId: 'd1', reason: 'no_eligible' } });
  const all = items();
  assert.deepEqual(
    all.find((n) => n.requestId === 'r1'),
    first,
  );
  const second = all.find((n) => n.requestId === 'r2')!;
  request('r1', { status: 'answered' });
  assert.deepEqual(items(), [second]);
  const expired = resolveNeed(h.store, owner, 'p', 'blocked', first.itemId, query(first.link));
  assert.equal(query(expired).get('needKind'), 'expired');
  h.store.sql("INSERT INTO green_samples VALUES ('blocked','p','c1',1,0)");
  const scoped = { ...owner, projects: ['p'], taskIds: ['blocked'] };
  assert.deepEqual(
    visibleNeeds(h.store, scoped).map((n) => n.kind),
    ['green_sample', 'question'],
  );
  assert.deepEqual(visibleNeeds(h.store, { ...scoped, taskIds: [] }), []);
});

test('42.4.1 the project projection has no needs_you_list page cap', (t) => {
  const { h, request, items } = inbox(t);
  h.store.tx(() => {
    for (let n = 0; n < 501; n++) request('id-' + n);
  });
  const all = items();
  const page = handleNeedsYouList(h.store, owner, { limit: 1000 });
  assert.equal(all.length, 501);
  assert.equal(page.items.length, 500);
  assert.ok(page.nextCursor);
  const next = handleNeedsYouList(h.store, owner, { cursor: page.nextCursor });
  assert.deepEqual([...page.items, ...next.items], all);
  assert.equal(next.nextCursor, null);
});

test('42.4.1 draft questions, routing retries and project notices are scoped before paging', (t) => {
  const { h, task, request, items } = inbox(t, 'DRAFT');
  const { store } = h;
  task('hidden', 'private');
  request('private-id', { taskId: 'hidden' });
  task('route', 'p');
  request('retry', {
    taskId: 'route',
    meta: { action: 'retry_routing', decisionId: 'd1', reason: 'no_eligible' },
  });
  store.sql("UPDATE projects SET repo_status='unavailable' WHERE id='p'");
  for (const id of ['q2', 'q1']) {
    store.sql(
      "INSERT INTO open_questions(id,task_id,blocking,state,spec_version,created_at,doc) VALUES (?,'blocked',1,'open',1,2,?)",
      id,
      JSON.stringify({ text: 'ask ' + id }),
    );
  }
  const [notice, q1, q2, retry] = items();
  assert.equal(notice.kind, 'repo_unavailable');
  assert.deepEqual([q1.summary, q2.summary], ['ask q1', 'ask q2']);
  assert.equal(query(q2.link).get('draft'), 'blocked');
  assert.equal(query(q2.link).get('requestId'), 'q2');
  assert.equal(retry.itemId, 'task:route');
  assert.equal(query(retry.link).get('decisionId'), 'd1');
  const scoped = { ...owner, projects: ['p'], taskIds: ['blocked'] };
  assert.deepEqual(visibleNeeds(store, scoped), [q1, q2]);
  assert.deepEqual(handleNeedsYouList(store, scoped, { projectId: 'p', limit: 1 }).items, [q1]);
  assert.deepEqual(projectNeeds(store, { ...scoped, taskIds: [] }, 'p'), []);
  assert.throws(() => handleNeedsYouList(store, scoped, {}), { status: 403 });
  assert.throws(() => projectNeeds(store, scoped, 'private'), { status: 403 });
  assert.throws(() => resolveNeed(store, scoped, 'p', 'route', retry.itemId, query(retry.link)), {
    status: 403,
  });
  assert.throws(() => handleNeedsYouList(store, owner, { cursor: 'broken' }), { status: 400 });
});

test('42.4.1 scoped unknown delivery stays unavailable and an I1 generation survives other needs', (t) => {
  const { h, request, items } = inbox(t);
  const { store } = h;
  store.sql(`INSERT INTO merge_entries(id,project_id,task_id,candidate_id,position,state,
    idempotency_key,target_branch,created_at,updated_at,push_error)
    VALUES ('e1','p','blocked','c',1,'queued','key','main',1,1,'unconfirmed')`);
  assert.throws(items, { status: 503 });
  assert.throws(() => handleNeedsYouList(store, owner, {}), { status: 503 });
  assert.deepEqual(visibleNeeds(store, { ...owner, taskIds: [] }), []);
  store.sql("UPDATE merge_entries SET push_error=NULL WHERE id='e1'");
  request('r1');
  const block = (reason: 'target_missing' | 'identity_missing') =>
    store.tx(() =>
      recordMergeBlock(store, {
        entryId: 'e1',
        projectId: 'p',
        now: 2,
        expectedHead: null,
        operationId: null,
        reason,
      }),
    );
  block('target_missing');
  const [first, other] = items();
  assert.equal(first.itemId, 'merge:e1:1');
  assert.equal(other.requestId, 'r1');
  const resolve = () => resolveNeed(store, owner, 'p', 'blocked', first.itemId, query(first.link));
  assert.equal(resolve(), first.link);
  block('identity_missing');
  assert.equal(items()[0].itemId, 'merge:e1:2');
  assert.equal(query(resolve()).get('needKind'), 'expired');
});

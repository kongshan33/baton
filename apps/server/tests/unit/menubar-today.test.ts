import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { menubarStatus } from '../../src/server/menubar-status.js';
import {
  paginateToday,
  todayObjectKey,
  todayRequestKey,
  type TodayProvider,
} from '../../src/server/today-shared.js';
import { ApiError, type Principal, type TodayRows } from '../../src/server/types.js';
import { Store } from '../../src/store/store.js';
import { exampleRows, expectedCounts, expired } from '../fixtures/today.js';

const owner: Principal = { id: 'user.local', role: 'owner', projects: ['p'], tokenHash: '' };
const empty = (): TodayRows => ({
  decisions: [],
  acceptance: [],
  processing: [],
  drafts: [],
  saved: [],
});

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'baton-menu-today-'));
  const store = new Store(join(dir, 'state.db'));
  t.after(() => {
    if (store.db.isOpen) store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  for (const id of ['p', 'other', 'removing'])
    store.put('projects', id, { id, name: id, repo: join(dir, id) });
  store.sql("UPDATE projects SET lifecycle='removing' WHERE id='removing'");
  return store;
}

test('42.4.2 menu sums all authorized pages by open request and result, not by card or run', (t) => {
  const store = fixture(t);
  const rows = exampleRows();
  const other = empty();
  const notice = rows.decisions[1].requests[0];
  for (let i = 0; i < 21; i++) {
    const itemId = 'notice-' + i;
    const item = {
      ...notice,
      projectId: 'other',
      itemId,
      link: '/?project=other&itemId=' + itemId,
    };
    other.decisions.push({
      ...rows.decisions[1],
      projectId: item.projectId,
      key: todayObjectKey(item.projectId, null, itemId),
      path: item.link,
      requests: [{ ...item, view: { ...item.view, key: todayRequestKey(item), allowed: [] } }],
    });
  }
  const account = { ...owner, projects: ['*'] };
  const visited: string[] = [];
  const provider: TodayProvider = (db, principal, id, options) => {
    assert.equal(db, store);
    assert.equal(principal, account);
    assert.deepEqual(options, { now: 42, canWrite: false });
    visited.push(id);
    return id === 'p' ? rows : other;
  };
  const runs = [
    { projectId: 'p', id: 'active' },
    { projectId: 'p', id: 'trial:1' },
    { projectId: 'other', id: 'deps:cache' },
    { projectId: 'removing', id: 'gone' },
  ];
  const { body } = menubarStatus(store, account, runs, true, provider, 42);
  assert.deepEqual(visited.sort(), ['other', 'p']);
  assert.equal(body.activeRuns, 3);
  assert.equal(body.draining, true);
  assert.equal(body.needsYou, 24);
  assert.equal(body.awaitingAcceptance, 2);
  assert.equal(body.today?.scope, 'account');
  const p = body.today.projects.find((project) => project.projectId === 'p');
  assert.deepEqual(p?.counts, expectedCounts);
  assert.equal(p?.snapshotId, paginateToday(account, rows, { projectId: 'p' }).snapshotId);
  const scoped = menubarStatus(store, owner, runs, false, (_db, _p, id) => {
    assert.equal(id, 'p');
    return rows;
  });
  assert.equal(scoped.body.needsYou, expectedCounts.decisions);
  assert.equal(scoped.body.awaitingAcceptance, expectedCounts.acceptance);
  assert.equal(scoped.body.activeRuns, 2);
  assert.deepEqual(
    scoped.body.today?.projects.map((project) => project.projectId),
    ['p'],
  );
  assert.ok(!JSON.stringify(scoped.body).includes(rows.decisions[0].title));
});

test('42.4.1 menu revalidates equal totals when the request, report or access changes', (t) => {
  const store = fixture(t);
  const rows = exampleRows();
  const menu = (principal = owner, now = 1) =>
    menubarStatus(store, principal, [], false, () => rows, now);
  const first = menu();
  assert.equal(first.etag, menu(owner, 2).etag);
  const [request] = rows.decisions[0].requests;
  const replacement = { ...request, itemId: 'r3', requestId: 'r3' };
  replacement.view = { ...request.view, key: todayRequestKey(replacement) };
  rows.decisions[0].requests[0] = replacement;
  const changed = menu();
  assert.equal(changed.body.needsYou, first.body.needsYou);
  assert.notEqual(changed.etag, first.etag);
  const candidate = rows.acceptance[0];
  assert.equal(candidate.kind, 'candidate');
  candidate.locator = expired;
  const moved = menu();
  assert.equal(moved.body.awaitingAcceptance, changed.body.awaitingAcceptance);
  assert.notEqual(moved.etag, changed.etag);
  assert.notEqual(menu({ ...owner, generation: 2 }).etag, moved.etag);
  assert.throws(() => menu({ ...owner, taskIds: ['blocked'] }), { status: 403 });
  const revoked = { ...owner, projects: ['gone'] };
  const hidden = menu(revoked);
  assert.deepEqual(hidden.body.today?.projects, []);
  assert.equal(hidden.body.needsYou, 0);
  assert.equal(hidden.body.awaitingAcceptance, 0);
  assert.notEqual(hidden.etag, menu({ ...revoked, id: 'another' }).etag);
  assert.notEqual(hidden.etag, menu({ ...revoked, generation: 2 }).etag);
  assert.notEqual(hidden.etag, menu({ ...revoked, taskIds: [] }).etag);
});

test('42.4.2 task restrictions include only matching workers and visible results', (t) => {
  const store = fixture(t);
  store.put('tasks', 'done', { id: 'done', projectId: 'p', status: 'DONE' });
  store.sql(
    `INSERT INTO operations(id,task_id,owner,resource,step,doc,state,created_at)
     VALUES ('op','done','merge:e','target','push','{}','pending',1)`,
  );
  const runs = [
    { projectId: 'p', id: 'done' },
    { projectId: 'p', id: 'merge:e', runId: 'op' },
    { projectId: 'p', id: 'merge:other', runId: 'op' },
    { projectId: 'p', taskId: 'hidden' },
    { projectId: 'p', id: 'trial:1' },
    { projectId: 'other', id: 'done' },
  ];
  const provider: TodayProvider = (_db, principal) => {
    const rows = empty();
    if (principal.taskIds?.includes('done')) rows.acceptance.push(exampleRows().acceptance[0]);
    return rows;
  };
  const menu = (taskIds: string[]) =>
    menubarStatus(store, { ...owner, taskIds }, runs, false, provider);
  const allowed = menu(['done']);
  assert.equal(allowed.body.activeRuns, 2);
  assert.equal(allowed.body.awaitingAcceptance, 1);
  const denied = menu([]);
  assert.equal(denied.body.activeRuns, 0);
  assert.equal(denied.body.awaitingAcceptance, 0);
  assert.notEqual(allowed.etag, denied.etag);
});

test('42.4.2 legacy status omits result counts and unavailable snapshots never imply zero', (t) => {
  const store = fixture(t);
  const legacy = menubarStatus(store, owner, [], false);
  assert.deepEqual(legacy.body, { running: true, activeRuns: 0, needsYou: 0, draining: false });
  const current = menubarStatus(store, owner, [], false, empty);
  assert.equal(current.body.awaitingAcceptance, 0);
  assert.notEqual(legacy.etag, current.etag);
  const run = (id: string) => menubarStatus(store, owner, [{ projectId: 'p', id }], false, empty);
  assert.notEqual(run('trial:1').etag, run('trial:2').etag);
  store.sql("UPDATE projects SET lifecycle='removing' WHERE id='p'");
  assert.notEqual(legacy.etag, menubarStatus(store, owner, [], false).etag);
  assert.notEqual(current.etag, menubarStatus(store, owner, [], false, empty).etag);
  store.sql("UPDATE projects SET lifecycle='active' WHERE id='p'");
  const unavailable = () => {
    throw new ApiError(503, 'merge reconciliation pending');
  };
  assert.throws(() => menubarStatus(store, owner, [], false, unavailable), { status: 503 });
  store.close();
  assert.throws(() => menubarStatus(store, owner, [], false, empty), { status: 503 });
});

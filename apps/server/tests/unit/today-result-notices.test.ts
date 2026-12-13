import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import {
  classifyEventCategory,
  computeNoticeId,
  listNotices,
  Notifier,
  resolveNoticeTarget,
  setNotificationRule,
  type NotifyEventInput,
} from '../../src/server/notify.js';
import { reportTarget, type TodayNoticeProvider } from '../../src/server/today-shared.js';
import type { Principal, TodayNoticeTarget } from '../../src/server/types.js';
import { Store } from '../../src/store/store.js';
import { expired, locator, target, withdrawn } from '../fixtures/today.js';

const owner: Principal = { id: 'user.local', role: 'owner', projects: ['p'], tokenHash: '' };
const { projectId, taskId } = locator;
const input: NotifyEventInput = {
  sourceEventId: 'core:7',
  eventKind: 'task.completed',
  projectId,
  taskId,
  projectName: '/private/repo',
  summary: 'private goal and paths',
};

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'baton-result-notice-'));
  const path = join(dir, 'db');
  let store = new Store(path);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  store.put('projects', projectId, { id: projectId, name: 'Demo', repo: dir });
  const task = {
    id: taskId,
    projectId,
    version: 5,
    specVersion: locator.specVersion,
    status: 'DONE',
    goal: input.summary,
  };
  store.put('tasks', taskId, task);
  setNotificationRule(store, 'completed', { desktop: true });
  let current: TodayNoticeTarget | null = target;
  const calls: string[] = [];
  const provider: TodayNoticeProvider = (db, source, now) => {
    assert.equal(db, store);
    assert.equal(source.projectId, projectId);
    assert.equal(source.taskId, taskId);
    assert.equal(now, 100);
    calls.push(source.sourceEventId);
    return current;
  };
  const open = () => new Notifier(store, () => 100, provider);
  let notifier = open();
  return {
    task,
    calls,
    get notifier() {
      return notifier;
    },
    get store() {
      return store;
    },
    set(value: TodayNoticeTarget | null) {
      current = value;
    },
    restart() {
      store.close();
      store = new Store(path);
      notifier = open();
    },
    prepare() {
      const [inApp, desktop] = notifier.notify(input);
      assert.deepEqual(inApp.result, target);
      assert.deepEqual(desktop.result, target);
      const prepared = notifier.prepareDesktopDelivery(desktop.noticeId);
      assert.ok(prepared?.ok);
      return prepared.payload;
    },
  };
}

function expectExpired(path: string) {
  const params = new URLSearchParams(path.slice(2));
  assert.equal(params.get('view'), 'needs');
  assert.equal(params.get('needKind'), 'expired');
  assert.ok(!params.has('report') && !params.has('candidate') && !params.has('running'));
}

test('42.4.2 an original completion survives restart and replay without a second banner', (t) => {
  const f = fixture(t);
  assert.equal(classifyEventCategory('task.completed'), 'completed');
  const payload = f.prepare();
  assert.equal(payload.target, reportTarget(locator));
  assert.equal(payload.itemId, locator.candidateId);
  assert.doesNotMatch(JSON.stringify(payload), /private|goal|workspace|\/repo|authorization/);
  assert.equal(payload.noticeId, computeNoticeId(input.sourceEventId, 'desktop'));
  assert.ok(f.notifier.canStreamDesktopNotice(owner, payload));
  assert.equal(
    f.notifier.canStreamDesktopNotice(owner, { ...payload, target: '/?project=p&report=done' }),
    false,
  );
  f.restart();
  const replay = f.notifier.notify({ ...input, eventKind: 'task.done', sourceEventId: 'core:9' });
  assert.equal(replay[1].noticeId, payload.noticeId);
  assert.equal(replay[1].sourceEventId, input.sourceEventId);
  assert.equal(listNotices(f.store).length, 2);
  assert.equal(f.notifier.prepareDesktopDelivery(payload.noticeId), null);
  assert.equal(f.notifier.resolveResultNotice(owner, payload), target.path);
  assert.equal(f.calls.at(-1), 'core:7');
  f.notifier.recordReceipt(payload.noticeId, 'desktop', { status: 'sent' }, 110, owner);
  assert.equal(
    f.notifier.recordReceipt(payload.noticeId, 'desktop', { status: 'failed' }, 111, owner).state,
    'sent',
  );
  assert.equal(f.notifier.canStreamDesktopNotice(owner, payload), false);
  assert.equal(
    f.notifier.resolveResultNotice(owner, { projectId, taskId, target: target.path }),
    target.path,
  );
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM today_views').get()?.n, 0);
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM merge_entries').get()?.n, 0);
});

test('42.4.2 missing, forged or expired versions cannot follow a newer report', (t) => {
  const f = fixture(t);
  const payload = f.prepare();
  for (const path of [
    undefined,
    '/?project=p&report=done',
    target.path + '&report=done',
    target.path + '&action=merge',
    reportTarget(expired),
    '//invalid.example',
  ]) {
    expectExpired(f.notifier.resolveResultNotice(owner, { ...payload, target: path }));
  }
  expectExpired(f.notifier.resolveResultNotice(owner, { ...payload, itemId: 'replacement' }));
  expectExpired(f.notifier.resolveResultNotice(owner, { ...payload, noticeId: 'another' }));
  expectExpired(
    resolveNoticeTarget(f.store, { projectId, taskId, category: 'completed', todoId: null }).target,
  );
  const desktop = listNotices(f.store).find((d) => d.channel === 'desktop')!;
  expectExpired(resolveNoticeTarget(f.store, desktop).target);
  for (const changed of [expired, withdrawn]) {
    f.set({
      ...target,
      resultVersion: changed.resultVersion,
      reportVersion: changed.reportVersion,
      path: reportTarget(changed),
    });
    assert.equal(f.notifier.canStreamDesktopNotice(owner, payload), false);
    expectExpired(f.notifier.resolveResultNotice(owner, payload));
    expectExpired(
      f.notifier.resolveResultNotice(owner, { projectId, taskId, target: target.path }),
    );
    f.notifier.notify(input);
    assert.equal(listNotices(f.store).length, 2);
  }
  const next = f.notifier.notify({ ...input, sourceEventId: 'core:10' });
  assert.notEqual(next[1].noticeId, payload.noticeId);
  assert.equal(next[1].result?.resultVersion, withdrawn.resultVersion);
  f.set(null);
  assert.deepEqual(f.notifier.prepareDesktopDelivery(next[1].noticeId), {
    ok: false,
    suppressedReason: 'result_expired',
  });
  assert.equal(
    f.notifier.deliver(next[0].noticeId, 'in_app', () => assert.fail('stale')).state,
    'suppressed',
  );
});

test('42.4.2 result binding fails closed without evidence or permission', (t) => {
  const f = fixture(t);
  assert.deepEqual(new Notifier(f.store).notify(input), []);
  for (const invalid of [
    null,
    { ...target, projectId: 'other' },
    { ...target, itemId: 'other' },
    { ...target, path: target.path + '&code=private' },
  ]) {
    f.set(invalid);
    assert.deepEqual(f.notifier.notify(input), []);
  }
  f.set(target);
  const payload = f.prepare();
  const before = f.calls.length;
  for (const limited of [
    { ...owner, projects: [] },
    { ...owner, taskIds: [] },
  ]) {
    assert.equal(f.notifier.canStreamDesktopNotice(limited, payload), false);
    assert.deepEqual(listNotices(f.store, { principal: limited }), []);
    assert.throws(() => f.notifier.resolveResultNotice(limited, payload), { status: 403 });
    assert.throws(
      () => f.notifier.recordReceipt(payload.noticeId, 'desktop', { status: 'sent' }, 100, limited),
      { status: 403 },
    );
  }
  assert.equal(f.calls.length, before);
  const mcp = { ...owner, channelClass: 'mcp' as const };
  assert.equal(f.notifier.canStreamDesktopNotice(mcp, payload), false);
  assert.throws(() => f.notifier.resolveResultNotice(mcp, payload), { status: 403 });
  f.store.sql("UPDATE projects SET lifecycle='removing' WHERE id=?", projectId);
  expectExpired(f.notifier.resolveResultNotice(owner, payload));
  assert.equal(f.notifier.canStreamDesktopNotice(owner, payload), false);
});

test('42.4.2 settings, timeout and subsequent reconnect do not reissue a result', (t) => {
  const f = fixture(t);
  setNotificationRule(f.store, 'completed', { desktop: false });
  assert.deepEqual(
    f.notifier.notify(input).map((d) => d.channel),
    ['in_app'],
  );
  setNotificationRule(f.store, 'completed', { desktop: true });
  assert.deepEqual(
    f.notifier.notify({ ...input, sourceEventId: 'core:8' }).map((d) => d.channel),
    ['in_app'],
  );
  f.set({
    ...target,
    resultVersion: withdrawn.resultVersion,
    reportVersion: withdrawn.reportVersion,
    path: reportTarget(withdrawn),
  });
  const [, desktop] = f.notifier.notify({ ...input, sourceEventId: 'core:9' });
  const sent = f.notifier.prepareDesktopDelivery(desktop.noticeId);
  assert.ok(sent?.ok);
  setNotificationRule(f.store, 'completed', { desktop: false });
  assert.equal(f.notifier.canStreamDesktopNotice(owner, sent.payload), false);
  f.notifier.reconcileTimeouts(40000);
  f.restart();
  setNotificationRule(f.store, 'completed', { desktop: true });
  assert.equal(f.notifier.prepareDesktopDelivery(desktop.noticeId), null);
  assert.equal(f.notifier.canStreamDesktopNotice(owner, sent.payload), false);
});

test('42.4.2 a request keeps its notification across cursors and a replacement gets its own', (t) => {
  const f = fixture(t);
  f.store.put('tasks', taskId, { ...f.task, status: 'WAITING_INPUT', statusChangedAt: 10 });
  const req = {
    id: 'r1',
    taskId,
    question: 'private question',
    answer: null,
    status: 'open',
    specVersion: 2,
    kind: 'question',
  };
  f.store.put('requests', req.id, req);
  const event = { ...input, eventKind: 'input.requested', todoId: req.id };
  const [, desktop] = f.notifier.notify(event);
  const prepared = f.notifier.prepareDesktopDelivery(desktop.noticeId);
  assert.ok(prepared?.ok);
  assert.match(prepared.payload.target, /requestId=r1/);
  assert.doesNotMatch(prepared.payload.body, /private/);
  f.restart();
  const [, duplicate] = f.notifier.notify({ ...event, sourceEventId: 'core:8' });
  assert.equal(duplicate.noticeId, desktop.noticeId);
  assert.equal(f.notifier.prepareDesktopDelivery(duplicate.noticeId), null);
  f.store.put('requests', req.id, { ...req, status: 'answered' });
  f.store.put('requests', 'r2', { ...req, id: 'r2' });
  assert.equal(f.notifier.canStreamDesktopNotice(owner, prepared.payload), false);
  expectExpired(resolveNoticeTarget(f.store, desktop).target);
  const [, replacement] = f.notifier.notify({ ...event, sourceEventId: 'core:9', todoId: 'r2' });
  assert.notEqual(replacement.noticeId, desktop.noticeId);
  assert.match(replacement.requestPath!, /requestId=r2/);
});

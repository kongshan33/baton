import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { App } from '../../src/server/app.js';
import { menubarStatus } from '../../src/server/menubar-status.js';
import { handleNeedsYouList, needTarget, resolveNeed } from '../../src/server/needs-you.js';
import {
  listNotices,
  resolveNoticeTarget,
  setNotificationRule,
  type DesktopNoticePayload,
} from '../../src/server/notify.js';
import type { Principal } from '../../src/server/types.js';
import { clearMergeBlock, recordMergeBlock } from '../../src/store/merge-blocks.js';
import { Store } from '../../src/store/store.js';
import { mergeRecoveryExamples } from '../fixtures/merge-recovery.js';

const { notice, missingTarget, missingIdentity } = mergeRecoveryExamples;
const { projectId, taskId } = notice;
const { entryId } = notice.mergeBlock;
const owner: Principal = { id: 'owner', role: 'owner', projects: ['*'], tokenHash: '' };
const query = (link: string) => new URL(link, 'http://localhost').searchParams;
const event = (todoId: string) => ({
  projectId,
  taskId,
  sourceEventId: 'core:1',
  eventKind: 'merge_blocked',
  projectName: 'untrusted',
  summary: 'private task details',
  todoId,
});

function expired(path: string) {
  const params = query(path);
  assert.equal(params.get('view'), 'needs');
  assert.equal(params.get('needKind'), 'expired');
  for (const key of ['entry', 'generation', 'report', 'running', 'draft'])
    assert.ok(!params.has(key));
}

// Seed only the controller facts. Queue discovery and automatic dispatch belong to the I1 entry test.
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'baton-merge-notices-'));
  const path = join(dir, 'control.sqlite');
  const open = () =>
    new App(new Store(path), dir, () => {
      throw new Error('unexpected driver');
    });
  let app = open();
  t.after(() => {
    app.store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  app.store.put('projects', projectId, {
    id: projectId,
    name: notice.projectName,
    repo: join(dir, 'repo'),
  });
  app.store.put('tasks', taskId, {
    id: taskId,
    projectId,
    status: 'DONE',
    goal: 'private task details',
    version: 3,
    specVersion: 1,
  });
  app.store.sql(
    `INSERT INTO merge_entries(id,project_id,task_id,candidate_id,position,state,
      idempotency_key,target_branch,created_at,updated_at)
      VALUES (?,?,?,'candidate',1,'queued','key','main',1,1)`,
    entryId,
    projectId,
    taskId,
  );
  return {
    get app() {
      return app;
    },
    get store() {
      return app.store;
    },
    restart() {
      app.store.close();
      app = open();
    },
    block(block: typeof notice.mergeBlock) {
      return app.store.tx(() =>
        recordMergeBlock(app.store, {
          ...block,
          projectId,
          now: block.firstSeen,
        }),
      );
    },
    items: (p = owner) => handleNeedsYouList(app.store, p, { projectId }).items,
    menu: (p = owner) => menubarStatus(app.store, p, [], false),
    desktop: () =>
      app
        .serviceEvents(owner)
        .filter((e) => e.kind === 'notice.deliver') as unknown as DesktopNoticePayload[],
  };
}

test('42.1.2 restart and event replay keep one item per generation and one notice per channel', (t) => {
  const f = fixture(t);
  const first = missingTarget.block!;
  f.block(first);
  const menu = f.menu();
  assert.equal(menu.body.needsYou, 1);
  const input = event('merge:e1:1');
  const initial = f.app.dispatchNotice(input);
  const [payload] = f.desktop();
  assert.equal(payload.itemId, input.todoId);
  assert.equal(payload.target, needTarget(f.items()[0]));
  assert.equal(f.app.resolveExchangeTarget(owner, payload).redirectTo, payload.target);
  assert.match(payload.body, /^\[Demo\].*目标/);
  assert.doesNotMatch(
    JSON.stringify(payload),
    /private|untrusted|targetRef|expectedHead|operationId|allowedActions/,
  );
  f.restart();
  assert.equal(f.block({ ...first, firstSeen: 1234 }).changed, false);
  const replay = f.app.dispatchNotice({ ...input, sourceEventId: 'core:2' });
  assert.deepEqual(
    replay.map((d) => d.noticeId),
    initial.map((d) => d.noticeId),
  );
  assert.equal(listNotices(f.store).length, 2);
  assert.equal(f.desktop().length, 1);
  assert.equal(f.items().length, 1);
  assert.deepEqual(f.items()[0].mergeBlock, first);
  assert.equal(f.menu().etag, menu.etag);

  f.block(missingIdentity.block!);
  const items = f.items();
  assert.equal(items.length, 1);
  assert.equal(items[0].itemId, notice.itemId);
  assert.equal(items[0].createdAt, notice.createdAt);
  assert.deepEqual(items[0].mergeBlock, notice.mergeBlock);
  assert.equal(f.menu().body.needsYou, 1);
  assert.notEqual(f.menu().etag, menu.etag);
  assert.equal(f.app.notifier.canStreamDesktopNotice(owner, payload), false);
  expired(f.app.resolveExchangeTarget(owner, payload).redirectTo);
  expired(resolveNoticeTarget(f.store, initial[0]).target);
  assert.deepEqual(f.app.dispatchNotice(input), []);
  f.app.dispatchNotice(event(notice.itemId));
  const second = f.desktop().find((n) => n.itemId === notice.itemId)!;
  assert.notEqual(second.noticeId, payload.noticeId);
  assert.match(second.body, /Git/);
  assert.equal(f.app.resolveExchangeTarget(owner, second).redirectTo, second.target);
  f.store.tx(() => clearMergeBlock(f.store, { projectId, entryId, generation: 2, now: 3000 }));
  assert.equal(f.menu().body.needsYou, 0);
  expired(f.app.resolveExchangeTarget(owner, second).redirectTo);
  f.block({ ...notice.mergeBlock, firstSeen: 4000 });
  assert.equal(f.items()[0].itemId, 'merge:e1:3');
  expired(f.app.resolveExchangeTarget(owner, second).redirectTo);
});

test('42.1.2 merge links require the complete original locator and cannot inherit a new target', (t) => {
  const f = fixture(t);
  f.block(missingTarget.block!);
  f.block(notice.mergeBlock);
  const target = needTarget({ ...notice, link: '/?view=tasks&action=withdraw&code=untrusted' });
  expired(needTarget({ ...notice, itemId: 'merge:e1:1' }));
  assert.deepEqual(f.app.dispatchNotice({ ...event(notice.itemId), taskId: 'other' }), []);
  assert.deepEqual(f.app.dispatchNotice({ ...event(notice.itemId), projectId: 'other' }), []);
  assert.deepEqual(f.app.dispatchNotice(event('')), []);
  assert.equal(listNotices(f.store).length, 0);
  const resolve = (params: URLSearchParams, task = taskId) =>
    resolveNeed(f.store, owner, projectId, task, notice.itemId, params);
  assert.equal(resolve(query(notice.link)), target);
  assert.doesNotMatch(target, /action|code|withdraw/);
  expired(resolve(query(target), ''));
  expired(resolve(query(target), 'other'));
  for (const key of ['project', 'view', 'entry', 'itemId', 'generation']) {
    const params = query(target);
    params.delete(key);
    expired(resolve(params));
    params.set(key, 'other');
    expired(resolve(params));
    params.set(key, query(target).get(key)!);
    params.append(key, 'other');
    expired(resolve(params));
  }
  expired(resolve(query(target + '&requestId=unrelated')));
  assert.equal(
    query(
      resolveNoticeTarget(f.store, { projectId, taskId, todoId: null, category: 'needs_you' })
        .target,
    ).has('entry'),
    false,
  );
});

test('42.1.2 only an active block may notify for a DONE task and stale queued channels are suppressed', (t) => {
  const f = fixture(t);
  f.block(missingTarget.block!);
  const notifier = f.app.notifier;
  const [app, desktop] = notifier.notify(event('merge:e1:1'));
  f.block(notice.mergeBlock);
  assert.equal(
    notifier.deliver(app.noticeId, 'in_app', () => assert.fail('stale')).state,
    'suppressed',
  );
  assert.deepEqual(notifier.prepareDesktopDelivery(desktop.noticeId), {
    ok: false,
    suppressedReason: 'merge_block_expired',
  });
  const [ordinary] = notifier.notify({ ...event('other'), eventKind: 'input.requested' });
  assert.equal(
    notifier.deliver(ordinary.noticeId, 'in_app', () => assert.fail('terminal')).suppressedReason,
    'task_terminal',
  );
  assert.equal(f.items()[0].itemId, notice.itemId);
});

test('42.1.2 revoked project or task access hides counts, notices, links and receipts', (t) => {
  const f = fixture(t);
  f.block(missingTarget.block!);
  f.app.dispatchNotice(event('merge:e1:1'));
  const [payload] = f.desktop();
  assert.equal(f.app.notifier.canStreamDesktopNotice(owner, payload), true);
  const scoped = { ...owner, taskIds: [taskId] };
  assert.equal(
    menubarStatus(
      f.store,
      scoped,
      [
        { projectId, id: taskId },
        { projectId, id: 'other' },
      ],
      false,
    ).body.activeRuns,
    1,
  );
  for (const p of [
    { ...owner, projects: ['other'] },
    { ...owner, taskIds: [] },
  ]) {
    const menu = menubarStatus(f.store, p, [{ projectId, id: taskId }], false);
    assert.equal(menu.body.needsYou, 0);
    assert.equal(menu.body.activeRuns, 0);
    assert.deepEqual(listNotices(f.store, { principal: p }), []);
    assert.equal(f.app.notifier.canStreamDesktopNotice(p, payload), false);
    assert.throws(() => f.app.resolveExchangeTarget(p, payload), { status: 403 });
    assert.throws(
      () =>
        f.app.notifier.recordReceipt(
          payload.noticeId,
          'desktop',
          { status: 'sent' },
          Date.now(),
          p,
        ),
      { status: 403 },
    );
  }
  assert.throws(() => f.items({ ...owner, projects: ['other'] }), { status: 403 });
  assert.deepEqual(f.items({ ...owner, taskIds: [] }), []);
  assert.equal(f.app.notifier.canStreamDesktopNotice(owner, payload), true);
});

test('42.1.2 denied, disabled and unacknowledged desktop notices leave the in-app item intact', (t) => {
  const f = fixture(t);
  f.block(missingTarget.block!);
  f.app.dispatchNotice(event('merge:e1:1'));
  const [payload] = f.desktop();
  const denied = f.app.notifier.recordReceipt(
    payload.noticeId,
    'desktop',
    {
      status: 'failed',
      error: 'notification_permission_denied',
    },
    Date.now(),
    owner,
  );
  assert.equal(denied.state, 'failed');
  assert.equal(f.app.notifier.canStreamDesktopNotice(owner, payload), false);
  assert.equal(listNotices(f.store).find((d) => d.channel === 'in_app')?.state, 'sent');
  assert.equal(f.items().length, 1);
  setNotificationRule(f.store, 'needs_you', { desktop: false });
  f.block(notice.mergeBlock);
  assert.deepEqual(
    f.app.dispatchNotice(event(notice.itemId)).map((d) => d.channel),
    ['in_app'],
  );
  setNotificationRule(f.store, 'needs_you', { desktop: true });
  assert.deepEqual(
    f.app.dispatchNotice(event(notice.itemId)).map((d) => d.channel),
    ['in_app'],
  );
  assert.equal(f.items()[0].itemId, notice.itemId);
  f.block({ ...notice.mergeBlock, reason: 'verification_unavailable', firstSeen: 3000 });
  f.app.dispatchNotice(event('merge:e1:3'));
  const expiredDeliveries = f.app.notifier.reconcileTimeouts(Date.now() + 31000);
  assert.equal(expiredDeliveries.length, 1);
  assert.equal(expiredDeliveries[0].state, 'unknown');
  assert.equal(f.app.notifier.prepareDesktopDelivery(expiredDeliveries[0].noticeId), null);
  assert.equal(f.items()[0].itemId, 'merge:e1:3');
  assert.equal(f.menu().body.needsYou, 1);
});

test('42.1.2 offline reads and unresolved merge operations cannot certify an empty inbox', (t) => {
  const f = fixture(t);
  f.store.sql(
    `INSERT INTO operations(id,task_id,owner,resource,step,doc,state,created_at)
    VALUES ('op',?,'merge:e1','target','push','{}','unknown',1)`,
    taskId,
  );
  assert.throws(() => f.items(), { status: 503 });
  assert.throws(() => f.menu(), { status: 503 });
  assert.equal(f.menu({ ...owner, taskIds: [] }).body.needsYou, 0);
  f.store.sql("UPDATE operations SET state='applied' WHERE id='op'");
  assert.equal(f.menu().body.needsYou, 0);
  f.block(missingTarget.block!);
  f.store.close();
  assert.throws(() => f.items(), { status: 503 });
  assert.throws(() => f.menu(), { status: 503 });
  f.restart();
  assert.equal(f.menu().body.needsYou, 1);
});

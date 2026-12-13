import assert from 'node:assert/strict';
import test from 'node:test';
import { Registry } from '../../src/agents/registry.js';
import type { CheckRun, Effect, ReportActions, ReportGate } from '../../src/domain/types.js';
import { menubarStatus } from '../../src/server/menubar-status.js';
import type { NeedsYouItem } from '../../src/server/types.js';
import { interventionCount } from '../../src/store/interventions.js';
import { routingFixture } from '../acceptance/trusted-delivery.js';

test('41.4.3 a replaced request cannot redirect a notification or authorize a stale retry', async (t) => {
  const f = await routingFixture(t);
  const { store, app, owner, taskId, rpc } = f;
  const projectId = 'p';
  const registry = new Registry(store);
  const author = registry.get('author');
  registry.observe('author', 'check', 'fail', 'fixture');
  f.tick();
  const items = (): NeedsYouItem[] =>
    rpc('needs_you_list', { projectId }).items.filter(
      (item: NeedsYouItem) => item.taskId === taskId,
    );
  const notices = () =>
    app
      .serviceEvents(owner)
      .filter((e) => e.kind === 'notice.deliver' && 'taskId' in e && e.taskId === taskId);
  const first = items()[0];
  assert.ok(first.retry);
  const original = { taskId, requestId: first.requestId };
  const notice = notices()[0] as unknown as {
    taskId: string;
    itemId: string;
    projectId: string;
    target: string;
    noticeId: string;
  };
  assert.equal(notice.itemId, first.itemId);
  assert.equal(app.resolveExchangeTarget(owner, notice).redirectTo, notice.target);
  const limited = { ...owner, taskIds: [] };
  assert.equal(app.serviceEvents(limited).filter((e) => e.kind === 'notice.deliver').length, 0);
  assert.equal(menubarStatus(store, limited, [], false).body.needsYou, 0);
  assert.throws(() => app.resolveExchangeTarget(limited, notice), { status: 403 });
  assert.throws(() => app.resolveExchangeTarget({ ...owner, projects: [] }, notice), {
    status: 403,
  });
  assert.throws(() => app.resolveExchangeTarget(owner, { ...notice, taskId: 'other' }), {
    status: 409,
  });
  assert.throws(() => app.dispatch(owner, 'tasks_resume', original, 'mcp'), { status: 403 });
  assert.throws(() => rpc('tasks_resume', original), { status: 409 });
  f.tick();
  assert.equal(notices().length, 1);
  assert.equal(items().length, 1);
  assert.equal(store.get<Effect>('effects', 'notify:' + notice.noticeId)?.status, 'pending');
  app.notifier.reconcileTimeouts(Date.now() + 31000);
  app.withCore(projectId, (core) => core.recover());
  assert.equal(store.get<Effect>('effects', 'notify:' + notice.noticeId)?.status, 'unknown');
  assert.equal(items()[0].requestId, first.requestId);
  registry.observe('author', 'check', 'pass', 'fixture');
  rpc('tasks_resume', original);
  store.put('integrations', 'author', {
    ...author,
    quotaSnapshot: { state: 'limited', resetsAt: Date.now() + 60000 },
  });
  f.tick();
  const second = items()[0];
  assert.ok(second.retry);
  assert.equal(first.itemId, second.itemId);
  assert.notEqual(first.requestId, second.requestId);
  // Expired deliveries remain in history but never replay to the desktop.
  assert.equal(notices().length, 1);
  assert.equal(
    store.db
      .prepare("SELECT state FROM notice_deliveries WHERE notice_id=? AND channel='desktop'")
      .get(notice.noticeId)?.state,
    'unknown',
  );
  const stale = new URL(app.resolveExchangeTarget(owner, notice).redirectTo, 'http://localhost');
  assert.equal(stale.searchParams.get('needKind'), 'expired');
  assert.equal(stale.searchParams.has('running'), false);
  assert.equal(rpc('tasks_resume', original).duplicate, true);
  assert.equal(items()[0].requestId, second.requestId);
  rpc('tasks_cancel', { taskId });
  assert.throws(() => rpc('tasks_resume', { taskId, requestId: second.requestId }), {
    status: 409,
  });
  assert.equal(items().length, 0);
  assert.equal(f.task(taskId).status, 'CANCELLED');
  t.diagnostic(
    JSON.stringify({
      taskId,
      itemId: first.itemId,
      original: first.requestId,
      replacement: second.requestId,
      expired: true,
      afterCancel: 409,
    }),
  );
});

test('41.4.4 reads do not count as intervention and stale report actions cannot mutate delivery', async (t) => {
  const f = await routingFixture(t);
  const { taskId, store, app, owner, rpc } = f;
  await f.run();
  const read = (): ReportActions & { gates: ReportGate[] } => rpc('task_report_get', { taskId });
  const before = interventionCount(store, taskId);
  const first = read();
  assert.ok(first.canEnqueue && first.canRework);
  assert.deepEqual(
    first.gates.map((g) => [g.gateLevel, g.status]),
    [
      ['GATE_1_BOUNDARY', 'PASS'],
      ['GATE_2_SEMANTIC', 'PASS'],
      ['GATE_3_SANDBOX_TEST', 'PASS'],
    ],
  );
  const run = store.get<CheckRun>('checks', app.flow.get(taskId).checkIds[0]!)!;
  store.put('checks', run.id, { ...run, purgedAt: Date.now() });
  const missing = read();
  assert.equal(missing.gates[2]!.status, 'MISSING');
  assert.equal(missing.canEnqueue, false);
  store.put('checks', run.id, run);
  assert.equal(first.enqueueDisabledReason, null);
  assert.equal(first.reworkDisabledReason, null);
  assert.equal(read().reportVersion, first.reportVersion);
  const { candidateId, specVersion, reportVersion } = first;
  const original = {
    taskId,
    projectId: 'p',
    candidateId,
    specVersion,
    reportVersion,
    resultVersion: first.decision!.locator.resultVersion,
    idempotencyKey: 'decision',
    reason: 'edge case',
  };
  for (const via of ['cli', 'mcp'] as const) {
    const restricted = app.dispatch(owner, 'task_report_get', { taskId }, via);
    assert.equal(restricted.canEnqueue, false);
    assert.equal(restricted.canRework, false);
    for (const method of ['task_rework', 'merge_enqueue'])
      assert.throws(() => app.dispatch(owner, method, original, via), { status: 403 });
  }
  assert.equal(interventionCount(store, taskId), before);
  const count = () =>
    store.db.prepare('SELECT COUNT(*) AS n FROM merge_entries WHERE task_id=?').get(taskId)!.n;
  const tasks = store.all('tasks').length;
  for (const method of ['task_rework', 'merge_enqueue']) {
    assert.throws(
      () => app.dispatch({ ...owner, taskIds: [] }, method, original, 'command_center'),
      { status: 403 },
    );
    assert.throws(
      () => app.dispatch({ ...owner, identity: 'coordinator' }, method, original, 'command_center'),
      { status: 403 },
    );
    for (const changed of [
      { specVersion: specVersion + 1 },
      { candidateId: 'stale' },
      { reportVersion: undefined },
      { resultVersion: 'stale' },
    ])
      assert.throws(() => rpc(method, { ...original, ...changed }), { status: 409 });
  }
  assert.equal(count(), 0);
  assert.equal(store.all('tasks').length, tasks);
  const entry = rpc('merge_enqueue', original);
  assert.equal(rpc('merge_enqueue', original).id, entry.id);
  for (const change of [
    { reportVersion: 'other' },
    { resultVersion: 'other' },
    { commitMessage: 'fix: different' },
  ])
    assert.throws(() => rpc('merge_enqueue', { ...original, ...change }), { status: 409 });
  assert.throws(
    () => rpc('task_report_get', first.decision!.locator as unknown as Record<string, unknown>),
    { status: 409 },
  );
  assert.equal(count(), 1);
  const queued = read();
  assert.notEqual(queued.reportVersion, reportVersion);
  assert.ok(!queued.canEnqueue && queued.enqueueDisabledReason && queued.canRework);
  assert.throws(() => rpc('task_rework', original), { status: 409 });
  assert.throws(
    () =>
      rpc('merge_enqueue', {
        ...original,
        idempotencyKey: 'second',
        reportVersion: queued.reportVersion,
      }),
    { status: 409 },
  );
  assert.equal(count(), 1);
  assert.equal(store.all('tasks').length, tasks);
  assert.equal(rpc('merge_enqueue', original).state, 'queued');
  await f.until(() => rpc('merge_enqueue', original).state === 'merged');
  const merged = read();
  assert.ok(!merged.canEnqueue && !merged.canRework && merged.reworkDisabledReason);
  assert.throws(() => rpc('task_rework', { ...original, reportVersion: queued.reportVersion }), {
    status: 409,
  });
  assert.equal(store.all('tasks').length, tasks);
  t.diagnostic(
    JSON.stringify({
      taskId,
      candidateId,
      entry: entry.id,
      gates: first.gates.map((g) => g.status),
      purged: missing.gates[2]!.status,
      interventionDelta: 0,
      entries: count(),
      states: [first, queued, merged].map((r) => [r.canEnqueue, r.canRework]),
    }),
  );
});

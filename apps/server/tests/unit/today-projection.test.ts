import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { resultVersion } from '../../src/domain/report-version.js';
import type { Task, TodayViewControl } from '../../src/domain/types.js';
import { projectToday, todayNotice } from '../../src/server/today.js';
import {
  applyTodayChange,
  paginateToday,
  reportTarget,
  todayMenuCounts,
} from '../../src/server/today-shared.js';
import { ApiError, type Principal } from '../../src/server/types.js';
import { reportActions, requireReportAction } from '../../src/workflow/report-actions.js';
import { git } from '../../src/workspace/workspace.js';
import { setup } from '../support/helpers.js';

const owner: Principal = { id: 'a', role: 'owner', projects: ['p'], tokenHash: '', generation: 1 };
const status = (code: number) => (e: unknown) => e instanceof ApiError && e.status === code;
const now = 1_000_000;

function fixture(t: TestContext) {
  const h = setup();
  t.after(() => h.close());
  h.store.put('projects', 'p', { id: 'p', name: 'Project', repo: h.workspace });
  const rows = (principal = owner, time = now, canWrite = true) =>
    projectToday(h.store, principal, 'p', { now: time, canWrite });
  const change = (view: TodayViewControl) =>
    applyTodayChange(
      h.store,
      { principal: owner, via: 'command_center' },
      'session',
      { key: view.key, action: view.allowed[0], expectedRevision: view.revision },
      projectToday,
      now,
    );
  function done(previous?: Task) {
    const original = previous ?? h.task();
    const task: Task = { ...original, status: 'DONE', version: original.version + 1 };
    const id = task.id + '-' + task.version;
    h.store.put('tasks', task.id, task);
    h.store.put('candidates', id, {
      id,
      taskId: task.id,
      projectId: 'p',
      specVersion: task.specVersion,
      inputSeq: task.inputSeq,
      policyVersion: task.authorization.version,
      tree: 'tree',
      base: 'base',
      sha256: 'digest',
      createdAt: now,
    });
    const event = h.store.sql(
      "INSERT INTO events(id,task_id,version,kind,body) VALUES(?,?,?,'task.completed',?)",
      id,
      task.id,
      task.version,
      JSON.stringify({ gate: { ...h.gate(original), candidateId: id } }),
    );
    return {
      task,
      id,
      source: { projectId: 'p', taskId: task.id, sourceEventId: 'core:' + event.lastInsertRowid },
    };
  }
  function request(task: Task, id: string) {
    h.store.put('requests', id, {
      id,
      taskId: task.id,
      question: id,
      status: 'open',
      answer: null,
      specVersion: task.specVersion,
    });
  }
  function enqueue({ task, id }: ReturnType<typeof done>, position: number) {
    const entry = 'entry-' + position;
    h.store.sql(
      `INSERT INTO merge_entries(id,project_id,task_id,candidate_id,position,state,
      idempotency_key,target_branch,created_at,updated_at) VALUES (?,'p',?,?,?,'queued',?,'main',1,1)`,
      entry,
      task.id,
      id,
      position,
      entry,
    );
    return entry;
  }
  return { h, rows, change, done, request, enqueue };
}

test('42.4.1 mixed persisted rows occupy one section each, counting every decision across pages', (t) => {
  const { h, rows, done, request, enqueue, change } = fixture(t);
  const blocked = done();
  request(blocked.task, 'r2');
  request(blocked.task, 'r1');
  const audit = done();
  h.store.sql("INSERT INTO green_samples VALUES (?,'p',?,5,0)", audit.task.id, audit.id);
  const draft = h.task();
  const fresh = done();
  const queued = done();
  enqueue(queued, 1);
  const withdrawn = done();
  h.store.sql("UPDATE merge_entries SET state='cancelled' WHERE id=?", enqueue(withdrawn, 2));
  const parent = done();
  const child = h.task();
  h.store.put('relations', child.id, {
    id: child.id,
    parentId: parent.task.id,
    needsDefinition: false,
  });
  h.store.sql(
    "INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES ('reworked','p',?,'task.reworked',?)",
    child.id,
    JSON.stringify({ taskId: child.id, parentTaskId: parent.task.id }),
  );
  const stop = h.task();
  h.store.put('tasks', stop.id, {
    ...stop,
    status: 'RUNNING',
    activeRun: 'busy',
    stopRequested: 'cancel',
  });
  const merged = done();
  h.store.sql(
    `UPDATE merge_entries SET state='merged',check_set_version=1,merged_revision='rev',
    pre_merge_base='base',squash_revision='rev',local_sync='synced',push_status='not_pushed' WHERE id=?`,
    enqueue(merged, 3),
  );
  const full = rows();
  for (const { task } of [audit, blocked])
    assert.equal(reportActions(h.store, task, true, now, owner.id).decision!.view, null);
  assert.deepEqual(rows(owner, now + 1000), full);
  for (const [section, ids] of [
    ['decisions', [blocked.task.id, audit.task.id]],
    ['acceptance', [fresh.task.id, withdrawn.task.id]],
    ['processing', [queued.task.id, stop.id]],
    ['drafts', [draft.id, child.id]],
    ['saved', []],
  ] as const)
    assert.deepEqual(full[section].map((x) => x.taskId).sort(), [...ids].sort(), section);
  const pending = full.processing.find((x) => x.taskId === stop.id)!;
  assert.ok(pending.stopPending && !pending.canCancel);
  assert.equal(full.processing.find((x) => x.taskId === queued.task.id)?.mergeEntryId, 'entry-1');
  const first = paginateToday(owner, full, { projectId: 'p', limit: 1 });
  assert.deepEqual(first.counts, {
    decisions: 3,
    decisionCards: 2,
    acceptance: 2,
    inspections: 0,
    processing: 2,
    drafts: 2,
    saved: 0,
  });
  const next = {
    projectId: 'p',
    section: 'decisions' as const,
    cursor: first.sections.decisions!.nextCursor!,
  };
  const second = paginateToday(owner, rows(), next);
  const pages = [first, first, second].flatMap((page) => page.sections.decisions!.items);
  assert.deepEqual([...new Map(pages.map((item) => [item.key, item])).values()], full.decisions);
  const requests = full.decisions.find((x) => x.taskId === blocked.task.id)!.requests;
  assert.deepEqual(requests.map((r) => r.requestId).sort(), ['r1', 'r2']);
  change(requests[0].view);
  const later = rows().decisions.find((x) => x.taskId === blocked.task.id)!.requests;
  assert.deepEqual(
    later.map((r) => r.itemId),
    [requests[1].itemId, requests[0].itemId],
  );
  assert.equal(todayMenuCounts(h.store, owner, projectToday, now).decisions, 3);
  change(later[1].view);
  const limited = { ...owner, taskIds: [fresh.task.id], generation: 2 };
  assert.throws(() => paginateToday(limited, rows(limited), next), status(409));
  assert.equal(rows(limited).decisions.length, 0);
  assert.equal(rows(limited).acceptance.length, 1);
  assert.throws(() => rows({ ...owner, projects: [] }), status(403));
  // Re-read after a missed event. A stale page cannot reconstruct this snapshot.
  h.store.sql("UPDATE requests SET doc=json_set(doc,'$.status','answered') WHERE id='r2'");
  assert.throws(() => paginateToday(owner, rows(), next), status(409));
  assert.equal(todayMenuCounts(h.store, owner, projectToday, now).decisions, 2);
});

test('42.4.1 opening, saving, restart, restore and withdrawal are distinct from acceptance', (t) => {
  const { h, rows, done, enqueue, change } = fixture(t);
  const initial = done();
  const item = rows().acceptance[0];
  assert.equal(item.kind, 'candidate');
  const report = reportActions(h.store, initial.task, true, now, owner.id);
  assert.deepEqual(report.decision!.locator, item.locator);
  assert.deepEqual(report.decision!.view, item.view);
  assert.deepEqual(report.decision!.disposition, {
    accepted: null,
    enqueued: null,
    delivery: null,
    returned: null,
  });
  assert.deepEqual(rows().acceptance, [item]);
  assert.deepEqual(rows(owner, now, false).acceptance[0].view?.allowed, []);
  change(item.view!);
  h.restart();
  assert.equal(rows().acceptance.length, 0);
  assert.equal(rows({ ...owner, id: 'b' }).acceptance.length, 1);
  change(rows().saved[0].view!);
  assert.equal(rows().acceptance[0].view?.revision, 2);
  const old = rows().acceptance[0].view!;
  change(old);
  const entry = enqueue(initial, 1);
  assert.equal(rows().processing[0].mergeEntryId, entry);
  h.store.sql("UPDATE merge_entries SET state='cancelled' WHERE id=?", entry);
  const again = rows().acceptance[0];
  assert.equal(again.kind, 'candidate');
  assert.equal(again.locator.resultVersion, resultVersion(item.locator, entry));
  assert.notEqual(again.locator.reportVersion, item.locator.reportVersion);
  assert.equal(todayNotice(h.store, initial.source, now), null);
  assert.deepEqual(
    reportActions(h.store, initial.task, true, now).decision!.locator,
    again.locator,
  );
  const rework = (locator: object) =>
    requireReportAction(
      h.store,
      initial.task,
      true,
      { ...locator, idempotencyKey: 'return-after-withdrawal' },
      'rework',
      now,
    );
  assert.throws(() => rework(item.locator));
  rework(again.locator);
  assert.throws(() => change(old), status(409));
  change(again.view!);
  const replacement = done(initial.task);
  assert.equal(rows().acceptance[0].view!.key.objectId, replacement.id);
  assert.equal(rows().saved.length, 0);
  assert.throws(() => change(again.view!), status(409));
});

test('42.4.3 only the matching original completion can produce a versioned notice', (t) => {
  const { h, done, rows } = fixture(t);
  const { task, source, id } = done();
  const item = rows().acceptance[0];
  assert.equal(item.kind, 'candidate');
  const { locator } = item;
  assert.equal(item.path, reportTarget(locator));
  assert.deepEqual(todayNotice(h.store, source, now), {
    kind: 'candidate',
    projectId: 'p',
    taskId: task.id,
    itemId: id,
    resultVersion: locator.resultVersion,
    reportVersion: locator.reportVersion,
    path: item.path,
  });
  for (const bad of [
    { projectId: 'other' },
    { taskId: done().task.id },
    { sourceEventId: 'core:1' }, // task.created, same task
    { sourceEventId: 'core:1x' },
    { sourceEventId: 'feed:1' },
  ])
    assert.equal(todayNotice(h.store, { ...source, ...bad }, now), null);
  h.store.put('tasks', task.id, { ...task, specVersion: task.specVersion + 1 });
  assert.equal(todayNotice(h.store, source, now), null);
  h.store.put('tasks', task.id, task);
  done(task);
  assert.equal(todayNotice(h.store, source, now), null);
  assert.throws(() =>
    requireReportAction(
      h.store,
      h.core.task(task.id),
      true,
      { ...locator, idempotencyKey: 'old-version' },
      'rework',
      now,
    ),
  );
});

test('42.4.3 available, expired and rework-only cards bind the same result for each caller', (t) => {
  const { h, done, rows } = fixture(t);
  const { task } = done();
  const read = (write = true, actor?: string) => reportActions(h.store, task, write, now, actor);
  const act = (locator: object, action: 'enqueue' | 'rework', write = true) =>
    requireReportAction(h.store, task, write, { ...locator, idempotencyKey: action }, action, now);
  const first = read();
  assert.equal(first.canEnqueue, false);
  assert.ok(first.enqueueDisabledReason && first.canRework);
  assert.ok(!first.decision!.view?.allowed.length);
  act(first.decision!.locator, 'rework');
  assert.throws(() => act(first.decision!.locator, 'enqueue'));
  git(h.workspace, ['init', '-b', 'main']);
  const commit = () =>
    git(h.workspace, [
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgSign=false',
      'commit',
      '--allow-empty',
      '-m',
      'test: move target',
    ]);
  commit();
  h.store.sql(
    "UPDATE projects SET target_branch='main',push_remote='origin',push_after_merge=1 WHERE id='p'",
  );
  const available = read(true, owner.id);
  const { locator, destination } = available.decision!;
  assert.ok(available.canEnqueue && available.canRework);
  assert.equal(destination.targetHead, git(h.workspace, ['rev-parse', 'HEAD']));
  assert.equal(destination.remote, 'origin');
  assert.equal(destination.pushAfterMerge, true);
  const limited = read(false, owner.id);
  assert.equal(limited.reportVersion, available.reportVersion);
  assert.deepEqual(limited.decision!.view!.allowed, []);
  assert.ok(!limited.canEnqueue && !limited.canRework);
  for (const action of ['enqueue', 'rework'] as const) {
    act(locator, action);
    assert.throws(() => act(locator, action, false));
    assert.throws(() => act({ ...locator, resultVersion: 'stale' }, action));
    assert.throws(() => act({ ...locator, resultVersion: undefined }, action));
    assert.throws(() => act(first.decision!.locator, action));
  }
  for (const move of [
    commit,
    () => h.store.sql("UPDATE projects SET push_after_merge=0 WHERE id='p'"),
    () => h.store.sql("UPDATE projects SET push_remote='other' WHERE id='p'"),
    commit,
  ]) {
    const before = read().decision!.locator;
    move();
    const current = read().decision!.locator;
    assert.equal(before.resultVersion, current.resultVersion);
    assert.notEqual(before.reportVersion, current.reportVersion);
    assert.throws(() => act(before, 'enqueue'));
    assert.throws(() => act(before, 'rework'));
    const card = rows().acceptance[0];
    assert.equal(card.kind, 'candidate');
    assert.deepEqual(card.locator, current);
    assert.ok(card.invalidReason);
  }
});

test('42.4.3 delivery, explicit acceptance, queue state and push proof are independent', (t) => {
  const { h, done, enqueue, rows } = fixture(t);
  const result = done();
  const { task, id } = result;
  const read = () => reportActions(h.store, task, true, now);
  const disposition = () => read().decision!.disposition;
  const entry = enqueue(result, 1);
  assert.deepEqual(disposition(), {
    accepted: null,
    returned: null,
    delivery: null,
    enqueued: { entryId: entry, state: 'queued', at: 1 },
  });
  assert.ok(!read().canEnqueue && read().canRework);
  h.store.sql(
    `UPDATE merge_entries SET state='merged',check_set_version=1,merged_revision='rev',
    pre_merge_base='base',squash_revision='rev',local_sync='synced',remote_name='origin',
    push_status='failed',push_error='auth' WHERE id=?`,
    entry,
  );
  assert.deepEqual(disposition().delivery, {
    targetRef: 'refs/heads/main',
    remoteName: 'origin',
    revision: 'rev',
    push: 'failed',
    localSync: 'synced',
  });
  assert.equal(disposition().accepted, null);
  const delivered = read();
  assert.ok(!delivered.canEnqueue && !delivered.canRework);
  assert.equal(rows().decisions[0].requests[0].kind, 'push_failed');
  for (const action of ['enqueue', 'rework'] as const)
    assert.throws(() =>
      requireReportAction(
        h.store,
        task,
        true,
        { ...delivered.decision!.locator, idempotencyKey: action },
        action,
        now,
      ),
    );
  h.store.sql("UPDATE merge_entries SET push_status='pushing',push_error=NULL WHERE id=?", entry);
  const retry = rows().processing[0];
  assert.equal(retry.mergeEntryId, entry);
  assert.equal(retry.canCancel, false);
  h.store.sql("UPDATE merge_entries SET push_status='pushed',push_error=NULL WHERE id=?", entry);
  assert.equal(disposition().delivery!.push, 'unknown');
  h.store.sql(
    'UPDATE merge_entries SET push_result=? WHERE id=?',
    JSON.stringify({ remote: 'origin', branch: 'main', revision: 'rev' }),
    entry,
  );
  assert.equal(disposition().delivery!.push, 'pushed');
  assert.notEqual(delivered.reportVersion, read().reportVersion);
  // The persisted remote receipt can precede the local update.
  h.store.sql(
    "UPDATE merge_entries SET state='merging', merged_revision=NULL,local_sync=NULL WHERE id=?",
    entry,
  );
  assert.equal(disposition().delivery!.push, 'pushed');
  assert.equal(disposition().delivery!.localSync, null);
  h.store.sql("UPDATE merge_entries SET push_error='awaiting_remote_proof' WHERE id=?", entry);
  assert.equal(disposition().delivery!.push, 'unknown');
  const approval = {
    id: 'ok',
    taskId: task.id,
    candidateId: id,
    source: 'user',
    requestId: 'request',
    policyVersion: task.authorization.version,
    inputSeq: task.inputSeq,
    specVersion: task.specVersion,
    createdAt: 2,
  };
  h.store.put('approvals', 'ok', { ...approval, candidateId: 'earlier' });
  assert.equal(disposition().accepted, null);
  h.store.put('approvals', 'ok', approval);
  assert.deepEqual(disposition().accepted, { eventId: 'ok', at: 2 });
});

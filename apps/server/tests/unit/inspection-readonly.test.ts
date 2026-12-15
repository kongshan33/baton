import test from 'node:test';
import assert from 'node:assert/strict';
import type { InspectionEvidence, InspectionPlan } from '../../src/domain/types.js';
import type { InspectionView, TodayView } from '../../src/server/types.js';
import {
  claimInspection,
  clearInspectionEvidence,
  inspectionHolders,
  inspectionWork,
  prepareInspection,
  queueInspection,
  settleInspection,
} from '../../src/store/inspections.js';
import { runRetention } from '../../src/store/retention.js';
import { enqueueMerge, processMergeEntry } from '../../src/workflow/merge.js';
import { allGreen, fixedPlan, prepare, refusedTargets } from '../fixtures/inspection.js';
import { confirmation, inspectionFixture } from '../fixtures/inspection-readonly.js';

type Fixture = Awaited<ReturnType<typeof inspectionFixture>>;
const { projectId } = prepare;
const syntheticPass: InspectionEvidence = {
  ...allGreen,
  checks: [{ ...allGreen.checks[0], id: 'user:fixture' }],
};

function reported(view: InspectionView) {
  assert.equal(view.state, 'reported', view.failure ?? undefined);
  assert.equal(view.execution, null);
  assert.equal(view.canStart, false);
  const { report } = view;
  assert.ok(report);
  assert.equal(report.readOnly, true);
  assert.equal(report.snapshotDigest, view.snapshotDigest);
  assert.equal(report.inspectionId, view.inspectionId);
  assert.equal(report.reportVersion, view.reportVersion);
  assert.match(report.reportVersion, /^[a-f0-9]{64}$/);
  assert.deepEqual(
    report.checks.map((c) => c.id),
    ['user:fixture'],
  );
  assert.ok(report.checks[0].evidenceRef, report.checks[0].reason ?? undefined);
  return report;
}

function today(f: Fixture, view: InspectionView) {
  const page: TodayView = f.web('today_get', { projectId, section: 'acceptance' });
  assert.equal(page.summary?.delivered, 0);
  assert.deepEqual(page.mergeQueue, []);
  assert.deepEqual(page.tasks, []);
  const row = page.projection?.sections.acceptance?.items.find(
    (r) => r.kind === 'inspection' && r.inspectionId === view.inspectionId,
  );
  assert.ok(row?.kind === 'inspection');
  assert.equal(row.taskId, null);
  assert.equal(row.reportVersion, view.reportVersion);
  assert.deepEqual(row.view.allowed, ['mark_read']);
  return row.view;
}

function denyWrites(f: Fixture, view: InspectionView) {
  const { inspectionId: id, reportVersion, snapshotDigest } = view;
  const { store, web } = f;
  const control = () =>
    ['inspections', 'inspection_commands', 'operations', 'today_views'].map((table) =>
      store.db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all(),
    );
  const before = control();
  const refused = (method: string, args: Record<string, unknown>) =>
    assert.throws(
      () => web(method, { projectId, ...args }),
      { status: 409, code: 'inspection_read_only' },
      method,
    );
  for (const [method, field] of refusedTargets) refused(method, { [field]: id });
  const decision = {
    taskId: id,
    candidateId: id,
    specVersion: 1,
    reportVersion,
    resultVersion: snapshotDigest,
    idempotencyKey: 'reject',
  };
  refused('merge_enqueue', decision);
  refused('task_rework', { ...decision, reason: 'attempted repair' });
  refused('merge_enqueue', {
    ...decision,
    taskId: 'other',
    candidateId: 'other',
    locator: { inspectionId: id },
  });
  refused('merge_process_next', { entryId: id, autoPush: true });
  for (const action of ['retry_push', 'sync_local', 'withdraw', 'recheck'])
    refused('merge_recover', {
      entryId: id,
      entryVersion: reportVersion,
      operationId: null,
      generation: null,
      action,
    });
  refused('tasks_submit', {
    sourceInspectionId: id,
    inputId: 'repair',
    goal: 'Repair the finding',
    start: true,
  });
  refused('delivery_audit', { taskId: id });
  refused('waiver_issue', { taskId: id });
  for (const [taskId, candidateId] of [
    [id, 'other'],
    ['other', id],
  ])
    assert.throws(
      () => enqueueMerge(store, { projectId, taskId, candidateId, idempotencyKey: 'reject' }),
      /inspection is read-only/,
    );
  assert.throws(
    () =>
      processMergeEntry(store, {
        entryId: id,
        repoPath: f.source.repo,
        autoPush: true,
        remoteName: 'origin',
      }),
    /inspection is read-only/,
  );
  assert.deepEqual(control(), before);
  f.unchanged('delivery writes refused for ' + view.report?.conclusion);
}

test('42.6.1 42.8.1 offline pass and scripted review survive restart without trusting an external author', async (t) => {
  const f = await inspectionFixture(t);
  const { web, read } = f;
  assert.throws(() => web('inspection_prepare', { ...prepare, files: ['local.txt'] }), {
    status: 400,
  });
  const preview = f.preview();
  const { inspectionId: id } = preview;
  assert.equal(preview.plan?.authors.status, 'unknown');
  assert.equal(
    preview.plan?.review?.integrationId,
    f.reviewer.id,
    'missing scripted review coverage',
  );
  assert.equal(preview.plan?.review?.fingerprint, f.reviewer.fingerprint);
  assert.equal(f.reviews.length, 0);
  f.unchanged('preview');
  const { args, receipt, ticket } = f.start(preview);
  await f.restart();
  const query = { projectId, idempotencyKey: args.idempotencyKey };
  assert.deepEqual(web('inspection_receipt_get', query), receipt);
  assert.deepEqual(web('inspection_start', args), { ...receipt, duplicate: true });
  assert.deepEqual(
    inspectionWork(f.store).map((w) => w.ticket),
    [ticket],
  );
  const view = await f.finish(id);
  const report = reported(view);
  assert.equal(report.checks[0].outcome, 'passed');
  assert.equal(report.conclusion, 'limited');
  assert.notEqual(report.review.independence, 'independent');
  assert.equal(report.review.outcome, 'passed', report.review.reason ?? undefined);
  assert.ok(report.review.evidenceRef);
  assert.deepEqual(
    f.reviews.map((r) => r.value),
    ['2'],
  );
  t.diagnostic('user:fixture passed offline, one scripted reviewer, no model call');
  f.clean('private copy removed before restart or retention');
  const control = today(f, view);
  denyWrites(f, view);
  await f.restart();
  f.move('topic');
  const stale = read(id, report.reportVersion);
  assert.equal(stale.freshness, 'changed');
  assert.equal(stale.canStart, false);
  assert.deepEqual(stale.report, report);
  assert.deepEqual(web('inspection_receipt_get', query), receipt);
  assert.throws(() => read(id, '0'.repeat(64)), { code: 'inspection_stale' });
  assert.throws(() => web('inspection_start', confirmation(stale, 'reuse')), {
    code: 'inspection_stale',
  });
  assert.deepEqual(today(f, stale), control);
  web('today_view_set', {
    key: control.key,
    expectedRevision: control.revision,
    action: 'mark_read',
  });
  assert.equal(
    f.store.db.prepare('SELECT count(*) n FROM today_views WHERE object_id=?').get(id)?.n,
    1,
  );
  web('retention_set', { category: 'evidence', days: 1 });
  const retention = (now: number) =>
    runRetention(f.store, { directory: f.directory, now, reason: 'scheduled' });
  retention(view.updatedAt + 86_400_000 - 1);
  assert.deepEqual(read(id).report, report);
  const runs = retention(view.updatedAt + 86_400_000);
  assert.equal(
    runs.find((r) => r.category === 'evidence' && r.projectId === projectId)?.deleted,
    1,
  );
  await f.restart();
  const cleared = read(id, report.reportVersion);
  assert.ok(cleared.clearedAt);
  assert.equal(cleared.report, null);
  assert.equal(cleared.plan, null);
  assert.equal(cleared.reportVersion, report.reportVersion);
  assert.equal(cleared.canStart, false);
  assert.throws(() => web('inspection_start', confirmation(cleared, 'cleared')), {
    code: 'inspection_stale',
  });
  assert.equal(
    f.store.db.prepare('SELECT count(*) n FROM today_views WHERE object_id=?').get(id)?.n,
    0,
  );
  assert.deepEqual(web('inspection_receipt_get', query), receipt);
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM operations').get()?.n, 1);
  assert.equal(f.reviews.length, 1);
  f.clean('expired evidence and preserved receipt');
});

test('42.6.1 service excludes native review before confirmation and runs only the offline check', async (t) => {
  const f = await inspectionFixture(t, 'service');
  const preview = f.preview();
  assert.equal(preview.plan?.review, null);
  const reason = preview.plan?.limitations.find((text) => text.includes('原生审查'));
  assert.ok(reason);
  f.start(preview);
  await f.restart();
  const view = await f.finish(preview.inspectionId);
  const report = reported(view);
  assert.equal(report.checks[0].outcome, 'passed', report.checks[0].reason ?? undefined);
  assert.equal(report.conclusion, 'limited');
  assert.equal(report.review.outcome, 'not_run');
  assert.equal(report.review.reason, reason);
  assert.equal(report.review.evidenceRef, null);
  assert.deepEqual(f.reviews, []);
  denyWrites(f, view);
  f.clean('service offline only');
});

test('42.6.1 42.8.1 a failing fixed commit produces a located finding and no delivery', async (t) => {
  const f = await inspectionFixture(t);
  const preview = f.preview('regression');
  f.start(preview);
  const view = await f.finish(preview.inspectionId);
  const report = reported(view);
  assert.equal(report.checks[0].outcome, 'failed');
  assert.equal(report.review.outcome, 'findings', report.review.reason ?? undefined);
  assert.ok(report.review.evidenceRef);
  assert.equal(report.conclusion, 'findings');
  assert.ok(
    report.findings.some((r) => r.path === 'value.txt' && r.line === 1 && r.reproduction.trim()),
  );
  assert.deepEqual(
    f.reviews.map((r) => r.value),
    ['-1'],
  );
  t.diagnostic('user:fixture failed offline, scripted finding at value.txt line 1');
  denyWrites(f, view);
  f.clean('negative value');
});

test('42.6.1 42.8.1 base drift invalidates confirmation and source drift denies a queued launch', async (t) => {
  const f = await inspectionFixture(t);
  const first = f.preview();
  f.move('main');
  const current = f.read(first.inspectionId);
  assert.equal(current.freshness, 'changed');
  assert.equal(current.canStart, false);
  const stale = confirmation(first, 'stale');
  assert.throws(() => f.web('inspection_start', stale), { status: 409, code: 'inspection_stale' });
  assert.throws(
    () => f.web('inspection_receipt_get', { projectId, idempotencyKey: stale.idempotencyKey }),
    { code: 'receipt_missing' },
  );
  assert.deepEqual(inspectionWork(f.store), []);
  const reselected = f.preview('topic', 'reselect');
  assert.notEqual(first.inspectionId, reselected.inspectionId);
  assert.notEqual(first.snapshotDigest, reselected.snapshotDigest);
  f.start(reselected);
  // Both branches still exist and differ. Only the previously approved source has moved.
  f.move('topic', f.source.main);
  const denied = await f.finish(reselected.inspectionId);
  assert.equal(denied.state, 'failed');
  assert.equal(denied.failure, 'authorization_changed');
  assert.equal(denied.report, null);
  assert.deepEqual(f.reviews, []);
  f.clean('queued source drift');
});

test('42.6.1 Web cancellation prevents a pending launch and waits for a claimed copy', async (t) => {
  const f = await inspectionFixture(t);
  const pending = f.preview();
  f.start(pending);
  f.web('inspection_cancel', confirmation(f.read(pending.inspectionId), 'cancel-pending'));
  await f.restart();
  const stopped = await f.finish(pending.inspectionId);
  assert.equal(stopped.state, 'cancelled');
  assert.equal(stopped.report, null);
  assert.deepEqual(f.reviews, []);
  f.clean('cancel before claim');

  const active = f.preview('topic', 'next');
  const { ticket } = f.start(active);
  f.tick();
  const running = f.read(active.inspectionId);
  assert.equal(running.execution, 'running');
  const cancel = confirmation(running, 'cancel-running');
  const receipt = f.web('inspection_cancel', cancel);
  const waiting = f.read(active.inspectionId);
  assert.equal(waiting.stopRequested, true);
  assert.equal(waiting.canCancel, false);
  assert.ok(f.store.operationOwners(projectId).has(active.inspectionId));
  assert.throws(() => clearInspectionEvidence(f.store, active.inspectionId), /may be active/);
  const done = await f.finish(active.inspectionId);
  assert.equal(done.state, 'cancelled');
  assert.equal(done.report, null);
  assert.deepEqual(f.web('inspection_cancel', cancel), { ...receipt, duplicate: true });
  assert.throws(
    () =>
      settleInspection(f.store, {
        ...ticket,
        quiescent: true,
        outcome: 'reported',
        evidence: syntheticPass,
      }),
    /not running/,
  );
  f.clean('cancel after claim');
});

test('42.6.1 an unconfirmed stop survives restart and only its exact late receipt releases the owner', async (t) => {
  const f = await inspectionFixture(t);
  const view = f.preview();
  const id = view.inspectionId;
  const { ticket } = f.start(view);
  // Inject a crash after claim and before any process starts. No simulated stop counts as B5 execution.
  claimInspection(f.store, ticket, () => 'ready');
  f.web('inspection_cancel', confirmation(f.read(id), 'cancel'));
  settleInspection(f.store, { ...ticket, quiescent: false });
  await f.restart();
  const waiting = f.read(id);
  assert.equal(waiting.execution, 'unknown');
  assert.equal(waiting.stopRequested, true);
  assert.equal(waiting.canCancel, false);
  assert.throws(() => clearInspectionEvidence(f.store, id), /may be active/);
  const late = {
    ...ticket,
    quiescent: true,
    outcome: 'reported',
    evidence: syntheticPass,
  } as const;
  assert.throws(
    () => settleInspection(f.store, { ...late, attempt: 'another' }),
    /attempt changed/,
  );
  assert.throws(
    () => settleInspection(f.store, { ...late, snapshotDigest: 'another' }),
    /binding changed/,
  );
  assert.ok(f.store.operationOwners(projectId).has(id));
  assert.equal(inspectionHolders(f.store).length, 1);
  settleInspection(f.store, late);
  assert.deepEqual(inspectionHolders(f.store), []);
  assert.equal(f.read(id).state, 'cancelled');
  assert.equal(f.read(id).report, null);
  assert.throws(() => settleInspection(f.store, late), /not running/);
  assert.equal(
    f.store.db.prepare("SELECT count(*) n FROM feed WHERE kind='inspection.reported'").get()?.n,
    0,
  );
  f.clean('late pass lost to cancellation');
});

test('42.6.1 42.8.1 synthetic all-green, same-family and incomplete receipts confer no write authority', async (t) => {
  const f = await inspectionFixture(t);
  const preview = f.preview();
  assert.ok(preview.plan?.review);
  assert.equal(preview.plan.review.integrationId, f.reviewer.id);
  assert.equal(preview.plan.review.fingerprint, f.reviewer.fingerprint);
  assert.equal(preview.plan.review.family, 'claude');
  // Unsigned Git metadata cannot establish a model family. Exercise the sealing and delivery
  // guards with explicit synthetic provenance, separately from the real offline runs above.
  const plan: InspectionPlan = {
    ...preview.plan,
    authors: structuredClone(fixedPlan.authors),
    limitations: [],
  };
  const evidence = syntheticPass;
  function seal(input: InspectionPlan, result: InspectionEvidence) {
    const store = f.store;
    const record = store.tx(() =>
      queueInspection(store, prepareInspection(store, { id: 'owner', generation: 0 }, input)),
    );
    const [{ ticket }] = inspectionWork(store);
    assert.equal(ticket.inspectionId, record.inspectionId);
    claimInspection(store, ticket, () => 'ready');
    settleInspection(store, { ...ticket, quiescent: true, outcome: 'reported', evidence: result });
    return f.read(record.inspectionId);
  }
  const green = seal(plan, evidence);
  assert.equal(reported(green).conclusion, 'no_findings');
  assert.equal(green.report?.review.independence, 'independent');
  today(f, green);
  denyWrites(f, green);
  const same = seal(
    { ...plan, authors: { ...plan.authors, excludedFamilies: ['claude'] } },
    evidence,
  );
  assert.equal(same.report?.review.independence, 'same_family');
  assert.equal(same.report?.conclusion, 'limited');
  const missing = seal(plan, { ...evidence, review: { ...evidence.review, evidenceRef: null } });
  assert.equal(missing.report?.review.independence, 'unknown');
  assert.equal(missing.report?.conclusion, 'limited');
  const skipped = seal(plan, {
    ...evidence,
    checks: [{ id: 'user:fixture', outcome: 'not_run', reason: 'unavailable', evidenceRef: null }],
  });
  assert.equal(skipped.report?.conclusion, 'limited');
  assert.equal(skipped.report?.checks[0].reason, 'unavailable');
  assert.deepEqual(f.reviews, []);
  f.clean('synthetic report controls');
});

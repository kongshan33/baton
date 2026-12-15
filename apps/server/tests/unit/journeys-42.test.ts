import assert from 'node:assert/strict';
import test from 'node:test';
import type { Attempt, LinkedRepairReceipt, ReportActions } from '../../src/domain/types.js';
import { reportTarget } from '../../src/server/today-shared.js';
import type {
  DraftView,
  InspectionReceipt,
  TodayView,
  WizardFirstInspection,
  WizardFirstRepair,
} from '../../src/server/types.js';
import { readInspection } from '../../src/store/inspections.js';
import { prepare } from '../fixtures/inspection.js';
import { inspectionFixture } from '../fixtures/inspection-readonly.js';
import { discussion, executionCounts, firstGoal } from '../fixtures/journeys-42.js';
import { repairFixture, repairInput } from '../fixtures/linked-repair.js';
import { firstExamples } from '../fixtures/wizard-first.js';

const { projectId } = prepare;

test('42.8.1 H follows one MCP proposal through Web confirmation, Today and local delivery', async (t) => {
  const { f, propose, send, status } = await discussion(t);
  const before = f.store.all('tasks').length;
  const { taskId, handoff } = await propose();
  const identity = { projectId, taskId };
  const locator = { ...identity, revision: handoff.revision };
  assert.equal(handoff.state, 'DRAFT');
  assert.equal((await propose()).taskId, taskId);
  assert.equal((await status()).handoff.path, handoff.path);
  assert.equal(f.rpc('draft_resolve', locator).handoff.taskId, taskId);
  const read = (): DraftView => f.rpc('draft_get', identity);
  assert.equal(read().revision, locator.revision);
  assert.equal(f.task(taskId).workspace, '');
  assert.equal(f.store.all('tasks').length, before + 1);
  const authorizations = () =>
    f.store.db.prepare('SELECT count(*) AS n FROM authorizations WHERE task_id=?').get(taskId)!.n;
  // Choose manual review before the queued proposal verification can reach a coordinator.
  assert.equal(f.rpc('draft_investigate_stop', { taskId }).taskId, taskId);
  assert.deepEqual(f.task(taskId).coordinatorPending, []);
  // Give the imported criteria the same explicit check bindings as the delivery fixture.
  f.rpc('draft_edit', {
    ...identity,
    expectedRevision: locator.revision,
    patch: { acceptanceItems: f.task(f.taskId).acceptanceItems },
  });
  const draft = read();
  assert.notEqual(draft.revision, locator.revision);
  assert.throws(() => f.rpc('draft_resolve', locator), { status: 409 });
  const start = {
    ...identity,
    expectedRevision: draft.revision,
    mode: 'confirm',
    idempotencyKey: 'start-once',
  };
  await assert.rejects(send('tasks_draft_start', start), { status: 403 });
  assert.throws(
    () => f.rpc('tasks_draft_start', { ...start, expectedRevision: locator.revision }),
    { status: 409 },
  );
  assert.equal(authorizations(), 0);
  assert.equal(f.rpc('tasks_draft_start', start).duplicate, false);
  assert.equal(f.rpc('tasks_draft_start', start).duplicate, true);
  assert.equal(authorizations(), 1);
  const base = f.head();
  await f.until(() =>
    ['DONE', 'FAILED', 'CANCELLED', 'WAITING_INPUT'].includes(f.task(taskId).status),
  );
  assert.equal(f.task(taskId).status, 'DONE');
  const task = f.task(taskId);
  assert.equal(task.maxMs, 60 * 60_000);
  assert.equal(task.phaseMs, 15 * 60_000);
  const developer = f.store
    .all<Attempt>('attempts')
    .find((a) => a.taskId === taskId && a.phase === 'IMPLEMENT');
  assert.ok(developer);
  assert.equal(developer.deadline - developer.startedAt, 30 * 60_000);
  const reviewer = f.store
    .all<Attempt>('attempts')
    .find((a) => a.taskId === taskId && a.phase === 'REVIEW');
  assert.ok(reviewer?.candidateId);
  assert.equal(reviewer.deadline - reviewer.startedAt, 30 * 60_000);
  await f.app.finishBackgroundWork();
  f.reopen();
  const progress = await status();
  assert.equal(progress.handoff.taskId, taskId);
  assert.equal(progress.handoff.state, 'DONE');
  assert.equal((await propose()).taskId, taskId);
  assert.equal(f.store.all('tasks').length, before + 1);
  const page: TodayView = f.rpc('today_get', { projectId, section: 'acceptance' });
  const row = page.projection?.sections.acceptance?.items.find((r) => r.taskId === taskId);
  assert.ok(row?.kind === 'candidate' && row.locator.candidateId);
  assert.equal(row.path, reportTarget(row.locator));
  const report: ReportActions = f.rpc('task_report_get', { ...row.locator });
  assert.deepEqual(report.decision?.locator, row.locator);
  assert.equal(report.canEnqueue, true, report.enqueueDisabledReason ?? undefined);
  assert.equal(report.decision?.destination.pushAfterMerge, false);
  assert.equal(report.decision?.disposition.enqueued, null);
  assert.equal(f.head(), base);
  const enqueue = { ...row.locator, idempotencyKey: 'deliver-once' };
  assert.throws(() => f.rpc('merge_enqueue', { ...enqueue, reportVersion: draft.revision }), {
    status: 409,
  });
  const entry = f.rpc('merge_enqueue', enqueue);
  assert.deepEqual(f.rpc('merge_enqueue', enqueue), entry);
  const current = () =>
    f.store.db.prepare('SELECT state,merged_revision FROM merge_entries WHERE id=?').get(entry.id)!;
  await f.until(() => ['merged', 'failed'].includes(String(current().state)));
  assert.equal(current().state, 'merged');
  assert.notEqual(f.head(), base);
  assert.equal(f.head(), current().merged_revision);
  const result: ReportActions = f.rpc('task_report_get', { taskId });
  assert.equal(result.decision?.disposition.enqueued?.entryId, entry.id);
  assert.equal(result.decision?.disposition.delivery?.revision, f.head());
  assert.equal(result.decision?.disposition.delivery?.push, 'not_pushed');
  assert.equal(authorizations(), 1);
});

test('42.8.1 O resumes a skipped goal in the same draft without granting execution', (t) => {
  const f = repairFixture(t);
  const wizard = firstGoal(f.web);
  const before = executionCounts(f.store);
  const count = f.store.all('tasks').length;
  const { checkpoint, next } = wizard.save('complete', 'Explain negative sums', 'skip');
  f.reopen();
  assert.deepEqual(wizard.read().saved.checkpoint, checkpoint);
  assert.equal(f.store.all('tasks').length, count);
  assert.throws(
    () => wizard.write({ ...next, preparationDigest: '0'.repeat(64), idempotencyKey: 'stale' }),
    firstExamples.stale,
  );
  assert.equal(f.store.all('tasks').length, count);
  const receipt = wizard.write(next);
  const { handoff, canStart } = wizard.read();
  assert.ok(handoff && handoff.state === 'DRAFT');
  assert.equal(canStart, false);
  const { taskId } = handoff;
  assert.equal(f.task(taskId).goal, checkpoint.goal);
  const page: TodayView = f.web('today_get', { projectId, section: 'drafts' });
  assert.equal(
    page.projection?.sections.drafts?.items.filter((row) => row.taskId === taskId).length,
    1,
  );
  const draft: DraftView = f.web('draft_get', { projectId, taskId });
  assert.equal(draft.revision, handoff.revision);
  assert.equal(draft.startAvailability.confirm.available, false);
  f.reopen();
  assert.deepEqual(wizard.write(next), { ...receipt, duplicate: true });
  assert.equal(wizard.read().handoff?.taskId, taskId);
  assert.equal(f.store.all('tasks').length, count + 1);
  assert.deepEqual(executionCounts(f.store), before);
});

test('42.8.1 O to C returns to the exact read-only report after restart without a second run', async (t) => {
  const f = await inspectionFixture(t, 'service');
  const wizard = firstGoal(f.web);
  const before = executionCounts(f.store);
  const { next } = wizard.save('inspect', 'Check the value regression');
  wizard.write(next);
  const picker = wizard.read();
  assert.equal(picker.canChooseChanges, true);
  assert.equal(picker.canInspect, false);
  const args: WizardFirstInspection = {
    ...prepare,
    sourceBranch: 'regression',
    wizard: wizard.binding(picker),
  };
  const { inspectionId }: InspectionReceipt = f.web('inspection_prepare', { ...args });
  await f.restart();
  const resumed = wizard.read();
  assert.deepEqual(resumed.saved.checkpoint?.destination, { kind: 'inspection', inspectionId });
  assert.equal(resumed.canInspect, true);
  assert.equal(resumed.canStart, false);
  assert.deepEqual(executionCounts(f.store), before);
  const { receipt } = f.start(f.read(inspectionId));
  const result = await f.finish(inspectionId);
  assert.equal(result.state, 'reported');
  assert.equal(result.report?.checks[0].outcome, 'failed');
  assert.ok(result.report?.checks[0].evidenceRef);
  assert.equal(result.report?.review.outcome, 'not_run');
  assert.deepEqual(f.reviews, []);
  await f.restart();
  assert.equal(wizard.read().canInspect, false);
  const page: TodayView = f.web('today_get', { projectId, section: 'acceptance' });
  const item = page.projection?.sections.acceptance?.items.find(
    (r) => r.kind === 'inspection' && r.inspectionId === inspectionId,
  );
  assert.ok(item?.kind === 'inspection');
  assert.equal(item.taskId, null);
  assert.equal(item.reportVersion, result.reportVersion);
  assert.deepEqual(f.read(inspectionId, item.reportVersion).report, result.report);
  const readOnly = { status: 409, code: 'inspection_read_only' };
  assert.throws(() => f.web('tasks_start', { projectId, taskId: inspectionId }), readOnly);
  assert.throws(() => f.web('merge_enqueue', { projectId, candidateId: inspectionId }), readOnly);
  assert.deepEqual(
    f.store.db
      .prepare('SELECT id FROM operations WHERE inspection_id=?')
      .all(inspectionId)
      .map((r) => r.id),
    [receipt.operationId],
  );
  f.clean('O/C returned to the original offline report');
});

test('42.8.1 O to R rejects a different inspection of the same commits and keeps one linked draft', (t) => {
  const f = repairFixture(t);
  const wizard = firstGoal(f.web);
  const before = executionCounts(f.store);
  const count = f.store.all('tasks').length;
  const { goal } = repairInput(f.initial);
  const { checkpoint, next } = wizard.save('repair', goal);
  wizard.write(next);
  const picker = wizard.read();
  assert.equal(picker.canChooseChanges, true);
  const { inspectionId }: InspectionReceipt = f.web('inspection_prepare', {
    ...prepare,
    wizard: wizard.binding(picker),
  });
  const current = readInspection(f.store, inspectionId)!;
  assert.notEqual(inspectionId, f.initial.inspectionId);
  assert.equal(current.snapshotDigest, f.initial.snapshotDigest);
  const selected = wizard.read();
  assert.deepEqual(selected.saved.checkpoint?.destination, { kind: 'inspection', inspectionId });
  const input: WizardFirstRepair = {
    ...repairInput(current),
    inputId: checkpoint.inputId,
    wizard: wizard.binding(selected),
  };
  const create = (update: Partial<WizardFirstRepair> = {}): LinkedRepairReceipt =>
    f.web('inspection_repair_draft', { ...input, ...update });
  assert.throws(() => create({ sourceInspectionId: f.initial.inspectionId }), { status: 409 });
  assert.throws(() => create({ goal: 'Substituted goal' }), { status: 409 });
  assert.deepEqual(wizard.read().saved, selected.saved);
  assert.equal(f.store.all('tasks').length, count);
  const { taskId } = create();
  f.reopen();
  assert.equal(wizard.read().handoff?.taskId, taskId);
  assert.equal(f.task(taskId).linkedRepair?.sourceInspectionId, inspectionId);
  assert.deepEqual(readInspection(f.store, inspectionId), current);
  f.g('update-ref', 'refs/heads/topic', f.base, f.head);
  const stale: DraftView = f.web('draft_get', { projectId, taskId });
  assert.ok(stale.repairReason);
  assert.equal(wizard.read().canStart, false);
  assert.equal(f.store.all('tasks').length, count + 1);
  assert.equal(f.task(taskId).workspace, '');
  assert.deepEqual(executionCounts(f.store), before);
});

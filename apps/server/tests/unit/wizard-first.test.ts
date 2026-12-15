import assert from 'node:assert/strict';
import test from 'node:test';
import type { InspectionView } from '../../src/server/types.js';
import { wizardFirstView } from '../../src/server/wizard-first.js';
import {
  decodeWizardCheckpoint,
  validFirstInput,
  wizardCheckpointKey,
  wizardReceiptKey,
} from '../../src/store/wizard-first.js';
import { draftExamples } from '../fixtures/draft-handoff.js';
import { fixedPlan } from '../fixtures/inspection.js';
import { firstExamples } from '../fixtures/wizard-first.js';

const { fill, inspect, complete, repair, legacy } = firstExamples;

test('42.7.1 missing first goal keeps old progress, malformed or newer data stays protected', () => {
  const saved = decodeWizardCheckpoint('p', undefined);
  assert.equal(saved.status, 'empty');
  assert.equal(wizardFirstView({ projectId: 'p', preparation: null, saved }).canFill, true);
  const checkpoint = inspect.saved.checkpoint;
  assert.deepEqual(decodeWizardCheckpoint('p', checkpoint), inspect.saved);
  for (const value of [
    null,
    legacy.completed,
    { ...checkpoint, version: 2 },
    { ...checkpoint, projectId: 'other' },
    { ...checkpoint, intent: 'complete' },
    { ...checkpoint, approved: true },
    { ...checkpoint, state: 'skipped' },
    { ...checkpoint, destination: { kind: 'draft', taskId: 't' } },
  ]) {
    const view = wizardFirstView({ ...fill, saved: decodeWizardCheckpoint('p', value) });
    assert.equal(view.saved.status, 'unsupported');
    assert.equal(view.canFill || view.canStart || view.canInspect, false);
  }
  assert.equal(validFirstInput({ ...firstExamples.save.input, start: true }), false);
  assert.notEqual(wizardCheckpointKey('p', 'a'), wizardCheckpointKey('p', 'b'));
  assert.notEqual(wizardReceiptKey('p', 'a', 0, 'key'), wizardReceiptKey('p', 'a', 1, 'key'));
});

test('42.7.2 selecting changes or skipping setup never grants check or draft execution', () => {
  const sources = {
    projectId: 'p',
    available: true,
    reason: null,
    branches: ['main', 'topic'],
    defaultBase: 'main',
    selectionEnabled: true,
    repairEnabled: true,
  };
  const inspection: InspectionView = {
    inspectionId: 'inspection:first-1',
    projectId: 'p',
    state: 'awaiting_confirmation',
    plan: { ...fixedPlan, review: null },
    snapshotDigest: 'a'.repeat(64),
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    clearedAt: null,
    operationId: null,
    report: null,
    reportVersion: null,
    failure: null,
    readOnly: true,
    freshness: 'current',
    execution: null,
    stopRequested: false,
    canStart: true,
    canCancel: true,
    canRepair: false,
    canDeliver: false,
  };
  assert.deepEqual(wizardFirstView({ ...repair, sources, inspection }), repair);
  const skipped = decodeWizardCheckpoint('p', {
    ...fill.saved.checkpoint,
    state: 'skipped',
  });
  assert.equal(skipped.status, 'saved');
  assert.deepEqual(wizardFirstView({ ...fill, saved: skipped, sources, inspection }), {
    ...fill,
    saved: skipped,
  });
  assert.deepEqual(wizardFirstView({ ...inspect, sources, inspection }), inspect);
  for (const patch of [
    { inspection: undefined },
    { inspection: { ...inspection, freshness: 'changed' as const } },
    { inspection: { ...inspection, projectId: 'other' } },
    { inspection: { ...inspection, canStart: false } },
    { preparation: { ...inspect.preparation!, checkSetVersion: 2 } },
    { preparation: { ...inspect.preparation!, openProposalId: 'changed' } },
  ]) {
    const view = wizardFirstView({ ...inspect, sources, inspection, ...patch });
    assert.equal(view.canInspect || view.canStart, false);
  }
});

test('42.7.2 start follows the same draft, current target and complete confirm preflight', () => {
  const { handoff, startFacts: facts, summary, readiness } = draftExamples.success;
  const availability = {
    confirm: { available: true, reasons: [] },
    defaults: { available: false, reasons: [] },
    assessment: { summary, readiness },
  };
  const task = { id: handoff.taskId, projectId: handoff.projectId, status: handoff.state };
  const draft = { task, handoff, facts, availability };
  assert.deepEqual(wizardFirstView({ ...complete, draft }), complete);
  const repairDraft = {
    ...draft,
    task: {
      ...task,
      linkedRepair: {
        sourceInspectionId: 'inspection:first-1' as const,
        snapshotDigest: 'a'.repeat(64),
        reportVersion: null,
        base: fixedPlan.base,
        source: fixedPlan.source,
        files: fixedPlan.files,
        authors: fixedPlan.authors,
        additionalPaths: [],
        failure: 'Addition failed',
        repairDigest: 'b'.repeat(64),
      },
    },
    facts: { ...facts, intent: 'repair' as const },
    repairReason: null,
  };
  const linked = {
    projectId: 'p',
    saved: decodeWizardCheckpoint('p', { ...complete.saved.checkpoint, intent: 'repair' }),
    preparation: { ...complete.preparation, intent: 'repair' as const },
    draft: repairDraft,
  };
  assert.equal(wizardFirstView(linked).canStart, true);
  assert.equal(
    wizardFirstView({ ...linked, draft: { ...repairDraft, repairReason: 'stale' } }).canStart,
    false,
  );
  assert.equal(wizardFirstView({ ...linked, draft }).canStart, false);
  assert.equal(wizardFirstView({ ...complete, draft: repairDraft }).canStart, false);
  for (const patch of [
    { preparation: null },
    { draft: { ...draft, facts: { ...facts, targetHead: 'b'.repeat(40) } } },
    { draft: { ...draft, availability: { ...availability, assessment: undefined } } },
    {
      draft: { ...draft, availability: { ...availability, assessment: draftExamples.noReviewer } },
    },
    { draft: { ...draft, handoff: { ...handoff, taskId: 'other' } } },
    { draft: { ...draft, task: { ...task, status: 'QUEUED' as const } } },
  ]) {
    const view = wizardFirstView({ ...complete, draft, ...patch });
    assert.equal(view.canStart || view.canInspect, false);
  }
});

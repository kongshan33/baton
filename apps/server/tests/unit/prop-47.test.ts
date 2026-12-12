// Covers design.md Property 47: 修订分流按任务状态 (Task 18.8, R19.6, R19.11, R19.12, R19.16, R19.17).
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { revisionPlan } from '../../src/workflow/revision.js';
import type { Status, Task } from '../../src/domain/types.js';

const ALL_STATUSES: Status[] = [
  'DRAFT',
  'QUEUED',
  'RUNNING',
  'WAITING_INPUT',
  'PAUSED',
  'RECOVERING',
  'DONE',
  'FAILED',
  'CANCELLED',
];

const ALL_STOPS: Task['stopRequested'][] = [
  null,
  'cancel',
  'pause',
  'wait',
  'revision',
  'contract_revision',
  'policy',
  'budget',
  'reassign',
];

test('Property 47: revisionPlan routes every (status, stopRequested, unconfirmedRuns) combination per R19', () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...ALL_STATUSES),
      fc.constantFrom(...ALL_STOPS),
      fc.array(fc.constantFrom('run-1', 'run-2'), { maxLength: 2 }),
      fc.option(fc.constant('run-active'), { nil: null }),
      (status, stopRequested, unconfirmed, activeRun) => {
        const diff = { goal: 'Updated goal' };
        const plan = revisionPlan(
          { id: 't1', status, stopRequested, activeRun },
          unconfirmed,
          diff,
        );

        if (status === 'DONE' || status === 'FAILED' || status === 'CANCELLED') {
          assert.equal(plan.kind, 'reject_terminal');
          assert.deepEqual(plan.suggestedAction, {
            kind: 'create_related_task',
            fromTaskId: 't1',
            diff,
          });
        } else if (status === 'DRAFT') {
          assert.equal(plan.kind, 'reject_draft');
        } else if (
          status === 'RUNNING' ||
          (['QUEUED', 'PAUSED'].includes(status) && (activeRun || unconfirmed.length > 0))
        ) {
          if (stopRequested === 'cancel' || stopRequested === 'budget') {
            assert.equal(plan.kind, 'reject_stopping');
            assert.equal(plan.reason, stopRequested);
          } else {
            assert.equal(plan.kind, 'request_stop');
            const expectReuse =
              stopRequested === 'pause' ||
              stopRequested === 'wait' ||
              stopRequested === 'policy' ||
              stopRequested === 'contract_revision';
            assert.equal(plan.reuseExistingStop, expectReuse);
          }
        } else if (status === 'RECOVERING') {
          assert.equal(plan.kind, 'reuse_recovery_stop');
        } else if (status === 'WAITING_INPUT') {
          if (unconfirmed.length > 0 || activeRun !== null) {
            assert.equal(plan.kind, 'wait_retry');
          } else {
            assert.equal(plan.kind, 'apply_now');
          }
        } else {
          // QUEUED or PAUSED with no outstanding writer or check.
          assert.equal(unconfirmed.length, 0);
          assert.equal(activeRun, null);
          assert.equal(plan.kind, 'apply_now');
        }
      },
    ),
    { numRuns: 300 },
  );
});

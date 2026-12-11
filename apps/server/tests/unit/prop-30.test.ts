// Feature: coordinator-command-center, Property 30: 偏差决定展开状态
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  buildReport,
  type ReportContractRevision,
  type ReportFacts,
  type ReportTaskInput,
} from '../../src/workflow/report.js';
import type { CheckRun, Review } from '../../src/domain/types.js';

function cleanBaseFacts(): ReportFacts {
  const task: ReportTaskInput = {
    id: 'task-clean',
    projectId: 'proj-1',
    goal: 'Clean task',
    status: 'DONE',
    phase: 'FINALIZE',
    specVersion: 1,
    spentMs: 10_000,
    maxMs: 100_000, // 10% <= 70%
    repairRounds: 0,
    reassignments: 0,
    error: null,
  };
  const check: CheckRun = {
    id: 'chk-1',
    taskId: task.id,
    candidateId: 'cand-1',
    definitionHash: 'h',
    argv: ['npm', 'test'],
    exitCode: 0,
    passed: true,
    error: null,
    stdout: '',
    stderr: '',
    startedAt: 1000,
  };
  const review: Review = {
    id: 'rev-1',
    taskId: task.id,
    candidateId: 'cand-1',
    specVersion: 1,
    inputSeq: 0,
    policyVersion: 1,
    runId: 'run-r1',
    integrationId: 'reviewer-1',
    fingerprint: 'fp',
    model: null,
    sessionId: 'sess-1',
    authorRunId: 'run-d1',
    independent: true,
    snapshotHash: 'sh',
    valid: true,
    error: null,
    rawHash: 'rh',
    output: null,
    createdAt: 2000,
    reviewKind: 'independent',
    independenceLevel: 'L2',
  };
  return { task, checks: [check], reviews: [review], events: [{ id: 'ev-1', kind: 'task.done' }] };
}

test('Property 30: expandedByDefault iff at least one deviation exists; clean task shows 未记录偏差', () => {
  const clean = buildReport(cleanBaseFacts());
  assert.equal(clean.deviations.length, 0);
  assert.equal(clean.expandedByDefault, false);
  assert.equal(clean.l1Summary, '未记录偏差');

  fc.assert(
    fc.property(
      fc.record({
        reassigned: fc.boolean(),
        prefDeviated: fc.boolean(),
        repairRounds: fc.integer({ min: 0, max: 3 }),
        scopeExpanded: fc.boolean(),
        conflict: fc.boolean(),
        budgetPct: fc.integer({ min: 10, max: 100 }),
        sameSource: fc.boolean(),
        waitedRevision: fc.boolean(),
      }),
      (cfg) => {
        const base = cleanBaseFacts();
        const task: ReportTaskInput = {
          ...base.task,
          reassignments: cfg.reassigned ? 1 : 0,
          repairRounds: cfg.repairRounds,
          spentMs: cfg.budgetPct * 1000,
          maxMs: 100_000,
        };
        const reviews = base.reviews!.map((r) => ({
          ...r,
          reviewKind: cfg.sameSource ? ('same_source' as const) : ('independent' as const),
          independent: !cfg.sameSource,
        }));
        const routingDecisions = cfg.prefDeviated
          ? [
              {
                id: 'rd-1',
                phase: 'IMPLEMENT',
                chosenIntegrationId: 'codex',
                deviatedFromUserChoice: true,
                preferredIntegrationId: 'claude',
                createdAt: 1000,
              },
            ]
          : [];
        const contractRevisions: ReportContractRevision[] = [];
        if (cfg.scopeExpanded) {
          contractRevisions.push({
            id: 'rev-scope',
            baseSpecVersion: 1,
            appliedSpecVersion: 2,
            origin: 'scope_violation',
            state: 'applied',
            stopPath: null,
            stopStatus: null,
            stopRequestedAt: null,
            appliedAt: 2000,
            cancelledAt: null,
          });
        }
        if (cfg.waitedRevision) {
          contractRevisions.push({
            id: 'rev-wait',
            baseSpecVersion: 2,
            appliedSpecVersion: 3,
            origin: 'manual',
            state: 'applied',
            stopPath: 'own_request',
            stopStatus: 'confirmed',
            stopRequestedAt: 10_000,
            appliedAt: 25_000,
            cancelledAt: null,
          });
        }
        const mergePreview = cfg.conflict
          ? { id: 'mp-1', result: 'conflict' as const, conflictFiles: ['src/a.ts'] }
          : null;

        const hasAnyDeviation =
          cfg.reassigned ||
          cfg.prefDeviated ||
          cfg.repairRounds > 0 ||
          cfg.scopeExpanded ||
          cfg.conflict ||
          cfg.budgetPct > 70 ||
          cfg.sameSource ||
          cfg.waitedRevision;

        const report = buildReport({
          ...base,
          task,
          reviews,
          routingDecisions,
          contractRevisions,
          mergePreview,
        });

        assert.equal(report.expandedByDefault, hasAnyDeviation);
        if (!hasAnyDeviation) {
          assert.equal(report.l1Summary, '未记录偏差');
        }
        if (cfg.sameSource) {
          assert.ok(
            report.l1.some((t) => t.label === '同源审查' && t.deviation),
            'same-source review must produce 同源审查 deviation tag in L1',
          );
        }
        if (cfg.waitedRevision) {
          const revTag = report.l1.find((t) => t.label === '契约修改' && t.deviation);
          assert.ok(revTag, 'waited contract revision must produce 契约修改 deviation tag in L1');
          const revDev = report.deviations.find((d) => d.kind === 'contract_revision');
          assert.ok(revDev);
          assert.equal(revDev.oldSpecVersion, 2);
          assert.equal(revDev.newSpecVersion, 3);
          assert.equal(revDev.waitSeconds, 15);
          assert.equal(revDev.stopOutcome, '已停止');
        }
      },
    ),
    { numRuns: 200 },
  );
});

test('Property 30: apply_now contract revision (no stop wait) does NOT create contract_revision deviation', () => {
  const base = cleanBaseFacts();
  const report = buildReport({
    ...base,
    contractRevisions: [
      {
        id: 'rev-instant',
        baseSpecVersion: 1,
        appliedSpecVersion: 2,
        origin: 'manual',
        state: 'applied',
        stopPath: null,
        stopStatus: null,
        stopRequestedAt: null,
        appliedAt: 2000,
        cancelledAt: null,
      },
    ],
  });
  assert.equal(report.expandedByDefault, false);
  assert.equal(report.l1Summary, '未记录偏差');
});

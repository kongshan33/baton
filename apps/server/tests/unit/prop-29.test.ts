// Feature: coordinator-command-center, Property 29: 汇报卡由事实生成
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  buildDigestEvent,
  buildReport,
  type ReportFacts,
  type ReportTaskInput,
} from '../../src/workflow/report.js';
import type { CheckRun, Review, Status } from '../../src/domain/types.js';

const statuses: Status[] = [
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

function makeTask(overrides: Partial<ReportTaskInput> = {}): ReportTaskInput {
  return {
    id: 'task-1',
    projectId: 'proj-1',
    goal: 'Implement report builder',
    status: 'DONE',
    phase: 'FINALIZE',
    specVersion: 1,
    spentMs: 60_000,
    maxMs: 600_000,
    repairRounds: 0,
    error: null,
    acceptance: ['AC-1 works'],
    acceptanceIds: ['AC-1'],
    ...overrides,
  };
}

function makeCheck(id: string, passed: boolean, purgedAt?: number | null): CheckRun {
  return {
    id,
    taskId: 'task-1',
    candidateId: 'cand-1',
    definitionHash: 'h',
    argv: ['npm', 'test'],
    exitCode: passed ? 0 : 1,
    passed,
    error: null,
    stdout: '',
    stderr: '',
    startedAt: 1000,
    purgedAt: purgedAt ?? null,
  };
}

function makeReview(id: string, overrides: Partial<Review> = {}): Review {
  return {
    id,
    taskId: 'task-1',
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
    output: {
      candidate_id: 'cand-1',
      spec_version: 1,
      verdict: 'pass',
      acceptance_results: [{ id: 'AC-1', status: 'pass', evidence: 'ok' }],
      findings: [],
      rechecks: [],
      redlines: [
        {
          id: 'no_scope_creep',
          verdict: 'pass',
          evidence: 'within scope',
          file: 'src/a.ts',
          line: 12,
        },
      ],
    },
    createdAt: 2000,
    reviewKind: 'independent',
    independenceLevel: 'L2',
    ...overrides,
  };
}

test('Property 29: L0 <= 40 code points, L1 <= 5 tags with sourceRef or 未知, Coordinator summary never overrides facts', () => {
  fc.assert(
    fc.property(
      fc.constantFrom(...statuses),
      fc.integer({ min: 0, max: 10 }),
      fc.integer({ min: 0, max: 5 }),
      fc.boolean(),
      fc.integer({ min: 77777, max: 99999 }),
      (status, checkCount, repairRounds, hasReview, fakeSummaryNum) => {
        const checks = Array.from({ length: checkCount }, (_, i) =>
          makeCheck(`chk-${i}`, i % 2 === 0),
        );
        const reviews = hasReview ? [makeReview('rev-1')] : [];
        const events = [{ id: 'ev-1', kind: 'task.created' }];
        const facts: ReportFacts = {
          task: makeTask({ status, repairRounds }),
          checks,
          reviews,
          events,
          coordinatorSummary: `Coordinator claims ${fakeSummaryNum} tests passed!`,
        };
        const report = buildReport(facts);

        // L0 <= 40 code points & ordered Result · Evidence · Action
        assert.ok([...report.l0].length <= 40, `L0 exceeded 40 code points: ${report.l0}`);
        assert.equal(
          report.l0,
          `${report.l0Parts.result}·${report.l0Parts.evidence}·${report.l0Parts.action}`,
        );

        // L1 <= 5 tags
        assert.ok(report.l1.length <= 5, `L1 exceeded 5 tags: ${report.l1.length}`);

        // Every L1 tag either has a sourceRef or has value '未知' and deviation=true
        for (const tag of report.l1) {
          if (tag.sourceRef === null) {
            assert.equal(tag.value, '未知');
            assert.equal(tag.deviation, true);
          } else {
            assert.ok(tag.sourceRef.length > 0);
          }
        }

        // Coordinator summary is labeled '摘要' and its fake number never leaks into L0/L1
        assert.ok(report.summary !== null);
        assert.equal(report.summary.label, '摘要');
        assert.ok(!report.l0.includes(String(fakeSummaryNum)));
        for (const tag of report.l1) {
          assert.ok(!tag.value.includes(String(fakeSummaryNum)));
        }

        // Digest event references >= 1 existing event
        const digest = buildDigestEvent(report, events);
        assert.ok(digest.source_event_refs.length >= 1);
        assert.ok(digest.source_event_refs.includes('ev-1'));
      },
    ),
    { numRuns: 200 },
  );
});

test('Property 29: purged evidence generates no L3 references and sets evidencePurgedNotice', () => {
  const facts: ReportFacts = {
    task: makeTask({ status: 'DONE' }),
    checks: [makeCheck('chk-purged', true, 5000)],
    reviews: [makeReview('rev-purged', { purgedAt: 5000 })],
    candidates: [
      {
        id: 'cand-purged',
        taskId: 'task-1',
        projectId: 'proj-1',
        specVersion: 1,
        tree: 't',
        base: 'b',
        archive: '/tmp/a.tar',
        sha256: 'abc',
        createdAt: 1000,
        purgedAt: 5000,
      },
    ],
    events: [{ id: 'ev-1', kind: 'task.done' }],
  };
  const report = buildReport(facts);
  assert.equal(report.evidencePurged, true);
  assert.equal(report.evidencePurgedNotice, '证据已过期清除');
  assert.equal(
    report.l3.some((r) => r.id === 'chk-purged' || r.id === 'rev-purged' || r.id === 'cand-purged'),
    false,
  );
});

test('Property 29: v0.8 fields (traceability, independence, redlines file:line, trailerPreview) are populated', () => {
  const report = buildReport({
    task: makeTask({ status: 'DONE' }),
    checks: [makeCheck('chk-1', true)],
    reviews: [makeReview('rev-1')],
    trailerPreview: 'Baton-Task: task-1',
  });
  assert.equal(report.v08.acceptanceTraceability.total, 1);
  assert.equal(report.v08.acceptanceTraceability.verified, 1);
  assert.equal(report.v08.acceptanceTraceability.coverage, 1);
  assert.equal(report.v08.reviewerIndependenceLevel, 'L2');
  assert.equal(report.v08.redlines[0].location, 'src/a.ts:12');
  assert.equal(report.v08.trailerPreview, 'Baton-Task: task-1');
});

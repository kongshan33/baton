import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGate, type GateFacts } from '../../src/core/gate.js';
import { passing } from '../support/gate-facts.js';
const conditions = (f: GateFacts) => evaluateGate(f).failures.map((x) => x.condition);
test('gate passes when every condition holds', () => {
  assert.deepEqual(evaluateGate(passing()), { ok: true, failures: [] });
});
test('gate reports every unmet condition with evidence ids', () => {
  const f = passing();
  f.candidateArchiveSha256 = null;
  f.checkRuns[0]!.passed = false;
  f.reviewer = { eligible: false, fingerprint: 'fp' };
  f.findings.push({
    id: 'f-high',
    taskId: 't1',
    severity: 'high',
    status: 'open',
    resolvedCandidate: null,
  } as GateFacts['findings'][number]);
  f.approvals = [];
  const { ok, failures } = evaluateGate(f);
  assert.equal(ok, false);
  assert.deepEqual(failures, [
    { condition: 'candidate_current', evidenceIds: ['c1'], missing: 'archive_hash' },
    { condition: 'check:unit', evidenceIds: ['run1'], missing: 'check_failed' },
    { condition: 'review_pass', evidenceIds: ['r1'], missing: 'reviewer_eligible' },
    { condition: 'finding:f-high', evidenceIds: ['f-high'], missing: 'resolution' },
    { condition: 'human_acceptance', evidenceIds: ['c1'], missing: 'approval' },
  ]);
});
test('gate treats evidence bound to another candidate or version as missing', () => {
  const f = passing();
  f.checkRuns[0]!.candidateId = 'old';
  f.review!.specVersion = 1;
  assert.deepEqual(conditions(f), ['check:unit', 'review_pass']);
  assert.equal(evaluateGate(f).failures[0].missing, 'check_run');
});
test('gate rejects a stale or mismatched candidate request', () => {
  const f = passing();
  f.requestedCandidateId = 'c0';
  assert.deepEqual(evaluateGate(f).failures, [
    { condition: 'candidate_current', evidenceIds: ['c1'], missing: 'latest_candidate' },
  ]);
  const g = passing();
  g.policy = { ...g.policy!, actions: ['launch'] };
  assert.equal(evaluateGate(g).failures[0].missing, 'authorization');
});
test('gate requires check definitions and aligned check runs', () => {
  const f = passing();
  f.pipeline.checks = [];
  assert.deepEqual(conditions(f), ['check:*', 'check:*']);
  const g = passing();
  g.checkRuns = [undefined];
  assert.deepEqual(evaluateGate(g).failures, [
    { condition: 'check:unit', evidenceIds: [], missing: 'check_run' },
  ]);
});
test('gate requires every acceptance criterion to pass in the review', () => {
  const f = passing();
  f.task.acceptance = ['a1', 'a2'];
  assert.deepEqual(evaluateGate(f).failures, [
    { condition: 'review_pass', evidenceIds: ['r1'], missing: 'acceptance' },
  ]);
});
test('human acceptance is only required when the pipeline asks for it', () => {
  const f = passing();
  f.approvals = [];
  f.pipeline.humanRequired = false;
  assert.equal(evaluateGate(f).ok, true);
});

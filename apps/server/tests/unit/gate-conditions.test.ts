// Covers design.md Property 1 (was tests/prop-01.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { evaluateGate, type GateFacts } from '../../src/core/gate.js';
import { hash } from '../../src/domain/hash.js';
import { passing } from '../support/gate-facts.js';

/**
 * Each flag breaks exactly one aspect of an otherwise passing gate. The oracle maps flags to the set
 * of unmet conditions without reading GateFacts, so it is independent of evaluateGate's code.
 */
interface Flags {
  archiveChanged: boolean;
  wrongRequest: boolean;
  notLatest: boolean;
  noAuthorization: boolean;
  checkMissing: boolean;
  checkFailed: boolean;
  checkPurged: boolean;
  reviewInvalid: boolean;
  reviewVerdict: boolean;
  reviewerIneligible: boolean;
  reviewPurged: boolean;
  sameSourceReview: boolean;
  sameSourceSettingAtStart: boolean | undefined;
  acceptanceFailed: boolean;
  highFinding: boolean;
  lowFinding: boolean;
  approvalMissing: boolean;
  humanRequired: boolean;
  openRequest: boolean;
  writer: boolean;
  unconsumedInput: boolean;
  unconfirmedStop: boolean;
  otherEffect: boolean;
}
const flag = fc.boolean();
const flags: fc.Arbitrary<Flags> = fc.record({
  archiveChanged: flag,
  wrongRequest: flag,
  notLatest: flag,
  noAuthorization: flag,
  checkMissing: flag,
  checkFailed: flag,
  checkPurged: flag,
  reviewInvalid: flag,
  reviewVerdict: flag,
  reviewerIneligible: flag,
  reviewPurged: flag,
  sameSourceReview: flag,
  sameSourceSettingAtStart: fc.constantFrom<boolean | undefined>(true, false, undefined),
  acceptanceFailed: flag,
  highFinding: flag,
  lowFinding: flag,
  approvalMissing: flag,
  humanRequired: flag,
  openRequest: flag,
  writer: flag,
  unconsumedInput: flag,
  unconfirmedStop: flag,
  otherEffect: flag,
});

function build(x: Flags): GateFacts {
  const f = passing();
  if (x.archiveChanged) f.candidateArchiveSha256 = 'tampered';
  if (x.wrongRequest) f.requestedCandidateId = 'other';
  if (x.notLatest) f.latestCandidateId = 'newer';
  if (x.noAuthorization) f.workspaceAllowed = false;
  if (x.checkMissing) f.checkRuns = [undefined];
  else {
    if (x.checkFailed) f.checkRuns[0]!.passed = false;
    if (x.checkPurged) f.checkRuns[0]!.purgedAt = 5;
  }
  if (x.sameSourceReview) {
    f.review!.independent = false;
    f.review!.reviewKind = 'same_source';
    if (x.sameSourceSettingAtStart !== undefined)
      f.review!.sameSourceSettingAtStart = x.sameSourceSettingAtStart;
    else delete f.review!.sameSourceSettingAtStart;
  }
  if (x.reviewInvalid) f.review!.valid = false;
  if (x.reviewVerdict) f.review!.output!.verdict = 'changes_requested';
  if (x.reviewerIneligible) f.reviewer = { eligible: false, fingerprint: 'fp' };
  if (x.acceptanceFailed) f.review!.output!.acceptance_results[0].status = 'fail';
  if (x.reviewPurged) f.review!.purgedAt = 5;
  if (x.highFinding)
    f.findings.push({
      id: 'f-high',
      taskId: 't1',
      severity: 'high',
      status: 'open',
      resolvedCandidate: null,
    } as GateFacts['findings'][number]);
  if (!x.lowFinding) f.findings = f.findings.filter((y) => y.severity !== 'low');
  f.pipeline.humanRequired = x.humanRequired;
  if (x.approvalMissing) f.approvals = [];
  if (x.openRequest) f.runtime.openRequests = ['q1'];
  if (x.writer) f.runtime.activeWriters = ['run-x'];
  if (x.unconsumedInput) f.runtime.unconsumedInputs = ['i1'];
  if (x.unconfirmedStop) f.runtime.unconfirmedStops = ['cancel:1'];
  if (x.otherEffect) f.runtime.unresolvedEffects = ['launch:1'];
  return f;
}
/** The conditions that must be reported, derived from the flags alone. */
function oracle(x: Flags): Set<string> {
  const out = new Set<string>();
  if (x.archiveChanged || x.wrongRequest || x.notLatest || x.noAuthorization)
    out.add('candidate_current');
  // Purged evidence counts as missing and is reported under its own condition.
  if (x.checkMissing) out.add('check:unit');
  else if (x.checkPurged) out.add('evidence_purged:run1');
  else if (x.checkFailed) out.add('check:unit');
  const badSameSource = x.sameSourceReview && x.sameSourceSettingAtStart !== true;
  if (x.reviewPurged) out.add('evidence_purged:r1');
  else if (
    x.reviewInvalid ||
    x.reviewVerdict ||
    x.reviewerIneligible ||
    x.acceptanceFailed ||
    badSameSource
  )
    out.add('review_pass');
  if (x.highFinding) out.add('finding:f-high');
  if (x.humanRequired && x.approvalMissing) out.add('human_acceptance');
  if (x.openRequest) out.add('open_requests');
  if (x.writer) out.add('active_writer');
  if (x.unconsumedInput) out.add('unconsumed_inputs');
  if (x.unconfirmedStop) out.add('stop_confirmation');
  if (x.otherEffect) out.add('unresolved_effects');
  return out;
}

test('Property 1: the gate reports exactly the unmet conditions, all of them', () => {
  fc.assert(
    fc.property(flags, (x) => {
      const result = evaluateGate(build(x));
      const reported = result.failures.map((y) => y.condition);
      assert.deepEqual(new Set(reported), oracle(x), JSON.stringify(x));
      assert.equal(result.ok, oracle(x).size === 0);
      // Each condition appears once, except check:* which may repeat for aligned runs.
      assert.equal(new Set(reported).size, reported.length);
      for (const failure of result.failures) assert.ok(failure.missing);
      if (x.sameSourceReview && x.sameSourceSettingAtStart !== true && !x.reviewPurged) {
        const rev = result.failures.find((y) => y.condition === 'review_pass');
        assert.equal(rev?.missing, 'same_source_setting_off');
        assert.deepEqual(rev?.evidenceIds, ['r1']);
      }
    }),
    { numRuns: 2000 },
  );
});

test('Property 1: the all-clear facts pass', () => {
  assert.equal(evaluateGate(passing()).ok, true);
});

test('Property 1: runtime conditions keep their order around the evidence conditions', () => {
  const f = build({
    archiveChanged: true,
    wrongRequest: false,
    notLatest: false,
    noAuthorization: false,
    checkMissing: false,
    checkFailed: false,
    checkPurged: false,
    reviewInvalid: false,
    reviewVerdict: false,
    reviewerIneligible: false,
    reviewPurged: false,
    sameSourceReview: false,
    sameSourceSettingAtStart: undefined,
    acceptanceFailed: false,
    highFinding: false,
    lowFinding: true,
    approvalMissing: false,
    humanRequired: true,
    openRequest: true,
    writer: true,
    unconsumedInput: true,
    unconfirmedStop: true,
    otherEffect: true,
  });
  assert.deepEqual(
    evaluateGate(f).failures.map((y) => y.condition),
    [
      'open_requests',
      'active_writer',
      'candidate_current',
      'unconsumed_inputs',
      'stop_confirmation',
      'unresolved_effects',
    ],
  );
});

test('Property 1 (R20 bound checks): evaluateGate judges requiredChecks with checkVerdict, knownFailures and infra', () => {
  const cmd = ['/bin/sh', '-c', 'node --test a.test.js'];
  const outcomeArb = fc.constantFrom(
    'pass',
    'known_only',
    'new_failure',
    'ids_unavailable',
    'infra_cache_miss',
    'missing_run',
    'wrong_version',
    'purged',
  );
  fc.assert(
    fc.property(outcomeArb, (mode) => {
      const f = passing();
      f.pipeline.checkSetVersion = 2;
      f.requiredChecks = [
        {
          key: 'npm:test',
          argv: cmd,
          knownFailures: ['tap:a.test.js::known'],
        },
      ];
      const baseRun = {
        id: 'r-bound',
        taskId: 't1',
        candidateId: 'c1',
        itemKey: 'npm:test',
        checkSetVersion: 2,
        definitionHash: hash(JSON.stringify(cmd)),
        argv: cmd,
        exitCode: 0 as number | null,
        passed: true,
        error: null,
        stdout: '',
        stderr: '',
        cleanup: { quiescent: true },
        startedAt: 1,
        failureClass: null as 'infra' | null,
        infraReason: null as 'dependency_cache_missing' | null,
        extraction: { complete: true, ids: [] as string[] },
      };
      const run = { ...baseRun };
      if (mode === 'missing_run') {
        f.checkRuns = [];
      } else {
        if (mode === 'wrong_version') run.checkSetVersion = 1;
        if (mode === 'purged') Object.assign(run, { purgedAt: 99 });
        if (mode === 'known_only') {
          run.exitCode = 1;
          run.passed = false;
          run.extraction = { complete: true, ids: ['tap:a.test.js::known'] };
        }
        if (mode === 'new_failure') {
          run.exitCode = 1;
          run.passed = false;
          run.extraction = {
            complete: true,
            ids: ['tap:a.test.js::known', 'tap:a.test.js::regressed'],
          };
        }
        if (mode === 'ids_unavailable') {
          run.exitCode = 1;
          run.passed = false;
          run.extraction = { complete: false, ids: [] };
        }
        if (mode === 'infra_cache_miss') {
          run.failureClass = 'infra';
          run.infraReason = 'dependency_cache_missing';
          run.exitCode = null;
          run.passed = false;
        }
        f.checkRuns = [run as unknown as GateFacts['checkRuns'][number]];
      }
      const res = evaluateGate(f);
      if (mode === 'pass' || mode === 'known_only') {
        assert.equal(res.ok, true, mode);
        assert.deepEqual(res.failures, []);
      } else if (mode === 'purged') {
        assert.equal(res.ok, false);
        assert.deepEqual(res.failures, [
          { condition: 'evidence_purged:r-bound', evidenceIds: ['r-bound'], missing: 'purged' },
        ]);
      } else {
        assert.equal(res.ok, false);
        const expectedMissing: Record<string, string> = {
          new_failure: 'new_failures',
          ids_unavailable: 'failure_ids_unavailable',
          infra_cache_miss: 'infra:dependency_cache_missing',
          missing_run: 'check_run',
          wrong_version: 'check_run',
        };
        assert.deepEqual(res.failures, [
          {
            condition: 'check:npm:test',
            evidenceIds: mode === 'missing_run' || mode === 'wrong_version' ? [] : ['r-bound'],
            missing: expectedMissing[mode],
          },
        ]);
      }
    }),
    { numRuns: 100 },
  );
});

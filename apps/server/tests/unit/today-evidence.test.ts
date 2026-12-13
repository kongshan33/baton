import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { chainGateCheckResults, GATE_RULE_PACK_VERSION } from '../../src/domain/evidence-chain.js';
import { hash } from '../../src/domain/hash.js';
import { withLocale } from '../../src/domain/i18n.js';
import type {
  Candidate,
  CheckRun,
  Integration,
  Pipeline,
  Review,
  Task,
} from '../../src/domain/types.js';
import { appendObservation } from '../../src/store/observations.js';
import { insertGateCheckResult } from '../../src/store/v08.js';
import { reportActions, requireReportAction } from '../../src/workflow/report-actions.js';
import { reportApproval, reportEvidence } from '../../src/workflow/report.js';
import { git } from '../../src/workspace/workspace.js';
import { setup } from '../support/helpers.js';

function result(t: TestContext, waive = false) {
  const h = setup();
  t.after(() => h.close());
  const { store } = h;
  const task: Task = {
    ...h.task({ acceptance: ['adds'] }),
    status: 'DONE',
    minReviewerIndependence: 'L3',
  };
  const { projectId, specVersion, inputSeq } = task;
  const taskId = task.id;
  const gate = { ...h.gate(task), waiverDecisionIds: waive ? ['exception'] : [] };
  const { candidateId } = gate;
  const candidate: Candidate = {
    id: candidateId,
    taskId,
    projectId,
    specVersion,
    inputSeq,
    policyVersion: 1,
    base: 'base',
    tree: 'tree',
    archive: 'unused',
    sha256: 'digest',
    createdAt: 1,
  };
  const argv = ['fixture'];
  const check: CheckRun = {
    id: 'run',
    taskId,
    candidateId,
    argv,
    definitionHash: hash(JSON.stringify(argv)),
    exitCode: 0,
    passed: true,
    error: null,
    stdout: '',
    stderr: '',
    startedAt: 1,
  };
  const baseRun: CheckRun = { ...check, id: 'before', candidateId: 'original' };
  const review: Review = {
    id: 'reviewed',
    taskId,
    candidateId,
    specVersion,
    inputSeq,
    policyVersion: 1,
    runId: 'reader',
    integrationId: 'other',
    fingerprint: 'fp',
    model: 'other-model',
    sessionId: 'review-session',
    authorRunId: 'writer',
    independent: true,
    snapshotHash: 'snapshot',
    valid: true,
    error: null,
    rawHash: 'hash',
    createdAt: 2,
    independenceLevel: 'L3',
    output: {
      candidate_id: candidateId,
      spec_version: specVersion,
      verdict: 'pass',
      acceptance_results: [{ id: 'AC-1', status: 'pass', evidence: 'run' }],
      findings: [],
      rechecks: [],
    },
  };
  const pipeline: Pipeline = {
    id: taskId,
    developer: 'writer',
    reviewers: ['other'],
    checks: [{ id: 'arithmetic', argv, timeoutMs: 100 }],
    humanRequired: false,
    specVersion,
    policyVersion: 1,
    inputSeq,
    stage: 'done',
    candidateId,
    runId: null,
    reviewId: review.id,
    checkIds: [check.id],
    baselineIds: [baseRun.id],
    baselineCandidateId: baseRun.candidateId,
    reviewWorkspace: null,
    snapshotHash: 'snapshot',
    maxInfraRetries: 0,
    infraFailures: {},
    formatRetries: {},
    failures: [],
    createdAt: 1,
  };
  store.put('tasks', taskId, task);
  store.sql(
    "INSERT INTO events(id,task_id,version,kind,body) VALUES('done',?,?,'task.completed',?)",
    taskId,
    task.version,
    JSON.stringify({ gate }),
  );
  store.put('pipelines', taskId, pipeline);
  store.put('candidates', candidateId, candidate);
  store.put('candidates', baseRun.candidateId, {
    ...candidate,
    id: baseRun.candidateId,
    tree: 'old',
    purpose: 'baseline',
  });
  store.put('reviews', review.id, review);
  for (const run of [check, baseRun]) store.put('checks', run.id, run);
  const waiver = {
    id: 'exception',
    taskId,
    candidateId,
    specVersion,
    ruleId: 'fixture.rule',
    file: 'calc.py',
    hunkHash: 'line',
    reason: 'fixture only',
    issuedBy: 'owner',
    issuedVia: 'command_center',
    issuedAt: 1,
    expiresAt: 1000,
  };
  if (waive)
    store.sql(
      "INSERT INTO decisions(id,task_id,kind,decided_by,via,spec_version,created_at,doc) VALUES(?,?,'waiver','owner','command_center',?,1,?)",
      waiver.id,
      taskId,
      specVersion,
      JSON.stringify(waiver),
    );
  const common = {
    taskId,
    candidateId,
    candidateTreeHash: candidate.tree,
    specVersion,
    checkSetVersion: 0,
    attemptId: 'attempt',
    policyHash: 'policy',
    rulePackVersion: GATE_RULE_PACK_VERSION,
    summary: 'fixture',
    blocking: false,
    evidenceRef: 'fixture',
    startedAt: new Date(10).toISOString(),
    budgetMs: 10,
    durationMs: 2,
  };
  const receipts = chainGateCheckResults([
    {
      ...common,
      id: 'boundary',
      gateLevel: 'GATE_1_BOUNDARY',
      ruleId: waiver.ruleId,
      status: waive ? 'WAIVED' : 'PASS',
      waiverDecisionId: waive ? waiver.id : undefined,
      offending: waive ? [{ file: waiver.file, hunkHash: waiver.hunkHash }] : [],
    },
    { ...common, id: 'semantic', gateLevel: 'GATE_2_SEMANTIC', ruleId: 'meaning', status: 'PASS' },
    {
      ...common,
      id: 'sandbox',
      gateLevel: 'GATE_3_SANDBOX_TEST',
      ruleId: 'gate3.check:arithmetic',
      status: 'PASS',
      evidenceRef: 'check:run',
    },
  ]);
  for (const receipt of receipts) insertGateCheckResult(store, receipt);
  const read = () => reportEvidence(h.store, task, candidateId);
  return { h, store, task, candidate, pipeline, check, baseRun, review, receipts, read };
}

test('R39 shows this result’s L2, original failing check and waiver even when the candidate passed', (t) => {
  const { read, store, review, baseRun } = result(t, true);
  store.put('reviews', review.id, { ...review, independenceLevel: 'L2' });
  store.put('checks', baseRun.id, { ...baseRun, passed: false, exitCode: 1 });
  const facts = read();
  assert.equal(facts.review.required, 'L3');
  assert.deepEqual(facts.review.actual, ['L2']);
  assert.equal(facts.review.baseline, 'failed');
  assert.match(facts.review.deviations.join(' '), /L3/);
  assert.match(facts.review.deviations.join(' '), /arithmetic/);
  assert.match(facts.review.waivers.join(' '), /fixture only/);
  assert.ok(facts.review.evidenceRefs.includes('waiver:exception'));
  assert.equal(withLocale('en', read).digest, facts.digest);
});

test('42.4.3 a below-floor review permits return only and an expired waiver invalidates the report', (t) => {
  const { h, store, task, review } = result(t, true);
  git(h.workspace, ['init', '-b', 'main']);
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
    'test: establish target',
  ]);
  store.put('projects', 'p', { id: 'p', name: 'Project', repo: h.workspace });
  store.sql("UPDATE projects SET target_branch='main' WHERE id='p'");
  store.put('reviews', review.id, { ...review, independenceLevel: 'L2' });
  const before = reportActions(store, task, true, 50);
  assert.ok(!before.canEnqueue && before.canRework);
  assert.match(before.enqueueDisabledReason!, /L3/);
  const binding = { ...before.decision!.locator, idempotencyKey: 'return' };
  requireReportAction(store, task, true, binding, 'rework', 50);
  assert.throws(() =>
    requireReportAction(store, task, true, { ...binding, idempotencyKey: 'queue' }, 'enqueue', 50),
  );
  assert.equal(reportActions(store, task, false, 999).reportVersion, before.reportVersion);
  const expired = reportActions(store, task, true, 1000);
  assert.notEqual(expired.reportVersion, before.reportVersion);
  assert.equal(expired.decision!.locator.resultVersion, binding.resultVersion);
  assert.throws(() => requireReportAction(store, task, true, binding, 'rework', 1000));
});

for (const change of [
  { purgedAt: 4 },
  { ineligibleAt: 4 },
  { valid: false },
  { specVersion: 10 },
  { inputSeq: 2 },
  { candidateId: 'old' },
  { taskId: 'other' },
  { independent: false },
  { independenceLevel: undefined },
])
  test(`R39 never upgrades missing or invalid review evidence (${Object.keys(change)})`, (t) => {
    const { read, store, review } = result(t);
    const before = read();
    assert.deepEqual(before.review.missingEvidence, []);
    assert.equal(before.review.baseline, 'passed');
    assert.deepEqual(before.review.actual, ['L3']);
    store.put('reviews', review.id, { ...review, ...change });
    const after = read();
    assert.equal(after.review.actual, null);
    assert.ok(after.review.missingEvidence.length);
    assert.notEqual(before.digest, after.digest);
  });

test('R39 keeps two distinct review receipts in pipeline order and ignores unbound reviews', (t) => {
  const { read, store, review, pipeline, h } = result(t);
  const before = read();
  store.put('reviews', 'first', { ...review, id: 'first', independenceLevel: 'L2' });
  assert.deepEqual(read(), before);
  store.put('pipelines', pipeline.id, { ...pipeline, firstReviewId: 'first' });
  const both = read();
  assert.deepEqual(both.review.actual, ['L2', 'L3']);
  assert.notEqual(both.digest, before.digest);
  h.restart();
  assert.deepEqual(read(), both);
});

test('R39 high-risk completion identifies missing second review, quality and manual evidence', (t) => {
  const { read, store, pipeline } = result(t);
  store.put('pipelines', pipeline.id, { ...pipeline, riskFloor: 'high' });
  const { review } = withLocale('en', read);
  assert.deepEqual(review.actual, ['L3']);
  assert.match(review.missingEvidence.join(' '), /Second independent review/);
  assert.ok(review.missingEvidence.includes('gate3.acceptance_quality'));
  assert.match(review.missingEvidence.join(' '), /Manual approval/);
});

test('R39 a legacy pipeline missing its check inventory stays visible with unknown evidence', (t) => {
  const { read, store, pipeline } = result(t);
  store.put('pipelines', pipeline.id, {
    ...pipeline,
    checks: undefined,
    checkIds: undefined,
    baselineIds: undefined,
  });
  const { review } = read();
  assert.equal(review.baseline, 'unknown');
  assert.ok(review.missingEvidence.length);
  assert.ok(!review.evidenceRefs.includes('check:run'));
});

test('R39 completion-sealed review IDs cannot be silently replaced by later pipeline edits', (t) => {
  const { read, store, task, h, review, pipeline, receipts } = result(t);
  const gate = {
    ...h.gate(task),
    reviewIds: [review.id],
    evidenceHead: receipts.at(-1)!.evidenceSha256,
  };
  store.sql(
    "INSERT INTO events(id,task_id,version,kind,body) VALUES('sealed',?,?,'task.completed',?)",
    task.id,
    task.version,
    JSON.stringify({ gate }),
  );
  const sealed = read();
  assert.deepEqual(sealed.review.missingEvidence, []);
  store.put('reviews', 'later', { ...review, id: 'later', independenceLevel: 'L2' });
  store.put('pipelines', pipeline.id, { ...pipeline, reviewId: 'later' });
  const moved = read();
  assert.deepEqual(moved.review.actual, ['L3']);
  assert.ok(moved.review.missingEvidence.length);
  assert.notEqual(sealed.digest, moved.digest);
});

test('R39 explicit approvals require the same candidate, policy, input and contract', (t) => {
  const { read, store, task, candidate } = result(t);
  const before = read();
  const receipt = {
    taskId: task.id,
    candidateId: candidate.id,
    source: 'owner',
    policyVersion: 1,
    inputSeq: task.inputSeq,
    specVersion: task.specVersion,
    createdAt: 1,
  };
  for (const [i, change] of [
    { taskId: 'other' },
    { candidateId: 'other' },
    { inputSeq: 9 },
    { specVersion: 9 },
    { policyVersion: 9 },
    { source: ' ' },
    { ineligibleAt: 1 },
  ].entries())
    store.put('approvals', String(i), { ...receipt, id: String(i), ...change });
  assert.equal(read().digest, before.digest);
  for (const id of ['b', 'a', 'c'])
    store.put('approvals', id, { ...receipt, id, createdAt: id === 'c' ? 0 : 1 });
  assert.deepEqual(reportApproval(store, task, candidate.id, undefined), []);
  assert.deepEqual(
    reportApproval(store, task, candidate.id, 1).map((a) => a.id),
    ['c', 'a', 'b'],
  );
  assert.notEqual(read().digest, before.digest);
});

test('R39 cannot borrow another baseline, contract, candidate, or invalidated gate receipt', (t) => {
  const { store, task, read, baseRun, check, receipts, candidate } = result(t);
  const before = read();
  store.put('checks', baseRun.id, { ...baseRun, candidateId: 'different' });
  store.put('checks', check.id, { ...check, purgedAt: 5 });
  store.sql(
    "UPDATE gate_check_results SET doc=? WHERE id='semantic'",
    JSON.stringify({ ...receipts[1], invalidatedAt: 5 }),
  );
  const after = read();
  assert.equal(after.review.baseline, 'unknown');
  assert.ok(!after.review.evidenceRefs.includes('check:before'));
  assert.ok(!after.review.evidenceRefs.includes('check:run'));
  assert.ok(!after.review.evidenceRefs.includes('gate_check:semantic'));
  assert.match(after.review.missingEvidence.join(' '), /GATE_2_SEMANTIC/);
  assert.match(after.review.missingEvidence.join(' '), /arithmetic/);
  assert.notEqual(before.digest, after.digest);
  for (const id of [null, 'other']) {
    const missing = reportEvidence(store, task, id);
    assert.equal(missing.review.actual, null);
    assert.ok(missing.review.missingEvidence.length);
  }
  store.put('candidates', candidate.id, { ...candidate, specVersion: task.specVersion + 1 });
  assert.equal(read().review.actual, null);
});

test('R39 binds content changes even if the summary and receipt IDs stay the same', (t) => {
  const { store, read, review, check, receipts } = result(t);
  const before = read();
  store.put('reviews', review.id, { ...review, rawHash: 'updated' });
  const revised = read();
  assert.deepEqual(before.review, revised.review);
  assert.notEqual(revised.digest, before.digest);
  store.put('checks', check.id, { ...check, stdout: 'new evidence' });
  const checked = read();
  assert.notEqual(checked.digest, revised.digest);
  store.sql(
    "UPDATE gate_check_results SET doc=? WHERE id='boundary'",
    JSON.stringify({ ...receipts[0], summary: 'tampered' }),
  );
  const broken = read();
  assert.notEqual(broken.digest, checked.digest);
  assert.ok(broken.review.missingEvidence.length);
});

test('R39 binds current reviewer qualification and task findings without unrelated activity', (t) => {
  const { store, read, task, review } = result(t);
  const reviewer: Integration = {
    id: review.integrationId,
    kind: 'codex',
    command: ['fixture'],
    version: 'v1',
    fingerprint: review.fingerprint,
    environment: 'minimal',
    envRefs: [],
    declared: [],
  };
  store.put('integrations', reviewer.id, reviewer);
  const initial = read();
  const observation = {
    capability: 'readonly',
    result: 'pass',
    evidenceRef: 'fixture',
    evidenceLevel: 'verified',
  } as const;
  appendObservation(store, { ...reviewer, id: 'unrelated' }, observation, 1);
  appendObservation(store, reviewer, { ...observation, capability: 'qa_write_scope' }, 2);
  store.put('findings', 'other', { taskId: 'other', severity: 'medium' });
  assert.deepEqual(read(), initial);
  appendObservation(store, reviewer, observation, 3);
  const qualified = read();
  assert.notEqual(qualified.digest, initial.digest);
  store.put('integrations', reviewer.id, { ...reviewer, fingerprint: 'changed' });
  const changed = read();
  assert.notEqual(changed.digest, qualified.digest);
  store.put('findings', 'f1', {
    id: 'f1',
    taskId: task.id,
    sourceCandidate: review.candidateId,
    status: 'open',
    severity: 'medium',
  });
  const blocked = read();
  assert.notEqual(blocked.digest, changed.digest);
  assert.match(blocked.review.deviations.join(' '), /f1/);
});

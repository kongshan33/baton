import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { hash } from '../../src/domain/hash.js';
import { withLocale } from '../../src/domain/i18n.js';
import type {
  Attempt,
  Candidate,
  CheckRun,
  GateCheckResult,
  Pipeline,
  Review,
  Task,
} from '../../src/domain/types.js';
import { App } from '../../src/server/app.js';
import { taskJournal } from '../../src/server/task-journal.js';
import { taskEvidence } from '../../src/server/task-verification.js';
import type { Principal, TaskJournalEntry } from '../../src/server/types.js';
import { insertGateCheckResult } from '../../src/store/v08.js';
import { setup } from '../support/helpers.js';

function fixture(t: TestContext) {
  const h = setup();
  t.after(() => h.close());
  h.store.put('projects', 'p', { id: 'p', name: 'Test', repo: h.workspace, workflow: {} });
  const task: Task = {
    ...h.task(),
    createdAt: 1,
    status: 'WAITING_INPUT',
    statusChangedAt: 200,
    phase: 'FINALIZE',
    acceptance: ['command', 'review', 'manual'],
    acceptanceIds: ['AC-1', 'AC-2', 'AC-3'],
    acceptanceItems: [
      { id: 'AC-1', text: 'command', verify: { kind: 'command', checkId: 'npm:test' } },
      { id: 'AC-2', text: 'review', verify: { kind: 'review' } },
      { id: 'AC-3', text: 'manual', verify: { kind: 'manual' } },
    ],
  };
  const common = {
    taskId: task.id,
    projectId: task.projectId,
    specVersion: task.specVersion,
    policyVersion: 1,
    inputSeq: task.inputSeq,
  };
  const p: Pipeline = {
    id: task.id,
    ...common,
    stage: 'finalize',
    developer: 'dev',
    reviewers: ['reviewer'],
    humanRequired: true,
    reviewWorkspace: null,
    snapshotHash: null,
    runId: null,
    candidateId: 'candidate',
    reviewId: 'report',
    baselineCandidateId: 'base',
    baselineIds: ['initial'],
    checkIds: ['check'],
    checks: [
      { id: 'npm:test', argv: ['secret'], timeoutMs: 100 },
      { id: 'secret path', argv: ['another secret'], timeoutMs: 100 },
    ],
    maxInfraRetries: 1,
    infraFailures: {},
    formatRetries: {},
    failures: [],
    createdAt: 10,
  };
  const candidate: Candidate = {
    ...common,
    id: 'candidate',
    tree: 'tree',
    base: 'base',
    archive: 'secret',
    sha256: 'secret',
    createdAt: 100,
    writerRunId: 'dev',
  };
  const base: Candidate = { ...candidate, id: 'base', purpose: 'baseline', createdAt: 20 };
  const run: CheckRun = {
    id: 'check',
    taskId: task.id,
    candidateId: candidate.id,
    definitionHash: hash(JSON.stringify(['secret'])),
    argv: ['secret'],
    exitCode: 0,
    passed: true,
    error: null,
    stdout: 'secret',
    stderr: 'secret',
    startedAt: 110,
  };
  const attempt: Attempt = {
    ...common,
    runId: 'dev',
    phase: 'IMPLEMENT',
    driver: { name: 'secret', version: 'secret', provider: null, model: 'secret' },
    status: 'stopped',
    outcome: 'completed',
    startedAt: 50,
    endedAt: 90,
    deadline: 150,
    sessionId: 'secret',
    units: 0,
  };
  const review: Review = {
    ...common,
    id: 'report',
    runId: 'review',
    candidateId: candidate.id,
    authorRunId: 'dev',
    integrationId: 'secret',
    fingerprint: 'secret',
    model: 'secret',
    sessionId: 'secret',
    independent: true,
    independenceLevel: 'L2',
    snapshotHash: 'secret',
    valid: true,
    error: null,
    rawHash: 'secret',
    output: {
      candidate_id: candidate.id,
      spec_version: task.specVersion,
      verdict: 'pass',
      acceptance_results: [{ id: 'AC-2', status: 'pass', evidence: 'secret' }],
      findings: [],
      rechecks: [],
    },
    createdAt: 180,
    seriesId: 'series',
    corrections: 1,
  };
  h.store.put('tasks', task.id, task);
  h.store.put('pipelines', task.id, p);
  h.store.put('candidates', candidate.id, candidate);
  h.store.put('candidates', base.id, base);
  h.store.put('attempts', attempt.runId, attempt);
  h.store.put('reviews', review.id, review);
  h.store.put('checks', run.id, run);
  h.store.put('checks', 'initial', {
    ...run,
    id: 'initial',
    candidateId: base.id,
    startedAt: 30,
    passed: false,
    exitCode: 1,
  });
  h.store.put('requests', 'accept', {
    id: 'accept',
    ...common,
    status: 'open',
    kind: 'acceptance',
    question: 'secret',
    answer: null,
  });
  h.store.sql(
    "INSERT INTO review_rounds VALUES ('round','series',0,'initial','secret',0,?,'secret',151)",
    JSON.stringify([{ field: 'redlines', kind: 'missing', actual: 'secret' }]),
  );
  h.store.sql(
    `INSERT INTO checkpoints(task_id,n,kind,run_id,status,created_at) VALUES (?,1,'turn','dev','ok',71)`,
    task.id,
  );
  const app = new App(h.store, h.dir, () => {
    throw new Error('task detail must not access a driver');
  });
  const owner: Principal = { id: 'owner', role: 'owner', projects: ['p'], tokenHash: '' };
  const read = (user = owner) =>
    app.dispatch(user, 'tasks_get', { taskId: task.id }, 'command_center', 'test');
  return { h, owner, read, common, task, p, candidate, base, run, review, attempt };
}

test('tasks_get projects current facts in chronological order without publishing logs or advancing a task', (t) => {
  const { h, read, task, owner } = fixture(t);
  const snapshot = h.core.facts(task.id);
  const { journal, verification, progress, activity } = read();
  const rows: TaskJournalEntry[] = journal;
  assert.equal(progress.phase, 'ACCEPTANCE');
  assert.equal(rows[0].phase, 'ACCEPTANCE');
  assert.ok(rows.every((r, i) => !i || rows[i - 1].at >= r.at));
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
  assert.ok(rows.some((r) => r.target === 'checkpoints' && r.at === 71));
  assert.ok(rows.some((r) => r.phase === 'REVIEW' && r.label.includes('红线')));
  assert.ok(rows.some((r) => r.phase === 'REVIEW' && r.label.includes('审查通过')));
  assert.ok(activity.some((e: { label: string }) => e.label.includes('红线')));
  assert.equal(verification.candidateId, 'candidate');
  assert.deepEqual(verification.checks, [
    { label: '测试', status: 'pass' },
    { label: '第 2 项', status: 'unknown' },
  ]);
  assert.equal(verification.baseline[0].status, 'fail');
  assert.deepEqual(verification.review.actual, ['L2']);
  assert.deepEqual(verification.acceptance, [
    { id: 'AC-1', basis: 'execution', status: 'pass' },
    { id: 'AC-2', basis: 'review', status: 'pass' },
    { id: 'AC-3', basis: 'unknown', status: 'unknown' },
  ]);
  assert.doesNotMatch(JSON.stringify({ journal, verification }), /secret/);
  const en = withLocale('en', () => read());
  assert.deepEqual(
    en.journal.map((r: TaskJournalEntry) => r.id),
    rows.map((r) => r.id),
  );
  assert.equal(en.verification.checks[0].label, 'Tests');
  const scoped = read({ ...owner, taskIds: [task.id] });
  assert.equal(scoped.journal, undefined);
  assert.equal(scoped.verification, undefined);
  assert.ok(scoped.activity);
  assert.throws(() => read({ ...owner, taskIds: ['foreign'] }));
  assert.deepEqual(h.core.facts(task.id), snapshot);
});

test('live gates show partial checks as missing and omit receipts for a different tree or check set', (t) => {
  const { h, read, task, candidate } = fixture(t);
  const receipt: GateCheckResult = {
    taskId: task.id,
    id: 'unit',
    candidateId: candidate.id,
    candidateTreeHash: candidate.tree,
    specVersion: task.specVersion,
    checkSetVersion: 0,
    attemptId: 'dev',
    policyHash: 'policy',
    rulePackVersion: '1',
    gateLevel: 'GATE_3_SANDBOX_TEST',
    ruleId: 'gate3.check:unit',
    status: 'PASS',
    blocking: false,
    summary: 'unit passed',
    evidenceRef: 'check:check',
    evidenceSha256: 'hash',
    prevEvidenceHash: 'first',
    startedAt: new Date(120).toISOString(),
    durationMs: 3,
    budgetMs: 50,
  };
  insertGateCheckResult(h.store, receipt);
  insertGateCheckResult(h.store, { ...receipt, id: 'tree', candidateTreeHash: 'other' });
  insertGateCheckResult(h.store, { ...receipt, id: 'old-set', checkSetVersion: 1 });
  const { verification, gateChecks } = read();
  assert.deepEqual(
    gateChecks.map((g: { id: string }) => g.id),
    ['unit'],
  );
  assert.deepEqual(verification.gates[2], { gateLevel: 'GATE_3_SANDBOX_TEST', status: 'MISSING' });
});

test('an old candidate, another task, a purged run or a placeholder report cannot satisfy current checks', (t) => {
  const { h, task, p, candidate, base, review, attempt, run } = fixture(t);
  const foreign = { ...candidate, id: 'foreign', taskId: 'other' };
  const stale = { ...candidate, id: 'stale', specVersion: task.specVersion - 1 };
  const gate = {
    taskId: task.id,
    ruleId: 'gate1.change_inventory',
    candidateId: candidate.id,
    candidateTreeHash: 'wrong',
    specVersion: task.specVersion,
    checkSetVersion: 0,
    changeHunks: [{ file: 'secret' }],
    startedAt: new Date(120).toISOString(),
    durationMs: 3,
  } as GateCheckResult;
  h.store.put('checks', run.id, { ...run, purgedAt: 140 });
  const data = taskEvidence(
    h.store,
    task,
    { ...p, riskFloor: 'high' },
    [candidate, base, foreign, stale],
    [
      { ...review, placeholder: true },
      { ...review, id: 'other', candidateId: foreign.id },
    ],
    [gate],
  );
  assert.equal(data.verification.review.expected, 2);
  assert.equal(data.verification.review.required, 'L2');
  assert.equal(data.verification.review.actual, null);
  assert.equal(data.verification.checks[0].status, 'unknown');
  assert.ok(data.verification.acceptance.every((a) => a.status === 'unknown'));
  const { journal } = taskJournal(
    h.store,
    task,
    data,
    [
      { ...attempt, taskId: 'other' },
      { ...attempt, specVersion: 0 },
    ],
    [],
  );
  assert.ok(
    !journal.some(
      (r) =>
        r.source === 'tool' ||
        r.source === 'review' ||
        r.source === 'execution' ||
        r.target === 'checkpoints',
    ),
  );
  assert.doesNotMatch(JSON.stringify(journal), /foreign|stale|secret/);
  const mismatch = taskEvidence(
    h.store,
    task,
    { ...p, inputSeq: p.inputSeq + 1 },
    [candidate, base],
    [review],
    [],
  );
  assert.equal(mismatch.verification.candidateId, null);
  assert.equal(mismatch.verification.checks.length, 0);
});

test('only an explicit current approval and the matching merge entry appear in delivery', (t) => {
  const { h, read, task, common } = fixture(t);
  const approval = {
    ...common,
    id: 'approved',
    candidateId: 'candidate',
    requestId: 'accept',
    source: 'secret',
    createdAt: 211,
  };
  h.store.put('approvals', approval.id, { ...approval, inputSeq: task.inputSeq + 1 });
  assert.equal(read().verification.acceptance[2].status, 'unknown');
  h.store.put('approvals', approval.id, approval);
  h.store.put('tasks', task.id, { ...task, status: 'DONE', statusChangedAt: 230 });
  assert.equal(read().verification.candidateId, null, 'missing completion cannot bind evidence');
  h.store.sql(
    "INSERT INTO events(id,task_id,version,kind,body) VALUES('complete',?,1,'task.completed',?)",
    task.id,
    JSON.stringify({ gate: { ...common, candidateId: 'candidate', tree: 'tree', base: 'base' } }),
  );
  h.store.sql(
    `INSERT INTO merge_entries(id,project_id,task_id,candidate_id,position,state,idempotency_key,target_branch,created_at,updated_at)
    VALUES ('m','p',?,'candidate',1,'verifying','key','secret',240,250),('foreign','p',?,'other',2,'failed','key2','secret',260,261)`,
    task.id,
    task.id,
  );
  const { journal, progress, verification } = read();
  assert.deepEqual(verification.acceptance[2], { id: 'AC-3', basis: 'manual', status: 'pass' });
  assert.equal(progress.phase, 'DELIVERY');
  assert.match(journal[0].label, /复核合并/);
  assert.equal(journal[0].at, 250);
  assert.doesNotMatch(JSON.stringify(journal), /foreign|secret/);
});

test('rechecking an open execution policy request never grants or resumes work', (t) => {
  const { h, read, task, common, owner } = fixture(t);
  h.store.put('requests', 'policy', {
    ...common,
    id: 'policy',
    status: 'open',
    kind: 'blocker',
    question: 'Current authorization no longer permits execution',
  });
  const policy = { source: 'secret', version: 4, actions: ['launch'], workspaces: [h.workspace] };
  h.store.put('policies', 'p', policy);
  const before = h.core.facts(task.id);
  assert.deepEqual(read().authorizationCheck, {
    requestId: 'policy',
    policyVersion: 4,
    launch: true,
    deliver: false,
    workspace: true,
    allowed: false,
  });
  assert.equal(read({ ...owner, taskIds: [task.id] }).authorizationCheck, undefined);
  assert.deepEqual(h.core.facts(task.id), before);
  h.store.put('policies', 'p', { ...policy, actions: ['launch', 'deliver'] });
  assert.equal(read().authorizationCheck.allowed, true);
  assert.equal(h.core.task(task.id).status, 'WAITING_INPUT');
  assert.equal(h.store.get<{ status: string }>('requests', 'policy')!.status, 'open');
});

test('an active check reports a real start without supplying a pass or exposing private inputs', (t) => {
  const { h, read, task, p, candidate, common } = fixture(t);
  h.store.put('tasks', task.id, { ...task, status: 'RUNNING', phase: 'VERIFY' });
  h.store.put('pipelines', task.id, { ...p, stage: 'check', reviewId: null });
  const saved = {
    ...common,
    action: 'check',
    attempt: 'active',
    recordCheck: true,
    binding: { ...common, checkSetVersion: null, candidateId: candidate.id },
  };
  h.store.sql(
    `INSERT INTO operations(id,task_id,owner,resource,step,doc,state,created_at,claimed_at)
      VALUES ('active',?,?,'secret','check',?,'running',201,202)`,
    task.id,
    'task:' + task.id,
    JSON.stringify(saved),
  );
  const first = read();
  assert.match(first.progress.summary, /正在执行第 2 项/);
  assert.equal(first.journal[0].at, 202);
  assert.equal(first.journal[0].label, '已启动第 2 项');
  assert.equal(first.journal[0].tone, 'info');
  assert.equal(first.verification.checks[1].status, 'unknown');
  assert.doesNotMatch(JSON.stringify(first.journal), /secret/);
  h.store.sql(
    "UPDATE operations SET doc=? WHERE id='active'",
    JSON.stringify({ ...saved, binding: { ...saved.binding, candidateId: 'other' } }),
  );
  const stale = read();
  assert.doesNotMatch(stale.progress.summary, /正在执行/);
  assert.ok(!stale.journal.some((r: TaskJournalEntry) => r.at === 202));
});

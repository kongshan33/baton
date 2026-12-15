import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { withLocale } from '../../src/domain/i18n.js';
import type {
  Attempt,
  Pipeline,
  Task,
  Review,
  ReviewSeries,
  GateCheckResult,
} from '../../src/domain/types.js';
import { taskProgress, taskActivity } from '../../src/server/task-progress.js';
import { projectToday } from '../../src/server/today.js';
import { setup } from '../support/helpers.js';

function fixture(t: TestContext) {
  const h = setup();
  t.after(() => h.close());
  h.store.put('projects', 'p', { id: 'p', name: 'Project', repo: h.workspace });
  const task: Task = { ...h.task(), status: 'RUNNING', phase: 'IMPLEMENT' };
  const p: Pipeline = {
    id: task.id,
    developer: 'developer',
    reviewers: ['reviewer'],
    checks: [
      { id: 'secret/path', argv: ['secret'], timeoutMs: 100 },
      { id: 'npm:build', argv: [], timeoutMs: 100 },
    ],
    humanRequired: true,
    specVersion: task.specVersion,
    inputSeq: task.inputSeq,
    policyVersion: 1,
    stage: 'develop',
    candidateId: 'c',
    runId: null,
    reviewId: null,
    checkIds: [],
    baselineIds: [],
    baselineCandidateId: null,
    reviewWorkspace: null,
    snapshotHash: null,
    maxInfraRetries: 1,
    infraFailures: {},
    formatRetries: {},
    failures: [],
    createdAt: 1,
  };
  const read = () => {
    h.store.put('tasks', task.id, task);
    h.store.put('pipelines', task.id, p);
    return taskProgress(h.store, task)?.summary ?? '';
  };
  return { h, task, p, read };
}

test('queue, baseline, QA, change checks, repair and finalize use facts for this phase', (t) => {
  const { h, task, p, read } = fixture(t);
  task.phase = 'PLAN';
  task.status = 'QUEUED';
  assert.match(read(), /等待分配/);
  task.status = 'RUNNING';
  assert.match(read(), /工作区/);
  task.phase = 'AUTHOR_TESTS';
  p.stage = 'author_tests';
  p.qaRunId = 'qa';
  p.qaCheck = { runId: 'qa', candidateId: 'qa-c' };
  assert.match(read(), /验证新测试/);
  p.stage = 'develop';
  task.phase = 'IMPLEMENT';
  assert.match(read(), /基线检查已完成 0\/2/);
  assert.doesNotMatch(read(), /secret/);
  p.baselineIds = ['1', '2'];
  assert.match(read(), /开发环境/);
  task.phase = 'VERIFY';
  p.stage = 'check';
  p.checkIds = ['c1'];
  assert.match(read(), /改动检查已完成 1\/2.*构建/);
  assert.match(withLocale('en', read), /Change checks.*1\/2/);
  p.checkIds.push('c2');
  assert.match(read(), /核对结果/);
  p.stage = 'develop';
  task.phase = 'REPAIR';
  task.repairRounds = 1;
  assert.match(read(), /第 1 轮修复/);
  task.phase = 'FINALIZE';
  p.stage = 'finalize';
  assert.match(read(), /交付条件/);
  task.status = 'WAITING_INPUT';
  assert.match(read(), /等待你处理/);
  task.status = 'RECOVERING';
  assert.match(read(), /核对上次/);
  task.status = 'DONE';
  assert.equal(read(), '');
  assert.match(taskProgress(h.store, task, 'verifying')!.summary, /复核合并/);
  assert.match(taskProgress(h.store, task, 'pushing')!.summary, /推送/);
});

test('report correction is visible on Today, redacts raw diagnostics and yields to stopping or stale bindings', (t) => {
  const { h, task, p, read } = fixture(t);
  task.phase = 'REVIEW';
  p.stage = 'review';
  task.activeRun = p.runId = 'r';
  const a = {
    taskId: task.id,
    specVersion: task.specVersion,
    phase: 'REVIEW',
    runId: 'r',
    candidateId: 'c',
    startedAt: 10,
    deadline: 1000,
    status: 'running',
  } as Attempt;
  h.store.put('attempts', 'r', a);
  p.series = {
    id: 's',
    candidateId: 'c',
    runId: 'r',
    reviewKind: 'independent',
    corrections: 0,
    rounds: 0,
    lastErrors: [],
    integrationId: 'reviewer',
    runRounds: 0,
    nextPath: 'initial',
    paths: [],
    firstRoundValid: null,
    outbox: null,
    relaunch: null,
    final: false,
  } satisfies ReviewSeries;
  assert.match(read(), /独立审查/);
  p.series.corrections = 1;
  p.series.rounds = 1;
  p.series.lastErrors = [{ field: 'redlines', kind: 'missing', actual: 'private' }];
  p.series.outbox = { id: 'private', text: 'private' };
  assert.match(read(), /等待补充/);
  p.series.outbox = null;
  const summary = read();
  assert.match(summary, /缺少红线检查项.*正在补充审查报告.*第 1 次/);
  const progress = taskProgress(h.store, task);
  assert.deepEqual(progress, { summary, startedAt: 10, deadline: 1000 });
  const owner = { id: 'owner', role: 'owner' as const, projects: ['p'], tokenHash: '' };
  assert.equal(
    projectToday(h.store, owner, 'p', { now: 100, canWrite: true }).processing[0].summary,
    summary,
  );
  assert.doesNotMatch(summary, /private/);
  task.stopRequested = 'cancel';
  assert.match(read(), /停写/);
  task.stopRequested = null;
  p.series.candidateId = 'old';
  assert.doesNotMatch(read(), /补充/);
  p.series.candidateId = 'c';
  p.specVersion++;
  assert.doesNotMatch(read(), /补充/);
});

test('recent activity only reports verified current checks, omits invalidated evidence, distinguishes the cause of exhaustion', (t) => {
  const { h, task, p, read } = fixture(t);
  p.checkIds = ['1', '2'];
  const gates = ['1', '2'].map(
    (id) =>
      ({
        candidateId: 'c',
        specVersion: task.specVersion,
        ruleId: 'gate3.check:' + id,
        checkSetVersion: 0,
        status: 'PASS',
        evidenceRef: 'check:' + id,
        startedAt: new Date(1).toISOString(),
        durationMs: 5,
      }) as GateCheckResult,
  );
  const activity = () => taskActivity(h.store, task, p, [], [], gates);
  assert.match(activity()[0].label, /全部通过（2\/2）/);
  gates[0].invalidatedAt = 123;
  assert.deepEqual(activity(), []);
  const review = {
    taskId: task.id,
    specVersion: task.specVersion,
    inputSeq: task.inputSeq,
    valid: true,
    corrections: 1,
    createdAt: 100,
    output: { verdict: 'changes_requested' },
  } as Review;
  const history = () => taskActivity(h.store, task, p, [], [review], gates);
  assert.match(history()[0].label, /已补充审查报告，审查要求修改/);
  review.valid = false;
  assert.deepEqual(history(), []);
  task.status = 'FAILED';
  task.phase = 'REVIEW';
  task.repairRounds = 1;
  task.maxAttempts = 1;
  task.error = 'attempt or time budget exhausted';
  h.store.put('attempts', 'first', { taskId: task.id, status: 'stopped' });
  assert.match(read(), /1 次执行额度.*修复后复审/);
  task.spentMs = task.maxMs;
  assert.match(read(), /总时限/);
  task.error = 'something private';
  assert.equal(read(), '');
});

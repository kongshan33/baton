import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Attempt, Pipeline, Task } from '../../src/domain/types.js';
import { reviewTimeoutRetries } from '../../src/server/review-timeout.js';

function fixture(legacy = false) {
  const reason = legacy ? 'review execution failed' : 'review timeout';
  const task = {
    id: 't',
    status: 'FAILED',
    phase: 'REVIEW',
    specVersion: 1,
    inputSeq: 2,
    error: 'infrastructure retry budget exhausted: ' + reason,
  } as Task;
  const binding = legacy ? {} : { candidateId: 'c', failureKind: 'timeout' as const };
  const runs = ['first', 'second'];
  const pipeline = {
    id: 't',
    stage: 'review',
    candidateId: 'c',
    specVersion: 1,
    inputSeq: 2,
    policyVersion: 3,
    infraFailures: { 'review:c': 2 } as Record<string, number>,
    failures: runs.map((runId) => ({ runId, stage: 'review', reason, at: 1, ...binding })),
  } as Pipeline;
  const attempts = runs.map(
    (runId, index) =>
      ({
        taskId: 't',
        runId,
        phase: 'REVIEW',
        specVersion: 1,
        policyVersion: 3,
        status: 'stopped',
        sessionId: 'session-' + runId,
        ...binding,
        ...(!legacy && index === 1 ? { launchReason: 'retry' } : {}),
      }) as Attempt,
  );
  return { task, pipeline, attempts };
}

test('review timeout counts only launched retries of this candidate, never queued runs or corrections', () => {
  const { task, pipeline, attempts } = fixture();
  const read = () => reviewTimeoutRetries('', task, pipeline, attempts);
  assert.equal(read(), 1);
  attempts.push(
    { ...attempts[1]!, runId: 'other', candidateId: 'other' },
    { ...attempts[1]!, runId: 'correction', launchReason: undefined },
    { ...attempts[1]! },
  );
  assert.equal(read(), 1);
  attempts.splice(2);
  attempts[1]!.sessionId = null;
  assert.equal(read(), 0);
  attempts[1]!.failureKind = 'auth';
  assert.equal(read(), undefined);
  attempts[1]!.failureKind = 'timeout';
  task.inputSeq++;
  assert.equal(read(), undefined);
  task.inputSeq--;
  task.error = 'execution budget exhausted';
  assert.equal(read(), undefined);
});

test('a retry in progress needs an actual live session after timeout', () => {
  const { task, pipeline, attempts } = fixture();
  task.status = 'RUNNING';
  task.activeRun = pipeline.runId = 'second';
  pipeline.failures.pop();
  attempts[1]!.status = 'starting';
  assert.equal(reviewTimeoutRetries('', task, pipeline, attempts), undefined);
  attempts[1]!.status = 'running';
  assert.equal(reviewTimeoutRetries('', task, pipeline, attempts), 1);
  task.stopRequested = 'cancel';
  assert.equal(reviewTimeoutRetries('', task, pipeline, attempts), undefined);
});

test('legacy review timeout requires matching native receipts, never elapsed time or a generic failure', (t) => {
  const { task, pipeline, attempts } = fixture(true);
  const dir = mkdtempSync(resolve(tmpdir(), 'baton-f13-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const read = () => reviewTimeoutRetries(dir, task, pipeline, attempts);
  assert.equal(read(), undefined);
  mkdirSync(resolve(dir, 'native'));
  const db = new DatabaseSync(resolve(dir, 'native/native.sqlite'));
  try {
    db.exec('CREATE TABLE jobs (id TEXT PRIMARY KEY, doc TEXT)');
    for (const { runId } of attempts)
      db.prepare('INSERT INTO jobs VALUES(?,?)').run(
        runId,
        JSON.stringify({
          runId,
          role: 'reviewer',
          taskId: 't',
          specVersion: 1,
          launch: { binding: { inputSeq: 2, phase: 'REVIEW', stage: 'review', candidateId: 'c' } },
          state: 'stopped',
          cleanup: { quiescent: true },
          cancelled: true,
          success: false,
          failureKind: 'timeout',
        }),
      );
    assert.equal(read(), 1);
    pipeline.candidateId = 'other';
    pipeline.infraFailures['review:other'] = 2;
    assert.equal(read(), undefined);
    pipeline.candidateId = 'c';
    db.exec("UPDATE jobs SET doc=json_set(doc,'$.failureKind','auth') WHERE id='second'");
    assert.equal(read(), undefined);
  } finally {
    db.close();
  }
});

test('manual review after legacy timeouts counts one additional launched run only', () => {
  const { task, pipeline, attempts } = fixture(true);
  pipeline.manualReviewRetry = {
    candidateId: 'c',
    afterRunId: 'second',
    previousRetries: 1,
    runId: 'manual',
  };
  const run: Attempt = {
    ...attempts[1]!,
    runId: 'manual',
    sessionId: 'new',
    candidateId: 'c',
    launchReason: 'retry',
    status: 'running',
  };
  attempts.push(run);
  task.status = 'RUNNING';
  task.activeRun = pipeline.runId = 'manual';
  const read = () => reviewTimeoutRetries('', task, pipeline, attempts);
  assert.equal(read(), 2);
  task.activeRun = pipeline.runId = null;
  task.status = 'FAILED';
  task.error = 'infrastructure retry budget exhausted: review timeout';
  run.status = 'stopped';
  run.failureKind = 'timeout';
  pipeline.failures.push({
    stage: 'review',
    failureKind: 'timeout',
    candidateId: 'c',
    runId: 'manual',
    reason: 'review timeout',
    at: 3,
  });
  assert.equal(read(), 2);
  run.sessionId = null;
  assert.equal(read(), 1);
});

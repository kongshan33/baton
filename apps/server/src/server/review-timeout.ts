import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Attempt, Pipeline, Task } from '../domain/types.js';

// Older workers persisted the failure category only in their native job. Read the
// bound receipt without exposing its prompt or changing historical task evidence.
function legacyTimeout(directory: string, p: Pipeline, runId: string): boolean {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(resolve(directory, 'native/native.sqlite'), { readOnly: true });
    return !!db
      .prepare(
        `
      SELECT 1 FROM jobs WHERE id=? AND json_extract(doc,'$.runId')=?
        AND json_extract(doc,'$.taskId')=? AND json_extract(doc,'$.specVersion')=?
        AND json_extract(doc,'$.launch.binding.candidateId')=?
        AND json_extract(doc,'$.launch.binding.inputSeq')=?
        AND json_extract(doc,'$.launch.binding.phase')='REVIEW'
        AND json_extract(doc,'$.launch.binding.stage')='review'
        AND json_extract(doc,'$.role')='reviewer' AND json_extract(doc,'$.state')='stopped'
        AND json_extract(doc,'$.cleanup.quiescent')=1 AND json_extract(doc,'$.success')=0
        AND json_extract(doc,'$.failureKind')='timeout'
    `,
      )
      .get(runId, runId, p.id, p.specVersion, p.candidateId, p.inputSeq);
  } catch {
    return false;
  } finally {
    db?.close();
  }
}

export function reviewTimeoutRetries(
  directory: string,
  t: Task,
  p: Pipeline | undefined,
  attempts: Attempt[],
): number | undefined {
  if (
    t.phase !== 'REVIEW' ||
    !p ||
    p.id !== t.id ||
    p.stage !== 'review' ||
    !p.candidateId ||
    p.specVersion !== t.specVersion ||
    p.inputSeq !== t.inputSeq ||
    t.stopRequested
  )
    return;
  const failed = t.status === 'FAILED' && !t.activeRun && !p.runId;
  const retrying = t.status === 'RUNNING' && !!p.runId && t.activeRun === p.runId;
  if (!failed && !retrying) return;
  const last = p.failures.at(-1);
  if (
    last?.stage !== 'review' ||
    !last.runId ||
    (last.candidateId && last.candidateId !== p.candidateId)
  )
    return;
  if (failed && t.error !== 'infrastructure retry budget exhausted: ' + last.reason) return;
  const reviews = attempts.filter(
    (a) =>
      a.phase === 'REVIEW' &&
      a.taskId === t.id &&
      a.specVersion === p.specVersion &&
      a.policyVersion === p.policyVersion,
  );
  const end = reviews.find((a) => a.runId === last.runId);
  if (!end || end.status !== 'stopped') return;
  const manual = p.manualReviewRetry;
  if (manual && manual.candidateId === p.candidateId && manual.runId) {
    const run = reviews.find((a) => a.runId === manual.runId && a.candidateId === p.candidateId);
    if (
      retrying &&
      manual.afterRunId === last.runId &&
      run?.runId === t.activeRun &&
      run?.status === 'running' &&
      run.sessionId
    )
      return manual.previousRetries + 1;
    if (failed && run === end && last.failureKind === 'timeout' && end.failureKind === 'timeout')
      return manual.previousRetries + (end.sessionId ? 1 : 0);
  }
  if (last.candidateId && end.candidateId === p.candidateId) {
    if (last.failureKind !== 'timeout' || end.failureKind !== 'timeout') return;
    const retries = reviews.filter(
      (a) =>
        a.candidateId === p.candidateId &&
        a.launchReason === 'retry' &&
        a.sessionId &&
        a.status !== 'starting',
    );
    if (retrying && !retries.some((a) => a.runId === p.runId && a.status === 'running')) return;
    return new Set(retries.map((a) => a.runId)).size;
  }
  // A legacy failure counter alone cannot tell us whether another run started.
  if (!failed || last.reason !== 'review execution failed' || last.failureKind || end.candidateId)
    return;
  const count = p.infraFailures['review:' + p.candidateId];
  if (!count || count > p.failures.length) return;
  const runs = new Set<string>();
  for (const f of p.failures.slice(-count)) {
    const a = reviews.find((a) => a.runId === f.runId);
    if (
      f.stage !== 'review' ||
      f.reason !== last.reason ||
      f.candidateId ||
      f.failureKind ||
      !a ||
      a.status !== 'stopped' ||
      a.failureKind ||
      a.candidateId ||
      !legacyTimeout(directory, p, a.runId)
    )
      return;
    runs.add(a.runId);
  }
  return runs.size - 1;
}

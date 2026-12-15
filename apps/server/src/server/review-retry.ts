import { attemptBudget } from '../domain/attempt-budget.js';
import type { Core } from '../core/core.js';
import { collectGateFacts, evaluateGate } from '../core/gate.js';
import { hash } from '../domain/hash.js';
import { tr } from '../domain/i18n.js';
import {
  MAX_REVIEW_ATTEMPT_MS,
  type Candidate,
  type Task,
  type Pipeline,
} from '../domain/types.js';
import { readProjectRow } from '../projects/projects.js';
import type { Store } from '../store/store.js';
import { git, matchesFrozenTree } from '../workspace/workspace.js';
import { reviewTimeoutRetries } from './review-timeout.js';
import { taskStopReceipt } from './task-stop.js';
import { ApiError } from './types.js';

// The only missing evidence may be the review itself and the decisions downstream of it.
export function reviewRetryView(
  store: Store,
  t: Task,
  p: Pipeline | undefined,
  retries: number | undefined,
  exhausted: boolean,
) {
  if (
    retries === undefined ||
    t.status !== 'FAILED' ||
    t.phase !== 'REVIEW' ||
    !p?.candidateId ||
    p.stage !== 'review' ||
    t.activeRun ||
    t.stopRequested ||
    t.handedOffBranch ||
    t.linkedRepair ||
    t.pendingReassign ||
    p.runId ||
    p.reviewId ||
    p.firstReviewId ||
    !p.series ||
    p.series.candidateId !== p.candidateId ||
    p.series.runId ||
    p.series.outbox ||
    p.series.final ||
    p.series.relaunch !== null ||
    p.series.rounds !== 0 ||
    !(p.infraFailures['review:' + p.candidateId] > p.maxInfraRetries) ||
    // The scheduler may have registered a workspace after the original consent.
    // Match that consent to this spec and check set. The gate checks current policy.
    !store.db
      .prepare(
        "SELECT 1 FROM authorizations WHERE task_id=? AND spec_version=? AND json_extract(doc,'$.checkSetVersion') IS ?",
      )
      .get(t.id, t.specVersion, p.checkSetVersion ?? null) ||
    exhausted ||
    (t.maxUnits !== null && t.units >= t.maxUnits) ||
    !p.checkIds.length ||
    p.checkIds.length !== p.checks.length ||
    !taskStopReceipt(store, t, true).stopConfirmed
  )
    return;
  const limitMs = Math.min(
    MAX_REVIEW_ATTEMPT_MS,
    t.reviewAttemptMs ??
      (t.phaseMs === 900_000 && t.maxMs === 3_600_000 && t.developerAttemptMs === 1_800_000
        ? MAX_REVIEW_ATTEMPT_MS
        : t.phaseMs),
    t.maxMs - t.spentMs,
  );
  if (!Number.isFinite(limitMs) || limitMs <= 0) return;
  const project = readProjectRow(store, t.projectId);
  if (project?.lifecycle !== 'active' || project.repoStatus !== 'ok' || !project.repoPath) return;
  const gate = collectGateFacts(store, t, p.candidateId);
  if (
    !gate?.candidate ||
    gate.candidate.projectId !== t.projectId ||
    gate.candidate.scopeViolations?.length ||
    gate.checkRuns.some((r) => !r || r.ineligibleAt || r.purgedAt || r.manifestDrift) ||
    evaluateGate(gate).failures.some(
      (f) => !['review_pass', 'human_acceptance', 'v08_gate:change_trace'].includes(f.condition),
    )
  )
    return;
  const revision = hash(
    JSON.stringify([
      t.id,
      t.version,
      t.specVersion,
      t.inputSeq,
      p.policyVersion,
      p.checkSetVersion,
      p.candidateId,
      gate.candidate.tree,
      gate.candidate.sha256,
      p.checkIds,
      p.failures.at(-1)?.runId,
      project.targetBranch,
      limitMs,
      retries,
    ]),
  );
  return { revision, limitMs };
}

export function retryReview(
  core: Core,
  directory: string,
  t: Task,
  actor: string,
  revision: unknown,
) {
  const store = core.store;
  const p = store.get<Pipeline>('pipelines', t.id);
  const attempts = core.facts(t.id).attempts;
  const retries = reviewTimeoutRetries(directory, t, p, attempts);
  const offer = reviewRetryView(store, t, p, retries, attemptBudget(t, attempts, p).exhausted);
  const stale = () =>
    new ApiError(
      409,
      tr(
        '审查条件已变化，请刷新后核对任务。',
        'Review conditions changed. Refresh and check the task.',
      ),
      'review_retry_stale',
    );
  if (!offer || retries === undefined || offer.revision !== revision || !p?.candidateId)
    throw stale();
  const project = readProjectRow(store, t.projectId)!;
  const candidate = store.get<Candidate>('candidates', p.candidateId)!;
  let matches = false;
  try {
    matches =
      git(project.repoPath!, ['rev-parse', '--verify', project.targetBranch || 'HEAD']) ===
        candidate.base && matchesFrozenTree(t.workspace, candidate);
  } catch {
    /* A missing workspace, ref or object cannot authorize a retry. */
  }
  if (!matches) throw stale();
  core.retryTimedOutReview(t.id, actor, offer.revision, retries, offer.limitMs);
  return { taskId: t.id, status: 'QUEUED' };
}

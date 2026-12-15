import type { Core } from '../core/core.js';
import { collectGateFacts, evaluateGate } from '../core/gate.js';
import { attemptBudget } from '../domain/attempt-budget.js';
import { hash } from '../domain/hash.js';
import type { Attempt, Candidate, Pipeline, Policy, Task } from '../domain/types.js';
import { readProjectRow } from '../projects/projects.js';
import type { Store } from '../store/store.js';
import { git, matchesFrozenTree } from '../workspace/workspace.js';
import { taskStopReceipt } from './task-stop.js';
import { ApiError } from './types.js';

export function extensionOffer(
  store: Store,
  t: Task,
  p: Pipeline | undefined,
  attempts: Attempt[],
) {
  if (
    t.status !== 'FAILED' ||
    t.error !== 'attempt or time budget exhausted' ||
    !p ||
    p.id !== t.id ||
    p.specVersion !== t.specVersion ||
    p.inputSeq !== t.inputSeq ||
    p.runId ||
    t.activeRun ||
    t.stopRequested ||
    t.pendingReassign ||
    t.handedOffBranch ||
    t.linkedRepair ||
    t.spentMs >= t.maxMs ||
    (t.maxUnits !== null && t.units >= t.maxUnits) ||
    !attemptBudget(t, attempts, p).exhausted ||
    attempts.some((a) => a.taskId === t.id && a.status !== 'stopped') ||
    !taskStopReceipt(store, t, true).stopConfirmed ||
    store.get<Policy>('policies', t.projectId)?.version !== p.policyVersion ||
    !store.db
      .prepare(
        "SELECT 1 FROM authorizations a JOIN tasks t ON t.id=a.task_id WHERE a.task_id=? AND a.spec_version=? AND json_extract(a.doc,'$.checkSetVersion') IS t.check_set_version AND t.check_set_version IS ?",
      )
      .get(t.id, t.specVersion, p.checkSetVersion ?? null)
  )
    return;
  const project = readProjectRow(store, t.projectId);
  if (project?.lifecycle !== 'active' || project.repoStatus !== 'ok' || !project.repoPath) return;
  if (t.phase === 'REVIEW' && p.stage === 'review' && p.candidateId) {
    if (!p.checkIds.length || p.checkIds.length !== p.checks.length) return;
    const gate = collectGateFacts(store, t, p.candidateId);
    if (
      !gate?.candidate ||
      gate.candidate.projectId !== t.projectId ||
      gate.candidate.scopeViolations?.length ||
      gate.checkRuns.some((r) => !r || r.ineligibleAt || r.purgedAt || r.manifestDrift) ||
      evaluateGate(gate).failures.some((f) => {
        // The reviewer must verify old findings against this repair. None are waived.
        if (
          t.repairRounds > 0 &&
          f.condition.startsWith('finding:') &&
          gate.findings.some(
            (x) => x.id === f.condition.slice(8) && x.sourceCandidate !== p.candidateId,
          )
        )
          return false;
        return !['review_pass', 'human_acceptance', 'v08_gate:change_trace'].includes(f.condition);
      })
    )
      return;
  } else if (
    !(p.stage === 'develop' && (t.phase === 'REPAIR' || t.phase === 'IMPLEMENT')) &&
    !(p.stage === 'author_tests' && t.phase === 'AUTHOR_TESTS')
  )
    return;
  const candidateId = p.candidateId ?? p.baselineCandidateId;
  const candidate = candidateId ? store.get<Candidate>('candidates', candidateId) : undefined;
  if (
    !candidate ||
    candidate.taskId !== t.id ||
    candidate.projectId !== t.projectId ||
    candidate.specVersion !== t.specVersion
  )
    return;
  const revision = hash(
    JSON.stringify([
      'extend-attempt',
      t.id,
      t.version,
      t.specVersion,
      t.inputSeq,
      t.phase,
      p.policyVersion,
      p.checkSetVersion,
      candidate.id,
      candidate.tree,
      candidate.sha256,
      p.checkIds,
      project.targetBranch,
      t.maxAttempts,
      t.maxMs,
      t.spentMs,
    ]),
  );
  return { revision, remainingMs: t.maxMs - t.spentMs };
}

// Called inside the owner RPC transaction. Do not replay the prior launch or grant extra time.
export function extendAttempt(core: Core, t: Task, actor: string, revision: unknown) {
  const store = core.store;
  const p = store.get<Pipeline>('pipelines', t.id);
  const offer = extensionOffer(store, t, p, core.facts(t.id).attempts);
  const stale = () =>
    new ApiError(409, 'Task or budget changed. Refresh before continuing.', 'budget_stale');
  if (!offer || offer.revision !== revision || !p) throw stale();
  const project = readProjectRow(store, t.projectId)!;
  const candidate = store.get<Candidate>('candidates', (p.candidateId ?? p.baselineCandidateId)!)!;
  try {
    if (
      git(project.repoPath!, ['rev-parse', '--verify', project.targetBranch || 'HEAD']) !==
        candidate.base ||
      !matchesFrozenTree(t.workspace, candidate)
    )
      throw stale();
  } catch {
    throw stale();
  }
  core.extendAttemptBudget(t.id, actor, offer.revision);
  return { taskId: t.id, status: 'QUEUED' };
}

/** P5 form of the router: only reviewer selection. Executor routing arrives with P6. */
export interface ReviewerOption {
  id: string;
  kind: string;
  /** First element of the integration's command; two integrations sharing it share a harness. */
  executable: string;
  /** Review role verified for the current version and fingerprint. */
  verified: boolean;
  /** Required capabilities without current verified+pass evidence. */
  missing: string[];
}
export interface ReviewerSnapshot {
  author: { id: string; kind: string; executable: string };
  /** In the user's preference order. */
  options: ReviewerOption[];
  /** Effective same-source review setting for the task (`project.allowed || task.allowed`). */
  sameSourceAllowed?: boolean;
}
export type ExclusionReason = 'same_harness' | 'author' | 'role_unverified';
export interface ReviewerSelection {
  chosen: string | null;
  reviewKind: 'independent' | 'same_source';
  excluded: { id: string; reason: ExclusionReason; missing: string[] }[];
}
/**
 * Picks a reviewer (design 3.4, R2.2, R2.14, R2.16):
 * 1-2. Prefer the first verified independent reviewer (different harness and executable).
 * 3.   When none qualifies and sameSourceAllowed is off, return chosen = null with reasons.
 * 4.   When none qualifies and sameSourceAllowed is on, pick the first verified same-harness
 *      integration (launched as a fresh non-author session) with reviewKind = 'same_source'.
 */
export function selectReviewer(snapshot: ReviewerSnapshot): ReviewerSelection {
  const isSameHarness = (o: ReviewerOption) =>
    o.id === snapshot.author.id ||
    o.kind === snapshot.author.kind ||
    o.executable === snapshot.author.executable;
  const independentCandidate = snapshot.options.find((o) => !isSameHarness(o) && o.verified);
  if (independentCandidate || !snapshot.sameSourceAllowed) {
    const excluded: ReviewerSelection['excluded'] = [];
    let chosen: string | null = null;
    for (const o of snapshot.options) {
      if (isSameHarness(o)) excluded.push({ id: o.id, reason: 'same_harness', missing: o.missing });
      else if (!o.verified)
        excluded.push({ id: o.id, reason: 'role_unverified', missing: o.missing });
      else if (chosen === null) chosen = o.id;
    }
    return { chosen, reviewKind: 'independent', excluded };
  }
  const excluded: ReviewerSelection['excluded'] = [];
  let chosen: string | null = null;
  for (const o of snapshot.options) {
    if (!isSameHarness(o)) {
      excluded.push({ id: o.id, reason: 'role_unverified', missing: o.missing });
    } else if (!o.verified) {
      excluded.push({ id: o.id, reason: 'role_unverified', missing: o.missing });
    } else if (chosen === null) {
      chosen = o.id;
    }
  }
  return { chosen, reviewKind: chosen ? 'same_source' : 'independent', excluded };
}
const REASON: Record<ExclusionReason, string> = {
  author: 'is the author',
  same_harness: 'uses the same harness as the author',
  role_unverified: 'has no current verified review role',
};
/** The waiting-input question when no reviewer qualifies. */
export function noReviewerQuestion(selection: ReviewerSelection) {
  const lines = selection.excluded.map(
    (e) =>
      `- ${e.id} ${REASON[e.reason]}${e.missing.length ? `; missing: ${e.missing.join(', ')}` : ''}`,
  );
  return [
    'No qualified independent reviewer; author self-review cannot satisfy this gate.',
    ...(lines.length ? lines : ['- no reviewer integration is configured']),
    'Run the review-role certification for a harness other than the author’s, or enable same-source review in the Command Center or local CLI, then resume.',
  ].join('\n');
}

/** An executor candidate as seen by the router. */
export interface ExecutorOption {
  id: string;
  /** Developer (or fixer) role verified for the current version and fingerprint. */
  verified: boolean;
  quota: 'ok' | 'limited' | 'unknown';
  missing: string[];
}
export type ExecutorExclusion = 'role_unverified' | 'quota_limited' | 'failed_here';
export interface ExecutorRoute {
  chosen: string | null;
  /** Qualified candidates in tie-break order (integration id). */
  ranked: string[];
  excluded: { id: string; reasons: ExecutorExclusion[]; missing: string[] }[];
}
/**
 * P5 minimal route: one executor, no parallelism. Excludes unverified roles, limited quota and the
 * integration that just failed; ties are broken by integration id so the result is reproducible.
 */
export function route(input: { options: ExecutorOption[]; failedIntegrationId?: string }) {
  const excluded: ExecutorRoute['excluded'] = [];
  const ranked: string[] = [];
  for (const o of [...input.options].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const reasons: ExecutorExclusion[] = [];
    if (!o.verified) reasons.push('role_unverified');
    if (o.quota === 'limited') reasons.push('quota_limited');
    if (o.id === input.failedIntegrationId) reasons.push('failed_here');
    if (reasons.length) excluded.push({ id: o.id, reasons, missing: o.missing });
    else ranked.push(o.id);
  }
  return { chosen: ranked[0] ?? null, ranked, excluded } satisfies ExecutorRoute;
}

export interface ReassignFacts {
  /** The failed run and its descendants are confirmed stopped. */
  stopConfirmed: boolean;
  /** The old execution's process identity could be checked. */
  identityKnown: boolean;
  /** Milliseconds since the stop confirmation was requested. */
  waitedMs: number;
  stopTimeoutMs: number;
  remainingMs: number;
  reassignments: number;
  maxReassignments: number;
  failedIntegrationId: string;
  options: ExecutorOption[];
}
export type ReassignDecision =
  | { action: 'pending' }
  | { action: 'reassign'; to: string; route: ExecutorRoute }
  | {
      action: 'wait_input';
      reason: 'stop_unconfirmed' | 'identity_unknown' | 'reassign_limit' | 'no_eligible';
      route?: ExecutorRoute;
    }
  | { action: 'fail'; reason: 'budget_exhausted' };
/** What follows a quota or auth failure (R4.2, R4.3, R4.8, R4.10). Pure. */
export function reassignDecision(f: ReassignFacts): ReassignDecision {
  if (!f.stopConfirmed) {
    if (!f.identityKnown) return { action: 'wait_input', reason: 'identity_unknown' };
    return f.waitedMs >= f.stopTimeoutMs
      ? { action: 'wait_input', reason: 'stop_unconfirmed' }
      : { action: 'pending' };
  }
  if (f.remainingMs <= 0) return { action: 'fail', reason: 'budget_exhausted' };
  const r = route({ options: f.options, failedIntegrationId: f.failedIntegrationId });
  if (f.reassignments >= f.maxReassignments)
    return { action: 'wait_input', reason: 'reassign_limit', route: r };
  if (!r.chosen) return { action: 'wait_input', reason: 'no_eligible', route: r };
  return { action: 'reassign', to: r.chosen, route: r };
}
const EXCLUSION: Record<ExecutorExclusion, string> = {
  role_unverified: 'no current verified developer role',
  quota_limited: 'quota limited',
  failed_here: 'failed this task',
};
/** The waiting-input question when no reassignment can happen. */
export function reassignQuestion(
  d: Extract<ReassignDecision, { action: 'wait_input' }>,
  failed: { runId: string; integrationId: string; failureKind: string; pid?: number | null },
) {
  const head = `Attempt ${failed.runId} on ${failed.integrationId} failed (${failed.failureKind}).`;
  if (d.reason === 'stop_unconfirmed' || d.reason === 'identity_unknown')
    return [
      head,
      `Its stop is not confirmed (${d.reason === 'stop_unconfirmed' ? 'no confirmation within the time limit' : 'the process identity could not be checked'}); process ${failed.pid ?? 'unknown'}.`,
      'The workspace stays reserved for that run. Confirm the process has stopped, then resume.',
    ].join('\n');
  return [
    head,
    d.reason === 'reassign_limit'
      ? 'The reassignment limit for this task is reached.'
      : 'No other integration can take over:',
    ...(d.route?.excluded ?? []).map(
      (e) =>
        `- ${e.id}: ${e.reasons.map((r) => EXCLUSION[r]).join(', ')}${e.missing.length ? ` (missing: ${e.missing.join(', ')})` : ''}`,
    ),
    'Actions: retry; wait for the quota to reset; or re-authenticate the harness, then resume.',
  ].join('\n');
}

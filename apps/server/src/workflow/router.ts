import type { IntegrationSnapshot } from '../agents/registry.js';
export type { IntegrationSnapshot } from '../agents/registry.js';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { hash } from '../domain/hash.js';
import { Core } from '../core/core.js';
import { Workspaces } from '../workspace/workspace.js';
import { Contexts, handoffFacts, validateHandoff } from '../knowledge/context.js';
import type { Store } from '../store/store.js';
import type {
  Attempt,
  Driver,
  Integration,
  Phase,
  Policy,
  RepairRoutingDecision,
  ReviewerIndependence,
} from '../domain/types.js';
import type { DraftTask } from './contract.js';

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
export type ReviewerIndependenceLevel = 'L0' | 'L1' | 'L2' | 'L3';

const INDEPENDENCE_RANK: Record<ReviewerIndependenceLevel, number> = {
  L0: 0,
  L1: 1,
  L2: 2,
  L3: 3,
};

export interface V08ReviewerOption extends ReviewerOption {
  /** Model family identifier (e.g. 'claude', 'gpt', 'gemini', 'deepseek', or 'unknown'). */
  modelFamily?: string;
}

export interface V08ReviewerSnapshot {
  /** All integrations/harnesses that have ever written this candidate (initial dev + all repairs). */
  authors: Array<{ id: string; kind: string; executable: string; modelFamily?: string }>;
  options: V08ReviewerOption[];
  minReviewerIndependence?: ReviewerIndependence;
  sameSourceAllowed?: boolean;
}

export interface V08ReviewerSelection {
  chosen: string | null;
  independenceLevel: ReviewerIndependenceLevel | null;
  reviewKind: 'independent' | 'same_source';
  excluded: {
    id: string;
    reason: ExclusionReason | 'below_min_independence';
    independenceLevel: ReviewerIndependenceLevel;
    missing: string[];
  }[];
}

/**
 * Computes reviewer independence level (R34.1, Property 120):
 * - L0: same session (never eligible for independent review)
 * - L1: same harness (fresh session)
 * - L2: different harness (never wrote candidate), same or unknown model family
 * - L3: different harness AND different known model family (never wrote candidate)
 */
export function computeReviewerIndependence(
  authors: ReadonlyArray<{ id: string; kind: string; executable: string; modelFamily?: string }>,
  candidate: { id: string; kind: string; executable: string; modelFamily?: string },
  sameSession = false,
): ReviewerIndependenceLevel {
  if (sameSession) return 'L0';
  const wroteCandidate = authors.some(
    (a) =>
      a.id === candidate.id || a.kind === candidate.kind || a.executable === candidate.executable,
  );
  if (wroteCandidate) return 'L1';
  const candFamily = (candidate.modelFamily ?? 'unknown').trim().toLowerCase();
  if (!candFamily || candFamily === 'unknown') return 'L2';
  const authorFamilies = new Set(
    authors.map((a) => (a.modelFamily ?? 'unknown').trim().toLowerCase()),
  );
  if (authorFamilies.has('unknown') || authorFamilies.has(candFamily)) return 'L2';
  return 'L3';
}

function independenceRejection(
  level: ReviewerIndependenceLevel,
  minimum: ReviewerIndependence,
  sameSourceAllowed?: boolean,
) {
  if (level === 'L1' && (minimum !== 'L1' || !sameSourceAllowed)) return 'same_harness';
  if (INDEPENDENCE_RANK[level] < INDEPENDENCE_RANK[minimum]) return 'below_min_independence';
  return null;
}

/**
 * v0.8 reviewer selection (R34.1, R34.2, Property 120):
 * - Excludes every harness that has written this candidate (initial developer + all repair authors).
 * - Enforces `minReviewerIndependence` (default `'L2'`) without silent downgrade.
 * - Prefers higher independence (`L3` > `L2` > `L1`), preserving user order within each tier.
 * - Returns `chosen = null` when no verified reviewer satisfies the floor (caller enters WAITING_INPUT).
 */
export function selectReviewerV08(snapshot: V08ReviewerSnapshot): V08ReviewerSelection {
  const minLevel: ReviewerIndependence = snapshot.minReviewerIndependence ?? 'L2';
  const excluded: V08ReviewerSelection['excluded'] = [];
  const eligible: Array<{
    option: V08ReviewerOption;
    level: ReviewerIndependenceLevel;
    idx: number;
  }> = [];

  snapshot.options.forEach((o, idx) => {
    const level = computeReviewerIndependence(snapshot.authors, o, false);
    if (!o.verified) {
      excluded.push({
        id: o.id,
        reason: 'role_unverified',
        independenceLevel: level,
        missing: o.missing,
      });
      return;
    }
    const reason = independenceRejection(level, minLevel, snapshot.sameSourceAllowed);
    if (reason) {
      excluded.push({ id: o.id, reason, independenceLevel: level, missing: o.missing });
      return;
    }
    eligible.push({ option: o, level, idx });
  });

  if (eligible.length === 0) {
    return { chosen: null, independenceLevel: null, reviewKind: 'independent', excluded };
  }

  // Prefer higher independence (L3 > L2 > L1), then original option order.
  eligible.sort((a, b) => {
    const rankDiff = INDEPENDENCE_RANK[b.level] - INDEPENDENCE_RANK[a.level];
    return rankDiff !== 0 ? rankDiff : a.idx - b.idx;
  });

  const best = eligible[0];
  return {
    chosen: best.option.id,
    independenceLevel: best.level,
    reviewKind: best.level === 'L1' ? 'same_source' : 'independent',
    excluded,
  };
}

export interface RepairRouteInput {
  /** Next repair round to execute (1 = first repair, 2 = second repair, >=3 = circuit break unless extended). */
  round: number;
  currentDeveloperId: string;
  currentDeveloperKind: string;
  /** All harnesses that have already served as reviewer for this task (must be excluded from repair switch). */
  reviewerHarnesses: readonly string[];
  /** Whether the current blocking issue fingerprint matches the previous round's blocking issue. */
  sameBlockingIssue: boolean;
  /** Fraction of context window used by the current developer session (0..1). */
  sessionContextRatio: number;
  sessionHealthy: boolean;
  /** Repair switches already performed on this task (max 1, separate from R4 fault reassignments). */
  repairSwitchesUsed: number;
  /** True when user explicitly granted the one-time circuit-break extra round via Command Center. */
  circuitBreakExtended?: boolean;
  /** Preferred developer integration id (e.g. `project.workflow.developer`) when switching harnesses. */
  preferredDeveloperId?: string | null;
  /** Available developer options (verified, non-limited quota). */
  options: Array<ExecutorOption & { kind: string; recentFailures?: number }>;
}

/**
 * Pure two-round repair router + circuit breaker (R34.5, R34.6, Property 121):
 * - round = 1: keep same developer (resume if context <= 60% & healthy, else rebuild same harness).
 * - round = 2: if same blocking issue persists and repairSwitchesUsed < 1, switch to a heterogeneous
 *   developer excluding original developer AND all reviewer harnesses; otherwise keep same developer.
 * - round > 2: CIRCUIT_BREAK (unless one-time Command Center extension granted for round = 3).
 */
export function routeRepair(input: RepairRouteInput): RepairRoutingDecision {
  const excludedHarnesses = Array.from(new Set(input.reviewerHarnesses));

  if (input.round > 2 && !(input.round === 3 && input.circuitBreakExtended)) {
    return {
      round: 3,
      action: 'CIRCUIT_BREAK',
      reason: 'Two repair rounds failed to resolve blocking issues; circuit breaker triggered',
      excludedHarnesses,
    };
  }

  if (input.round === 1 || (input.round === 3 && input.circuitBreakExtended)) {
    const canResume = input.sessionHealthy && input.sessionContextRatio <= 0.6;
    return {
      round: input.round === 1 ? 1 : 3,
      action: canResume ? 'RESUME_SAME_DEVELOPER' : 'REBUILD_SAME_HARNESS',
      reason: canResume
        ? 'Round 1 repair: resuming same developer session (context <= 60%)'
        : 'Round 1 repair: rebuilding fresh session on same harness (context > 60% or unhealthy)',
      excludedHarnesses,
      targetHarness: input.currentDeveloperId,
    };
  }

  // round === 2
  if (input.sameBlockingIssue && input.repairSwitchesUsed < 1) {
    const reviewerSet = new Set(excludedHarnesses);
    const preferredId = input.preferredDeveloperId ?? null;
    const heterogeneous = [...input.options]
      .filter(
        (o) =>
          o.verified &&
          o.quota !== 'limited' &&
          o.id !== input.currentDeveloperId &&
          o.kind !== input.currentDeveloperKind &&
          !reviewerSet.has(o.id) &&
          !reviewerSet.has(o.kind),
      )
      .sort((a, b) => {
        const aFail = a.recentFailures ?? 0;
        const bFail = b.recentFailures ?? 0;
        const aUnhealthy = aFail > 0 ? 1 : 0;
        const bUnhealthy = bFail > 0 ? 1 : 0;
        if (aUnhealthy !== bUnhealthy) return aUnhealthy - bUnhealthy;
        const aPref = preferredId && a.id === preferredId ? 0 : 1;
        const bPref = preferredId && b.id === preferredId ? 0 : 1;
        if (aPref !== bPref) return aPref - bPref;
        if (aFail !== bFail) return aFail - bFail;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });

    if (heterogeneous.length > 0) {
      return {
        round: 2,
        action: 'SWITCH_HETEROGENEOUS_DEVELOPER',
        reason:
          'Round 2 repair: same blocking issue persisted; switching to heterogeneous developer (excluding reviewers)',
        excludedHarnesses: Array.from(
          new Set([...excludedHarnesses, input.currentDeveloperId, input.currentDeveloperKind]),
        ),
        targetHarness: heterogeneous[0].id,
      };
    }
  }

  const canResume = input.sessionHealthy && input.sessionContextRatio <= 0.6;
  return {
    round: 2,
    action: canResume ? 'RESUME_SAME_DEVELOPER' : 'REBUILD_SAME_HARNESS',
    reason: input.sameBlockingIssue
      ? 'Round 2 repair: no eligible heterogeneous developer available (or switch limit reached); keeping same harness'
      : 'Round 2 repair: new localized issue; keeping same developer',
    excludedHarnesses,
    targetHarness: input.currentDeveloperId,
  };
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

export interface QaAuthorOption {
  id: string;
  kind: string;
  executable: string;
  /** True iff integration has current verified `execute`, `stop`, and `qa_write_scope` capability. */
  qaWriteScopeVerified: boolean;
  quota?: 'ok' | 'limited' | 'unknown';
  missing: string[];
}

export interface QaAuthorSnapshot {
  /** Planned developer for the task; QA_Author prefers a different harness when available (R35.3). */
  plannedDeveloper?: { id: string; kind: string; executable: string } | null;
  /** Candidate integrations in preference order. */
  options: QaAuthorOption[];
}

export type QaAuthorExclusionReason = 'qa_write_scope_unverified' | 'quota_limited';

export interface QaAuthorSelection {
  chosen: string | null;
  differentHarnessFromDeveloper: boolean;
  excluded: { id: string; reasons: QaAuthorExclusionReason[]; missing: string[] }[];
}

/**
 * Selects a `QA_Author` integration for high-risk `AUTHOR_TESTS` (R35.2, R35.3):
 * - Requires verified `qa_write_scope` capability (and non-limited quota).
 * - Prefers a harness different from the planned developer when available, preserving option order.
 */
export function selectQaAuthor(snapshot: QaAuthorSnapshot): QaAuthorSelection {
  const excluded: QaAuthorSelection['excluded'] = [];
  const eligible: QaAuthorOption[] = [];

  for (const o of snapshot.options) {
    const reasons: QaAuthorExclusionReason[] = [];
    if (!o.qaWriteScopeVerified) reasons.push('qa_write_scope_unverified');
    if (o.quota === 'limited') reasons.push('quota_limited');
    if (reasons.length > 0) {
      excluded.push({ id: o.id, reasons, missing: o.missing });
    } else {
      eligible.push(o);
    }
  }

  if (eligible.length === 0) {
    return { chosen: null, differentHarnessFromDeveloper: false, excluded };
  }

  const dev = snapshot.plannedDeveloper ?? null;
  const isSameAsDev = (o: QaAuthorOption) =>
    dev !== null && (o.id === dev.id || o.kind === dev.kind || o.executable === dev.executable);

  const differentHarness = eligible.find((o) => !isSameAsDev(o));
  if (differentHarness) {
    return {
      chosen: differentHarness.id,
      differentHarnessFromDeveloper: true,
      excluded,
    };
  }
  return {
    chosen: eligible[0].id,
    differentHarnessFromDeveloper: dev === null,
    excluded,
  };
}

/** The waiting-input question when no integration has verified `qa_write_scope` for AUTHOR_TESTS. */
export function noQaAuthorQuestion(selection: QaAuthorSelection): string {
  const lines = selection.excluded.map(
    (e) =>
      `- ${e.id}: ${e.reasons.join(', ')}${e.missing.length ? ` (missing: ${e.missing.join(', ')})` : ''}`,
  );
  return [
    'No qualified QA_Author integration with verified qa_write_scope capability for AUTHOR_TESTS.',
    ...(lines.length ? lines : ['- no candidate integration is registered']),
    'Check QA Author eligibility in Agent Fleet, then resume when a qualified agent is available.',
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
export interface DeveloperPreference {
  integrationId: string;
  model?: string | null;
}
export interface ExecutorRoute {
  chosen: string | null;
  /** Qualified candidates in tie-break order (integration id). */
  ranked: string[];
  excluded: { id: string; reasons: ExecutorExclusion[]; missing: string[] }[];
  /** Effective model override; null means follow tool default (never leaked across tools). */
  effectiveModel?: string | null;
  /** True when user specified a developerPreference that was unavailable and router fell back. */
  deviatedFromUserChoice?: boolean;
  deviationReason?: string | null;
}
/**
 * Executor routing: excludes unverified roles, limited quota and the integration that just failed.
 * When `developerPreference` is supplied on a developer/repair phase, prefers that integration and
 * carries its `model` ONLY if that integration is chosen (never across tools); ignored in REVIEW.
 */
export function route(input: {
  options: ExecutorOption[];
  failedIntegrationId?: string;
  developerPreference?: DeveloperPreference | null;
  phase?: Phase;
}): ExecutorRoute {
  const excluded: ExecutorRoute['excluded'] = [];
  const eligible: string[] = [];
  for (const o of [...input.options].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const reasons: ExecutorExclusion[] = [];
    if (!o.verified) reasons.push('role_unverified');
    if (o.quota === 'limited') reasons.push('quota_limited');
    if (o.id === input.failedIntegrationId) reasons.push('failed_here');
    if (reasons.length) excluded.push({ id: o.id, reasons, missing: o.missing });
    else eligible.push(o.id);
  }

  const pref = input.phase === 'REVIEW' ? null : (input.developerPreference ?? null);
  const ranked = [...eligible].sort((a, b) => {
    const aPref = pref && a === pref.integrationId ? 0 : 1;
    const bPref = pref && b === pref.integrationId ? 0 : 1;
    if (aPref !== bPref) return aPref - bPref;
    return a < b ? -1 : a > b ? 1 : 0;
  });

  const chosen = ranked[0] ?? null;
  let effectiveModel: string | null = null;
  let deviatedFromUserChoice = false;
  let deviationReason: string | null = null;

  if (pref) {
    if (chosen === pref.integrationId) {
      effectiveModel = pref.model ?? null;
    } else if (chosen !== null) {
      // Cross-tool reassignment: NEVER pass the preferred model to a different integration.
      effectiveModel = null;
      deviatedFromUserChoice = true;
      const excl = excluded.find((e) => e.id === pref.integrationId);
      deviationReason = excl ? excl.reasons.join(', ') : 'preferred_integration_unavailable';
    }
  }

  return {
    chosen,
    ranked,
    excluded,
    effectiveModel,
    deviatedFromUserChoice,
    deviationReason,
  };
}

export interface ModelLaunchArgs {
  argv: string[];
  configOption: { configId: 'model'; value: string } | null;
}

/**
 * R6.15 & R6.17: builds model override parameters ONLY when `effectiveModel` is non-null.
 * Always passes via argv array or protocol configOption (never shell concatenation).
 */
export function buildModelLaunchArgs(
  kind: Integration['kind'],
  effectiveModel: string | null | undefined,
): ModelLaunchArgs {
  if (!effectiveModel) return { argv: [], configOption: null };
  if (kind === 'claude') return { argv: ['--model', effectiveModel], configOption: null };
  if (kind === 'codex') return { argv: ['-m', effectiveModel], configOption: null };
  return { argv: [], configOption: { configId: 'model', value: effectiveModel } };
}

export interface RoutingCandidateRecord {
  id: string;
  eligible: boolean;
  scoreParts: {
    preferredTool: number;
    integrationId: string;
  };
  rejected: ExecutorExclusion[];
}

export interface RoutingDecisionRecord {
  id: string;
  taskId: string;
  phase: Phase;
  chosen: string | null;
  effectiveModel: string | null;
  requestedPreference: DeveloperPreference | null;
  deviatedFromUserChoice: boolean;
  deviationReason: string | null;
  candidates: RoutingCandidateRecord[];
  ruleVersion: string;
  inputDigest: string;
  createdAt: number;
}

export const ROUTER_RULE_VERSION = 'p6-router.v2';

export type CombinationBlock = 'no_independent_reviewer' | 'no_qa_author' | 'no_developer';

export type FullRejectionReason =
  | CombinationBlock
  | 'role_unverified'
  | 'quota_limited'
  | 'no_slot'
  | 'author_session'
  | 'failed_this_attempt'
  | 'same_harness'
  | 'below_min_independence'
  | 'model_family'
  | 'pinned_role'
  | 'identity_changed'
  | 'offline'
  | 'auth_failed'
  | 'cleanup_unconfirmed';

export interface FullRouteInput {
  task: {
    id: string;
    phase: Phase;
    taskVersion?: number;
    specVersion?: number;
    candidateId?: string | null;
    policyVersion?: number;
    authors?: V08ReviewerSnapshot['authors'];
    minReviewerIndependence?: ReviewerIndependence;
    familyExclusions?: Record<string, string>;
    /** Qualification only. Slot occupancy is evaluated separately on each scheduling pass. */
    combinationExclusions?: Record<string, CombinationBlock>;
    requiredIntegrationId?: string | null;
    authorIntegrationId?: string | null;
    authorKind?: string | null;
    authorExecutable?: string | null;
    authorSessionId?: string | null;
    failedIntegrationId?: string | null;
    preference?: string[];
    developerPreference?: DeveloperPreference | null;
    sameSourceAllowed?: boolean;
  };
  integrations: IntegrationSnapshot[];
  ruleVersion?: string;
}

export interface FullRouteCandidate {
  id: string;
  eligible: boolean;
  scoreParts: {
    independenceRank: number;
    preferredDevTool: number;
    preferenceRank: number;
    nonClaudeForClaudeAuthor: number;
    idlePriority: number;
    activeRuns: number;
    recentVerifiedSuccesses: number;
    integrationId: string;
  };
  rejected: FullRejectionReason[];
  missing: string[];
  independenceLevel?: ReviewerIndependenceLevel;
  quotaResetsAt?: number | null;
}

export interface FullRoutingDecision {
  chosen: string | null;
  reviewKind: 'independent' | 'same_source';
  effectiveModel: string | null;
  requestedPreference: DeveloperPreference | null;
  deviatedFromUserChoice: boolean;
  deviationReason: string | null;
  candidates: FullRouteCandidate[];
  ruleVersion: string;
  inputDigest: string;
  inputSnapshot: FullRouteInput;
}

/**
 * Full deterministic Router (design §4, R2.1～2.2, R2.14, R2.16～2.17, R3.4～3.9, R6.14～6.18;
 * Properties 9, 10, 113).
 *
 * Order-invariant with respect to `input.integrations` ordering, and fully replayable from
 * `inputSnapshot`.
 */
export function routeFull(input: FullRouteInput): FullRoutingDecision {
  const ruleVersion = input.ruleVersion ?? ROUTER_RULE_VERSION;
  const isReview = input.task.phase === 'REVIEW';
  const isQa = input.task.phase === 'AUTHOR_TESTS';
  const devPref = isReview || isQa ? null : (input.task.developerPreference ?? null);
  const prefList = input.task.preference ?? [];

  // Canonicalize input snapshot by sorting integrations by id so digest & result are order-invariant.
  const sortedIntegrations = [...input.integrations].sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  const canonicalSnapshot: FullRouteInput = {
    task: {
      ...input.task,
      id: input.task.id,
      phase: input.task.phase,
      authorIntegrationId: input.task.authorIntegrationId ?? null,
      authorKind: input.task.authorKind ?? null,
      authorExecutable: input.task.authorExecutable ?? null,
      authorSessionId: input.task.authorSessionId ?? null,
      failedIntegrationId: input.task.failedIntegrationId ?? null,
      preference: [...prefList],
      developerPreference: devPref
        ? { integrationId: devPref.integrationId, model: devPref.model ?? null }
        : null,
      sameSourceAllowed: Boolean(input.task.sameSourceAllowed),
    },
    integrations: sortedIntegrations.map((i) => ({ ...i })),
    ruleVersion,
  };
  const inputDigest = hash(JSON.stringify(canonicalSnapshot));

  const authorKind = input.task.authorKind ?? null;
  const authorExec = input.task.authorExecutable ?? null;
  const authorId = input.task.authorIntegrationId ?? null;
  const authorIsClaude =
    authorKind === 'claude' || authorExec === 'claude' || (authorId?.includes('claude') ?? false);

  const authors =
    input.task.authors ??
    (authorId || authorKind || authorExec
      ? [{ id: authorId ?? '', kind: authorKind ?? '', executable: authorExec ?? '' }]
      : []);
  const levels = new Map<string, ReviewerIndependenceLevel>();
  const role = isReview ? 'reviewer' : isQa ? 'qa_author' : 'developer';

  // Base filter pass (everything except same_harness, which depends on whether an independent reviewer exists).
  const baseRejected = new Map<string, FullRejectionReason[]>();
  for (const i of sortedIntegrations) {
    const reasons: FullRejectionReason[] = [];
    if (!(isReview ? (i.reviewerVerified ?? i.roleVerified) : isQa ? i.qaVerified : i.roleVerified))
      reasons.push('role_unverified');
    if (i.identityChanged) reasons.push('identity_changed');
    if (i.unavailable) reasons.push(i.unavailable);
    else if (i.runtimeStatus === 'offline') reasons.push('offline');
    if (input.task.requiredIntegrationId && input.task.requiredIntegrationId !== i.id)
      reasons.push('pinned_role');
    if (Object.hasOwn(input.task.combinationExclusions ?? {}, i.id))
      reasons.push(input.task.combinationExclusions![i.id]);
    if (isReview && Object.hasOwn(input.task.familyExclusions ?? {}, i.id))
      reasons.push('model_family');
    if (i.quota === 'limited') reasons.push('quota_limited');
    if (i.certificationBusy || i.activeRuns >= i.maxConcurrency) reasons.push('no_slot');
    if (isReview && input.task.authorSessionId && i.sessionId === input.task.authorSessionId) {
      reasons.push('author_session');
    }
    if (input.task.failedIntegrationId && i.id === input.task.failedIntegrationId) {
      reasons.push('failed_this_attempt');
    }
    baseRejected.set(i.id, reasons);
  }

  let reviewKind: 'independent' | 'same_source' = 'independent';
  if (isReview) {
    // Independence is a qualification test. A busy independent reviewer still precludes L1.
    const options = sortedIntegrations;
    const minimum =
      input.task.minReviewerIndependence ?? (input.task.sameSourceAllowed ? 'L1' : 'L2');
    for (const i of options) {
      const level = computeReviewerIndependence(authors, {
        ...i,
        executable: i.executable ?? i.id,
      });
      levels.set(i.id, level);
      const reason = independenceRejection(level, minimum, input.task.sameSourceAllowed);
      if (reason) baseRejected.get(i.id)!.push(reason);
    }
    const independent = options.some(
      (o) => levels.get(o.id) !== 'L1' && baseRejected.get(o.id)!.every((r) => r === 'no_slot'),
    );
    for (const o of options) {
      const reasons = baseRejected.get(o.id)!;
      if (levels.get(o.id) !== 'L1' || reasons.includes('same_harness')) continue;
      if (independent || input.task.authors?.some((a) => a.id === o.id))
        reasons.push('same_harness');
      else if (!reasons.length) reviewKind = 'same_source';
    }
  }

  const scoreFor = (i: IntegrationSnapshot): FullRouteCandidate['scoreParts'] => {
    const prefIdx = prefList.indexOf(i.id);
    return {
      independenceRank: isReview ? INDEPENDENCE_RANK[levels.get(i.id)!] : 0,
      preferredDevTool: devPref && i.id === devPref.integrationId ? 0 : 1,
      preferenceRank: prefIdx >= 0 ? prefIdx : Number.MAX_SAFE_INTEGER,
      nonClaudeForClaudeAuthor: isReview && authorIsClaude && i.kind === 'claude' ? 1 : 0,
      idlePriority: i.runtimeStatus === 'idle' ? 0 : 1,
      activeRuns: i.activeRuns,
      recentVerifiedSuccesses: i.recentVerifiedSuccesses,
      integrationId: i.id,
    };
  };

  const compareScore = (
    a: FullRouteCandidate['scoreParts'],
    b: FullRouteCandidate['scoreParts'],
  ): number => {
    if (a.independenceRank !== b.independenceRank) return b.independenceRank - a.independenceRank;
    if (a.preferredDevTool !== b.preferredDevTool) return a.preferredDevTool - b.preferredDevTool;
    if (a.preferenceRank !== b.preferenceRank) return a.preferenceRank - b.preferenceRank;
    if (a.nonClaudeForClaudeAuthor !== b.nonClaudeForClaudeAuthor)
      return a.nonClaudeForClaudeAuthor - b.nonClaudeForClaudeAuthor;
    if (a.idlePriority !== b.idlePriority) return a.idlePriority - b.idlePriority;
    if (a.activeRuns !== b.activeRuns) return a.activeRuns - b.activeRuns;
    if (a.recentVerifiedSuccesses !== b.recentVerifiedSuccesses)
      return b.recentVerifiedSuccesses - a.recentVerifiedSuccesses;
    return a.integrationId < b.integrationId ? -1 : a.integrationId > b.integrationId ? 1 : 0;
  };

  const candidates: FullRouteCandidate[] = sortedIntegrations.map((i) => {
    const rejected = baseRejected.get(i.id)!;
    return {
      id: i.id,
      eligible: rejected.length === 0,
      scoreParts: scoreFor(i),
      missing: [
        ...(i.missing?.[role] ?? []),
        ...(rejected.includes('model_family') ? [input.task.familyExclusions![i.id]] : []),
      ],
      ...(isReview ? { independenceLevel: levels.get(i.id) } : {}),
      ...(i.quotaResetsAt ? { quotaResetsAt: i.quotaResetsAt } : {}),
      rejected,
    };
  });

  const eligibleSorted = candidates
    .filter((c) => c.eligible)
    .sort((a, b) => compareScore(a.scoreParts, b.scoreParts));

  const chosen = eligibleSorted[0]?.id ?? null;

  let effectiveModel: string | null = null;
  let deviatedFromUserChoice = false;
  let deviationReason: string | null = null;

  if (devPref) {
    if (chosen === devPref.integrationId) {
      effectiveModel = devPref.model ?? null;
    } else if (chosen !== null) {
      effectiveModel = null;
      deviatedFromUserChoice = true;
      const rejected = baseRejected.get(devPref.integrationId);
      deviationReason = rejected?.length
        ? rejected.join(', ')
        : 'preferred_integration_unavailable';
    }
  }

  return {
    chosen,
    reviewKind,
    effectiveModel,
    requestedPreference: devPref,
    deviatedFromUserChoice,
    deviationReason,
    candidates,
    ruleVersion,
    inputDigest,
    inputSnapshot: canonicalSnapshot,
  };
}

export function routeBlock(decision: FullRoutingDecision) {
  if (decision.chosen) return null;
  const only = (reason: FullRejectionReason) =>
    decision.candidates.some(
      (c) =>
        c.rejected.includes(reason) && c.rejected.every((r) => r === 'no_slot' || r === reason),
    );
  if (only('no_slot')) return 'no_slot';
  if (only('quota_limited')) return 'quota_limited';
  return 'no_eligible';
}

/** Pure routing decision with full input digest and candidate breakdown (design §4, R3.8, R3.9). */
export function routeDecision(input: {
  taskId: string;
  phase: Phase;
  options: ExecutorOption[];
  failedIntegrationId?: string;
  developerPreference?: DeveloperPreference | null;
  ruleVersion?: string;
  now?: number;
}): RoutingDecisionRecord {
  const ruleVersion = input.ruleVersion ?? ROUTER_RULE_VERSION;
  const pref = input.phase === 'REVIEW' ? null : (input.developerPreference ?? null);
  const res = route({
    options: input.options,
    failedIntegrationId: input.failedIntegrationId,
    developerPreference: pref,
    phase: input.phase,
  });
  const excludedMap = new Map(res.excluded.map((e) => [e.id, e.reasons]));
  const candidates: RoutingCandidateRecord[] = [...input.options]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((o) => {
      const rejected = excludedMap.get(o.id) ?? [];
      return {
        id: o.id,
        eligible: rejected.length === 0,
        scoreParts: {
          preferredTool: pref && o.id === pref.integrationId ? 0 : 1,
          integrationId: o.id,
        },
        rejected,
      };
    });
  const inputDigest = hash(
    JSON.stringify({
      taskId: input.taskId,
      phase: input.phase,
      failedIntegrationId: input.failedIntegrationId ?? null,
      developerPreference: pref,
      options: [...input.options].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
      ruleVersion,
    }),
  );
  return {
    id: randomUUID(),
    taskId: input.taskId,
    phase: input.phase,
    chosen: res.chosen,
    effectiveModel: res.effectiveModel ?? null,
    requestedPreference: pref,
    deviatedFromUserChoice: res.deviatedFromUserChoice ?? false,
    deviationReason: res.deviationReason ?? null,
    candidates,
    ruleVersion,
    inputDigest,
    createdAt: input.now ?? Date.now(),
  };
}

export interface RouterDispatchOptions {
  projectRepo: string;
  workspacesDir: string;
  artifactsDir: string;
  options: ExecutorOption[];
  driverFor: (integrationId: string, modelArgs: ModelLaunchArgs) => Driver & { close?: () => void };
  integrationKindFor?: (integrationId: string) => Integration['kind'];
  failedIntegrationId?: string;
  now?: () => number;
}

/**
 * Router dispatch (design §4, R6.3, R6.15, R19.8):
 * - Never dispatches DRAFT tasks (worktree is created lazily here, not in App.submit).
 * - Persists `routing_decisions` and calls `Core.launch()` in one `Store.tx`.
 * - Passes model override ONLY when `effectiveModel !== null` (omitted when unset or reassigned).
 * - When `task.nextLaunch?.reason === 'contract_revision'`, builds & validates handoff in the
 *   existing worktree, records `launchReason` & `revisionId` on the Attempt, and clears `nextLaunch`.
 */
export class Router {
  constructor(
    readonly store: Store,
    readonly now: () => number = Date.now,
  ) {}

  dispatch(
    taskId: string,
    opts: RouterDispatchOptions,
  ): {
    decision: RoutingDecisionRecord;
    launched: boolean;
    runId: string | null;
    modelArgs: ModelLaunchArgs | null;
  } {
    const task0 = this.store.get<DraftTask>('tasks', taskId);
    if (!task0) throw new Error(`task not found: ${taskId}`);
    if (task0.status === 'DRAFT')
      throw new Error('DRAFT tasks cannot be dispatched or have worktrees created');

    const decision = routeDecision({
      taskId: task0.id,
      phase: task0.phase,
      options: opts.options,
      failedIntegrationId: opts.failedIntegrationId ?? task0.pendingReassign?.failedIntegrationId,
      developerPreference: task0.developerPreference ?? null,
      now: this.now(),
    });

    if (!decision.chosen) {
      this.store.tx(() => {
        this.store.sql(
          'INSERT INTO routing_decisions(id,task_id,phase,rule_version,chosen_integration_id,input_digest,doc,created_at) VALUES (?,?,?,?,?,?,?,?)',
          decision.id,
          decision.taskId,
          decision.phase,
          decision.ruleVersion,
          null,
          decision.inputDigest,
          JSON.stringify(decision),
          decision.createdAt,
        );
      });
      return { decision, launched: false, runId: null, modelArgs: null };
    }

    const chosenId = decision.chosen;
    const integration = this.store.get<Integration>('integrations', chosenId);
    const kind = opts.integrationKindFor?.(chosenId) ?? integration?.kind ?? 'acp';
    const modelArgs = buildModelLaunchArgs(kind, decision.effectiveModel);
    const driver = opts.driverFor(chosenId, modelArgs);

    try {
      const core = new Core(this.store, driver, opts.now ?? this.now);

      // Lazily create worktree on dispatch (moved from App.submit per R6.3 / Task 18.1).
      if (!task0.workspace || !existsSync(task0.workspace)) {
        const wsPath = task0.workspace || resolve(opts.workspacesDir, task0.projectId, task0.id);
        mkdirSync(resolve(wsPath, '..'), { recursive: true });
        if (!existsSync(wsPath)) {
          new Workspaces(core, opts.artifactsDir).create(opts.projectRepo, wsPath);
        }
        const realWs = realpathSync(wsPath);
        const realBase = realpathSync(resolve(realWs, '..'));
        this.store.tx(() => {
          const t = this.store.get<DraftTask>('tasks', taskId)!;
          t.workspace = realWs;
          this.store.put('tasks', t.id, t);
          const policy = this.store.get<Policy>('policies', t.projectId);
          if (policy && !policy.workspaceRoots?.includes(realBase)) {
            core.policy(t.projectId, policy.source, policy.workspaces, policy.actions, [
              ...(policy.workspaceRoots ?? []),
              realBase,
            ]);
          }
        });
      }

      // If this launch follows a contract revision, build & validate handoff with the new specVersion.
      const currentTask = this.store.get<DraftTask>('tasks', taskId)!;
      const nextLaunch = currentTask.nextLaunch ?? null;
      if (nextLaunch?.reason === 'contract_revision') {
        const facts = handoffFacts(this.store, taskId);
        const contexts = new Contexts(core);
        const handoff = contexts.handoff({
          projectId: currentTask.projectId,
          taskId: currentTask.id,
          role: currentTask.phase === 'REVIEW' ? 'reviewer' : 'developer',
        });
        const problems = validateHandoff(handoff.header, facts);
        if (problems.length) {
          core.ask(
            taskId,
            `Handoff validation failed after contract revision: ${problems.join(', ')}`,
            'blocker',
          );
          return { decision, launched: false, runId: null, modelArgs };
        }
        driver.context = handoff.content;
      }

      let runId: string | null = null;
      this.store.tx(() => {
        this.store.sql(
          'INSERT INTO routing_decisions(id,task_id,phase,rule_version,chosen_integration_id,input_digest,doc,created_at) VALUES (?,?,?,?,?,?,?,?)',
          decision.id,
          decision.taskId,
          decision.phase,
          decision.ruleVersion,
          chosenId,
          decision.inputDigest,
          JSON.stringify(decision),
          decision.createdAt,
        );
        core.launch(taskId);
        const launchedTask = this.store.get<DraftTask>('tasks', taskId)!;
        runId = launchedTask.activeRun;
        if (runId) {
          const attempt = this.store.get<
            Attempt & {
              routingDecisionId?: string | null;
              launchReason?: string | null;
              revisionId?: string | null;
            }
          >('attempts', runId);
          if (attempt) {
            attempt.routingDecisionId = decision.id;
            attempt.routing = decision;
            if (nextLaunch?.reason === 'contract_revision') {
              attempt.launchReason = 'contract_revision';
              attempt.revisionId = nextLaunch.revisionId;
            }
            this.store.put('attempts', runId, attempt);
          }
        }
        if (nextLaunch) {
          launchedTask.nextLaunch = null;
          this.store.put('tasks', launchedTask.id, launchedTask);
        }
      });

      return { decision, launched: true, runId, modelArgs };
    } finally {
      driver.close?.();
    }
  }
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
  developerPreference?: DeveloperPreference | null;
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
  const r = route({
    options: f.options,
    failedIntegrationId: f.failedIntegrationId,
    developerPreference: f.developerPreference,
  });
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

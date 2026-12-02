import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { hash } from '../domain/hash.js';
import { Core } from '../core/core.js';
import { Workspaces } from '../workspace/workspace.js';
import { Contexts, handoffFacts, validateHandoff } from '../knowledge/context.js';
import type { Store } from '../store/store.js';
import type { Attempt, Driver, Integration, Phase, Policy } from '../domain/types.js';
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

export const ROUTER_RULE_VERSION = 'p6-router.v1';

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

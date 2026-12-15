import { attemptBudget } from '../domain/attempt-budget.js';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { activeOperation, stopOperation, taskBinding } from './operations.js';
import { Store } from '../store/store.js';
import { requireRepairAuthorization } from '../store/inspections.js';
import { MAX_REASSIGNMENTS, STOP_CONFIRM_TIMEOUT_MS } from '../store/migrations.js';
import {
  computeTaskMetrics,
  recordIntervention,
  writeTaskMetrics,
} from '../store/interventions.js';
import { GATE_RULE_PACK_VERSION } from '../domain/evidence-chain.js';
import { listGateCheckResults } from '../store/v08.js';
import { hash } from '../domain/hash.js';
import { workspaceAllowed } from '../domain/policy.js';
import { resultMatchesCondition, shortAcceptanceIds } from '../domain/acceptance.js';
import { GateRejected, validatePipelineGate } from './gate.js';
import {
  Conflict,
  isInspectionId,
  MAX_DEVELOPER_ATTEMPT_MS,
  MAX_REVIEW_ATTEMPT_MS,
  taskReviewCandidate,
  NotApplied,
  terminal,
  type Task,
  type Status,
  type FailureKind,
  type Phase,
  type Policy,
  type Attempt,
  type Driver,
  type Effect,
  type Kind,
  type Receipt,
  type Input,
  type Delivery,
  type InputRequest,
  type Notice,
  type Gate,
  type GateCheckResult,
  type Candidate,
  type Approval,
  type Pipeline,
} from '../domain/types.js';

const transitions: Record<Status, Status[]> = {
  DRAFT: ['QUEUED', 'WAITING_INPUT', 'CANCELLED'],
  QUEUED: ['PAUSED', 'RUNNING', 'WAITING_INPUT', 'CANCELLED', 'FAILED'],
  RUNNING: ['WAITING_INPUT', 'PAUSED', 'RECOVERING', 'DONE', 'FAILED', 'CANCELLED', 'QUEUED'],
  WAITING_INPUT: ['QUEUED', 'PAUSED', 'RECOVERING', 'CANCELLED', 'FAILED'],
  PAUSED: ['QUEUED', 'WAITING_INPUT', 'CANCELLED', 'FAILED'],
  RECOVERING: ['RUNNING', 'QUEUED', 'WAITING_INPUT', 'FAILED', 'CANCELLED', 'PAUSED'],
  DONE: [],
  FAILED: [],
  CANCELLED: [],
};
const phases: Phase[] = [
  'PLAN',
  'AUTHOR_TESTS',
  'IMPLEMENT',
  'VERIFY',
  'REVIEW',
  'REPAIR',
  'FINALIZE',
];
const reassignable = (k: FailureKind | undefined) => k === 'quota' || k === 'auth';
export type RevisionStopPath =
  | 'apply_now'
  | 'running_stopped'
  | 'recovering_stopped'
  | 'waiting_retry_stopped';
export type RevisionStopHandler = (task: Task, revisionId: string, path: RevisionStopPath) => void;

export interface SpecInvalidationReport {
  lockInvalidated: boolean;
  redEvidenceInvalidated: boolean;
  invalidatedBlindResultIds: string[];
  invalidatedGateResultIds: string[];
  requiresAuthorTestsRerun: boolean;
}

/**
 * Invalidates previously locked red acceptance tests, red-light evidence, and blind check results
 * when a post-start contract revision increments `spec_version` (R35.4, Property 122).
 * Must be called inside the caller's active `Store.tx`.
 */
export function invalidateSpecBoundMcArtifacts(
  store: Store,
  task: Task,
  newSpecVersion: number,
  now: number = Date.now(),
): SpecInvalidationReport {
  let lockInvalidated = false;
  let redEvidenceInvalidated = false;

  if (task.authorTestsLock && !task.authorTestsLock.invalidatedAt) {
    if (task.workspace) {
      for (const entry of task.authorTestsLock.lockedFiles) {
        const abs = resolve(task.workspace, entry.path);
        if (existsSync(abs) && statSync(abs).isFile()) {
          try {
            chmodSync(abs, 0o644);
          } catch {
            // Best-effort unlock.
          }
        }
      }
    }
    task.authorTestsLock = {
      ...task.authorTestsLock,
      invalidatedAt: now,
      invalidatedBySpecVersion: newSpecVersion,
    };
    lockInvalidated = true;
  }

  if (task.redTestEvidence && !task.redTestEvidence.invalidatedAt) {
    task.redTestEvidence = {
      ...task.redTestEvidence,
      invalidatedAt: now,
      invalidatedBySpecVersion: newSpecVersion,
    };
    redEvidenceInvalidated = true;
  }

  const invalidatedBlindResultIds: string[] = [];
  const invalidatedGateResultIds: string[] = [];
  const hasGateTable = Boolean(
    store.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gate_check_results'")
      .get(),
  );
  if (hasGateTable) {
    const rows = store.db
      .prepare(
        'SELECT id, doc FROM gate_check_results WHERE task_id=? AND spec_version < ? ORDER BY rowid',
      )
      .all(task.id, newSpecVersion) as Array<{ id: string; doc: string }>;
    for (const row of rows) {
      const parsed = JSON.parse(String(row.doc)) as GateCheckResult;
      if (parsed.invalidatedAt) continue;
      parsed.invalidatedAt = now;
      parsed.invalidatedBySpecVersion = newSpecVersion;
      store.sql('UPDATE gate_check_results SET doc=? WHERE id=?', JSON.stringify(parsed), row.id);
      invalidatedGateResultIds.push(row.id);
      if (parsed.ruleId.startsWith('gate3.blind:')) {
        invalidatedBlindResultIds.push(row.id);
      }
    }
  }

  const requiresAuthorTestsRerun = task.riskLevel === 'high' && Boolean(task.authorTestsEnabled);

  const pipeline = store.get<Pipeline>('pipelines', task.id);
  if (pipeline) {
    if (pipeline.authorTestsLock && !pipeline.authorTestsLock.invalidatedAt) {
      pipeline.authorTestsLock = {
        ...pipeline.authorTestsLock,
        invalidatedAt: now,
        invalidatedBySpecVersion: newSpecVersion,
      };
      lockInvalidated = true;
    }
    if (pipeline.redTestEvidence && !pipeline.redTestEvidence.invalidatedAt) {
      pipeline.redTestEvidence = {
        ...pipeline.redTestEvidence,
        invalidatedAt: now,
        invalidatedBySpecVersion: newSpecVersion,
      };
      redEvidenceInvalidated = true;
    }
    if (requiresAuthorTestsRerun) {
      pipeline.stage = 'author_tests';
      pipeline.qaRunId = null;
      pipeline.runId = null;
      pipeline.candidateId = null;
      pipeline.specVersion = newSpecVersion;
    }
    store.put('pipelines', pipeline.id, pipeline);
  }

  if (requiresAuthorTestsRerun && task.phase !== 'PLAN') {
    task.phase = 'AUTHOR_TESTS';
  }

  return {
    lockInvalidated,
    redEvidenceInvalidated,
    invalidatedBlindResultIds,
    invalidatedGateResultIds,
    requiresAuthorTestsRerun,
  };
}

export class Core {
  constructor(
    readonly store: Store,
    private readonly driverSource: Driver | (() => Driver),
    readonly now: () => number = Date.now,
    readonly onRevisionStopConfirmed?: RevisionStopHandler,
  ) {}
  /** State-only operations (including placement failures) need no execution driver. */
  get driver(): Driver {
    return typeof this.driverSource === 'function' ? this.driverSource() : this.driverSource;
  }
  task(id: string): Task {
    if (isInspectionId(id)) throw new Conflict('inspection is read-only');
    const t = this.store.get<Task>('tasks', id);
    if (!t) throw new Conflict('task not found');
    return t;
  }
  private put(t: Task) {
    this.store.put('tasks', t.id, t);
  }
  private event(
    t: Task,
    kind: string,
    body: unknown = {},
    id: string = randomUUID(),
    dedupeKey: string | null = null,
  ) {
    this.store.sql(
      'INSERT INTO events(id,task_id,version,kind,body,dedupe_key) VALUES (?,?,?,?,?,?)',
      id,
      t.id,
      t.version,
      kind,
      JSON.stringify(body),
      dedupeKey,
    );
  }
  /**
   * Counts one more sighting of an event already recorded under `key`. Returns false when there is no
   * such event, so the caller records the first one. Adds no event, bumps no version.
   */
  private repeated(t: Task, key: string) {
    return (
      Number(
        this.store.db
          .prepare(
            `UPDATE events SET repeat_count=repeat_count+1, last_seen_at=?
             WHERE cursor=(SELECT max(cursor) FROM events WHERE task_id=? AND dedupe_key=?)`,
          )
          .run(this.now(), t.id, key).changes,
      ) > 0
    );
  }
  /** Records an audit event for a task without changing its state. */
  note(id: string, kind: string, body: unknown = {}) {
    this.store.tx(() => this.event(this.task(id), kind, body));
  }
  private change(
    t: Task,
    status: Status,
    kind: string,
    body: unknown = {},
    dedupeKey: string | null = null,
  ) {
    const manualReview =
      kind === 'review.retry_requested' &&
      t.status === 'FAILED' &&
      status === 'QUEUED' &&
      t.phase === 'REVIEW';
    const extend = kind === 'budget.attempt_added' && t.status === 'FAILED' && status === 'QUEUED';
    if (!manualReview && !extend && status !== t.status && !transitions[t.status].includes(status))
      throw new Conflict(`invalid transition ${t.status} -> ${status}`);
    if (status !== t.status) {
      const now = this.now();
      if (status === 'DONE' || status === 'FAILED')
        writeTaskMetrics(this.store, computeTaskMetrics(this.store, t, status, now));
      t.statusChangedAt = now;
    }
    if ((status === 'QUEUED' && status !== t.status) || terminal.has(status))
      delete t.workflowFault;
    t.status = status;
    t.version++;
    this.put(t);
    this.event(t, kind, body, randomUUID(), dedupeKey);
    if (status === 'DONE' || status === 'FAILED' || status === 'CANCELLED') {
      this.voidOpenRevisions(t, status);
    }
  }
  private hasRevisionsTable(): boolean {
    return Boolean(
      this.store.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='contract_revisions'")
        .get(),
    );
  }
  private voidOpenRevisions(t: Task, terminalStatus: 'DONE' | 'FAILED' | 'CANCELLED') {
    if (!this.hasRevisionsTable()) return;
    const openRows = this.store.db
      .prepare(
        "SELECT id, base_spec_version FROM contract_revisions WHERE task_id=? AND state IN ('pending','applying')",
      )
      .all(t.id) as { id: string; base_spec_version: number }[];
    if (!openRows.length) return;
    const now = this.now();
    for (const row of openRows) {
      this.store.sql(
        `UPDATE contract_revisions
         SET state='voided', voided_at=?, voided_terminal_status=?, updated_at=?
         WHERE id=?`,
        now,
        terminalStatus,
        now,
        row.id,
      );
      this.event(t, 'contract_revision.voided', {
        revisionId: row.id,
        terminalStatus,
        baseSpecVersion: Number(row.base_spec_version),
      });
    }
  }
  private active(t: Task) {
    if (terminal.has(t.status)) throw new Conflict('terminal task requires a new task');
  }
  private allowed(t: Task, action: 'launch' | 'deliver') {
    const policy = this.store.get<Policy>('policies', t.projectId);
    return !!policy?.actions.includes(action) && workspaceAllowed(policy, t.workspace);
  }
  private effect(
    t: Task,
    kind: Kind,
    key: string,
    payload: Record<string, unknown>,
    runId = t.activeRun,
  ): Effect {
    const old = this.store.get<Effect>('effects', key);
    if (
      old &&
      old.runId === runId &&
      old.specVersion === t.specVersion &&
      JSON.stringify(old.payload) === JSON.stringify(payload)
    )
      return old;
    const e: Effect = {
      key,
      generation: (old?.generation ?? 0) + 1,
      taskId: t.id,
      runId,
      kind,
      expectedVersion: t.version,
      specVersion: t.specVersion,
      policyVersion:
        this.store.get<Policy>('policies', t.projectId)?.version ?? t.authorization.version,
      payload,
      status: 'pending',
      tries: 0,
      maxTries: 2,
      nextAt: this.now(),
      deadline: this.now() + 60_000,
      error: null,
    };
    this.store.put('effects', key, e);
    return e;
  }
  private notice(t: Task, reason: string) {
    const id = `notice:${t.id}:${reason}`;
    if (this.store.get('notices', id)) return;
    this.store.put('notices', id, {
      id,
      taskId: t.id,
      reason,
      status: 'pending',
      receipt: null,
    } satisfies Notice);
    this.effect(t, 'notify', id, { noticeId: id, reason }, null);
  }
  policy(
    projectId: string,
    source: string,
    workspaces: string[],
    actions: Policy['actions'],
    workspaceRoots: string[] = [],
  ) {
    if (!source || actions.some((a) => !['launch', 'deliver'].includes(a)))
      throw new Conflict('invalid policy');
    const roots = workspaces.map((w) => realpathSync(w));
    this.store.tx(() => {
      const old = this.store.get<Policy>('policies', projectId);
      this.store.put('policies', projectId, {
        version: (old?.version ?? 0) + 1,
        source,
        workspaces: roots,
        workspaceRoots: workspaceRoots.map((w) => realpathSync(w)),
        actions,
      } satisfies Policy);
      for (const t of this.store
        .all<Task>('tasks')
        .filter((t) => t.projectId === projectId && !terminal.has(t.status))) {
        if (!this.allowed(t, 'launch') || !this.allowed(t, 'deliver'))
          this.hold(t, 'policy', 'Current authorization no longer permits execution');
      }
    });
  }
  create(spec: {
    projectId: string;
    goal: string;
    scope: string;
    acceptance: string[];
    workspace: string;
    maxMs?: number;
    phaseMs?: number;
    maxAttempts?: number;
    maxUnits?: number;
    maxRepairs?: number;
  }): Task {
    if (
      !spec.goal.trim() ||
      !spec.scope.trim() ||
      !spec.acceptance.length ||
      spec.acceptance.some((a) => !a.trim()) ||
      new Set(spec.acceptance).size !== spec.acceptance.length
    )
      throw new Conflict('incomplete task contract');
    const authorization = this.store.get<Policy>('policies', spec.projectId);
    if (!authorization) throw new Conflict('policy required');
    for (const x of [spec.maxMs, spec.phaseMs, spec.maxAttempts, spec.maxUnits])
      if (x !== undefined && (!Number.isFinite(x) || x <= 0)) throw new Conflict('invalid budget');
    if (
      [spec.maxAttempts, spec.maxRepairs].some(
        (x) => x !== undefined && (!Number.isInteger(x) || x < 1),
      )
    )
      throw new Conflict('invalid retry budget');
    const t: Task = {
      id: randomUUID(),
      projectId: spec.projectId,
      goal: spec.goal,
      scope: spec.scope,
      acceptance: spec.acceptance,
      acceptanceIds: shortAcceptanceIds(spec.acceptance),
      workspace: spec.workspace ? realpathSync(spec.workspace) : '',
      status: 'DRAFT',
      phase: 'PLAN',
      version: 1,
      specVersion: 1,
      authorization,
      activeRun: null,
      stopRequested: null,
      inputSeq: 0,
      spentMs: 0,
      accountedAt: this.now(),
      maxMs: spec.maxMs ?? 90 * 60_000,
      phaseMs: spec.phaseMs ?? 30 * 60_000,
      maxAttempts: spec.maxAttempts ?? 12,
      maxUnits: spec.maxUnits ?? null,
      units: 0,
      repairRounds: 0,
      maxRepairs: spec.maxRepairs ?? 2,
      error: null,
      createdAt: this.now(),
      statusChangedAt: this.now(),
      stopConfirmTimeoutMs: STOP_CONFIRM_TIMEOUT_MS,
      reassignments: 0,
      maxReassignments: MAX_REASSIGNMENTS,
    };
    this.store.tx(() => {
      this.put(t);
      this.event(t, 'task.created', {
        goal: t.goal,
        scope: t.scope,
        acceptance: t.acceptance,
        authorization: t.authorization,
      });
    });
    return t;
  }
  extendAttemptBudget(id: string, actor: string, revision: string) {
    this.store.tx(() => {
      const t = this.task(id),
        p = this.store.get<Pipeline>('pipelines', id);
      const attempts = this.facts(id).attempts;
      if (
        !p ||
        t.status !== 'FAILED' ||
        t.error !== 'attempt or time budget exhausted' ||
        t.activeRun ||
        t.stopRequested ||
        t.handedOffBranch ||
        t.pendingReassign ||
        p.runId ||
        t.maxMs <= t.spentMs ||
        (t.maxUnits !== null && t.units >= t.maxUnits) ||
        !attemptBudget(t, attempts, p).exhausted ||
        attempts.some((a) => a.status !== 'stopped') ||
        this.unresolvedRequests(t).length ||
        !this.allowed(t, 'launch') ||
        !this.allowed(t, 'deliver')
      )
        throw new Conflict('attempt extension unavailable');
      requireRepairAuthorization(this.store, t);
      t.maxAttempts++;
      t.error = null;
      this.store.sql('DELETE FROM task_metrics WHERE id=?', id);
      recordIntervention(this.store, {
        taskId: id,
        projectId: t.projectId,
        kind: 'unblock',
        phase: t.phase,
        causeRef: 'budget:' + t.version,
        idempotencyKey: 'extend-attempt:' + revision,
        at: this.now(),
      });
      this.change(t, 'QUEUED', 'budget.attempt_added', {
        actor,
        revision,
        phase: t.phase,
        maxAttempts: t.maxAttempts,
        candidateId: p.candidateId,
        checkIds: p.checkIds,
      });
    });
  }
  /** Only the version-checked review command can resume this exact stopped failure. */
  retryTimedOutReview(
    id: string,
    actor: string,
    revision: string,
    previousRetries: number,
    limitMs: number,
  ) {
    this.store.tx(() => {
      const t = this.task(id),
        p = this.store.get<Pipeline>('pipelines', id);
      const last = p?.failures.at(-1);
      if (
        t.status !== 'FAILED' ||
        t.phase !== 'REVIEW' ||
        t.stopRequested ||
        t.activeRun ||
        t.handedOffBranch ||
        !p?.candidateId ||
        p.stage !== 'review' ||
        p.runId ||
        p.reviewId ||
        last?.stage !== 'review' ||
        !last.runId ||
        (last.failureKind
          ? last.failureKind !== 'timeout'
          : last.reason !== 'review execution failed') ||
        t.error !== 'infrastructure retry budget exhausted: ' + last.reason ||
        !(p.infraFailures['review:' + p.candidateId] > p.maxInfraRetries) ||
        !this.allowed(t, 'launch') ||
        !this.allowed(t, 'deliver') ||
        this.unresolvedRequests(t).length ||
        limitMs <= 0 ||
        limitMs > Math.min(MAX_REVIEW_ATTEMPT_MS, t.maxMs - t.spentMs)
      )
        throw new Conflict('review retry no longer available');
      requireRepairAuthorization(this.store, t);
      p.manualReviewRetry = { candidateId: p.candidateId, afterRunId: last.runId, previousRetries };
      this.store.put('pipelines', id, p);
      t.reviewAttemptMs = limitMs;
      t.error = null;
      // The old failure remains in the events and attempts. Metrics describe terminal tasks only.
      this.store.sql('DELETE FROM task_metrics WHERE id=?', id);
      recordIntervention(this.store, {
        taskId: id,
        projectId: t.projectId,
        kind: 'unblock',
        phase: 'REVIEW',
        causeRef: 'attempt:' + last.runId,
        idempotencyKey: 'review-retry:' + revision,
        at: this.now(),
      });
      this.change(t, 'QUEUED', 'review.retry_requested', {
        actor,
        revision,
        limitMs,
        previousRunId: last.runId,
        candidateId: p.candidateId,
        checkIds: p.checkIds,
      });
    });
  }
  queue(id: string) {
    this.store.tx(() => {
      const t = this.task(id);
      requireRepairAuthorization(this.store, t);
      if (!['DRAFT', 'PAUSED', 'WAITING_INPUT', 'RECOVERING'].includes(t.status))
        throw new Conflict('task is not queueable');
      if (t.activeRun || this.unresolvedRequests(t).length)
        throw new Conflict('execution or input still pending');
      if (!this.allowed(t, 'launch')) {
        this.hold(t, 'policy', 'Execution needs current authorization');
        return;
      }
      t.stopRequested = null;
      this.change(t, 'QUEUED', 'task.queued');
    });
  }
  /** An authorized draft can be paused before the scheduler has materialized its workspace. */
  resumeBeforeDispatch(id: string) {
    this.store.tx(() => {
      const t = this.task(id);
      if (
        !['PAUSED', 'WAITING_INPUT'].includes(t.status) ||
        t.activeRun ||
        t.stopRequested ||
        this.unresolvedRequests(t).length ||
        this.store.get('pipelines', id) ||
        !this.store.db
          .prepare('SELECT 1 FROM authorizations WHERE task_id=? AND spec_version=?')
          .get(id, t.specVersion)
      )
        throw new Conflict('expected an authorized task awaiting dispatch');
      this.change(t, 'QUEUED', 'task.queued');
    });
  }
  launch(
    id: string,
    routing?: { decisionId: string; integrationId: string; effectiveModel: string | null },
  ) {
    this.store.tx(() => {
      let t = this.task(id);
      requireRepairAuthorization(this.store, t);
      if (
        t.status !== 'QUEUED' ||
        t.activeRun ||
        t.stopRequested ||
        activeOperation(this.store, 'task:' + id)
      )
        throw new Conflict('task is not launchable');
      if (!this.allowed(t, 'launch') || !this.allowed(t, 'deliver')) {
        this.hold(t, 'policy', 'Execution needs current authorization');
        return;
      }
      if (
        this.store
          .all<Delivery>('deliveries')
          .some(
            (d) =>
              d.taskId === id && ['unknown', 'delivered'].includes(d.status) && !d.reconciliation,
          )
      )
        throw new Conflict('prior consumption must be reconciled');
      const pipeline = this.store.get<Pipeline>('pipelines', id);
      const budgetState = attemptBudget(t, this.store.all<Attempt>('attempts'), pipeline);
      if (
        t.spentMs >= t.maxMs ||
        budgetState.exhausted ||
        (budgetState.useReserve &&
          !taskReviewCandidate(this.driver.execution?.role, taskBinding(this.store, t)))
      ) {
        this.fail(t, 'attempt or time budget exhausted');
        return;
      }
      if (
        (this.store.hasOperations &&
          this.store.db
            .prepare(
              "SELECT 1 FROM operations WHERE resource=? AND state IN ('running','pending','unknown')",
            )
            .get('workspace:' + t.workspace)) ||
        this.store.db.prepare('SELECT run_id FROM ownership WHERE workspace=?').get(t.workspace)
      )
        throw new Conflict('workspace still owned; lease expiry is not stop evidence');
      // Complete a switch only after every authorization, budget and workspace check passed.
      if (routing && t.pendingReassign) {
        this.resolveReassign(id, {
          kind: 'reassigned',
          from: t.pendingReassign.failedIntegrationId,
          to: routing.integrationId,
          failureKind: t.pendingReassign.failureKind,
        });
        t = this.task(id);
      }
      const runId = randomUUID();
      const startedAt = this.now();
      const execution = this.driver.execution ?? null;
      const binding = taskBinding(this.store, t);
      const reviewCandidate = taskReviewCandidate(execution?.role, binding);
      const budget =
        execution?.role === 'developer'
          ? Math.min(t.developerAttemptMs ?? t.phaseMs, MAX_DEVELOPER_ATTEMPT_MS)
          : reviewCandidate
            ? Math.min(t.reviewAttemptMs ?? t.phaseMs, MAX_REVIEW_ATTEMPT_MS)
            : t.phaseMs;
      // Persist a single absolute cutoff. Dispatch delays and recovery cannot reset it.
      const deadline = startedAt + Math.min(budget, t.maxMs - t.spentMs);
      t.activeRun = runId;
      t.accountedAt = startedAt;
      const policy = this.store.get<Policy>('policies', t.projectId)!;
      this.store.put('attempts', runId, {
        runId,
        taskId: id,
        phase: t.phase,
        specVersion: t.specVersion,
        policyVersion: policy.version,
        status: 'starting',
        startedAt,
        endedAt: null,
        outcome: null,
        driver: this.driver.identity,
        ...(routing ? { routingDecisionId: routing.decisionId } : {}),
        deadline,
        ...(reviewCandidate ? { candidateId: reviewCandidate } : {}),
        ...(budgetState.useReserve ? { postRepairReserve: true } : {}),
        units: 0,
        sessionId: null,
      } satisfies Attempt);
      this.store.sql(
        'INSERT INTO ownership VALUES (?,?,?,?)',
        t.workspace,
        runId,
        id,
        this.now() + 30_000,
      );
      this.change(t, 'RUNNING', 'attempt.allocated', { runId });
      this.effect(t, 'launch', `launch:${runId}`, {
        binding,
        workspace: t.workspace,
        goal: t.goal,
        scope: t.scope,
        scopePaths: t.scopePaths,
        acceptance: t.acceptance,
        context: this.driver.context ?? '',
        driverConfig: this.driver.launchConfig ?? null,
        ...(routing
          ? {
              routingDecisionId: routing.decisionId,
              integrationId: routing.integrationId,
              ...(routing.effectiveModel ? { effectiveModel: routing.effectiveModel } : {}),
            }
          : {}),
        execution,
        deadline,
      });
    });
  }
  input(taskId: string, sourceId: string, sourceInputId: string, text: string): Input {
    if (!sourceId || !sourceInputId || !text.trim())
      throw new Conflict('input identity and text required');
    return this.store.tx(() => {
      const t = this.task(taskId);
      const prior = this.store.db
        .prepare('SELECT doc FROM inputs WHERE project_id=? AND source_id=? AND source_input_id=?')
        .get(t.projectId, sourceId, sourceInputId);
      if (prior) {
        const i = JSON.parse(String(prior.doc)) as Input;
        if (i.taskId !== taskId || i.text !== text)
          throw new Conflict('input identity reused with different content or task');
        return i;
      }
      this.active(t);
      t.inputSeq++;
      const i: Input = {
        id: randomUUID(),
        projectId: t.projectId,
        sourceId,
        sourceInputId,
        taskId,
        seq: t.inputSeq,
        text,
      };
      this.store.sql(
        'INSERT INTO inputs VALUES (?,?,?,?,?,?,?)',
        i.id,
        i.projectId,
        sourceId,
        sourceInputId,
        taskId,
        i.seq,
        JSON.stringify(i),
      );
      this.change(t, t.status, 'input.accepted', { inputId: i.id, seq: i.seq });
      return i;
    });
  }
  private unresolvedRequests(t: Task) {
    return this.store
      .all<InputRequest>('requests')
      .filter((r) => r.taskId === t.id && r.status === 'open');
  }
  private hold(
    t: Task,
    reason: 'wait' | 'policy',
    question: string,
    kind: NonNullable<InputRequest['kind']> = reason === 'policy' ? 'blocker' : 'question',
    extra: Pick<InputRequest, 'lockfileHash' | 'meta'> = {},
  ) {
    if (!this.unresolvedRequests(t).some((r) => r.question === question)) {
      const id = randomUUID();
      this.store.put('requests', id, {
        id,
        taskId: t.id,
        question,
        answer: null,
        status: 'open',
        specVersion: t.specVersion,
        kind,
        ...extra,
      } satisfies InputRequest);
      if (extra.meta?.action === 'retry_routing' || kind === 'acceptance')
        this.event(t, 'input.requested', { requestId: id });
      else this.notice(t, `input:${id}`);
    }
    this.stop(t, reason);
  }
  ask(
    id: string,
    question: string,
    kind: NonNullable<InputRequest['kind']> = 'question',
    extra: Pick<InputRequest, 'lockfileHash' | 'meta'> = {},
  ) {
    if (!question.trim()) throw new Conflict('question required');
    this.store.tx(() => {
      const t = this.task(id);
      this.active(t);
      this.hold(t, 'wait', question, kind, extra);
    });
  }
  /**
   * Closes open `dependency_cache_missing` requests for `lockfileHash` once the cache is ready
   * (R20.26). A program resolution is not a user intervention, so no intervention row is
   * written. Tasks left without open requests are queued again; the workflow then reruns the
   * check that recorded infra. Returns the affected task ids.
   */
  resolveDependencyRequests(
    projectId: string,
    lockfileHash: string,
    evidence: string,
    approved?: (request: InputRequest, task: Task) => boolean,
  ): string[] {
    return this.store.tx(() => {
      const touched = new Set<string>();
      for (const r of this.store.all<InputRequest>('requests')) {
        if (
          r.status !== 'open' ||
          r.kind !== 'dependency_cache_missing' ||
          r.lockfileHash !== lockfileHash ||
          this.task(r.taskId).projectId !== projectId
        )
          continue;
        const task = this.task(r.taskId);
        const pipeline = this.store.get<Pipeline>('pipelines', task.id);
        // A shared cache hit alone cannot answer a candidate's authorization request.
        if (
          task.status !== 'WAITING_INPUT' ||
          task.activeRun ||
          task.stopRequested ||
          task.specVersion !== r.specVersion ||
          activeOperation(this.store, 'task:' + task.id) ||
          this.store.db.prepare('SELECT 1 FROM ownership WHERE task_id=?').get(task.id) ||
          (approved ? !approved(r, task) : pipeline?.candidateId)
        )
          continue;
        r.status = 'answered';
        r.answer = evidence;
        this.store.put('requests', r.id, r);
        this.change(task, task.status, 'input.resolved', { requestId: r.id, evidence });
        touched.add(task.id);
      }
      for (const id of touched) {
        const t = this.task(id);
        if (t.status === 'WAITING_INPUT' && !t.activeRun && !this.unresolvedRequests(t).length) {
          this.queue(id);
          // A suspended candidate check resumes on the system lane without leasing an agent.
          if (t.phase === 'VERIFY' && this.store.get<Pipeline>('pipelines', id)?.stage === 'check')
            this.systemReady(id);
        }
      }
      return [...touched];
    });
  }
  /** Called in the same transaction as the linked drafts, after verifying the gate receipt. */
  pauseAfterSplit(id: string, requestId: string, children: string[]) {
    const task = this.task(id);
    const request = this.store.get<InputRequest>('requests', requestId);
    if (
      task.status !== 'WAITING_INPUT' ||
      task.activeRun ||
      task.stopRequested ||
      !request ||
      request.taskId !== id ||
      request.specVersion !== task.specVersion ||
      request.status !== 'answered' ||
      this.unresolvedRequests(task).length ||
      children.length < 2
    )
      throw new Conflict('review split no longer current');
    this.change(task, 'PAUSED', 'task.review_split', { requestId, children });
  }
  answer(requestId: string, text: string) {
    this.store.tx(() => {
      const r = this.store.get<InputRequest>('requests', requestId);
      if (!r || !text.trim() || r.status !== 'open') throw new Conflict('invalid answer');
      if (r.kind === 'dependency_cache_missing') throw new Conflict('use the dependency decision');
      const t = this.task(r.taskId);
      this.active(t);
      if (r.specVersion !== t.specVersion) throw new Conflict('stale input request');
      if (t.activeRun || t.status !== 'WAITING_INPUT')
        throw new Conflict('wait for stopped execution');
      r.answer = text;
      r.status = 'answered';
      this.store.put('requests', r.id, r);
      recordIntervention(this.store, {
        taskId: t.id,
        projectId: t.projectId,
        kind: r.kind === 'acceptance' ? 'acceptance' : r.kind === 'blocker' ? 'unblock' : 'answer',
        phase: t.phase,
        causeRef: `request:${r.id}`,
        idempotencyKey: `request:${r.id}`,
        at: this.now(),
      });
      this.change(t, t.status, 'input.answered', { requestId });
    });
  }
  cancel(id: string) {
    this.store.tx(() => {
      const t = this.task(id);
      if (terminal.has(t.status)) return;
      for (const r of this.unresolvedRequests(t)) {
        r.status = 'superseded';
        this.store.put('requests', r.id, r);
      }
      this.stop(t, 'cancel');
    });
  }
  /** Record only a bounded controller location. Exception text can contain repository data. */
  pauseForFault(id: string, fault: NonNullable<Task['workflowFault']>, error: unknown) {
    this.store.tx(() => {
      const task = this.task(id);
      if (
        !['QUEUED', 'RUNNING', 'RECOVERING'].includes(task.status) ||
        task.stopRequested ||
        this.unresolvedRequests(task).length
      )
        return;
      const site =
        error instanceof Error
          ? error.stack?.match(
              /\n +at [^\n]*?\/(?:src|dist)\/((?:server|core|workflow|workspace|agents)\/[a-z0-9-]+\.[jt]s:\d+:\d+)\)?(?:\n|$)/,
            )?.[1]
          : undefined;
      task.workflowFault = fault;
      this.change(task, task.status, 'workflow.fault', { phase: task.phase, fault, site });
      this.stop(task, 'pause');
    });
  }

  /** The old controller asked a fixed internal question before a review could launch.
   * Retire only that placeholder, never a user decision or a live run. */
  retireReviewFault(id: string) {
    return this.store.tx(() => {
      const task = this.task(id);
      if (
        task.status !== 'WAITING_INPUT' ||
        task.phase !== 'REVIEW' ||
        task.activeRun ||
        task.stopRequested
      )
        return false;
      const pending = this.unresolvedRequests(task);
      if (pending.length !== 1) return false;
      const r = pending[0];
      if (
        r.kind !== 'blocker' ||
        r.meta ||
        r.options ||
        r.answer !== null ||
        r.specVersion !== task.specVersion ||
        r.question !==
          'Background workflow requires attention; inspect candidate and integration evidence.'
      )
        return false;
      const p = this.store.get<Pipeline>('pipelines', id);
      if (
        !p?.candidateId ||
        p.stage !== 'review' ||
        p.series ||
        p.runId ||
        p.reviewId ||
        p.reviewWorkspace ||
        p.specVersion !== task.specVersion ||
        p.inputSeq !== task.inputSeq ||
        activeOperation(this.store, 'task:' + id) ||
        this.facts(id).ownership.length
      )
        return false;
      const c = this.store.get<Candidate>('candidates', p.candidateId);
      if (
        !c ||
        c.taskId !== id ||
        c.specVersion !== task.specVersion ||
        c.inputSeq !== task.inputSeq ||
        c.policyVersion !== p.policyVersion
      )
        return false;
      this.store.put('requests', r.id, { ...r, status: 'superseded' });
      task.workflowFault = 'review_dispatch';
      this.change(task, 'PAUSED', 'workflow.fault', {
        phase: task.phase,
        fault: task.workflowFault,
        legacyRequestId: r.id,
        candidateId: c.id,
      });
      return true;
    });
  }
  pause(id: string) {
    this.store.tx(() => {
      const t = this.task(id);
      if (t.status === 'PAUSED' || t.stopRequested === 'pause') return;
      if (t.stopRequested || (t.status !== 'RUNNING' && t.status !== 'QUEUED'))
        throw new Conflict('pause requires a running or queued task without a pending stop');
      this.stop(t, 'pause');
    });
  }
  revise(id: string, goal: string) {
    if (!goal.trim()) throw new Conflict('goal required');
    this.store.tx(() => {
      const t = this.task(id);
      this.active(t);
      t.goal = goal;
      t.specVersion++;
      t.acceptanceIds = shortAcceptanceIds(t.acceptance);
      for (const r of this.unresolvedRequests(t)) {
        r.status = 'superseded';
        this.store.put('requests', r.id, r);
      }
      const inv = invalidateSpecBoundMcArtifacts(this.store, t, t.specVersion, this.now());
      this.change(t, t.status, 'spec.revised', {
        goal: t.goal,
        scope: t.scope,
        acceptance: t.acceptance,
      });
      if (
        inv.lockInvalidated ||
        inv.redEvidenceInvalidated ||
        inv.invalidatedBlindResultIds.length > 0 ||
        inv.requiresAuthorTestsRerun
      ) {
        this.event(t, 'author_tests.invalidated', {
          specVersion: t.specVersion,
          ...inv,
        });
      }
      if (t.activeRun || activeOperation(this.store, 'task:' + id)) this.stop(t, 'revision');
    });
  }
  /** Requests stop confirmation for a confirmed contract revision (R19.6, DD-12). */
  requestRevisionStop(id: string, reuseExistingStop = false) {
    this.store.tx(() => {
      const t = this.task(id);
      this.active(t);
      if (t.stopRequested === 'cancel' || t.stopRequested === 'budget')
        throw new Conflict('task is already cancelling or budget-stopped');
      (t as unknown as { stopRequested: string | null }).stopRequested = 'contract_revision';
      t.stopRequestedAt ??= this.now();
      this.change(t, t.status, 'stop.requested', { reason: 'contract_revision' });
      if (t.activeRun) {
        const launch = this.store.get<Effect>('effects', `launch:${t.activeRun}`);
        if (launch?.status === 'pending') this.stopped(t);
        else if (!reuseExistingStop)
          this.effect(t, 'cancel', `cancel:${t.activeRun}`, { reason: 'contract_revision' });
      } else if (!stopOperation(this.store, 'task:' + id, 'contract_revision')) {
        this.stopped(t);
      }
    });
  }
  confirmCheckStop(id: string) {
    const t = this.task(id);
    if (t.stopRequested && !t.activeRun && !activeOperation(this.store, 'task:' + id))
      this.stopped(t);
  }
  private stop(t: Task, reason: NonNullable<Task['stopRequested']> | 'contract_revision') {
    const currentStop = t.stopRequested as string | null;
    if (currentStop === reason) return;
    // Cancellation and budget stops cannot be weakened by later ordinary input.
    if (currentStop === 'cancel' || currentStop === 'budget') reason = currentStop;
    const reusing =
      reason === 'contract_revision' &&
      (currentStop === 'pause' || currentStop === 'wait' || currentStop === 'policy');
    (t as unknown as { stopRequested: string | null }).stopRequested = reason;
    t.stopRequestedAt ??= this.now();
    this.change(t, t.status, 'stop.requested', { reason });
    if (t.activeRun) {
      const launch = this.store.get<Effect>('effects', `launch:${t.activeRun}`);
      if (launch?.status === 'pending') this.stopped(t);
      else if (!reusing) this.effect(t, 'cancel', `cancel:${t.activeRun}`, { reason });
    } else if (!stopOperation(this.store, 'task:' + t.id, reason)) this.stopped(t);
  }
  private stopped(t: Task, observation: 'completed' | 'recovered_stop' = 'completed') {
    const runId = t.activeRun;
    if (runId) {
      const a = this.store.get<Attempt>('attempts', runId)!;
      a.status = 'stopped';
      a.endedAt = this.now();
      a.outcome = t.stopRequested ?? observation;
      if (
        a.phase === 'REVIEW' &&
        (!t.stopRequested ||
          (t.stopRequested === 'budget' && a.candidateId && a.endedAt >= a.deadline))
      ) {
        const result = this.driver.completion?.(runId);
        if (
          result?.proof &&
          !result.success &&
          result.specVersion === a.specVersion &&
          result.failureKind
        )
          a.failureKind ??= result.failureKind;
      }
      this.store.put('attempts', runId, a);
      this.store.sql('DELETE FROM ownership WHERE run_id=?', runId);
      for (const e of this.store
        .all<Effect>('effects')
        .filter(
          (e) =>
            e.runId === runId &&
            (e.status === 'pending' ||
              (['launch', 'cancel'].includes(e.kind) &&
                ['sending', 'unknown', 'failed'].includes(e.status))),
        )) {
        e.status = 'superseded';
        this.store.put('effects', e.key, e);
        if (e.kind === 'deliver') {
          const d = this.store.get<Delivery>('deliveries', String(e.payload.deliveryId))!;
          d.status = 'failed';
          this.store.put('deliveries', d.id, d);
        }
      }
    }
    t.activeRun = null;
    if (terminal.has(t.status)) {
      this.change(t, t.status, 'execution.stopped', { runId, reason: t.stopRequested });
      return;
    }

    // Check if an applying contract revision is waiting on stop confirmation (R19.7, R19.10, R19.16).
    const applyingRev = this.hasRevisionsTable()
      ? (this.store.db
          .prepare(
            "SELECT id, stop_status FROM contract_revisions WHERE task_id=? AND state='applying'",
          )
          .get(t.id) as { id: string; stop_status: string | null } | undefined)
      : undefined;

    const reason = t.stopRequested as string | null;
    if (applyingRev && applyingRev.stop_status === 'timed_out') {
      // Late stop confirmation after timeout: mark confirmed, do NOT auto-apply (R19.10).
      this.store.sql(
        "UPDATE contract_revisions SET stop_status='confirmed', updated_at=? WHERE id=?",
        this.now(),
        applyingRev.id,
      );
      t.stopRequested = null;
      this.change(t, 'WAITING_INPUT', 'execution.stopped', {
        runId,
        reason,
        lateRevisionStop: applyingRev.id,
      });
      return;
    }

    if (
      applyingRev &&
      applyingRev.stop_status === 'requested' &&
      (reason === 'contract_revision' || t.status === 'RECOVERING' || t.status === 'WAITING_INPUT')
    ) {
      const prevStatus = t.status;
      t.stopRequested = null;
      const path: RevisionStopPath =
        prevStatus === 'RUNNING'
          ? 'running_stopped'
          : prevStatus === 'RECOVERING'
            ? 'recovering_stopped'
            : prevStatus === 'WAITING_INPUT'
              ? 'waiting_retry_stopped'
              : 'apply_now';
      if (prevStatus === 'RUNNING') {
        // R19.7: RUNNING -> PAUSED before applyRevision transitions PAUSED -> QUEUED in same tx.
        this.change(t, 'PAUSED', 'execution.stopped', { runId, reason: 'contract_revision' });
      } else {
        this.change(t, prevStatus, 'execution.stopped', { runId, reason });
      }
      if (this.onRevisionStopConfirmed) {
        this.onRevisionStopConfirmed(t, applyingRev.id, path);
      }
      return;
    }

    t.stopRequested = null;
    t.stopRequestedAt = null;
    const status: Status =
      reason === 'cancel'
        ? 'CANCELLED'
        : reason === 'pause'
          ? 'PAUSED'
          : reason === 'wait' || reason === 'policy'
            ? 'WAITING_INPUT'
            : reason === 'revision'
              ? 'QUEUED'
              : reason === 'contract_revision'
                ? 'PAUSED'
                : reason === 'reassign'
                  ? t.status === 'WAITING_INPUT'
                    ? 'WAITING_INPUT'
                    : 'RECOVERING'
                  : observation === 'recovered_stop'
                    ? 'RECOVERING'
                    : 'RUNNING';
    this.change(t, status, 'execution.stopped', { runId, reason });
    if (status === 'CANCELLED') this.notice(t, 'CANCELLED');
  }
  private fail(t: Task, error: string) {
    if (terminal.has(t.status)) return;
    t.error = error;
    this.change(t, 'FAILED', 'task.failed', { error });
    this.notice(t, 'FAILED');
    if (t.activeRun) {
      t.stopRequested = 'budget';
      this.put(t);
      this.effect(t, 'cancel', `cancel:${t.activeRun}`, { reason: 'failure' });
    }
  }
  private account() {
    for (const t of this.store.all<Task>('tasks')) {
      if (t.activeRun) {
        t.spentMs += Math.max(0, this.now() - t.accountedAt);
        t.accountedAt = Math.max(this.now(), t.accountedAt);
        this.put(t);
        const a = this.store.get<Attempt>('attempts', t.activeRun)!;
        if (terminal.has(t.status)) continue;
        if (t.spentMs >= t.maxMs || (t.maxUnits !== null && t.units >= t.maxUnits)) {
          this.fail(t, 'execution budget exhausted');
        } else if (this.now() >= a.deadline) {
          // Core may observe the same cutoff before the worker reports a timeout.
          // Keep ownership until stop proof, then let Workflow consume one retry.
          if (a.phase === 'REVIEW' && a.candidateId) {
            if (t.stopRequested) continue;
            a.failureKind = 'timeout';
            this.store.put('attempts', a.runId, a);
            this.stop(t, 'review_timeout');
          } else this.fail(t, 'execution budget exhausted');
        }
      }
    }
  }
  usage(runId: string, cumulative: number) {
    if (!Number.isFinite(cumulative) || cumulative < 0) throw new Conflict('invalid usage');
    this.store.tx(() => {
      const a = this.store.get<Attempt>('attempts', runId);
      if (!a) return;
      const t = this.task(a.taskId);
      if (t.activeRun !== runId || terminal.has(t.status)) return;
      const delta = Math.max(0, cumulative - a.units);
      a.units += delta;
      t.units += delta;
      this.store.put('attempts', runId, a);
      this.put(t);
      this.account();
    });
  }
  private deliveries() {
    for (const t of this.store.all<Task>('tasks')) {
      if (t.status !== 'RUNNING' || t.stopRequested || !t.activeRun || !this.allowed(t, 'deliver'))
        continue;
      const attempt = this.store.get<Attempt>('attempts', t.activeRun);
      if (attempt?.status !== 'running' || attempt.specVersion !== t.specVersion) continue;
      const ds = this.store.all<Delivery>('deliveries').filter((d) => d.taskId === t.id);
      if (ds.some((d) => (d.status === 'pending' || d.status === 'unknown') && !d.reconciliation))
        continue;
      const i = this.store
        .all<Input>('inputs')
        .find(
          (i) =>
            i.taskId === t.id &&
            !ds.some((d) => d.inputId === i.id && (d.status !== 'failed' || d.reconciliation)),
        );
      if (!i) continue;
      const d: Delivery = {
        id: randomUUID(),
        taskId: t.id,
        inputId: i.id,
        runId: t.activeRun,
        seq: i.seq,
        status: 'pending',
        receipt: null,
        reconciliation: null,
      };
      this.store.put('deliveries', d.id, d);
      this.effect(t, 'deliver', `deliver:${d.id}`, {
        deliveryId: d.id,
        inputId: i.id,
        text: i.text,
        seq: i.seq,
        specVersion: t.specVersion,
      });
    }
  }
  /** A single bounded dispatch. Time is injected in tests; no polling sleeps. */
  step(cancelRunId?: string): boolean {
    // Resolve before claiming any effect so a missing executor cannot strand it in sending.
    const driver = this.driver;
    const e = this.store.tx(() => {
      this.account();
      this.deliveries();
      const due = this.store
        .all<Effect>('effects')
        .filter((e) => e.status === 'pending' && e.nextAt <= this.now())
        .sort((a, b) => Number(b.kind === 'cancel') - Number(a.kind === 'cancel'));
      for (const e of due) {
        // A service stop is bound to one attempt. It cannot consume another run's effects.
        if (cancelRunId !== undefined && (e.kind !== 'cancel' || e.runId !== cancelRunId)) continue;
        // Channel-specific deliveries require a Notifier receipt, never a driver acknowledgement.
        if (e.kind === 'notify' && e.payload.channel) continue;
        const t = this.task(e.taskId);
        if (
          e.kind === 'launch' &&
          e.payload.integrationId &&
          e.payload.integrationId !== driver.identity.name
        )
          continue;
        if (['launch', 'deliver'].includes(e.kind)) {
          const attempt = e.runId ? this.store.get<Attempt>('attempts', e.runId) : undefined;
          const payloadSpecMismatch =
            e.kind === 'deliver' &&
            e.payload.specVersion !== undefined &&
            attempt !== undefined &&
            Number(e.payload.specVersion) !== attempt.specVersion;
          if (
            terminal.has(t.status) ||
            t.stopRequested ||
            t.activeRun !== e.runId ||
            e.specVersion !== t.specVersion ||
            payloadSpecMismatch
          ) {
            e.status = 'superseded';
            this.store.put('effects', e.key, e);
            continue;
          }
          if (
            e.kind === 'launch' &&
            e.payload.binding &&
            JSON.stringify(taskBinding(this.store, t)) !== JSON.stringify(e.payload.binding)
          ) {
            this.hold(t, 'policy', 'Launch inputs changed before claim');
            continue;
          }
          if (!this.allowed(t, e.kind as 'launch' | 'deliver')) {
            this.hold(t, 'policy', 'Execution needs current authorization');
            continue;
          }
          if (t.status !== 'RUNNING') continue;
          if (
            e.kind === 'deliver' &&
            this.store
              .all<Delivery>('deliveries')
              .some(
                (d) =>
                  d.taskId === t.id &&
                  d.seq < Number(e.payload.seq) &&
                  ['pending', 'unknown'].includes(d.status) &&
                  !d.reconciliation,
              )
          )
            continue;
        }
        if (e.tries >= e.maxTries || this.now() >= e.deadline) {
          this.exhausted(t, e);
          continue;
        }
        e.status = 'sending';
        e.tries++;
        e.expectedVersion = t.version;
        e.policyVersion =
          this.store.get<Policy>('policies', t.projectId)?.version ?? t.authorization.version;
        this.store.put('effects', e.key, e);
        return e;
      }
      return undefined;
    });
    if (!e) return false;
    this.store.fault?.('after_claim');
    let receipt: Receipt;
    try {
      receipt = driver.execute(e);
    } catch (error) {
      this.store.tx(() => {
        const current = this.store.get<Effect>('effects', e.key)!;
        if (current.generation !== e.generation) return;
        if (error instanceof NotApplied) {
          current.error = 'not_applied';
          current.status = 'pending';
          current.nextAt = this.now() + 1000 * 2 ** (current.tries - 1);
          if (current.tries >= current.maxTries) this.exhausted(this.task(e.taskId), current);
          else this.store.put('effects', e.key, current);
        } else this.unknown(current, 'receipt missing');
      });
      return true;
    }
    this.store.fault?.('after_external');
    this.ack(e.key, e.generation, receipt);
    return true;
  }
  private exhausted(t: Task, e: Effect) {
    e.status = 'failed';
    e.error = 'effect retry/deadline budget exhausted';
    this.store.put('effects', e.key, e);
    if (e.kind === 'notify') {
      const n = this.store.get<Notice>('notices', String(e.payload.noticeId))!;
      n.status = 'dropped';
      this.store.put('notices', n.id, n);
    } else if (e.kind === 'cancel') {
      t.error = 'stop_unconfirmed';
      this.put(t);
      this.event(t, 'stop.unconfirmed');
    } else this.fail(t, e.error);
  }
  private unknown(e: Effect, error: string) {
    const t = this.task(e.taskId);
    // Reconciliation polls the same unresolved effect on every tick. While the task already waits in
    // RECOVERING for this very error, count the sighting instead of recording another event.
    const key = `effect.unknown:${e.key}:${hash(error).slice(0, 12)}`;
    if (
      e.kind !== 'notify' &&
      e.status === 'unknown' &&
      e.error === error &&
      t.status === 'RECOVERING' &&
      this.repeated(t, key)
    )
      return;
    e.status = 'unknown';
    e.error = error;
    this.store.put('effects', e.key, e);
    if (e.kind === 'notify') {
      const n = this.store.get<Notice>('notices', String(e.payload.noticeId))!;
      n.status = 'unknown';
      this.store.put('notices', n.id, n);
      return;
    }
    if (e.kind === 'deliver') {
      const d = this.store.get<Delivery>('deliveries', String(e.payload.deliveryId))!;
      d.status = 'unknown';
      this.store.put('deliveries', d.id, d);
    }
    if (!terminal.has(t.status))
      this.change(t, 'RECOVERING', 'effect.unknown', { key: e.key }, key);
  }
  /** Records that a callback was ignored and why; repeats of the same callback are counted. */
  private ignore(e: Effect, reason: 'duplicate' | 'stale_generation' | 'stale_run') {
    const t = this.task(e.taskId);
    const key = `event.ignored:${e.key}:${reason}`;
    if (!this.repeated(t, key))
      this.event(t, 'event.ignored', { key: e.key, reason }, randomUUID(), key);
    return false;
  }
  ack(key: string, generation: number, r: Receipt): boolean {
    return this.store.tx(() => {
      const e = this.store.get<Effect>('effects', key);
      if (!e) return false;
      if (e.generation !== generation) return this.ignore(e, 'stale_generation');
      if (!['sending', 'unknown'].includes(e.status)) return this.ignore(e, 'duplicate');
      const t = this.task(e.taskId);
      if (!r.proof) {
        this.unknown(e, 'receipt lacks evidence');
        return false;
      }
      if (e.kind !== 'notify' && e.runId !== t.activeRun) return this.ignore(e, 'stale_run');
      if (
        e.kind === 'launch' &&
        e.payload.binding &&
        JSON.stringify(taskBinding(this.store, t)) !== JSON.stringify(e.payload.binding)
      ) {
        this.unknown(e, 'launch binding changed');
        return false;
      }
      if (
        e.kind !== 'notify' &&
        (t.version !== e.expectedVersion || t.specVersion !== e.specVersion) &&
        e.kind !== 'cancel'
      ) {
        this.unknown(e, 'stale receipt requires reconciliation');
        return false;
      }
      e.status = 'done';
      e.error = null;
      if (e.kind === 'launch') {
        const a = this.store.get<Attempt>('attempts', e.runId!)!;
        if (!r.sessionId) {
          this.unknown(e, 'missing session');
          return false;
        }
        a.status = 'running';
        a.sessionId = r.sessionId;
        this.store.put('attempts', a.runId, a);
        this.event(t, 'attempt.started', { runId: a.runId });
      } else if (e.kind === 'deliver') {
        const d = this.store.get<Delivery>('deliveries', String(e.payload.deliveryId))!;
        d.receipt = r;
        d.status =
          r.consumed === true
            ? 'consumed'
            : r.received === true && r.consumed === false
              ? 'delivered'
              : 'unknown';
        this.store.put('deliveries', d.id, d);
        this.event(t, 'input.receipt', { deliveryId: d.id, status: d.status });
      } else if (e.kind === 'cancel') {
        if (r.stopped !== true) {
          this.unknown(e, 'stop_unconfirmed');
          return false;
        }
        this.stopped(t);
      } else {
        const n = this.store.get<Notice>('notices', String(e.payload.noticeId))!;
        n.receipt = r;
        n.status = r.noticeId === n.id ? 'sent' : 'unknown';
        this.store.put('notices', n.id, n);
        if (n.status === 'unknown') e.status = 'unknown';
      }
      this.store.put('effects', key, e);
      return true;
    });
  }
  recover() {
    this.store.tx(() => {
      this.account();
      // R5.9 / Task 18.6: applying revisions switch to stop_path='recovery' on restart.
      if (this.hasRevisionsTable()) {
        const now = this.now();
        this.store.sql(
          `UPDATE contract_revisions
           SET stop_path='recovery', stop_requested_at=coalesce(stop_requested_at,?), updated_at=?
           WHERE state='applying' AND stop_status='requested' AND stop_path IS NOT 'recovery'`,
          now,
          now,
        );
      }
    });
    for (const e of this.store
      .all<Effect>('effects')
      .filter((e) => ['sending', 'unknown'].includes(e.status))) {
      // Reconnect and timeout handling belong to Notifier for these channels.
      if (e.kind === 'notify' && e.payload.channel) continue;
      let query = this.driver.query(e);
      if (e.kind === 'cancel' && this.driver.inspect(e.runId!) === 'stopped')
        query = { status: 'found', receipt: { stopped: true, proof: `inspect:${e.runId}` } };
      if (query.status === 'found') {
        this.store.tx(() => {
          const t = this.task(e.taskId);
          e.expectedVersion = t.version;
          this.store.put('effects', e.key, e);
        });
        this.ack(e.key, e.generation, query.receipt);
      } else if (query.status === 'not_applied') {
        this.store.tx(() => {
          e.status = 'pending';
          this.store.put('effects', e.key, e);
          const t = this.task(e.taskId);
          if (
            t.status === 'RECOVERING' &&
            !t.stopRequested &&
            t.activeRun === e.runId &&
            this.allowed(t, 'launch') &&
            this.allowed(t, 'deliver')
          )
            this.change(t, 'RUNNING', 'effect.not_applied', { key: e.key });
        });
      } else this.store.tx(() => this.unknown(e, 'recovery cannot determine external result'));
    }
    for (const d of this.store
      .all<Delivery>('deliveries')
      .filter((d) => ['delivered', 'unknown'].includes(d.status) && !d.reconciliation)) {
      const e = this.store.get<Effect>('effects', `deliver:${d.id}`)!;
      const q = this.driver.query(e);
      if (q.status === 'found' && q.receipt.consumed === true)
        this.store.tx(() => {
          d.status = 'consumed';
          d.receipt = q.receipt;
          this.store.put('deliveries', d.id, d);
        });
    }
    for (const t0 of this.store.all<Task>('tasks').filter((t) => t.activeRun))
      this.store.tx(() => {
        const t = this.task(t0.id);
        const pendingLaunch = this.store.get<Effect>('effects', `launch:${t.activeRun}`);
        // pending is durable proof that launch is unclaimed or explicitly not applied.
        // No native run is expected yet; an empty ledger must not strand the first dispatch.
        if (pendingLaunch?.status === 'pending') {
          if (!this.allowed(t, 'launch') || !this.allowed(t, 'deliver'))
            this.hold(t, 'policy', 'Current authorization no longer permits execution');
          else if (t.status === 'RECOVERING' && !t.stopRequested)
            this.change(t, 'RUNNING', 'launch.awaiting_dispatch');
          return;
        }
        const state = this.driver.inspect(t.activeRun!);
        if (state === 'stopped') {
          // A launch with an unresolved outcome must be settled before releasing ownership.
          const launch = this.store.get<Effect>('effects', `launch:${t.activeRun}`)!;
          if (
            launch.status === 'done' ||
            !!this.driver.completion?.(t.activeRun!)?.proof ||
            (t.stopRequested && this.driver.query(launch).status === 'not_applied')
          ) {
            const completion = this.driver.completion?.(t.activeRun!);
            const success =
              completion?.success && completion.specVersion === t.specVersion && !!completion.proof;
            if (completion?.identity) {
              const a = this.store.get<Attempt>('attempts', t.activeRun!)!;
              a.driver = completion.identity;
              this.store.put('attempts', a.runId, a);
            }
            if (
              !success &&
              completion &&
              completion.specVersion === t.specVersion &&
              (!t.stopRequested || t.stopRequested === 'reassign') &&
              (t.phase === 'IMPLEMENT' || t.phase === 'REPAIR') &&
              reassignable(completion.failureKind)
            )
              this.markReassign(t, t.activeRun!, completion.failureKind!);
            this.stopped(t, success ? 'completed' : 'recovered_stop');
          }
        } else if (!terminal.has(t.status)) {
          if (!this.allowed(t, 'launch') || !this.allowed(t, 'deliver'))
            this.hold(t, 'policy', 'Current authorization no longer permits execution');
          else if (state === 'unknown') {
            const key = `execution.unknown:${t.activeRun}`;
            if (!(t.status === 'RECOVERING' && this.repeated(t, key)))
              this.change(t, 'RECOVERING', 'execution.unknown', {}, key);
          } else if (
            t.status === 'RECOVERING' &&
            !this.store
              .all<Effect>('effects')
              .some((e) => e.runId === t.activeRun && e.status === 'unknown')
          )
            this.change(t, 'RUNNING', 'execution.reconciled');
        }
      });
  }
  /** Records a quota/auth failure on its Attempt and remembers that the task needs a new executor. */
  private markReassign(t: Task, runId: string, kind: FailureKind) {
    const a = this.store.get<Attempt>('attempts', runId)!;
    if (a.failureKind && t.pendingReassign?.runId === runId) return;
    a.failureKind = kind;
    a.endedAt ??= this.now();
    this.store.put('attempts', runId, a);
    t.pendingReassign = { failedIntegrationId: a.driver.name, failureKind: kind, runId };
    t.stopRequestedAt ??= this.now();
    this.put(t);
    this.event(t, 'attempt.failed', { runId, failureKind: kind });
  }
  /**
   * A running execution reported a quota or auth failure: in one transaction, record it, move the task
   * to RECOVERING and request stop confirmation for the run and its descendants (R4.1).
   */
  requestReassign(id: string, kind: FailureKind) {
    if (!reassignable(kind)) throw new Conflict('only quota and auth failures are reassigned');
    this.store.tx(() => {
      const t = this.task(id);
      if (!t.activeRun || t.pendingReassign) return;
      this.markReassign(t, t.activeRun, kind);
      if (t.status !== 'RECOVERING') this.change(t, 'RECOVERING', 'execution.failed', { kind });
      this.stop(t, 'reassign');
    });
  }
  /**
   * Stop confirmation did not arrive in time: the task waits for the user, while the workspace stays
   * owned by the unconfirmed run (R4.3). Nothing is released.
   */
  waitUnconfirmed(id: string, question: string) {
    this.store.tx(() => {
      const t = this.task(id);
      this.active(t);
      if (!this.unresolvedRequests(t).some((r) => r.question === question)) {
        const rid = randomUUID();
        this.store.put('requests', rid, {
          id: rid,
          taskId: t.id,
          question,
          answer: null,
          status: 'open',
          specVersion: t.specVersion,
          kind: 'blocker',
        } satisfies InputRequest);
        this.notice(t, `input:${rid}`);
      }
      if (t.status !== 'WAITING_INPUT') this.change(t, 'WAITING_INPUT', 'stop.unconfirmed_timeout');
    });
  }
  /** Ends a pending reassignment: either a new executor takes over, or the user decides. */
  resolveReassign(
    id: string,
    outcome:
      | { kind: 'reassigned'; from: string; to: string; failureKind: FailureKind }
      | { kind: 'abandoned' },
  ) {
    this.store.tx(() => {
      const t = this.task(id);
      if (!t.pendingReassign) throw new Conflict('no pending reassignment');
      t.pendingReassign = null;
      t.stopRequestedAt = null;
      if (outcome.kind === 'reassigned') {
        t.reassignments = (t.reassignments ?? 0) + 1;
        this.change(t, 'QUEUED', 'task.reassigned', {
          from: outcome.from,
          to: outcome.to,
          failureKind: outcome.failureKind,
          reassignments: t.reassignments,
        });
      } else this.put(t);
    });
  }
  reconcileDelivery(id: string, outcome: 'satisfied' | 'superseded', evidence: string) {
    if (!['satisfied', 'superseded'].includes(outcome) || !evidence.trim())
      throw new Conflict('reconciliation evidence required');
    this.store.tx(() => {
      const d = this.store.get<Delivery>('deliveries', id);
      if (!d || !['unknown', 'delivered'].includes(d.status))
        throw new Conflict('delivery is not uncertain');
      if (this.driver.inspect(d.runId) !== 'stopped')
        throw new Conflict('stop old execution before manual reconciliation');
      d.reconciliation = { outcome, evidence };
      this.store.put('deliveries', id, d);
      this.event(this.task(d.taskId), 'input.reconciled', { id, outcome, evidence });
      const e = this.store.get<Effect>('effects', `deliver:${id}`)!;
      e.status = 'done';
      this.store.put('effects', e.key, e);
    });
  }
  completed(eventId: string, runId: string, specVersion: number): boolean {
    return this.store.tx(() => {
      this.account();
      if (this.store.db.prepare('SELECT id FROM events WHERE id=?').get(`driver:${eventId}`))
        return false;
      const a = this.store.get<Attempt>('attempts', runId);
      if (!a) return false;
      const t = this.task(a.taskId);
      this.event(t, 'driver.completed.observed', { runId, specVersion }, `driver:${eventId}`);
      if (
        terminal.has(t.status) ||
        t.activeRun !== runId ||
        specVersion !== a.specVersion ||
        t.specVersion !== specVersion
      )
        return false;
      if (this.driver.inspect(runId) !== 'stopped') return false;
      this.stopped(t);
      return true; // End an Attempt, never approve a candidate here.
    });
  }
  /** Re-enter verification on the same immutable archive after frozen-candidate gate rules are installed. */
  reassessFrozenCandidate(id: string, candidateId: string) {
    this.store.tx(() => {
      const task = this.task(id);
      const pipeline = this.store.get<Pipeline>('pipelines', id);
      const candidate = this.store.get<Candidate>('candidates', candidateId);
      if (
        !pipeline ||
        !candidate ||
        (candidate.risk && pipeline.changeAuditVersion === 2) ||
        candidate.taskId !== id ||
        pipeline.candidateId !== candidate.id ||
        candidate.specVersion !== task.specVersion ||
        !['check', 'review', 'finalize'].includes(pipeline.stage) ||
        !['RUNNING', 'QUEUED'].includes(task.status) ||
        pipeline.runId ||
        task.activeRun ||
        this.facts(id).ownership.length ||
        this.facts(id).attempts.some((a) => this.driver.inspect(a.runId) !== 'stopped')
      )
        throw new Conflict('risk reassessment requires a stopped current candidate');
      for (const approval of this.store.all<Approval>('approvals')) {
        if (
          approval.taskId === id &&
          approval.candidateId === candidate.id &&
          !approval.ineligibleAt
        )
          this.store.put('approvals', approval.id, {
            ...approval,
            ineligibleAt: this.now(),
            ineligibleReason: 'risk_reassessment',
          });
      }
      pipeline.pendingGateCandidateId = candidate.id;
      pipeline.stage = 'develop';
      pipeline.series = null;
      this.store.put('pipelines', id, pipeline);
      task.phase = 'IMPLEMENT';
      this.change(task, 'QUEUED', 'candidate.risk_reassessment', { candidateId });
    });
  }
  advance(id: string, phase: Phase, execute = true) {
    this.store.tx(() => {
      const t = this.task(id);
      if (!['RUNNING', 'QUEUED'].includes(t.status) || t.activeRun || !phases.includes(phase))
        throw new Conflict('phase requires stopped attempt');
      const next: Record<Phase, Phase[]> = {
        PLAN: ['AUTHOR_TESTS', 'IMPLEMENT'],
        AUTHOR_TESTS: ['IMPLEMENT'],
        IMPLEMENT: ['VERIFY'],
        VERIFY: ['REVIEW', 'REPAIR'],
        REVIEW: ['REPAIR', 'FINALIZE'],
        REPAIR: ['VERIFY'],
        FINALIZE: [],
      };
      if (!next[t.phase].includes(phase)) throw new Conflict('invalid phase transition');
      if (phase === 'REPAIR') {
        if (t.repairRounds >= t.maxRepairs) {
          this.fail(t, 'repair budget exhausted');
          return;
        }
        t.repairRounds++;
      }
      t.phase = phase;
      this.change(t, execute ? 'QUEUED' : 'RUNNING', 'phase.advanced', { phase });
    });
  }
  retry(id: string) {
    this.store.tx(() => {
      const t = this.task(id);
      if (!['RUNNING', 'RECOVERING'].includes(t.status) || t.activeRun || t.stopRequested)
        throw new Conflict('retry requires stopped execution');
      this.change(t, 'QUEUED', 'phase.retry', { phase: t.phase });
    });
  }
  systemReady(id: string) {
    this.store.tx(() => {
      const t = this.task(id);
      if (t.status !== 'QUEUED' || t.activeRun || !['VERIFY', 'FINALIZE'].includes(t.phase))
        throw new Conflict('system stage not ready');
      this.change(t, 'RUNNING', 'system.stage.ready');
    });
  }
  charge(id: string, elapsedMs: number) {
    if (!Number.isFinite(elapsedMs) || elapsedMs < 0) throw new Conflict('invalid elapsed time');
    this.store.tx(() => {
      const t = this.task(id);
      t.spentMs += elapsedMs;
      this.put(t);
      if (!terminal.has(t.status) && (t.spentMs >= t.maxMs || elapsedMs >= t.phaseMs))
        this.fail(t, 'execution budget exhausted');
    });
  }
  abort(id: string, reason: string) {
    this.store.tx(() => this.fail(this.task(id), reason));
  }
  /**
   * Finishes a task only if the gate holds. A refusal rolls everything back; when this call owns the
   * transaction, the refusal is then recorded in its own transaction. A caller that wraps finish in a
   * larger transaction records it with recordGateRejected after that transaction rolls back.
   */
  finish(id: string, gate: Gate) {
    try {
      this.finishInTransaction(id, gate);
    } catch (e) {
      if (e instanceof GateRejected && !this.store.inTransaction) this.recordGateRejected(id, e);
      throw e;
    }
  }
  recordGateRejected(id: string, e: GateRejected) {
    this.store.tx(() =>
      this.event(this.task(id), 'gate.rejected', {
        failures: e.failures.map(({ condition, evidenceIds, missing }) => ({
          condition,
          evidenceIds,
          missing,
          // R20.24: the report names the dependency-cache cause in words.
          ...(missing === 'infra:dependency_cache_missing' ? { note: '依赖缓存缺失' } : {}),
        })),
      }),
    );
  }
  private finishInTransaction(id: string, gate: Gate) {
    this.store.tx(() => {
      const t = this.task(id);
      if (t.status !== 'RUNNING' || t.phase !== 'FINALIZE' || t.activeRun || t.stopRequested)
        throw new Conflict('task not ready for finalization');
      if (
        gate.taskVersion !== t.version ||
        gate.specVersion !== t.specVersion ||
        gate.inputSeq !== t.inputSeq
      )
        throw new Conflict('stale gate');
      if (
        !gate.candidateId ||
        !gate.checksPassed ||
        !gate.reviewPassed ||
        gate.unresolvedFindings !== 0 ||
        t.acceptance.some(
          (_, i) => !gate.acceptanceIds.some((id) => resultMatchesCondition(t, i, id)),
        )
      )
        throw new Conflict('incomplete gate evidence');
      const waiverDecisionIds = validatePipelineGate(this.store, t, gate.candidateId, this.now());
      const pipeline = this.store.get<Pipeline>('pipelines', id);
      const c = this.store.get<Candidate>('candidates', gate.candidateId);
      const receipts =
        pipeline?.changeAuditVersion === 2 ? listGateCheckResults(this.store, id) : [];
      this.change(t, 'DONE', 'task.completed', {
        gate: {
          ...gate,
          waiverDecisionIds,
          rulePackVersion: receipts.some(
            (r) =>
              r.ruleId === 'gate1.review_size' &&
              r.rulePackVersion === GATE_RULE_PACK_VERSION &&
              r.candidateId === c?.id &&
              r.specVersion === t.specVersion &&
              r.status === 'PASS',
          )
            ? GATE_RULE_PACK_VERSION
            : null,
          evidenceHead: receipts.at(-1)?.evidenceSha256 ?? null,
          tree: c?.tree ?? null,
          base: c?.base ?? null,
          riskTier: pipeline?.riskFloor ?? c?.risk?.tier ?? t.riskLevel ?? null,
          reviewIds: [pipeline?.firstReviewId, pipeline?.reviewId].filter(Boolean),
        },
      });
      this.notice(t, 'DONE');
    });
  }
  facts(id: string) {
    const t = this.task(id);
    return {
      task: t,
      currentPolicy: this.store.get<Policy>('policies', t.projectId),
      attempts: this.store.all<Attempt>('attempts').filter((a) => a.taskId === id),
      inputs: this.store.all<Input>('inputs').filter((i) => i.taskId === id),
      deliveries: this.store.all<Delivery>('deliveries').filter((d) => d.taskId === id),
      requests: this.store.all<InputRequest>('requests').filter((r) => r.taskId === id),
      effects: this.store.all<Effect>('effects').filter((e) => e.taskId === id),
      notices: this.store.all<Notice>('notices').filter((n) => n.taskId === id),
      events: this.store.db.prepare('SELECT * FROM events WHERE task_id=? ORDER BY cursor').all(id),
      ownership: this.store.db.prepare('SELECT * FROM ownership WHERE task_id=?').all(id),
    };
  }
}

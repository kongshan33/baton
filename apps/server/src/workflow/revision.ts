import { randomUUID } from 'node:crypto';
import { activeOperation, stopOperation } from '../core/operations.js';
import { invalidateSpecBoundMcArtifacts } from '../core/core.js';
import { hash } from '../domain/hash.js';
import { tr } from '../domain/i18n.js';
import { shortAcceptanceIds, taskAcceptanceIds } from '../domain/acceptance.js';
import { recordIntervention } from '../store/interventions.js';
import { planSchedule, Scheduler, syncScopeOverlapBlocks } from './scheduler.js';
import { normalizeScopePath, type DraftTask } from './contract.js';
import type { Store } from '../store/store.js';
import type {
  Approval,
  Attempt,
  Candidate,
  CheckRun,
  Effect,
  InputRequest,
  Policy,
  Pipeline,
  Review,
  Status,
  Task,
} from '../domain/types.js';

export const REVISION_VOID_NOTICE = '如果你确认前任务就完成了，这份修改会作废';
export const REVISION_STOP_IN_PROGRESS_MESSAGE =
  '停止请求已发出、无法撤回；修订应用后，可以再发起一次新的契约修改来改回';

export type RevisionState = 'pending' | 'applying' | 'applied' | 'cancelled' | 'voided';
export type RevisionOrigin = 'manual' | 'scope_violation';
export type StopPath = 'own_request' | 'recovery' | 'unconfirmed';
export type StopStatus = 'requested' | 'confirmed' | 'timed_out';
export type RevisionChannel = 'command_center' | 'cli';

export interface RevisionDiff {
  goal?: string;
  scope_paths?: {
    add?: string[];
    remove?: string[];
  };
  acceptance?: {
    add?: string[];
    remove?: string[];
    edit?: { id: string; text: string }[];
  };
}

export interface ContractSpec {
  goal: string;
  scope: string;
  scopePaths: string[];
  acceptance: string[];
  acceptanceIds: string[];
}

export interface ContractRevision {
  id: string;
  taskId: string;
  baseSpecVersion: number;
  appliedSpecVersion: number | null;
  origin: RevisionOrigin;
  originRef: string | null;
  diff: RevisionDiff;
  state: RevisionState;
  stopPath: StopPath | null;
  stopStatus: StopStatus | null;
  stopRequestedAt: number | null;
  stopRunIds: string[];
  cancelReason: 'user' | 'stop_timeout' | null;
  voidedTerminalStatus: 'DONE' | 'FAILED' | 'CANCELLED' | null;
  decisionId: string | null;
  authorizationId: string | null;
  createdBy: string;
  channel: RevisionChannel;
  confirmedBy: string | null;
  confirmedVia: RevisionChannel | null;
  confirmIdempotencyKey: string | null;
  createdAt: number;
  updatedAt: number;
  confirmedAt: number | null;
  appliedAt: number | null;
  cancelledAt: number | null;
  voidedAt: number | null;
}

export type RevisionPlanResult =
  | {
      kind: 'reject_terminal';
      suggestedAction: { kind: 'create_related_task'; fromTaskId: string; diff: RevisionDiff };
    }
  | { kind: 'reject_draft' }
  | { kind: 'reject_stopping'; reason: 'cancel' | 'budget' }
  | { kind: 'request_stop'; reuseExistingStop: boolean }
  | { kind: 'reuse_recovery_stop' }
  | { kind: 'wait_retry' }
  | { kind: 'apply_now' };

export interface RevisionPreview {
  revisionId: string;
  taskId: string;
  state: RevisionState;
  voidNotice: string;
  specVersion: { from: number; to: number };
  fieldDiff: {
    goal?: { from: string; to: string };
    scopePaths?: { from: string[]; to: string[]; added: string[]; removed: string[] };
    acceptance?: { from: string[]; to: string[] };
  };
  ineligibleEvidence: {
    checkRunIds: string[];
    reviewIds: string[];
    approvalIds: string[];
  };
  requiresStop: boolean;
  plan: RevisionPlanResult;
}

export class RevisionError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

type EvidenceWithEligibility = {
  ineligibleAt?: number | null;
  ineligibleReason?: string | null;
  supersededBySpecVersion?: number | null;
};

/**
 * Pure function (Task 18.5, R19): applies `diff` to `spec`, validating required fields are non-empty
 * and normalizing every scope path via `normalizeScopePath`.
 */
export function applyDiff(spec: ContractSpec, diff: RevisionDiff): ContractSpec {
  if (!diff || typeof diff !== 'object')
    throw new RevisionError(400, 'invalid_revision_diff', { fields: ['diff'] });

  const invalidFields: string[] = [];

  let nextGoal = spec.goal;
  if (diff.goal !== undefined) {
    if (typeof diff.goal !== 'string' || !diff.goal.trim()) invalidFields.push('goal');
    else nextGoal = diff.goal.trim();
  }
  if (!nextGoal.trim()) invalidFields.push('goal');

  let nextScopePaths = [...spec.scopePaths];
  let nextScope = spec.scope;
  if (diff.scope_paths !== undefined) {
    const removeSet = new Set<string>();
    for (const p of diff.scope_paths.remove ?? []) {
      try {
        removeSet.add(normalizeScopePath(p));
      } catch {
        invalidFields.push('scope_paths');
      }
    }
    const added: string[] = [];
    for (const p of diff.scope_paths.add ?? []) {
      try {
        added.push(normalizeScopePath(p));
      } catch {
        invalidFields.push('scope_paths');
      }
    }
    nextScopePaths = nextScopePaths.filter((p) => !removeSet.has(p));
    for (const p of added) {
      if (!nextScopePaths.includes(p)) nextScopePaths.push(p);
    }
    nextScope = nextScopePaths.join(', ');
    if (!nextScopePaths.length) invalidFields.push('scope_paths');
  } else if (!nextScope.trim() && !nextScopePaths.length) {
    invalidFields.push('scope');
  }

  const currentIds =
    spec.acceptanceIds.length === spec.acceptance.length
      ? [...spec.acceptanceIds]
      : shortAcceptanceIds(spec.acceptance);
  let nextAcceptance = [...spec.acceptance];

  if (diff.acceptance !== undefined) {
    const idToIndex = new Map(currentIds.map((id, idx) => [id, idx]));
    const removedIndices = new Set<number>();

    for (const edit of diff.acceptance.edit ?? []) {
      const idx = idToIndex.get(edit.id);
      if (idx === undefined || typeof edit.text !== 'string' || !edit.text.trim()) {
        invalidFields.push('acceptance');
      } else {
        nextAcceptance[idx] = edit.text.trim();
      }
    }
    for (const remId of diff.acceptance.remove ?? []) {
      const idx = idToIndex.get(remId);
      if (idx === undefined) invalidFields.push('acceptance');
      else removedIndices.add(idx);
    }
    nextAcceptance = nextAcceptance.filter((_, idx) => !removedIndices.has(idx));

    for (const addText of diff.acceptance.add ?? []) {
      if (typeof addText !== 'string' || !addText.trim()) invalidFields.push('acceptance');
      else nextAcceptance.push(addText.trim());
    }
  }

  if (
    !nextAcceptance.length ||
    nextAcceptance.some((a) => !a.trim()) ||
    new Set(nextAcceptance).size !== nextAcceptance.length
  ) {
    invalidFields.push('acceptance');
  }

  if (invalidFields.length) {
    throw new RevisionError(400, 'invalid_revision_diff', {
      fields: [...new Set(invalidFields)],
    });
  }

  return {
    goal: nextGoal,
    scope: nextScope,
    scopePaths: nextScopePaths,
    acceptance: nextAcceptance,
    acceptanceIds: shortAcceptanceIds(nextAcceptance),
  };
}

/**
 * Pure function (Task 18.5, R19.6, R19.11, R19.12, R19.16, R19.17):
 * Determines how a revision confirmation branches based on task status, stopRequested, and unconfirmed runs.
 */
export function revisionPlan(
  task: Pick<Task, 'id' | 'status' | 'stopRequested' | 'activeRun'>,
  unconfirmedRunIds: readonly string[],
  diff: RevisionDiff = {},
): RevisionPlanResult {
  if (task.status === 'DONE' || task.status === 'FAILED' || task.status === 'CANCELLED') {
    return {
      kind: 'reject_terminal',
      suggestedAction: { kind: 'create_related_task', fromTaskId: task.id, diff },
    };
  }
  if (task.status === 'DRAFT') {
    return { kind: 'reject_draft' };
  }
  if (
    task.status === 'RUNNING' ||
    ((task.status === 'QUEUED' || task.status === 'PAUSED') &&
      (task.activeRun || unconfirmedRunIds.length))
  ) {
    if (task.stopRequested === 'cancel' || task.stopRequested === 'budget') {
      return { kind: 'reject_stopping', reason: task.stopRequested };
    }
    const stopReq = task.stopRequested as string | null;
    const reuseExistingStop =
      stopReq === 'pause' ||
      stopReq === 'wait' ||
      stopReq === 'policy' ||
      stopReq === 'contract_revision';
    return { kind: 'request_stop', reuseExistingStop };
  }
  if (task.status === 'RECOVERING') {
    return { kind: 'reuse_recovery_stop' };
  }
  if (task.status === 'WAITING_INPUT') {
    if (unconfirmedRunIds.length > 0 || task.activeRun) {
      return { kind: 'wait_retry' };
    }
    return { kind: 'apply_now' };
  }
  // QUEUED or PAUSED
  return { kind: 'apply_now' };
}

export interface RevisionPreviewFacts {
  unconfirmedRuns: string[];
  checkRuns: (CheckRun & EvidenceWithEligibility)[];
  reviews: (Review & EvidenceWithEligibility)[];
  approvals: (Approval & EvidenceWithEligibility)[];
}

export function taskToSpec(task: DraftTask): ContractSpec {
  const scopePaths = task.scopePaths?.length
    ? [...task.scopePaths]
    : task.scope
      ? task.scope
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  return {
    goal: task.goal,
    scope: task.scope,
    scopePaths,
    acceptance: [...task.acceptance],
    acceptanceIds: [...taskAcceptanceIds(task)],
  };
}

/**
 * Pure function (Task 18.5, R19.4): computes the user-facing preview of a pending revision.
 */
export function revisionPreview(
  task: DraftTask,
  revision: Pick<
    ContractRevision,
    'id' | 'taskId' | 'state' | 'diff' | 'baseSpecVersion' | 'appliedSpecVersion'
  >,
  facts: RevisionPreviewFacts,
): RevisionPreview {
  const plan = revisionPlan(task, facts.unconfirmedRuns, revision.diff);
  if (
    revision.state === 'applied' ||
    revision.state === 'cancelled' ||
    revision.state === 'voided'
  ) {
    return {
      revisionId: revision.id,
      taskId: revision.taskId,
      state: revision.state,
      voidNotice: tr(
        REVISION_VOID_NOTICE,
        'If the task finishes before you confirm, this revision will be voided',
      ),
      specVersion: {
        from: revision.baseSpecVersion,
        to: revision.appliedSpecVersion ?? revision.baseSpecVersion + 1,
      },
      fieldDiff: {},
      ineligibleEvidence: { checkRunIds: [], reviewIds: [], approvalIds: [] },
      requiresStop: false,
      plan,
    };
  }
  const before = taskToSpec(task);
  const after = applyDiff(before, revision.diff);

  const fieldDiff: RevisionPreview['fieldDiff'] = {};
  if (before.goal !== after.goal) {
    fieldDiff.goal = { from: before.goal, to: after.goal };
  }
  if (JSON.stringify(before.scopePaths) !== JSON.stringify(after.scopePaths)) {
    const beforeSet = new Set(before.scopePaths);
    const afterSet = new Set(after.scopePaths);
    fieldDiff.scopePaths = {
      from: before.scopePaths,
      to: after.scopePaths,
      added: after.scopePaths.filter((p) => !beforeSet.has(p)),
      removed: before.scopePaths.filter((p) => !afterSet.has(p)),
    };
  }
  if (JSON.stringify(before.acceptance) !== JSON.stringify(after.acceptance)) {
    fieldDiff.acceptance = { from: before.acceptance, to: after.acceptance };
  }

  const checkRunIds = facts.checkRuns
    .filter((c) => c.taskId === task.id && !c.ineligibleAt)
    .map((c) => c.id)
    .sort();
  const reviewIds = facts.reviews
    .filter((r) => r.taskId === task.id && r.specVersion <= task.specVersion && !r.ineligibleAt)
    .map((r) => r.id)
    .sort();
  const approvalIds = facts.approvals
    .filter((a) => a.taskId === task.id && a.specVersion <= task.specVersion && !a.ineligibleAt)
    .map((a) => a.id)
    .sort();

  const requiresStop =
    plan.kind === 'request_stop' ||
    plan.kind === 'reuse_recovery_stop' ||
    plan.kind === 'wait_retry';

  return {
    revisionId: revision.id,
    taskId: revision.taskId,
    state: revision.state,
    voidNotice: REVISION_VOID_NOTICE,
    specVersion: { from: task.specVersion, to: task.specVersion + 1 },
    fieldDiff,
    ineligibleEvidence: { checkRunIds, reviewIds, approvalIds },
    requiresStop,
    plan,
  };
}

/** Deterministic SHA-256 digest of a RevisionPreview for confirm-time drift detection (R19.4). */
export function previewDigest(preview: RevisionPreview): string {
  return hash(JSON.stringify(preview));
}

/** Returns all run IDs for `taskId` that still own the workspace or have a non-stopped Attempt. */
export function unconfirmedRuns(store: Store, taskId: string): string[] {
  const runs = new Set<string>();
  const op = activeOperation(store, 'task:' + taskId);
  if (op) runs.add(op.id);
  const ownershipRows = store.db
    .prepare('SELECT run_id FROM ownership WHERE task_id=?')
    .all(taskId) as { run_id: string }[];
  for (const r of ownershipRows) runs.add(String(r.run_id));
  for (const a of store.all<Attempt>('attempts')) {
    if (a.taskId === taskId && a.status !== 'stopped') runs.add(a.runId);
  }
  return [...runs].sort();
}

function rowToRevision(row: Record<string, unknown>): ContractRevision {
  return {
    id: String(row.id),
    taskId: String(row.task_id),
    baseSpecVersion: Number(row.base_spec_version),
    appliedSpecVersion: row.applied_spec_version == null ? null : Number(row.applied_spec_version),
    origin: row.origin as RevisionOrigin,
    originRef: row.origin_ref == null ? null : String(row.origin_ref),
    diff: JSON.parse(String(row.diff)) as RevisionDiff,
    state: row.state as RevisionState,
    stopPath: row.stop_path == null ? null : (row.stop_path as StopPath),
    stopStatus: row.stop_status == null ? null : (row.stop_status as StopStatus),
    stopRequestedAt: row.stop_requested_at == null ? null : Number(row.stop_requested_at),
    stopRunIds: JSON.parse(String(row.stop_run_ids ?? '[]')) as string[],
    cancelReason: row.cancel_reason == null ? null : (row.cancel_reason as 'user' | 'stop_timeout'),
    voidedTerminalStatus:
      row.voided_terminal_status == null
        ? null
        : (row.voided_terminal_status as 'DONE' | 'FAILED' | 'CANCELLED'),
    decisionId: row.decision_id == null ? null : String(row.decision_id),
    authorizationId: row.authorization_id == null ? null : String(row.authorization_id),
    createdBy: String(row.created_by),
    channel: row.channel as RevisionChannel,
    confirmedBy: row.confirmed_by == null ? null : String(row.confirmed_by),
    confirmedVia: row.confirmed_via == null ? null : (row.confirmed_via as RevisionChannel),
    confirmIdempotencyKey:
      row.confirm_idempotency_key == null ? null : String(row.confirm_idempotency_key),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    confirmedAt: row.confirmed_at == null ? null : Number(row.confirmed_at),
    appliedAt: row.applied_at == null ? null : Number(row.applied_at),
    cancelledAt: row.cancelled_at == null ? null : Number(row.cancelled_at),
    voidedAt: row.voided_at == null ? null : Number(row.voided_at),
  };
}

function writeTaskEvent(store: Store, task: Task, kind: string, body: unknown = {}) {
  store.sql(
    'INSERT INTO events(id,task_id,version,kind,body,dedupe_key) VALUES (?,?,?,?,?,?)',
    randomUUID(),
    task.id,
    task.version,
    kind,
    JSON.stringify(body),
    null,
  );
}

export type ApplyPath =
  | 'apply_now'
  | 'running_stopped'
  | 'recovering_stopped'
  | 'waiting_retry_stopped';

/**
 * Applies a confirmed contract revision inside the caller's active `Store.tx` (Steps 1–9, design §7.1, R19.7).
 * Throws on any assertion failure so the entire transaction rolls back atomically.
 */
export function applyRevision(
  store: Store,
  revisionId: string,
  actor: { by: string; via: RevisionChannel },
  path: ApplyPath,
  now: number = Date.now(),
  onQueued?: (task: DraftTask) => void,
): { task: DraftTask; revision: ContractRevision; decisionId: string; authorizationId: string } {
  if (!store.inTransaction) {
    throw new Error('applyRevision must be called inside Store.tx');
  }

  const row = store.db.prepare('SELECT * FROM contract_revisions WHERE id=?').get(revisionId) as
    | Record<string, unknown>
    | undefined;
  if (!row) throw new RevisionError(404, 'revision_not_found', { revisionId });
  const rev = rowToRevision(row);

  // Step 1: assertions & capture immutable queue_key.
  if (rev.state !== 'pending' && rev.state !== 'applying')
    throw new RevisionError(409, 'revision_not_applicable', { state: rev.state });
  const task = store.get<DraftTask>('tasks', rev.taskId);
  if (!task) throw new RevisionError(404, 'task_not_found', { taskId: rev.taskId });
  if (task.linkedRepair) throw new RevisionError(409, 'repair_reselection_required');
  if (rev.baseSpecVersion !== task.specVersion)
    throw new RevisionError(409, 'spec_version_changed', {
      baseSpecVersion: rev.baseSpecVersion,
      currentSpecVersion: task.specVersion,
    });
  const unconfirmed = unconfirmedRuns(store, task.id);
  if (unconfirmed.length > 0)
    throw new RevisionError(409, 'unconfirmed_runs_present', { unconfirmedRuns: unconfirmed });

  const qRow = store.db.prepare('SELECT queue_key FROM tasks WHERE id=?').get(task.id) as {
    queue_key: number | null;
  };
  const queueKeyBefore = qRow?.queue_key ?? null;

  // Step 2: applyDiff & increment specVersion.
  const prevSpecVersion = task.specVersion;
  const nextSpec = applyDiff(taskToSpec(task), rev.diff);
  task.goal = nextSpec.goal;
  task.scope = nextSpec.scope;
  task.scopePaths = nextSpec.scopePaths;
  task.acceptance = nextSpec.acceptance;
  task.acceptanceIds = nextSpec.acceptanceIds;
  task.specVersion = prevSpecVersion + 1;

  // Step 3: write immutable Decision.
  const decisionId = randomUUID();
  const decisionKind = rev.origin === 'scope_violation' ? 'scope_expand' : 'contract_revision';
  store.sql(
    'INSERT INTO decisions(id,task_id,question_id,option_id,kind,decided_by,via,spec_version,created_at,doc) VALUES (?,?,?,?,?,?,?,?,?,?)',
    decisionId,
    task.id,
    null,
    null,
    decisionKind,
    actor.by,
    actor.via,
    task.specVersion,
    now,
    JSON.stringify({
      id: decisionId,
      taskId: task.id,
      kind: decisionKind,
      decidedBy: actor.by,
      via: actor.via,
      specVersion: task.specVersion,
      revisionId: rev.id,
      diff: rev.diff,
    }),
  );

  // Step 4: write authorizations snapshot bound to new specVersion.
  const authorizationId = randomUUID();
  const policy = store.get<Policy>('policies', task.projectId) ?? task.authorization;
  store.sql(
    'INSERT INTO authorizations(id,task_id,spec_version,decision_id,via,doc,created_at) VALUES (?,?,?,?,?,?,?)',
    authorizationId,
    task.id,
    task.specVersion,
    decisionId,
    actor.via,
    JSON.stringify({
      revisionId: rev.id,
      policy,
      developerPreference: task.developerPreference ?? null,
      decidedBy: actor.by,
    }),
    now,
  );

  // Step 5: mark all old-specVersion CheckRun, Review, and Approval ineligible.
  const ineligibleCheckIds: string[] = [];
  const ineligibleReviewIds: string[] = [];
  const ineligibleApprovalIds: string[] = [];

  for (const c of store.all<CheckRun & EvidenceWithEligibility>('checks')) {
    if (c.taskId === task.id && !c.ineligibleAt) {
      c.ineligibleAt = now;
      c.ineligibleReason = 'spec_version_superseded';
      c.supersededBySpecVersion = task.specVersion;
      store.put('checks', c.id, c);
      ineligibleCheckIds.push(c.id);
    }
  }
  for (const r of store.all<Review & EvidenceWithEligibility>('reviews')) {
    if (r.taskId === task.id && r.specVersion < task.specVersion && !r.ineligibleAt) {
      r.ineligibleAt = now;
      r.ineligibleReason = 'spec_version_superseded';
      r.supersededBySpecVersion = task.specVersion;
      store.put('reviews', r.id, r);
      ineligibleReviewIds.push(r.id);
    }
  }
  for (const a of store.all<Approval & EvidenceWithEligibility>('approvals')) {
    if (a.taskId === task.id && a.specVersion < task.specVersion && !a.ineligibleAt) {
      a.ineligibleAt = now;
      a.ineligibleReason = 'spec_version_superseded';
      a.supersededBySpecVersion = task.specVersion;
      store.put('approvals', a.id, a);
      ineligibleApprovalIds.push(a.id);
    }
  }
  const mcInvalidation = invalidateSpecBoundMcArtifacts(store, task, task.specVersion, now);
  const pipeline = store.get<Pipeline>('pipelines', task.id);
  if (pipeline && !mcInvalidation.requiresAuthorTestsRerun) {
    task.phase = 'IMPLEMENT';
    pipeline.stage = 'develop';
  }
  if (pipeline) {
    pipeline.specVersion = task.specVersion;
    pipeline.pendingGateCandidateId = null;
    pipeline.candidateId = null;
    pipeline.reviewId = null;
    pipeline.firstReviewId = null;
    pipeline.series = null;
    pipeline.runId = null;
    pipeline.baselineCandidateId = null;
    pipeline.baselineIds = [];
    pipeline.checkIds = [];
    store.put('pipelines', pipeline.id, pipeline);
  }
  writeTaskEvent(store, task, 'evidence.ineligible', {
    revisionId: rev.id,
    fromSpecVersion: prevSpecVersion,
    toSpecVersion: task.specVersion,
    checkRunIds: ineligibleCheckIds,
    reviewIds: ineligibleReviewIds,
    approvalIds: ineligibleApprovalIds,
    ...mcInvalidation,
  });
  if (
    mcInvalidation.lockInvalidated ||
    mcInvalidation.redEvidenceInvalidated ||
    mcInvalidation.invalidatedBlindResultIds.length > 0 ||
    mcInvalidation.requiresAuthorTestsRerun
  ) {
    writeTaskEvent(store, task, 'author_tests.invalidated', {
      revisionId: rev.id,
      fromSpecVersion: prevSpecVersion,
      toSpecVersion: task.specVersion,
      ...mcInvalidation,
    });
  }

  // Step 6: supersede unresolved InputRequests from old specVersion.
  for (const req of store.all<InputRequest>('requests')) {
    if (req.taskId === task.id && req.status === 'open' && req.specVersion < task.specVersion) {
      req.status = 'superseded';
      store.put('requests', req.id, req);
    }
  }

  // Step 7: mark revision applied & clear stopRequested.
  const waitMs = rev.stopRequestedAt ? Math.max(0, now - rev.stopRequestedAt) : 0;
  store.sql(
    `UPDATE contract_revisions
     SET state='applied', applied_spec_version=?, decision_id=?, authorization_id=?,
         applied_at=?, updated_at=?, stop_status=CASE WHEN stop_status IS NOT NULL THEN 'confirmed' ELSE NULL END
     WHERE id=?`,
    task.specVersion,
    decisionId,
    authorizationId,
    now,
    now,
    rev.id,
  );
  task.stopRequested = null;
  task.stopRequestedAt = null;

  // Step 8: set nextLaunch & transition task status per path.
  task.nextLaunch = {
    reason: 'contract_revision',
    revisionId: rev.id,
    specVersion: task.specVersion,
  };

  let nextStatus: Status = task.status;
  if (path === 'running_stopped') {
    // Core.stopped() has already moved RUNNING -> PAUSED in this same transaction.
    nextStatus = 'QUEUED';
  } else if (path === 'recovering_stopped') {
    nextStatus = 'QUEUED';
  } else if (path === 'waiting_retry_stopped') {
    nextStatus = 'QUEUED';
  } else if (path === 'apply_now') {
    if (task.status === 'WAITING_INPUT') {
      const stillOpen = store
        .all<InputRequest>('requests')
        .some((r) => r.taskId === task.id && r.status === 'open');
      nextStatus = stillOpen ? 'WAITING_INPUT' : 'QUEUED';
    }
    // QUEUED and PAUSED keep their status.
  }

  if (nextStatus !== task.status) {
    task.status = nextStatus;
    task.statusChangedAt = now;
  }
  task.version++;
  store.put('tasks', task.id, task);

  writeTaskEvent(store, task, 'contract_revision.applied', {
    revisionId: rev.id,
    fromSpecVersion: prevSpecVersion,
    toSpecVersion: task.specVersion,
    ineligibleCount:
      ineligibleCheckIds.length + ineligibleReviewIds.length + ineligibleApprovalIds.length,
    waitMs,
    path,
    status: task.status,
  });

  // Verify queue_key was never mutated (R19.20, Property 51).
  const qRowAfter = store.db.prepare('SELECT queue_key FROM tasks WHERE id=?').get(task.id) as {
    queue_key: number | null;
  };
  if ((qRowAfter?.queue_key ?? null) !== queueKeyBefore) {
    throw new RevisionError(500, 'queue_key_mutated');
  }

  // Step 9 (R9.8, design §7.1): re-evaluate same-project scope overlaps in the same transaction.
  if (
    task.status === 'QUEUED' &&
    store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='blocked_by'").get()
  ) {
    const sched = new Scheduler(store, () => now);
    const snap = sched.snapshot([]);
    const plan = planSchedule(snap);
    syncScopeOverlapBlocks(store, plan.scopeOverlapBlocks, now);
  }

  // Step 9: re-evaluate scheduling in the same transaction when QUEUED.
  if (task.status === 'QUEUED' && onQueued) {
    onQueued(task);
  }

  const updatedRev = rowToRevision(
    store.db.prepare('SELECT * FROM contract_revisions WHERE id=?').get(rev.id) as Record<
      string,
      unknown
    >,
  );
  return { task, revision: updatedRev, decisionId, authorizationId };
}

export class Revisions {
  constructor(
    readonly store: Store,
    readonly now: () => number = Date.now,
    readonly onQueued?: (task: DraftTask) => void,
  ) {}

  private task(taskId: string): DraftTask {
    const t = this.store.get<DraftTask>('tasks', taskId);
    if (!t) throw new RevisionError(404, 'task_not_found', { taskId });
    return t;
  }

  private getRow(revisionId: string): ContractRevision {
    const row = this.store.db
      .prepare('SELECT * FROM contract_revisions WHERE id=?')
      .get(revisionId) as Record<string, unknown> | undefined;
    if (!row) throw new RevisionError(404, 'revision_not_found', { revisionId });
    return rowToRevision(row);
  }

  openForTask(taskId: string): ContractRevision | null {
    const row = this.store.db
      .prepare(
        "SELECT * FROM contract_revisions WHERE task_id=? AND state IN ('pending','applying')",
      )
      .get(taskId) as Record<string, unknown> | undefined;
    return row ? rowToRevision(row) : null;
  }

  private collectFacts(taskId: string): RevisionPreviewFacts {
    return {
      unconfirmedRuns: unconfirmedRuns(this.store, taskId),
      checkRuns: this.store.all<CheckRun & EvidenceWithEligibility>('checks'),
      reviews: this.store.all<Review & EvidenceWithEligibility>('reviews'),
      approvals: this.store.all<Approval & EvidenceWithEligibility>('approvals'),
    };
  }

  /** `contract_revision_create` (R19.1, R19.3, R19.12). */
  create(input: {
    taskId: string;
    diff: RevisionDiff;
    origin: RevisionOrigin;
    originRef?: string | null;
    createdBy: string;
    channel: RevisionChannel;
  }): ContractRevision {
    return this.store.tx(() => {
      const task = this.task(input.taskId);
      if (task.linkedRepair) throw new RevisionError(409, 'repair_reselection_required');
      if (task.status === 'DRAFT') {
        throw new RevisionError(409, 'reject_draft', {
          message: tr(
            '任务处于草稿状态，请直接编辑草稿',
            'Task is in draft status; please edit the draft directly',
          ),
        });
      }
      if (task.status === 'DONE' || task.status === 'FAILED' || task.status === 'CANCELLED') {
        throw new RevisionError(409, 'reject_terminal', {
          suggestedAction: {
            kind: 'create_related_task',
            fromTaskId: task.id,
            diff: input.diff,
          },
        });
      }

      const existing = this.openForTask(task.id);
      if (existing) {
        throw new RevisionError(409, 'revision_already_open', {
          existingRevisionId: existing.id,
          state: existing.state,
        });
      }

      let effectiveDiff: RevisionDiff = input.diff;
      if (input.origin === 'scope_violation') {
        const latestCandidate = this.store
          .all<Candidate & { scopeViolations?: string[] }>('candidates')
          .filter((c) => c.taskId === task.id)
          .sort((a, b) => b.createdAt - a.createdAt)[0];
        const violations = latestCandidate?.scopeViolations ?? [];
        const mergedAdd = [...new Set([...violations, ...(input.diff.scope_paths?.add ?? [])])];
        effectiveDiff = {
          ...input.diff,
          scope_paths: {
            ...input.diff.scope_paths,
            add: mergedAdd,
          },
        };
      }

      // Validate diff against current contract without modifying the task.
      applyDiff(taskToSpec(task), effectiveDiff);

      const now = this.now();
      const id = randomUUID();
      this.store.sql(
        `INSERT INTO contract_revisions(
          id, task_id, base_spec_version, origin, origin_ref, diff, state,
          created_by, channel, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        id,
        task.id,
        task.specVersion,
        input.origin,
        input.originRef ?? null,
        JSON.stringify(effectiveDiff),
        'pending',
        input.createdBy,
        input.channel,
        now,
        now,
      );

      writeTaskEvent(this.store, task, 'contract_revision.created', {
        revisionId: id,
        origin: input.origin,
        baseSpecVersion: task.specVersion,
      });

      return this.getRow(id);
    });
  }

  /** `contract_revision_update` (R19.1, R19.3). */
  update(input: { revisionId: string; diff: RevisionDiff }): ContractRevision {
    return this.store.tx(() => {
      const rev = this.getRow(input.revisionId);
      if (rev.state !== 'pending') {
        throw new RevisionError(409, 'revision_not_pending', { state: rev.state });
      }
      const task = this.task(rev.taskId);
      applyDiff(taskToSpec(task), input.diff);

      const now = this.now();
      this.store.sql(
        'UPDATE contract_revisions SET diff=?, updated_at=? WHERE id=?',
        JSON.stringify(input.diff),
        now,
        rev.id,
      );
      writeTaskEvent(this.store, task, 'contract_revision.updated', {
        revisionId: rev.id,
      });
      return this.getRow(rev.id);
    });
  }

  /** `contract_revision_get` (read-only, R19.4). */
  get(revisionId: string): {
    revision: ContractRevision;
    preview: RevisionPreview;
    previewDigest: string;
  } {
    const rev = this.getRow(revisionId);
    const task = this.task(rev.taskId);
    const preview = revisionPreview(task, rev, this.collectFacts(task.id));
    return {
      revision: rev,
      preview,
      previewDigest: previewDigest(preview),
    };
  }

  /** `contract_revision_confirm` (R19.4, R19.6, R19.7, R19.11, R19.12, R19.14, R19.16, R19.17, R19.19). */
  confirm(input: {
    revisionId: string;
    previewDigest: string;
    idempotencyKey: string;
    confirmedBy: string;
    confirmedVia: RevisionChannel;
    /** Optional hook to request stop via Core inside the same transaction. */
    requestStop?: (task: DraftTask, reuseExistingStop: boolean) => void;
  }): {
    revision: ContractRevision;
    plan: RevisionPlanResult;
    task: DraftTask;
  } {
    // Pre-check voided outside the main tx so the rejection event commits while throwing 409.
    const pre = this.getRow(input.revisionId);
    if (pre.state === 'voided') {
      const task = this.task(pre.taskId);
      this.store.tx(() => {
        writeTaskEvent(this.store, task, 'contract_revision.rejected', {
          revisionId: pre.id,
          reason: 'voided',
          terminalStatus: pre.voidedTerminalStatus,
        });
      });
      throw new RevisionError(409, 'revision_voided', {
        message: tr('任务已结束，这份修改已作废', 'Task has ended; this revision has been voided'),
        suggestedAction: {
          kind: 'create_related_task',
          fromTaskId: pre.taskId,
          diff: pre.diff,
        },
      });
    }

    return this.store.tx(() => {
      const rev = this.getRow(input.revisionId);
      const task = this.task(rev.taskId);

      // Idempotent repeat confirm with the same idempotencyKey.
      if (
        rev.confirmIdempotencyKey &&
        rev.confirmIdempotencyKey === input.idempotencyKey &&
        (rev.state === 'applying' || rev.state === 'applied')
      ) {
        const plan = revisionPlan(task, unconfirmedRuns(this.store, task.id), rev.diff);
        return { revision: rev, plan, task };
      }

      if (rev.state === 'cancelled' || rev.state === 'applied') {
        throw new RevisionError(409, 'revision_final', { state: rev.state });
      }
      if (rev.state === 'applying') {
        throw new RevisionError(409, 'revision_already_applying', { state: rev.state });
      }

      const facts = this.collectFacts(task.id);
      const preview = revisionPreview(task, rev, facts);
      const currentDigest = previewDigest(preview);
      const plan = preview.plan;

      if (plan.kind === 'reject_terminal') {
        throw new RevisionError(409, 'reject_terminal', {
          suggestedAction: plan.suggestedAction,
        });
      }
      if (plan.kind === 'reject_draft') {
        throw new RevisionError(409, 'reject_draft', {
          message: tr(
            '任务处于草稿状态，请直接编辑草稿',
            'Task is in draft status; please edit the draft directly',
          ),
        });
      }
      if (plan.kind === 'reject_stopping') {
        throw new RevisionError(409, 'reject_stopping', { reason: plan.reason });
      }
      if (currentDigest !== input.previewDigest) {
        throw new RevisionError(409, 'preview_changed', {
          message: tr(
            '预览已变化，请重新查看后确认',
            'Preview has changed; please review again before confirming',
          ),
          preview,
          previewDigest: currentDigest,
        });
      }
      if (rev.baseSpecVersion !== task.specVersion) {
        throw new RevisionError(409, 'spec_version_changed', {
          baseSpecVersion: rev.baseSpecVersion,
          currentSpecVersion: task.specVersion,
        });
      }

      const now = this.now();
      this.store.sql(
        `UPDATE contract_revisions
         SET confirmed_by=?, confirmed_via=?, confirmed_at=?, confirm_idempotency_key=?, updated_at=?
         WHERE id=?`,
        input.confirmedBy,
        input.confirmedVia,
        now,
        input.idempotencyKey,
        now,
        rev.id,
      );

      recordIntervention(this.store, {
        taskId: task.id,
        projectId: task.projectId,
        kind: 'contract_revision',
        phase: task.phase,
        causeRef: `revision:${rev.id}`,
        idempotencyKey: input.idempotencyKey,
        at: now,
      });

      writeTaskEvent(this.store, task, 'contract_revision.confirmed', {
        revisionId: rev.id,
        plan: plan.kind,
        confirmedBy: input.confirmedBy,
        confirmedVia: input.confirmedVia,
      });

      if (plan.kind === 'apply_now') {
        const applied = applyRevision(
          this.store,
          rev.id,
          { by: input.confirmedBy, via: input.confirmedVia },
          'apply_now',
          now,
          this.onQueued,
        );
        return { revision: applied.revision, plan, task: applied.task };
      }

      const runs = facts.unconfirmedRuns.length
        ? facts.unconfirmedRuns
        : task.activeRun
          ? [task.activeRun]
          : [];

      if (plan.kind === 'request_stop') {
        const stopRequestedAt = task.stopRequestedAt ?? now;
        this.store.sql(
          `UPDATE contract_revisions
           SET state='applying', stop_path='own_request', stop_status='requested',
               stop_requested_at=?, stop_run_ids=?, updated_at=?
           WHERE id=?`,
          stopRequestedAt,
          JSON.stringify(runs),
          now,
          rev.id,
        );
        if (input.requestStop) {
          input.requestStop(task, plan.reuseExistingStop);
        } else {
          this.defaultRequestStop(task, plan.reuseExistingStop, now);
        }
        return { revision: this.getRow(rev.id), plan, task: this.task(task.id) };
      }

      if (plan.kind === 'reuse_recovery_stop') {
        const stopRequestedAt = task.stopRequestedAt ?? now;
        this.store.sql(
          `UPDATE contract_revisions
           SET state='applying', stop_path='recovery', stop_status='requested',
               stop_requested_at=?, stop_run_ids=?, updated_at=?
           WHERE id=?`,
          stopRequestedAt,
          JSON.stringify(runs),
          now,
          rev.id,
        );
        // Do NOT create a new cancel Effect: reuse the recovery stop request.
        return { revision: this.getRow(rev.id), plan, task: this.task(task.id) };
      }

      // plan.kind === 'wait_retry'
      const stopRequestedAt = task.stopRequestedAt ?? now;
      this.store.sql(
        `UPDATE contract_revisions
         SET state='applying', stop_path='unconfirmed', stop_status='timed_out',
             stop_requested_at=?, stop_run_ids=?, updated_at=?
         WHERE id=?`,
        stopRequestedAt,
        JSON.stringify(runs),
        now,
        rev.id,
      );
      this.ensureStopUnconfirmedRequest(task, rev.id, runs);
      return { revision: this.getRow(rev.id), plan, task: this.task(task.id) };
    });
  }

  private defaultRequestStop(task: DraftTask, reuseExistingStop: boolean, now: number) {
    (task as unknown as { stopRequested: string | null }).stopRequested = 'contract_revision';
    task.stopRequestedAt = task.stopRequestedAt ?? now;
    task.version++;
    this.store.put('tasks', task.id, task);
    writeTaskEvent(this.store, task, 'stop.requested', { reason: 'contract_revision' });
    if (stopOperation(this.store, 'task:' + task.id, 'contract_revision')) return;
    if (!reuseExistingStop && task.activeRun) {
      const policy = this.store.get<Policy>('policies', task.projectId);
      const key = `cancel:${task.activeRun}`;
      const old = this.store.get<Effect>('effects', key);
      const effect: Effect = {
        key,
        generation: (old?.generation ?? 0) + 1,
        taskId: task.id,
        runId: task.activeRun,
        kind: 'cancel',
        expectedVersion: task.version,
        specVersion: task.specVersion,
        policyVersion: policy?.version ?? task.authorization.version,
        payload: { reason: 'contract_revision' },
        status: 'pending',
        tries: 0,
        maxTries: 2,
        nextAt: now,
        deadline: now + 60_000,
        error: null,
      };
      this.store.put('effects', key, effect);
    }
  }

  private openStopRequest(taskId: string, revisionId: string) {
    return this.store
      .all<InputRequest>('requests')
      .find(
        (r) =>
          r.taskId === taskId &&
          r.status === 'open' &&
          r.kind === 'revision_stop_unconfirmed' &&
          (r.meta?.revisionId === revisionId ||
            (r.meta?.revisionId == null && r.question.includes(revisionId))),
      );
  }

  private answerStopRequest(revision: ContractRevision, answer: 'retry_stop' | 'cancel_revision') {
    const request = this.openStopRequest(revision.taskId, revision.id);
    if (request) this.store.put('requests', request.id, { ...request, status: 'answered', answer });
  }

  private ensureStopUnconfirmedRequest(task: DraftTask, revisionId: string, runIds: string[]) {
    const existing = this.openStopRequest(task.id, revisionId);
    if (existing) return existing;
    const details = runIds.map((rid) => {
      const a = this.store.get<Attempt>('attempts', rid);
      return `- Attempt ${rid} (${a?.driver.name ?? 'unknown'}): stop unconfirmed`;
    });
    const req: InputRequest & { kind: string } = {
      id: randomUUID(),
      taskId: task.id,
      question: [
        tr(
          `契约修订 ${revisionId} 等待停写确认超时，工作区保持隔离。`,
          `Contract revision ${revisionId} timed out waiting for stop confirmation; workspace remains isolated.`,
        ),
        ...details,
        tr(
          '请选择：重试（重新发出停写确认请求）或 取消修改。',
          'Please choose: Retry (re-send stop confirmation request) or Cancel revision.',
        ),
      ].join('\n'),
      answer: null,
      status: 'open',
      specVersion: task.specVersion,
      kind: 'revision_stop_unconfirmed',
      meta: { revisionId },
    };
    this.store.put('requests', req.id, req);
    return req;
  }

  /**
   * `contract_revision_cancel` (R19.5, R19.10, R19.17, R19.18).
   * - pending: cancels immediately without intervention or task mutation.
   * - applying + stop_status='requested': throws 409 `revision_stop_in_progress` without writing ANY rows/events!
   * - applying + stop_status in ('timed_out', 'confirmed'): cancels with `cancel_reason='stop_timeout'`,
   *   records `unblock` intervention, keeps task WAITING_INPUT and changes stopRequested to 'wait'.
   */
  cancel(input: { revisionId: string; idempotencyKey?: string }): ContractRevision {
    const pre = this.getRow(input.revisionId);
    const now = this.now();

    if (pre.state === 'applying' && pre.stopStatus === 'requested') {
      const task = this.task(pre.taskId);
      const timeoutMs = task.stopConfirmTimeoutMs ?? 120_000;
      const elapsed = pre.stopRequestedAt ? Math.max(0, now - pre.stopRequestedAt) : 0;
      const retryAfterMs = Math.max(0, timeoutMs - elapsed);
      throw new RevisionError(409, 'revision_stop_in_progress', {
        message: tr(
          REVISION_STOP_IN_PROGRESS_MESSAGE,
          'Stop request has already been sent and cannot be withdrawn; once the revision is applied, you can create a new contract revision to revert it',
        ),
        retryAfterMs,
      });
    }

    return this.store.tx(() => {
      const rev = this.getRow(input.revisionId);
      const task = this.task(rev.taskId);

      if (rev.state === 'pending') {
        this.store.sql(
          `UPDATE contract_revisions
           SET state='cancelled', cancel_reason='user', cancelled_at=?, updated_at=?
           WHERE id=?`,
          now,
          now,
          rev.id,
        );
        writeTaskEvent(this.store, task, 'contract_revision.cancelled', {
          revisionId: rev.id,
          reason: 'user',
        });
        return this.getRow(rev.id);
      }

      if (
        rev.state === 'applying' &&
        (rev.stopStatus === 'timed_out' || rev.stopStatus === 'confirmed')
      ) {
        this.answerStopRequest(rev, 'cancel_revision');
        recordIntervention(this.store, {
          taskId: task.id,
          projectId: task.projectId,
          kind: 'unblock',
          phase: task.phase,
          causeRef: `revision:${rev.id}:cancel`,
          idempotencyKey: input.idempotencyKey ?? `revision_cancel:${rev.id}`,
          at: now,
        });
        this.store.sql(
          `UPDATE contract_revisions
           SET state='cancelled', cancel_reason='stop_timeout', cancelled_at=?, updated_at=?
           WHERE id=?`,
          now,
          now,
          rev.id,
        );
        if ((task.stopRequested as string | null) === 'contract_revision') {
          task.stopRequested = 'wait';
        }
        task.version++;
        this.store.put('tasks', task.id, task);
        writeTaskEvent(this.store, task, 'contract_revision.cancelled', {
          revisionId: rev.id,
          reason: 'stop_timeout',
        });
        return this.getRow(rev.id);
      }

      throw new RevisionError(409, 'revision_final', { state: rev.state });
    });
  }

  /**
   * `contract_revision_retry_stop` (R19.10, R19.17).
   * - If stop receipt already arrived late (`stop_status = 'confirmed'`) and no unconfirmed runs remain:
   *   applies the revision immediately in this transaction (WAITING_INPUT -> QUEUED).
   * - Otherwise: writes new cancel Effect(s) for unconfirmed runs, resets `stop_status = 'requested'`
   *   and `stop_requested_at = now` (re-entering the stop window where cancel returns 409).
   */
  retryStop(input: {
    revisionId: string;
    actor: { by: string; via: RevisionChannel };
    idempotencyKey?: string;
  }): { revision: ContractRevision; task: DraftTask; applied: boolean } {
    return this.store.tx(() => {
      const rev = this.getRow(input.revisionId);
      if (
        rev.state !== 'applying' ||
        (rev.stopStatus !== 'timed_out' && rev.stopStatus !== 'confirmed')
      ) {
        throw new RevisionError(409, 'retry_stop_not_allowed', {
          state: rev.state,
          stopStatus: rev.stopStatus,
        });
      }

      const task = this.task(rev.taskId);
      const now = this.now();

      recordIntervention(this.store, {
        taskId: task.id,
        projectId: task.projectId,
        kind: 'unblock',
        phase: task.phase,
        causeRef: `revision:${rev.id}:retry_stop`,
        idempotencyKey: input.idempotencyKey ?? `revision_retry_stop:${rev.id}:${now}`,
        at: now,
      });

      this.answerStopRequest(rev, 'retry_stop');
      const remaining = unconfirmedRuns(this.store, task.id);
      if (rev.stopStatus === 'confirmed' && remaining.length === 0) {
        const res = applyRevision(
          this.store,
          rev.id,
          { by: rev.confirmedBy ?? input.actor.by, via: rev.confirmedVia ?? input.actor.via },
          'waiting_retry_stopped',
          now,
          this.onQueued,
        );
        return { revision: res.revision, task: res.task, applied: true };
      }

      const policy = this.store.get<Policy>('policies', task.projectId);
      for (const runId of remaining) {
        if (activeOperation(this.store, 'task:' + task.id)?.id === runId) {
          stopOperation(this.store, 'task:' + task.id, 'contract_revision');
          continue;
        }
        const key = `cancel:${runId}:retry:${now}`;
        const effect: Effect = {
          key,
          generation: 1,
          taskId: task.id,
          runId,
          kind: 'cancel',
          expectedVersion: task.version,
          specVersion: task.specVersion,
          policyVersion: policy?.version ?? task.authorization.version,
          payload: { reason: 'contract_revision', revisionId: rev.id },
          status: 'pending',
          tries: 0,
          maxTries: 2,
          nextAt: now,
          deadline: now + 60_000,
          error: null,
        };
        this.store.put('effects', key, effect);
      }

      (task as unknown as { stopRequested: string | null }).stopRequested = 'contract_revision';
      task.stopRequestedAt = now;
      task.version++;
      this.store.put('tasks', task.id, task);

      this.store.sql(
        `UPDATE contract_revisions
         SET stop_status='requested', stop_requested_at=?, stop_run_ids=?, updated_at=?
         WHERE id=?`,
        now,
        JSON.stringify(remaining),
        now,
        rev.id,
      );

      writeTaskEvent(this.store, task, 'contract_revision.retry_stop', {
        revisionId: rev.id,
        runIds: remaining,
      });

      return { revision: this.getRow(rev.id), task: this.task(task.id), applied: false };
    });
  }

  /**
   * Called by `App.tick` every 10 seconds (R19.10):
   * Checks applying revisions in `stop_status = 'requested'` past `task.stopConfirmTimeoutMs` (default 120s).
   * Moves task to WAITING_INPUT, keeps ownership reserved, creates `revision_stop_unconfirmed` request.
   */
  checkStopTimeouts(now: number = this.now()): string[] {
    const rows = this.store.db
      .prepare(
        "SELECT * FROM contract_revisions WHERE state='applying' AND stop_status='requested'",
      )
      .all() as Record<string, unknown>[];

    const timedOut: string[] = [];
    for (const raw of rows) {
      const rev = rowToRevision(raw);
      const task = this.store.get<DraftTask>('tasks', rev.taskId);
      if (!task) continue;
      const timeoutMs = task.stopConfirmTimeoutMs ?? 120_000;
      const startedAt = rev.stopRequestedAt ?? rev.confirmedAt ?? rev.createdAt;
      if (now - startedAt <= timeoutMs) continue;

      this.store.tx(() => {
        const freshRev = this.getRow(rev.id);
        if (freshRev.state !== 'applying' || freshRev.stopStatus !== 'requested') return;
        const freshTask = this.task(rev.taskId);

        this.store.sql(
          `UPDATE contract_revisions
           SET stop_status='timed_out', updated_at=?
           WHERE id=?`,
          now,
          freshRev.id,
        );
        if (freshTask.status !== 'WAITING_INPUT') {
          freshTask.status = 'WAITING_INPUT';
          freshTask.statusChangedAt = now;
        }
        freshTask.version++;
        this.store.put('tasks', freshTask.id, freshTask);

        const runs = unconfirmedRuns(this.store, freshTask.id);
        this.ensureStopUnconfirmedRequest(freshTask, freshRev.id, runs);
        writeTaskEvent(this.store, freshTask, 'contract_revision.stop_timeout', {
          revisionId: freshRev.id,
          runIds: runs,
          waitedMs: now - startedAt,
        });
        timedOut.push(freshRev.id);
      });
    }
    return timedOut;
  }

  /**
   * Handles a late stop receipt arriving after timeout (R19.10):
   * Records `stop_status = 'confirmed'` and releases ownership, WITHOUT auto-applying the revision.
   */
  handleLateStopConfirmed(taskId: string, runId: string, now: number = this.now()): boolean {
    return this.store.tx(() => {
      const rev = this.openForTask(taskId);
      if (!rev || rev.state !== 'applying' || rev.stopStatus !== 'timed_out') return false;

      this.store.sql('DELETE FROM ownership WHERE run_id=?', runId);
      const a = this.store.get<Attempt>('attempts', runId);
      if (a && a.status !== 'stopped') {
        a.status = 'stopped';
        a.endedAt = now;
        a.outcome = 'contract_revision';
        this.store.put('attempts', runId, a);
      }
      const task = this.task(taskId);
      if (task.activeRun === runId) {
        task.activeRun = null;
        this.store.put('tasks', task.id, task);
      }

      if (unconfirmedRuns(this.store, taskId).length === 0) {
        this.store.sql(
          "UPDATE contract_revisions SET stop_status='confirmed', updated_at=? WHERE id=?",
          now,
          rev.id,
        );
        writeTaskEvent(this.store, task, 'contract_revision.stop_confirmed_late', {
          revisionId: rev.id,
          runId,
        });
      }
      return true;
    });
  }
}

import { realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { CertifyState } from '../agents/integrations.js';
import { taskExecution } from '../core/execution-view.js';
import { activeOperation, resourceHeldByAnother } from '../core/operations.js';
import { hash } from '../domain/hash.js';
import {
  CERTIFICATION_CAPABILITY,
  REQUIRED_CAPABILITIES,
  integrationEligible,
  integrationSignature,
} from '../domain/integration.js';
import { workspaceAllowed } from '../domain/policy.js';
import {
  Conflict,
  type Candidate,
  type CapabilityObservation,
  type CheckRun,
  type InputRequest,
  type Integration,
  type Pipeline,
  type Policy,
  type RecoveryHooks,
  type RecoveryIntent,
  type RecoveryWorkflow,
  type ResolveBinding,
  type RoleFingerprint,
  type Task,
} from '../domain/types.js';
import { allObservations, latestObservations } from '../store/observations.js';
import {
  pendingContinuations,
  readRecovery,
  recoveryEvidence,
  settleContinuation,
  type RecoveryRecord,
} from '../store/recovery.js';
import type { Store } from '../store/store.js';
import { createDependencyRecovery } from './recovery-dependencies.js';
import { routeBlock, type FullRoutingDecision } from './router.js';
import { previewRouting } from './routing-facts.js';

const digest = (value: unknown) => hash(JSON.stringify(value));

// Same question identity as todayRequestKey. The workflow has no dependency on the Web projection.
function originalRequest(store: Store, b: ResolveBinding, answered = false) {
  const request = store.get<InputRequest & { createdAt?: number }>('requests', b.requestId);
  if (
    !request ||
    request.id !== b.requestId ||
    request.taskId !== b.taskId ||
    request.specVersion !== b.specVersion ||
    request.status !== (answered ? 'answered' : 'open') ||
    request.answer !== (answered ? 'retry_routing' : null) ||
    (b.itemId !== 'task:' + b.taskId && b.itemId !== 'request:' + b.requestId)
  )
    return;
  const key = digest([
    b.projectId,
    b.taskId,
    b.itemId,
    'question',
    b.requestId,
    request.createdAt ?? 0,
    null,
  ]);
  if (digest([key, { ...request, status: 'open', answer: null }]) !== b.requestVersion) return;
  return request;
}

function matchingTask(store: Store, task: Task, b: ResolveBinding, p?: Pipeline) {
  if (
    task.id !== b.taskId ||
    task.projectId !== b.projectId ||
    task.specVersion !== b.specVersion ||
    task.inputSeq !== b.inputSeq ||
    task.activeRun ||
    task.stopRequested ||
    (p?.candidateId ?? null) !== b.candidateId ||
    (p && (p.id !== task.id || p.specVersion !== b.specVersion || p.inputSeq !== b.inputSeq)) ||
    !store.db
      .prepare("SELECT 1 FROM projects WHERE id=? AND lifecycle='active' AND repo_status='ok'")
      .get(b.projectId)
  )
    return false;
  if (!b.candidateId) return true;
  const c = store.get<Candidate>('candidates', b.candidateId);
  return (
    !!c &&
    c.id === b.candidateId &&
    c.taskId === task.id &&
    c.projectId === task.projectId &&
    c.specVersion === task.specVersion &&
    c.inputSeq === task.inputSeq &&
    c.policyVersion === b.policyVersion
  );
}

export function currentBinding(store: Store, b: ResolveBinding) {
  const t = store.get<Task>('tasks', b.taskId);
  const p = store.get<Pipeline>('pipelines', b.taskId);
  const policy = store.get<Policy>('policies', b.projectId);
  if (
    !t ||
    t.status !== 'WAITING_INPUT' ||
    t.phase !== b.phase ||
    t.version !== b.taskVersion ||
    !matchingTask(store, t, b, p) ||
    !originalRequest(store, b) ||
    (policy?.version ?? null) !== b.policyVersion ||
    (p &&
      (p.policyVersion !== b.policyVersion || !policy || !workspaceAllowed(policy, t.workspace))) ||
    (policy && (!policy.actions.includes('launch') || !policy.actions.includes('deliver'))) ||
    recoveryEvidence(store, t, p) !== b.evidenceVersion ||
    activeOperation(store, 'task:' + t.id) ||
    resourceHeldByAnother(store, { taskId: t.id, resource: 'workspace:' + t.workspace }) ||
    store.db
      .prepare('SELECT 1 FROM ownership WHERE task_id=? OR workspace=?')
      .get(t.id, t.workspace)
  )
    return false;
  const execution = taskExecution(store, t, false);
  return !execution || execution.stopConfirmed;
}

// Match the negative decision, including missing members of a team. The role that
// needed certification need not be the role about to launch.
function originalDecision(store: Store, intent: RecoveryIntent, answered = false) {
  const { binding: b, role } = intent;
  const request = originalRequest(store, b, answered);
  const m = request?.meta;
  if (
    !b.decisionId ||
    request?.kind !== 'blocker' ||
    m?.action !== 'retry_routing' ||
    (m.reason !== 'quota_limited' && m.reason !== 'no_eligible') ||
    m.decisionId !== b.decisionId ||
    m.phase !== b.phase ||
    m.inputSeq !== b.inputSeq ||
    m.candidateId !== b.candidateId ||
    (!answered && m.policyVersion !== store.get<Pipeline>('pipelines', b.taskId)?.policyVersion)
  )
    return false;
  const row = store.db
    .prepare(
      'SELECT id,phase,chosen_integration_id,input_digest,doc FROM routing_decisions WHERE task_id=? ORDER BY rowid DESC LIMIT 1',
    )
    .get(b.taskId);
  if (
    !row ||
    row.id !== b.decisionId ||
    row.phase !== b.phase ||
    row.chosen_integration_id !== null
  )
    return false;
  const decision = JSON.parse(String(row.doc)) as FullRoutingDecision;
  const task = decision.inputSnapshot?.task;
  if (
    decision.chosen !== null ||
    !task ||
    task.id !== b.taskId ||
    task.phase !== b.phase ||
    (task.specVersion !== undefined && task.specVersion !== b.specVersion) ||
    (task.candidateId ?? null) !== b.candidateId ||
    task.policyVersion !== m.policyVersion ||
    decision.inputDigest !== row.input_digest ||
    digest(decision.inputSnapshot) !== row.input_digest ||
    !decision.inputSnapshot.integrations.some((i) => i.id === role.integrationId)
  )
    return false;
  const gaps = Object.values(task.combinationExclusions ?? {});
  const expected =
    gaps.includes('no_independent_reviewer') ||
    (b.phase === 'REVIEW' && !gaps.includes('no_qa_author'))
      ? 'reviewer'
      : gaps.includes('no_qa_author') ||
          (b.phase === 'AUTHOR_TESTS' && !gaps.includes('no_developer'))
        ? 'qa_author'
        : 'developer';
  if (expected !== role.role) return false;
  const phaseRole =
    b.phase === 'REVIEW' ? 'reviewer' : b.phase === 'AUTHOR_TESTS' ? 'qa_author' : 'developer';
  if (role.role !== phaseRole) return true;
  const rejected = decision.candidates.find((c) => c.id === role.integrationId)?.rejected;
  return (
    !!rejected?.length &&
    !rejected.some((reason) =>
      [
        'pinned_role',
        'model_family',
        'same_harness',
        'below_min_independence',
        'author_session',
        'failed_this_attempt',
      ].includes(reason),
    )
  );
}

function attempt(store: Store, { attemptId, role }: RecoveryIntent) {
  const state = store.get<CertifyState>('service_meta', 'certify-attempt:' + attemptId);
  if (
    state?.attemptId !== attemptId ||
    state.integrationId !== role.integrationId ||
    state.roles.length !== 1 ||
    state.roles[0] !== role.role ||
    state.failedStep ||
    state.previous?.version !== role.version ||
    state.previous.fingerprint !== role.fingerprint ||
    !isDeepStrictEqual(state, store.get('service_meta', 'certify-status:' + role.integrationId))
  )
    return;
  return state;
}

function sameIdentity(obs: CapabilityObservation, config: Integration) {
  return obs.harnessVersion === config.version && obs.envFingerprint === config.fingerprint;
}

// A role probe has its own probeId. Reconstruct the exact ledger frontier selected
// by the owner, then require a single fresh probe from start through qualification.
function freshProbe(
  store: Store,
  intent: RecoveryIntent,
  config: Integration,
  latest: CapabilityObservation[],
) {
  const { role, observationVersion } = intent.role;
  const terminal = CERTIFICATION_CAPABILITY[role];
  const probeId = latest.find((o) => o.capability === terminal)?.certification?.probeId;
  if (!probeId) return false;
  const history = allObservations(store, config.id);
  const start = history.findIndex((o) => o.certification?.probeId === probeId);
  const first = history[start];
  if (
    !first ||
    first.capability !== terminal ||
    first.certification?.status !== 'started' ||
    first.result !== 'inconclusive' ||
    first.certification.stage !== 'prerequisite'
  )
    return false;
  const probe = history.slice(start);
  if (
    !probe.every(
      (o) =>
        sameIdentity(o, config) &&
        o.certification?.role === role &&
        o.certification.probeId === probeId &&
        (o === first || o.certification.status === 'passed'),
    )
  )
    return false;
  for (const capability of REQUIRED_CAPABILITIES[role]) {
    const current = latest.find((o) => o.capability === capability);
    if (!current) return false;
    // The QA probe may retain already verified shared execute/stop observations.
    if (role === 'qa_author' && capability !== terminal && !probe.some((o) => o.id === current.id))
      continue;
    if (
      current.certification?.probeId !== probeId ||
      current.certification.stage !== 'qualification' ||
      current.certification.status !== 'passed'
    )
      return false;
  }
  // A changed installation may append declarations and invalidate older passes
  // during registration, before the role probe starts.
  for (let i = start; i >= 0; i--) {
    const prior = new Map(history.slice(0, i).map((o) => [o.capability, o]));
    const sorted = [...prior.values()].sort((a, b) => (a.capability < b.capability ? -1 : 1));
    if (digest(sorted) === observationVersion) return true;
    const row = history[i - 1];
    if (
      !row ||
      !sameIdentity(row, config) ||
      row.result !== 'inconclusive' ||
      !(
        row.evidenceLevel === 'declared' ||
        row.evidenceRef === 'certify-attempt:' + intent.attemptId
      )
    )
      break;
  }
  return false;
}

function qualified(
  store: Store,
  intent: RecoveryIntent,
  state: CertifyState,
  expectedObservations?: string,
) {
  const { role } = intent;
  const config = store.get<Integration>('integrations', role.integrationId);
  if (
    !config ||
    state.status !== 'ready' ||
    !role.launcherFingerprint ||
    state.probed?.version !== config.version ||
    state.probed.fingerprint !== config.fingerprint ||
    state.observed?.version !== config.version ||
    state.observed.fingerprint !== config.fingerprint
  )
    return;
  const latest = latestObservations(store, config.id);
  if (!integrationEligible(config, role.role, latest)) return;
  try {
    // At selection the launcher was signed with the previously registered version.
    if (integrationSignature({ ...config, version: role.version }) !== role.launcherFingerprint)
      return;
  } catch {
    return;
  }
  const version = digest(latest);
  if (
    expectedObservations
      ? version !== expectedObservations
      : !freshProbe(store, intent, config, latest)
  )
    return;
  return version;
}

function liveRole(decision: FullRoutingDecision, role: RoleFingerprint) {
  const tool = decision.inputSnapshot.integrations.find((i) => i.id === role.integrationId);
  return (
    tool &&
    !tool.unavailable &&
    !tool.certificationBusy &&
    tool.quota !== 'limited' &&
    !tool.identityChanged
  );
}

// An automatic continuation is still revocable while waiting for a slot. Keep the
// ticket across restart. A missing authority provider must never grant permission.
const authority = new WeakMap<Store, RecoveryHooks>();
interface QueuedRecovery {
  taskId: string;
  ticket: string;
  observations: string;
  version: number;
  pipeline: boolean;
  evidence: string;
  baseline?: Pick<
    Pipeline,
    'baselineIds' | 'baselineCandidateId' | 'validationBase' | 'infraFailures'
  >;
}
const dispatchKey = (id: string) => 'recovery-dispatch:' + id;

function queuedEvidence(store: Store, task: Task, p?: Pipeline) {
  if (!p) {
    // The first scheduler pass may create a workspace and its policy. Keep the
    // original draft authorization independently bound across that initialization.
    return digest([
      task.authorization,
      store.db
        .prepare('SELECT doc FROM authorizations WHERE task_id=? AND spec_version=?')
        .get(task.id, task.specVersion),
    ]);
  }
  return recoveryEvidence(store, task, p);
}

// The first developer launch can span several scheduler turns. Only allow a
// baseline to be created or extended, never to replace previously bound checks.
function baselineCurrent(store: Store, p: Pipeline, before: QueuedRecovery['baseline']) {
  if (
    before &&
    ((before.validationBase && before.validationBase !== p.validationBase) ||
      (before.baselineCandidateId && before.baselineCandidateId !== p.baselineCandidateId) ||
      !before.baselineIds.every((id, i) => p.baselineIds[i] === id) ||
      Object.entries(before.infraFailures).some(([key, n]) => (p.infraFailures[key] ?? 0) < n))
  )
    return false;
  if (!p.baselineCandidateId)
    return !p.baselineIds.length && p.validationBase === before?.validationBase;
  const c = store.get<Candidate>('candidates', p.baselineCandidateId);
  return (
    !!c &&
    c.taskId === p.id &&
    c.purpose === 'baseline' &&
    c.base === p.validationBase &&
    p.baselineIds.length <= p.checks.length &&
    p.baselineIds.every((id) => {
      const check = store.get<CheckRun>('checks', id);
      return check?.taskId === p.id && check.candidateId === c.id;
    })
  );
}

function queuedBinding(store: Store, task: Task, b: ResolveBinding, q: QueuedRecovery) {
  const p = store.get<Pipeline>('pipelines', task.id);
  const policy = store.get<Policy>('policies', task.projectId);
  if (
    !matchingTask(store, task, b, p) ||
    task.status !== 'QUEUED' ||
    q.taskId !== task.id ||
    (p &&
      (!policy || p.policyVersion !== policy.version || !workspaceAllowed(policy, task.workspace)))
  )
    return false;
  const initialized = !q.pipeline && !!p;
  if (initialized) {
    if (
      b.phase !== 'PLAN' ||
      task.version !== q.version + 1 ||
      !(
        (task.phase === 'IMPLEMENT' && p.stage === 'develop') ||
        (task.phase === 'AUTHOR_TESTS' && p.stage === 'author_tests')
      )
    )
      return false;
  } else if (task.phase !== b.phase || task.version !== q.version || q.pipeline !== !!p)
    return false;
  if (
    (q.baseline || initialized) &&
    p?.stage === 'develop' &&
    !baselineCurrent(store, p, q.baseline)
  )
    return false;
  const original =
    p && q.baseline ? { ...p, ...q.baseline, validationBase: q.baseline.validationBase } : p;
  if (q.evidence !== queuedEvidence(store, task, q.pipeline ? original : undefined)) return false;
  if (q.pipeline) return true;
  if (!initialized || b.policyVersion !== null)
    return b.evidenceVersion === recoveryEvidence(store, task, undefined);
  // Only the first registered workspace of a previously unmaterialized draft.
  let root: string;
  try {
    root = realpathSync(dirname(task.workspace));
  } catch {
    return false;
  }
  return (
    !!policy &&
    policy.version === 1 &&
    policy.source === 'registered project execution authorized by scheduler' &&
    !policy.workspaces.length &&
    isDeepStrictEqual(policy.workspaceRoots, [root]) &&
    isDeepStrictEqual(policy.actions, ['launch', 'deliver'])
  );
}

function sameTarget(record: RecoveryRecord, intent: RecoveryIntent) {
  const { receipt: r } = record;
  const b = intent.binding;
  return (
    intent.continueAfterPass === true &&
    record.taskId === b.taskId &&
    r.action === 'reverify' &&
    r.attemptId === intent.attemptId &&
    r.projectId === b.projectId &&
    r.taskId === b.taskId &&
    r.itemId === b.itemId &&
    r.requestId === b.requestId
  );
}

export function recoveryDispatchCurrent(store: Store, task: Task): boolean {
  const q = store.get<QueuedRecovery>('submissions', dispatchKey(task.id));
  if (!q) return true;
  const record = readRecovery(store, q.ticket);
  const intent = record?.intent;
  if (
    !intent ||
    !record ||
    record.receipt.continuation !== 'requeued' ||
    !sameTarget(record, intent) ||
    !queuedBinding(store, task, intent.binding, q) ||
    !originalDecision(store, intent, true) ||
    !authority.get(store)?.current(intent)
  )
    return false;
  const state = attempt(store, intent);
  return !!(
    state &&
    qualified(store, intent, state, q.observations) &&
    liveRole(previewRouting(store, task), intent.role)
  );
}

export function finishRecoveryDispatch(store: Store, task: Task) {
  store.sql('DELETE FROM submissions WHERE id=?', dispatchKey(task.id));
}

function advanceOne(store: Store, hooks: RecoveryHooks, ticket: string) {
  const row = readRecovery(store, ticket);
  const intent = row?.intent;
  if (!row || row.receipt.continuation !== 'pending' || !intent?.continueAfterPass) return;
  const { binding: b, attemptId } = intent;
  const invalidate = () => settleContinuation(store, ticket, attemptId, 'invalidated');
  const state = attempt(store, intent);
  if (
    !state ||
    !sameTarget(row, intent) ||
    !currentBinding(store, b) ||
    !originalDecision(store, intent) ||
    !hooks.current(intent) ||
    store.db
      .prepare(
        "SELECT 1 FROM requests WHERE id<>? AND json_extract(doc,'$.taskId')=? AND json_extract(doc,'$.status')='open'",
      )
      .get(b.requestId, b.taskId)
  )
    return invalidate();
  if (state.status === 'certifying') return;
  const observations = qualified(store, intent, state);
  if (!observations) return invalidate();
  const task = store.get<Task>('tasks', b.taskId)!;
  const live = previewRouting(store, task);
  const reason = routeBlock(live);
  if (!liveRole(live, intent.role) || (reason && reason !== 'no_slot')) return invalidate();

  // tasks_resume rejects in-flight certification. Settle first, inside the very
  // same transaction, so a failed resume leaves both the request and intent intact.
  settleContinuation(store, ticket, attemptId, 'requeued');
  hooks.requeue(intent);
  const queued = store.get<Task>('tasks', b.taskId)!;
  const p = store.get<Pipeline>('pipelines', b.taskId);
  if (
    queued.status !== 'QUEUED' ||
    !originalRequest(store, b, true) ||
    !matchingTask(store, queued, b, p) ||
    queued.phase !== b.phase ||
    recoveryEvidence(store, queued, p) !== b.evidenceVersion
  )
    throw new Conflict('recovery did not requeue the original request');
  store.put('submissions', dispatchKey(b.taskId), {
    taskId: b.taskId,
    ticket,
    observations,
    version: queued.version,
    pipeline: !!p,
    evidence: queuedEvidence(store, queued, p),
    baseline:
      p?.stage === 'develop' && p.baselineIds.length < p.checks.length
        ? {
            baselineIds: p.baselineIds,
            baselineCandidateId: p.baselineCandidateId,
            validationBase: p.validationBase,
            infraFailures: p.infraFailures,
          }
        : undefined,
  } satisfies QueuedRecovery);
}

export function createRecoveryWorkflow(store: Store, hooks: RecoveryHooks): RecoveryWorkflow {
  authority.set(store, hooks);
  const dependency = createDependencyRecovery(store, hooks, (binding) =>
    currentBinding(store, binding),
  );
  return {
    preview: dependency.preview,
    decide: dependency.decide,
    advance() {
      if (store.inTransaction) return;
      const failures: unknown[] = [];
      for (const { receipt } of pendingContinuations(store)) {
        try {
          store.tx(() => advanceOne(store, hooks, receipt.ticket));
        } catch (error) {
          failures.push(error);
        }
      }
      dependency.advance();
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, 'recovery transactions failed');
    },
  };
}

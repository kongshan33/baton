import type { CertifyState } from '../agents/integrations.js';
import { hash } from '../domain/hash.js';
import type {
  InputRequest,
  Pipeline,
  Policy,
  RecoveryWorkflow,
  ResolveBinding,
  ResolveCommand,
  ResolveReceipt,
  ResolveTarget,
  Task,
} from '../domain/types.js';
import { readProjectRow } from '../projects/projects.js';
import {
  readRecovery,
  recordRecovery,
  recoveryEvidence,
  recoveryInFlight,
  recoveryTicket,
  type RecoveryRecord,
} from '../store/recovery.js';
import { routeBlock, type FullRoutingDecision } from '../workflow/router.js';
import { previewRouting } from '../workflow/routing-facts.js';
import type { App, RpcContext, RpcHandlerMap } from './app.js';
import { owner } from './auth.js';
import { recoveryRoles } from './fleet.js';
import { inboxItems } from './needs-you.js';
import { isCommandCenterUser } from './permissions.js';
import { boundStop, taskStopReceipt } from './task-stop.js';
import { todayRequestKey } from './today-shared.js';
import { ApiError, type ResolveAction } from './types.js';

type Args = Record<string, unknown>;
function stale(): never {
  throw new ApiError(409, 'original request changed', 'resolve_stale');
}
function id(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256)
    throw new ApiError(400, 'invalid recovery identifier');
  return value;
}
function target(a: Args): ResolveTarget {
  return {
    projectId: id(a.projectId),
    taskId: id(a.taskId),
    itemId: id(a.itemId),
    requestId: id(a.requestId),
  };
}
function command(a: Args): ResolveCommand {
  const common = { ...target(a), version: id(a.version), idempotencyKey: id(a.idempotencyKey) };
  const { action } = a;
  let result: ResolveCommand;
  if (action === 'reverify' && typeof a.continueAfterPass === 'boolean')
    result = { ...common, action, roleKey: id(a.roleKey), continueAfterPass: a.continueAfterPass };
  else if (action === 'retry_routing') result = { ...common, action };
  else if (action === 'approve_dependency' || action === 'reject_dependency')
    result = { ...common, action, previewDigest: id(a.previewDigest) };
  else throw new ApiError(400, 'invalid recovery command');
  if (Object.keys(a).some((k) => !Object.hasOwn(result, k)))
    throw new ApiError(400, 'unexpected recovery argument');
  return result;
}

export function resolveAction(
  app: Pick<App, 'store' | 'integrations' | 'draining'>,
  task: Task,
  ctx: RpcContext,
  t: ResolveTarget,
  workflow?: RecoveryWorkflow,
) {
  const { store } = app;
  const { projectId, taskId, itemId, requestId } = t;
  const item = inboxItems(store, { projectId, taskIds: [taskId] }, ctx.principal).find(
    (i) => i.itemId === itemId && i.requestId === requestId && i.taskId === taskId,
  );
  const request = store.get<InputRequest>('requests', requestId);
  if (
    !item ||
    !request ||
    request.status !== 'open' ||
    request.taskId !== task.id ||
    projectId !== task.projectId ||
    request.specVersion !== task.specVersion ||
    task.stopRequested === 'cancel'
  )
    stale();
  const pipeline = store.get<Pipeline>('pipelines', taskId);
  const candidateId = pipeline?.candidateId ?? null;
  const policyVersion = store.get<Policy>('policies', projectId)?.version ?? null;
  const decisionId = item.retry?.decisionId ?? null;
  let decision: FullRoutingDecision | undefined;
  if (decisionId) {
    const row = store.db
      .prepare(
        'SELECT id,phase,doc FROM routing_decisions WHERE task_id=? ORDER BY rowid DESC LIMIT 1',
      )
      .get(taskId);
    const meta = request.meta;
    if (
      !row ||
      row.id !== decisionId ||
      row.phase !== task.phase ||
      !meta ||
      task.phase !== meta.phase ||
      task.inputSeq !== meta.inputSeq ||
      candidateId !== meta.candidateId ||
      pipeline?.policyVersion !== meta.policyVersion ||
      (pipeline && pipeline.policyVersion !== policyVersion)
    )
      stale();
    decision = JSON.parse(String(row.doc)) as FullRoutingDecision;
    const original = decision.inputSnapshot?.task;
    if (
      decision.chosen !== null ||
      !original ||
      original.id !== taskId ||
      original.phase !== task.phase ||
      (original.specVersion !== undefined && original.specVersion !== task.specVersion) ||
      (original.candidateId ?? null) !== candidateId
    )
      stale();
  } else if (request.kind !== 'dependency_cache_missing') {
    throw new ApiError(409, 'use the dedicated request action', 'resolve_unsupported');
  }
  const requestVersion = hash(JSON.stringify([todayRequestKey(item).version, request]));
  const binding: ResolveBinding = {
    ...t,
    requestVersion,
    decisionId,
    phase: task.phase,
    taskVersion: task.version,
    specVersion: task.specVersion,
    inputSeq: task.inputSeq,
    candidateId,
    policyVersion,
    evidenceVersion: recoveryEvidence(store, task, pipeline),
  };
  const returnId = hash(
    JSON.stringify([
      ctx.principal.id,
      ctx.principal.generation ?? 0,
      requestVersion,
      decisionId,
      task.specVersion,
      candidateId,
    ]),
  );
  const stop = taskStopReceipt(store, task, false);
  const denied = ctx.principal.role !== 'owner' || !isCommandCenterUser(ctx) || !ctx.cookieSession;
  const blocked = denied
    ? 'owner_required'
    : app.draining
      ? 'service_draining'
      : task.status !== 'WAITING_INPUT' || stop.executionHeld || task.stopRequested
        ? 'stop_pending'
        : recoveryInFlight(store, taskId, requestId)
          ? 'certifying'
          : null;
  const live = decision && !denied ? previewRouting(store, task) : null;
  const reason = live && routeBlock(live);
  const canRetryRouting = !!live && !blocked && (!reason || reason === 'no_slot');
  const options =
    decision && !denied
      ? recoveryRoles(store, app.integrations, decision, !blocked && !canRetryRouting)
      : undefined;
  const roles = options ? [...options.values()].map((option) => option.view) : [];
  const dependency = !decision && !blocked && workflow ? workflow.preview(binding) : null;
  const result: ResolveAction = {
    ...t,
    kind: decision ? 'routing' : 'dependency',
    returnId,
    path: item.link,
    candidateId,
    version: hash(
      JSON.stringify([
        returnId,
        binding,
        roles,
        live?.inputDigest,
        blocked,
        dependency,
        !!workflow,
      ]),
    ),
    blockedBy: blocked ?? (!decision && !dependency ? 'preview_unavailable' : null),
    roles,
    canContinueAfterPass: !!workflow && roles.some((r) => r.canRetry),
    canRetryRouting,
    queueOnly: reason === 'no_slot',
    dependency,
  };
  return { result, options, binding };
}

function receipt(app: App, task: Task, record: RecoveryRecord, duplicate = false): ResolveReceipt {
  if (record.taskId !== task.id || record.receipt.projectId !== task.projectId) stale();
  const result = { ...record.receipt, duplicate };
  if (record.intent) {
    const { attemptId, role } = record.intent;
    const state = app.store.get<CertifyState>('service_meta', 'certify-attempt:' + attemptId);
    result.certification =
      state?.attemptId === attemptId &&
      state.integrationId === role.integrationId &&
      state.roles.length === 1 &&
      state.roles[0] === role.role
        ? state.status
        : 'unknown';
  }
  return result;
}

export function recoveryHandlers(app: App, workflow?: RecoveryWorkflow): RpcHandlerMap {
  const { store } = app;
  function scope(ctx: RpcContext, a: Args) {
    const p = ctx.principal;
    if (!isCommandCenterUser(ctx) || !ctx.cookieSession)
      throw new ApiError(403, 'command center session required');
    const task = app.task(p, id(a.taskId));
    if (task.projectId !== id(a.projectId)) throw new ApiError(403, 'task access denied');
    if (readProjectRow(store, task.projectId)?.lifecycle !== 'active')
      throw new ApiError(409, 'project unavailable');
    const actor = { id: p.id, generation: p.generation ?? 0 };
    return { task, actor, ticket: () => recoveryTicket(actor, id(a.idempotencyKey)) };
  }
  return {
    resolve_action_get: (ctx, a) => {
      const { task } = scope(ctx, a);
      const { result } = resolveAction(app, task, ctx, target(a), workflow);
      if (a.returnId !== undefined && a.returnId !== result.returnId) stale();
      return result;
    },
    resolve_receipt_get: (ctx, a) => {
      owner(ctx.principal);
      const { task, ticket } = scope(ctx, a);
      const row = readRecovery(store, ticket());
      if (!row) throw new ApiError(404, 'recovery receipt missing', 'receipt_missing');
      return receipt(app, task, row);
    },
    resolve_action_set: (ctx, a) => {
      owner(ctx.principal);
      const { task, actor, ticket: key } = scope(ctx, a);
      const cmd = command(a);
      const ticket = key();
      const digest = hash(JSON.stringify(cmd));
      const prior = readRecovery(store, ticket);
      if (prior) {
        if (prior.digest !== digest) throw new ApiError(409, 'recovery key reused', 'key_reused');
        return receipt(app, task, prior, true);
      }
      const t = target(a);
      const { result, options, binding } = resolveAction(app, task, ctx, t, workflow);
      if (result.version !== cmd.version || result.blockedBy) stale();
      const row: RecoveryRecord = {
        taskId: task.id,
        digest,
        receipt: {
          ...t,
          ticket,
          action: cmd.action,
          duplicate: false,
          attemptId: null,
          certification: 'none',
          continuation: 'none',
          dependency: 'none',
          buildJobId: null,
        },
      };
      if (cmd.action === 'reverify') {
        const option = options?.get(cmd.roleKey);
        if (!option?.view.canRetry || (cmd.continueAfterPass && !result.canContinueAfterPass))
          stale();
        const role = option.identity;
        app.integrations.recertify(role.integrationId, [role.role], false, (attemptId) => {
          row.intent = {
            actor,
            binding,
            attemptId,
            role,
            continueAfterPass: cmd.continueAfterPass,
          };
          row.receipt.attemptId = attemptId;
          row.receipt.continuation = cmd.continueAfterPass ? 'pending' : 'manual';
          recordRecovery(store, row);
        });
      } else {
        store.tx(() => {
          if (cmd.action === 'retry_routing') {
            if (!result.canRetryRouting) stale();
            app.dispatch(
              ctx.principal,
              'tasks_resume',
              { taskId: task.id, requestId: cmd.requestId },
              ctx.via,
              ctx.cookieSession,
            );
            row.receipt.continuation = 'requeued';
          } else {
            if (!workflow || !result.dependency || result.dependency.digest !== cmd.previewDigest)
              stale();
            const approve = cmd.action === 'approve_dependency';
            workflow.decide(binding, actor, ticket, cmd.previewDigest, approve);
            row.receipt.dependency = approve ? 'approved' : 'rejected';
          }
          recordRecovery(store, row);
        });
      }
      return receipt(app, task, row);
    },
    task_stop_get: (ctx, a) => {
      const { task, ticket } = scope(ctx, a);
      const manage = ctx.principal.role === 'owner';
      if (a.idempotencyKey === undefined) return taskStopReceipt(store, task, manage);
      owner(ctx.principal);
      return boundStop(store, task, manage, ticket());
    },
    task_stop_request: (ctx, a) => {
      owner(ctx.principal);
      if (
        Object.keys(a).some(
          (k) => !['projectId', 'taskId', 'version', 'idempotencyKey'].includes(k),
        )
      )
        throw new ApiError(400, 'unexpected stop argument');
      const { task, ticket } = scope(ctx, a);
      return boundStop(store, task, true, ticket(), id(a.version), () =>
        app.withCore(task.projectId, (core) => {
          core.cancel(task.id);
          return core.task(task.id);
        }),
      );
    },
  };
}

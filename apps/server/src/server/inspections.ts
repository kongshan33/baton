import { randomUUID } from 'node:crypto';
import { inspectionInput } from '../workflow/inspection.js';
import { assertLinkedRepair, createLinkedRepair, repairReason } from '../workflow/linked-repair.js';
import { Registry } from '../agents/registry.js';
import { DEFAULT_PROJECT_MAX_PARALLEL, Scheduler } from '../workflow/scheduler.js';
import { checkSetGate, checkSetState } from '../checks/sets.js';
import { hash } from '../domain/hash.js';
import {
  Conflict,
  isInspectionId,
  type InspectionAdmission,
  type InspectionPlan,
  type InspectionProvider,
  type InspectionRecord,
  type InspectionSelection,
  type InspectionWorkspace,
  type LinkedRepairInput,
  type Task,
  type Policy,
} from '../domain/types.js';
import { isProjectSchedulable } from '../projects/projects.js';
import {
  cancelInspection,
  prepareInspection,
  queueInspection,
  readInspection,
  snapshotDigest,
} from '../store/inspections.js';
import type { App, RpcContext, RpcHandlerMap } from './app.js';
import { Auth, owner } from './auth.js';
import { channelOf, isCommandCenterUser } from './permissions.js';
import {
  ApiError,
  type InspectionReceipt,
  type InspectionSources,
  type InspectionView,
  type Principal,
} from './types.js';

type Args = Record<string, unknown>;
const digest = (s: unknown) => hash(JSON.stringify(s));
function field(v: unknown) {
  if (typeof v !== 'string' || !v || v !== v.trim() || v.length > 512 || /[\0-\x1f\x7f]/.test(v))
    throw new ApiError(400, 'invalid inspection field');
  return v;
}
function branch(value: unknown) {
  const s = field(value);
  if (
    /^(?:-|refs\/|HEAD$|@$)|[ ~^:?*[\]\\]|\.\.|@\{|\.$/.test(s) ||
    s.split('/').some((part) => !part || part.startsWith('.') || part.endsWith('.lock'))
  )
    throw new ApiError(400, 'expected local short branch name');
  return s;
}
function choices(value: unknown): InspectionWorkspace {
  const bad = (): never => {
    throw new ApiError(400, 'invalid workspace choices');
  };
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2) return bad();
  const { head, entries } = value as InspectionWorkspace;
  if (!Array.isArray(entries) || !entries.length || entries.length > 2048) return bad();
  const paths = new Set<string>();
  return {
    head: field(head),
    entries: entries
      .map((entry) => {
        if (!entry || typeof entry !== 'object' || Object.keys(entry).length !== 3) return bad();
        const { path, version, digest } = entry;
        if (
          typeof path !== 'string' ||
          !path ||
          Buffer.byteLength(path) > 2048 ||
          !['index', 'worktree', 'untracked'].includes(version) ||
          paths.has(path)
        )
          return bad();
        paths.add(path);
        return { path, version, digest: field(digest) };
      })
      .sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path))),
  };
}
function stale(): never {
  throw new ApiError(409, 'inspection changed, select the source again', 'inspection_stale');
}
function unavailable(): never {
  throw new ApiError(409, 'inspection unavailable', 'inspection_unavailable');
}

// Even methods that derive the current candidate or queue head must reject mixed targets.
export function guardInspectionTarget(method: string, args: Args) {
  if (method.startsWith('inspection_') || method === 'today_view_set') return;
  if (args.intent === 'inspect' || (args.intent === 'repair' && method !== 'tasks_draft_start'))
    throw new ApiError(409, 'unsupported draft intent', 'intent_unavailable');
  const seen = new Set<object>();
  const pending: unknown[] = [args];
  while (pending.length) {
    const value = pending.pop();
    if (!value || typeof value !== 'object' || seen.has(value)) continue;
    seen.add(value);
    for (const [key, field] of Object.entries(value)) {
      if (
        /^(?:inspection|inspectionId|sourceInspectionId|snapshotDigest)$/i.test(key) ||
        (/(?:id|ids|target|locator|key)$/i.test(key) &&
          (Array.isArray(field) ? field.some(isInspectionId) : isInspectionId(field)))
      )
        throw new ApiError(409, 'inspection cannot authorize delivery', 'inspection_read_only');
      if (field && typeof field === 'object') pending.push(field);
    }
  }
}

export function bindInspections(app: App, provider?: InspectionProvider) {
  const { store } = app,
    auth = new Auth(app.directory);
  function scope(ctx: RpcContext, a: Args, fields: string[]) {
    const p = ctx.principal;
    owner(p);
    if (!ctx.cookieSession || !isCommandCenterUser(ctx) || channelOf(p) !== 'local' || p.taskIds)
      throw new ApiError(403, 'inspection requires a project owner Web session');
    if (Object.keys(a).some((k) => k !== 'projectId' && !fields.includes(k)))
      throw new ApiError(400, 'unsupported inspection argument');
    const projectId = field(a.projectId);
    app.project(p, projectId);
    return { projectId, actor: { id: p.id, generation: p.generation ?? 0 } };
  }
  function configured(plan: InspectionPlan) {
    const { projectId } = plan;
    const state = checkSetState(store, projectId);
    const policy = store.get<Policy>('policies', projectId);
    if (
      !isProjectSchedulable(store, projectId) ||
      (policy && !policy.actions.includes('launch')) ||
      (policy?.version ?? null) !== plan.policyVersion ||
      !checkSetGate(state).ok ||
      state.currentVersion !== plan.checkSetVersion
    )
      return false;
    const ids = new Set(
      store.db
        .prepare('SELECT id FROM check_set_items WHERE project_id=? AND version=?')
        .all(projectId, plan.checkSetVersion)
        .map((row) => String(row.id)),
    );
    return plan.checks.length > 0 && plan.checks.every((c) => ids.delete(c.id)) && !ids.size;
  }
  function planFor(projectId: string, selection: InspectionSelection) {
    const { baseBranch, sourceBranch, workspace } = selection;
    if (
      !provider ||
      app.draining ||
      !store.hasInspections ||
      !isProjectSchedulable(store, projectId)
    )
      unavailable();
    if (workspace && (!provider.selectionOptions || baseBranch !== sourceBranch)) unavailable();
    const plan = provider.plan(projectId, selection);
    const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
    if (
      plan.kind !== (workspace ? 'selection' : 'commit') ||
      !!plan.selection !== !!workspace ||
      (workspace &&
        (plan.base.commit !== workspace.head ||
          plan.source.commit !== workspace.head ||
          plan.review !== null ||
          plan.authors.status !== 'unknown' ||
          digest(inspectionInput(plan).workspace) !== digest(workspace))) ||
      !plan.offline ||
      plan.projectId !== projectId ||
      plan.base.branch !== baseBranch ||
      plan.source.branch !== sourceBranch ||
      !plan.files.length ||
      !/^[a-f0-9]{64}$/.test(plan.repositoryDigest) ||
      ![plan.base, plan.source].every((c) => oid.test(c.commit) && oid.test(c.tree)) ||
      !configured(plan)
    )
      unavailable();
    return plan;
  }
  function read(projectId: string, id: unknown) {
    const r = readInspection(store, field(id));
    if (!r || r.projectId !== projectId) throw new ApiError(404, 'inspection missing');
    return r;
  }
  function ticketFor({ actor, projectId }: ReturnType<typeof scope>, a: Args) {
    return digest([actor, projectId, field(a.idempotencyKey)]);
  }
  function previous(ticket: string) {
    return store.db
      .prepare('SELECT digest,receipt FROM inspection_commands WHERE ticket=?')
      .get(ticket);
  }
  function write(
    ctx: RpcContext,
    a: Args,
    command: InspectionReceipt['command'],
  ): InspectionReceipt {
    const prepare = command === 'prepare';
    const target = scope(ctx, a, [
      'idempotencyKey',
      ...(prepare
        ? ['baseBranch', 'sourceBranch', 'workspace']
        : ['inspectionId', 'version', 'snapshotDigest']),
    ]);
    const { actor, projectId } = target;
    if (!store.hasInspections) unavailable();
    const ticket = ticketFor(target, a);
    const workspace = prepare && Object.hasOwn(a, 'workspace') ? choices(a.workspace) : undefined;
    const input = digest([
      command,
      ...(prepare
        ? [branch(a.baseBranch), branch(a.sourceBranch), ...(workspace ? [workspace] : [])]
        : [field(a.inspectionId), a.version, field(a.snapshotDigest)]),
    ]);
    try {
      return store.tx(() => {
        const old = previous(ticket);
        if (old) {
          if (old.digest !== input)
            throw new ApiError(409, 'inspection key reused', 'inspection_key_reused');
          return { ...JSON.parse(String(old.receipt)), duplicate: true };
        }
        let record: InspectionRecord;
        if (prepare) {
          const plan = planFor(projectId, {
            baseBranch: branch(a.baseBranch),
            sourceBranch: branch(a.sourceBranch),
            ...(workspace ? { workspace } : {}),
          });
          record = prepareInspection(store, actor, plan);
        } else {
          const r = read(projectId, a.inspectionId);
          if (r.version !== a.version || r.snapshotDigest !== a.snapshotDigest || !r.plan) stale();
          if (command === 'cancel') record = cancelInspection(store, r.inspectionId, actor.id);
          else {
            if (r.actor.id !== actor.id || r.actor.generation !== actor.generation)
              throw new ApiError(403, 'original owner required');
            if (r.state !== 'awaiting_confirmation' || provider?.freshness(r) !== 'current')
              stale();
            const current = planFor(projectId, inspectionInput(r.plan));
            if (snapshotDigest(current) !== r.snapshotDigest) stale();
            record = queueInspection(store, r);
          }
        }
        const { inspectionId, version, operationId } = record;
        const receipt = {
          command,
          inspectionId,
          projectId,
          version,
          operationId,
          duplicate: false,
        };
        store.sql(
          'INSERT INTO inspection_commands(ticket,inspection_id,digest,receipt) VALUES(?,?,?,?)',
          ticket,
          inspectionId,
          input,
          JSON.stringify(receipt),
        );
        return receipt;
      });
    } catch (e) {
      if (e instanceof Conflict) throw new ApiError(409, e.message, 'inspection_conflict');
      throw e;
    }
  }

  function repairSource(task: Task, principal?: Principal) {
    if (!task.linkedRepair || !provider || app.draining) unavailable();
    const r = read(task.projectId, task.linkedRepair.sourceInspectionId);
    const user = principal ?? auth.recoveryOwner(r.actor, task.projectId);
    if (
      !user ||
      user.role !== 'owner' ||
      user.taskIds ||
      channelOf(user) !== 'local' ||
      user.id !== r.actor.id ||
      (user.generation ?? 0) !== r.actor.generation
    )
      throw new ApiError(403, 'original owner required');
    if (!r.plan || !isProjectSchedulable(store, task.projectId)) stale();
    try {
      assertLinkedRepair(store, task, r);
    } catch {
      stale();
    }
    return r.plan;
  }
  function draftRepairReason(task: Task, user: Principal) {
    try {
      repairSource(task, user);
      return null;
    } catch {
      return '修复来源、目标、归属或授权已变化，请重新选择并确认';
    }
  }

  const handlers: RpcHandlerMap = {
    inspection_sources: (ctx, a): InspectionSources => {
      const { projectId } = scope(ctx, a, []);
      const available =
        !!provider &&
        store.hasInspections &&
        !app.draining &&
        isProjectSchedulable(store, projectId);
      const options = available ? provider.sources(projectId) : { branches: [], defaultBase: null };
      return {
        ...options,
        projectId,
        available,
        reason: available ? null : 'inspection_unavailable',
        selectionEnabled: available && !!provider.selectionOptions,
        repairEnabled: available,
      };
    },
    inspection_selection_options: (ctx, a) => {
      const { projectId } = scope(ctx, a, []);
      if (
        !provider?.selectionOptions ||
        !store.hasInspections ||
        app.draining ||
        !isProjectSchedulable(store, projectId)
      )
        unavailable();
      try {
        return provider.selectionOptions(projectId);
      } catch {
        unavailable();
      }
    },
    inspection_repair_draft: (ctx, a) => {
      const { projectId, actor } = scope(ctx, a, [
        'sourceInspectionId',
        'version',
        'snapshotDigest',
        'reportVersion',
        'inputId',
        'goal',
        'additionalPaths',
        'acceptance',
        'failure',
      ]);
      if (
        !provider ||
        !store.hasInspections ||
        app.draining ||
        !isProjectSchedulable(store, projectId)
      )
        unavailable();
      try {
        return store.tx(() => {
          const r = read(projectId, a.sourceInspectionId);
          if (r.actor.id !== actor.id || r.actor.generation !== actor.generation)
            throw new ApiError(403, 'original owner required');
          const input = a as unknown as LinkedRepairInput;
          return createLinkedRepair(store, r, input, (scopePaths) => {
            if (provider.freshness(r) !== 'current') stale();
            const task = app.contracts.submitDraft({
              projectId,
              sourceId: actor.id,
              inputId: randomUUID(),
              manual: true,
              goal: input.goal,
              scopePaths,
              acceptance: input.acceptance,
            });
            app.emit(projectId, 'task.submitted', { taskId: task.id, parentId: null }, task.id);
            return task;
          });
        });
      } catch (error) {
        if (error instanceof Conflict) throw new ApiError(409, error.message, 'repair_unavailable');
        throw error;
      }
    },
    inspection_prepare: (ctx, a) => write(ctx, a, 'prepare'),
    inspection_start: (ctx, a) => write(ctx, a, 'start'),
    inspection_cancel: (ctx, a) => write(ctx, a, 'cancel'),
    inspection_receipt_get: (ctx, a): InspectionReceipt => {
      const target = scope(ctx, a, ['idempotencyKey']);
      if (!store.hasInspections) unavailable();
      const receipt = previous(ticketFor(target, a));
      if (!receipt) throw new ApiError(404, 'inspection receipt missing', 'receipt_missing');
      return JSON.parse(String(receipt.receipt));
    },
    inspection_get: (ctx, a): InspectionView => {
      const { projectId, actor } = scope(ctx, a, ['inspectionId', 'reportVersion']);
      const r = read(projectId, a.inspectionId);
      if (a.reportVersion !== undefined && field(a.reportVersion) !== r.reportVersion) stale();
      const { actor: original, ...view } = r;
      const op = r.operationId
        ? store.db
            .prepare(
              "SELECT state,cancel_by FROM operations WHERE id=? AND inspection_id=? AND state IN ('pending','running','unknown')",
            )
            .get(r.operationId, r.inspectionId)
        : undefined;
      const stopRequested = !!op && op.cancel_by !== null;
      let freshness: InspectionView['freshness'] = 'unknown';
      if (r.plan && provider)
        try {
          freshness = provider.freshness(r);
        } catch {
          /* Historical reports survive missing sources. */
        }
      let reason: string | null = '检查来源不可用或已变化，请重新选择';
      if (
        !app.draining &&
        freshness === 'current' &&
        isProjectSchedulable(store, projectId) &&
        original.id === actor.id &&
        original.generation === actor.generation
      )
        reason = repairReason(store, r);
      return {
        ...view,
        readOnly: true,
        freshness,
        execution: op ? (op.state as InspectionView['execution']) : null,
        stopRequested,
        canStart:
          !app.draining &&
          r.state === 'awaiting_confirmation' &&
          original.id === actor.id &&
          original.generation === actor.generation &&
          freshness === 'current' &&
          !!r.plan &&
          configured(r.plan),
        canCancel: !stopRequested && (r.state === 'awaiting_confirmation' || !!op),
        canRepair: reason === null,
        repairReason: reason,
        canDeliver: false,
      };
    },
  };
  function advance(blocked: ReadonlySet<string>) {
    const admit: InspectionAdmission = (r) => {
      if (app.draining || blocked.has(r.projectId)) return 'wait';
      if (!r.plan || !configured(r.plan)) return 'denied';
      try {
        if (!auth.recoveryOwner(r.actor, r.projectId) || provider?.freshness(r) !== 'current')
          return 'denied';
        const integrations = new Registry(store).routingSnapshot();
        const snapshot = new Scheduler(store).snapshot(integrations);
        const project = snapshot.projects[r.projectId];
        const running = snapshot.runningTasks.filter((t) => t.projectId === r.projectId).length;
        if (
          running + (project.inspections ?? 0) >=
          (project.maxParallel ?? DEFAULT_PROJECT_MAX_PARALLEL)
        )
          return 'wait';
        const reviewer = r.plan.review;
        if (reviewer) {
          const i = integrations.find((i) => i.id === reviewer.integrationId);
          if (
            !i ||
            !i.reviewerVerified ||
            i.unavailable ||
            i.identityChanged ||
            i.quota === 'limited' ||
            i.fingerprint !== reviewer.fingerprint ||
            (i.modelFamily ?? 'unknown') !== reviewer.family
          )
            return 'denied';
          if (i.certificationBusy || i.activeRuns >= i.maxConcurrency) return 'wait';
        }
        return snapshotDigest(planFor(r.projectId, inspectionInput(r.plan))) === r.snapshotDigest
          ? 'ready'
          : 'denied';
      } catch {
        return 'denied';
      }
    };
    provider?.advance(app.draining, admit);
  }
  return { handlers, advance, repairSource, draftRepairReason, drain: () => provider?.drain() };
}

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
function stale(): never {
  throw new ApiError(409, 'inspection changed, select the source again', 'inspection_stale');
}
function unavailable(): never {
  throw new ApiError(409, 'fixed commit inspection unavailable', 'inspection_unavailable');
}

// Even methods that derive the current candidate or queue head must reject mixed targets.
export function guardInspectionTarget(method: string, args: Args) {
  if (method.startsWith('inspection_') || method === 'today_view_set') return;
  if (args.intent === 'inspect' || args.intent === 'repair')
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
  function planFor(projectId: string, baseBranch: string, sourceBranch: string) {
    if (
      !provider ||
      app.draining ||
      !store.hasInspections ||
      !isProjectSchedulable(store, projectId)
    )
      unavailable();
    const plan = provider.plan(projectId, { baseBranch, sourceBranch });
    const oid = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
    if (
      plan.kind !== 'commit' ||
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
      ...(prepare ? ['baseBranch', 'sourceBranch'] : ['inspectionId', 'version', 'snapshotDigest']),
    ]);
    const { actor, projectId } = target;
    if (!store.hasInspections) unavailable();
    const ticket = ticketFor(target, a);
    const input = digest([
      command,
      ...(prepare
        ? [branch(a.baseBranch), branch(a.sourceBranch)]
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
          const plan = planFor(projectId, branch(a.baseBranch), branch(a.sourceBranch));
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
            const current = planFor(projectId, r.plan.base.branch, r.plan.source.branch);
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
        selectionEnabled: false,
        repairEnabled: false,
      };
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
        canRepair: false,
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
        return snapshotDigest(planFor(r.projectId, r.plan.base.branch, r.plan.source.branch)) ===
          r.snapshotDigest
          ? 'ready'
          : 'denied';
      } catch {
        return 'denied';
      }
    };
    provider?.advance(app.draining, admit);
  }
  return { handlers, advance, drain: () => provider?.drain() };
}

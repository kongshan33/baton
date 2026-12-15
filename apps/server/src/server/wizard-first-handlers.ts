import { randomUUID } from 'node:crypto';
import { hash } from '../domain/hash.js';
import {
  isInspectionId,
  type LinkedRepairReceipt,
  type Task,
  type WizardCheckpoint,
  type WizardFirstDestination,
} from '../domain/types.js';
import { readProjectRow } from '../projects/projects.js';
import {
  decodeWizardCheckpoint,
  readWizardCheckpoint,
  validFirstInput,
  wizardCheckpointKey,
  wizardReceiptKey,
} from '../store/wizard-first.js';
import type { App, RpcContext, RpcHandlerMap } from './app.js';
import { owner, projectAccess } from './auth.js';
import { channelOf, identityOf, isCommandCenterUser } from './permissions.js';
import {
  ApiError,
  type InspectionReceipt,
  type InspectionSources,
  type InspectionView,
  type Principal,
  type WizardFirstCommand,
  type WizardFirstReceipt,
} from './types.js';
import { wizardFirstView, type FirstGoalFacts } from './wizard-first.js';

type Args = Record<string, unknown>;
type Receipt = WizardFirstReceipt | InspectionReceipt | LinkedRepairReceipt;

function inaccessible(preparation: FirstGoalFacts['preparation']) {
  return preparation?.requirements.some(
    (r) => r.code === 'repo_unavailable' || r.code === 'offline_read_unavailable',
  );
}

function invalid(): never {
  throw new ApiError(400, 'invalid first goal request', 'wizard_first_invalid');
}
function changed(): never {
  throw new ApiError(409, 'reload the original goal and current setup', 'wizard_first_changed');
}
function identifier(value: unknown, limit = 200): string {
  if (
    typeof value !== 'string' ||
    !value ||
    value !== value.trim() ||
    value.length > limit ||
    /[\0-\x1f\x7f]/.test(value) ||
    isInspectionId(value)
  )
    invalid();
  return value;
}
function record(value: unknown): value is Args {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function fields(args: Args, names: string[]) {
  if (Object.keys(args).length !== names.length || names.some((k) => !Object.hasOwn(args, k)))
    invalid();
}
function revision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid();
  return value;
}
function digest(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) invalid();
  return value;
}
function firstCommand(a: Args): WizardFirstCommand {
  const common = {
    projectId: identifier(a.projectId),
    expectedRevision: revision(a.expectedRevision),
    idempotencyKey: identifier(a.idempotencyKey),
  };
  const action = a.action;
  if (action === 'save' || action === 'skip') {
    fields(a, [...Object.keys(common), 'action', 'input']);
    if (!validFirstInput(a.input)) invalid();
    return { ...common, action, input: a.input };
  }
  if (action !== 'activate' && action !== 'continue') invalid();
  fields(a, [...Object.keys(common), 'action', 'preparationDigest']);
  return { ...common, action, preparationDigest: digest(a.preparationDigest) };
}

// Object key order may change across HTTP retries. Keep array order and never journal raw inputs.
function fingerprint(method: string, args: Args) {
  return hash(
    JSON.stringify([method, args], (_key, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((k) => [k, value[k]]),
          )
        : value,
    ),
  );
}

/** One owner-scoped checkpoint per project. No calls through this module start execution. */
export function withFirstGoal(
  app: App,
  inspections: RpcHandlerMap,
  loadDraft: (task: Task, principal: Principal) => FirstGoalFacts['draft'],
): RpcHandlerMap {
  const { store, wizard } = app;
  function scope(ctx: RpcContext, id: unknown) {
    const p = ctx.principal;
    owner(p);
    if (!ctx.cookieSession || !isCommandCenterUser(ctx) || channelOf(p) !== 'local' || p.taskIds)
      throw new ApiError(403, 'local project owner Web session required');
    const projectId = identifier(id);
    projectAccess(p, projectId);
    const row = readProjectRow(store, projectId);
    if (
      !row ||
      (row.lifecycle !== 'importing' && row.lifecycle !== 'active') ||
      (row.lifecycle === 'importing' &&
        !store.db.prepare('SELECT 1 FROM import_wizards WHERE project_id=?').get(projectId))
    )
      throw new ApiError(404, 'wizard unavailable', 'wizard_missing');
    return projectId;
  }

  function get(ctx: RpcContext, args: Args) {
    const { principal } = ctx;
    const projectId = scope(ctx, args.projectId);
    fields(args, ['projectId']);
    const saved = readWizardCheckpoint(store, projectId, principal.id);
    const goal = saved.checkpoint;
    const facts: FirstGoalFacts = {
      projectId,
      saved,
      preparation: goal ? wizard.firstPreparation(projectId, goal.intent) : null,
    };
    const target = goal?.destination;
    // Do not fall through to the ordinary Git readers for a moved checkout,
    // a partial clone or a process with repository overrides.
    if (target && inaccessible(facts.preparation)) return wizardFirstView(facts);
    if (target?.kind === 'draft') {
      const task = app.task(principal, target.taskId);
      if (task.projectId !== projectId) changed();
      facts.draft = loadDraft(task, principal);
    } else if (target) {
      if (target.kind === 'inspection')
        facts.inspection = inspections.inspection_get(ctx, {
          projectId,
          inspectionId: target.inspectionId,
        }) as InspectionView;
      try {
        facts.sources = inspections.inspection_sources(ctx, { projectId }) as InspectionSources;
      } catch (err) {
        if (err instanceof ApiError && err.status === 403) throw err;
        // An inaccessible repository leaves the saved goal and existing report readable.
      }
    }
    // Project-level discovery cannot see which source this owner chose. Fill only
    // presentation rows here. The digest still binds the project, and inspection
    // writes validate the exact snapshot or report inside the same transaction.
    const { inspection, draft, preparation } = facts;
    if (preparation && (inspection || draft?.task.linkedRepair)) {
      const linked = draft?.repairReason === null && !!draft.task.linkedRepair;
      const current = inspection?.freshness === 'current' || linked;
      for (const row of preparation.requirements) {
        if (row.kind === 'source') {
          row.state = current ? 'ready' : 'changed';
          row.code = current ? 'source_current' : 'source_changed';
          row.text = current ? '已核对本次改动快照。' : '无法核实原快照，请返回原检查查看。';
        } else if (row.kind === 'authors' && (linked || inspection?.canRepair)) {
          row.state = 'ready';
          row.code = 'authors_verified';
          row.text = '已核实固定提交与原作者，修复仍需单独确认。';
        }
      }
    }
    const view = wizardFirstView(facts);
    if (app.draining)
      return {
        ...view,
        canFill: false,
        canChooseChanges: false,
        canInspect: false,
        canStart: false,
      };
    return view;
  }

  function once(
    ctx: RpcContext,
    args: Args,
    key: string,
    expected: number,
    update: (
      projectId: string,
      current: WizardCheckpoint | null,
    ) => { next: WizardCheckpoint; receipt: Receipt },
  ) {
    if (app.draining) throw new ApiError(409, 'service is draining');
    const p = ctx.principal;
    return store.tx(() => {
      const projectId = scope(ctx, args.projectId);
      const ticket = wizardReceiptKey(projectId, p.id, p.generation ?? 0, key);
      const request = fingerprint(ctx.method, args);
      const prior = store.get<{ request: string; receipt: Receipt }>('service_meta', ticket);
      if (prior) {
        if (prior.request !== request)
          throw new ApiError(409, 'first goal key reused', 'idempotency_conflict');
        return { ...prior.receipt, duplicate: true };
      }
      const saved = readWizardCheckpoint(store, projectId, p.id);
      if (saved.status === 'unsupported' || (saved.checkpoint?.revision ?? 0) !== expected)
        changed();
      const { next, receipt } = update(projectId, saved.checkpoint);
      if (
        next.revision !== expected + 1 ||
        decodeWizardCheckpoint(projectId, next).status !== 'saved'
      )
        changed();
      store.put('service_meta', wizardCheckpointKey(projectId, p.id), next);
      store.put('service_meta', ticket, { request, receipt });
      return receipt;
    });
  }

  function verify(goal: WizardCheckpoint, expected: string) {
    const prep = wizard.firstPreparation(goal.projectId, goal.intent);
    if (
      prep.projectId !== goal.projectId ||
      prep.intent !== goal.intent ||
      prep.digest !== expected ||
      inaccessible(prep)
    )
      changed();
  }

  function set(ctx: RpcContext, args: Args) {
    const command = firstCommand(args);
    const p = ctx.principal;
    return once(
      ctx,
      args,
      command.idempotencyKey,
      command.expectedRevision,
      (projectId, current) => {
        if (current?.destination) changed();
        const revision = command.expectedRevision + 1;
        const receipt = { projectId, revision, duplicate: false };
        if ('input' in command) {
          const next: WizardCheckpoint = {
            ...command.input,
            version: 1,
            projectId,
            revision,
            inputId: current?.inputId ?? 'wizard:' + randomUUID(),
            state: command.action === 'skip' ? 'skipped' : 'editing',
            destination: null,
          };
          return { next, receipt };
        }
        if (!current) changed();
        verify(current, command.preparationDigest);
        if (command.action === 'activate') {
          wizard.activateFirst(projectId, { by: p.id, via: ctx.via, identity: identityOf(p) });
          return { next: { ...current, revision }, receipt };
        }
        app.requireDraftProject(p, projectId);
        if (current.intent !== 'inspect' && !current.goal.trim()) invalid();
        let destination: WizardFirstDestination = { kind: 'changes' };
        if (current.intent === 'complete') {
          const submission = hash(p.id + ':' + projectId + ':' + current.inputId);
          if (store.get('submissions', submission)) changed();
          const task = app.contracts.submitDraft({
            projectId,
            sourceId: p.id,
            inputId: current.inputId,
            goal: current.goal,
            manual: true,
            fieldSource: 'user',
          });
          app.emit(projectId, 'task.submitted', { taskId: task.id, parentId: null }, task.id);
          destination = { kind: 'draft', taskId: task.id };
        }
        return { next: { ...current, revision, state: 'handed_off', destination }, receipt };
      },
    );
  }

  // Keep ordinary inspection commands unchanged. The existing handler owns the snapshot,
  // actor, idempotency and provenance checks. Its transaction nests in the checkpoint write.
  function inspect(ctx: RpcContext, args: Args) {
    const invoke = inspections[ctx.method];
    if (!Object.hasOwn(args, 'wizard')) return invoke(ctx, args);
    const { wizard: binding, ...input } = args;
    if (!record(binding)) invalid();
    fields(binding, ['expectedRevision', 'preparationDigest']);
    const preparing = ctx.method === 'inspection_prepare';
    const key = identifier(preparing ? input.idempotencyKey : input.inputId, 512);
    return once(ctx, args, key, revision(binding.expectedRevision), (projectId, current) => {
      if (
        !current ||
        current.intent === 'complete' ||
        current.state !== 'handed_off' ||
        (preparing && current.destination.kind !== 'changes')
      )
        changed();
      if (
        !preparing &&
        (current.intent !== 'repair' ||
          current.destination.kind !== 'inspection' ||
          current.destination.inspectionId !== input.sourceInspectionId ||
          current.inputId !== input.inputId ||
          !current.goal.trim() ||
          current.goal.trim() !== input.goal)
      )
        changed();
      verify(current, digest(binding.preparationDigest));
      const receipt = invoke(ctx, input) as InspectionReceipt | LinkedRepairReceipt;
      if (!receipt || receipt.duplicate || receipt.projectId !== projectId) changed();
      const destination: WizardFirstDestination =
        'inspectionId' in receipt
          ? { kind: 'inspection', inspectionId: receipt.inspectionId }
          : { kind: 'draft', taskId: receipt.taskId };
      return { next: { ...current, revision: current.revision + 1, destination }, receipt };
    });
  }

  return {
    ...inspections,
    inspection_prepare: inspect,
    inspection_repair_draft: inspect,
    wizard_first_get: get,
    wizard_first_set: set,
  };
}

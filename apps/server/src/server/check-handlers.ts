import { CheckSetError } from '../checks/sets.js';
import { DependencyCacheError } from '../checks/deps.js';
import type { App, RpcContext, RpcHandler, RpcHandlerMap } from './app.js';
import { identityOf, isLocal } from './permissions.js';
import { ApiError, type WizardFirstView, type WizardFirstTrial } from './types.js';

const DEPS_STATUS: Record<DependencyCacheError['code'], number> = {
  invalid: 400,
  forbidden_channel: 403,
  not_found: 404,
  conflict: 409,
};

function rethrowCheckError(err: unknown): never {
  if (err instanceof ApiError) throw err;
  if (err instanceof CheckSetError) {
    const details = Object.keys(err.details).length ? err.details : undefined;
    throw new ApiError(err.status, err.message, err.message, details);
  }
  if (err instanceof DependencyCacheError) {
    throw new ApiError(DEPS_STATUS[err.code], err.message, err.code);
  }
  if (err instanceof Error) {
    if (err.message === 'target_revision_changed')
      throw new ApiError(409, err.message, err.message);
    if (err.message.startsWith('invalid trial'))
      throw new ApiError(400, err.message, 'invalid_trial');
  }
  throw err;
}

function wrapHandlers(map: RpcHandlerMap): RpcHandlerMap {
  const out: RpcHandlerMap = {};
  for (const [name, fn] of Object.entries(map)) {
    const wrapped: RpcHandler = (ctx, args) => {
      try {
        const res = fn(ctx, args);
        if (res && typeof (res as Promise<unknown>).then === 'function')
          return (res as Promise<unknown>).catch(rethrowCheckError);
        return res;
      } catch (err) {
        rethrowCheckError(err);
      }
    };
    out[name] = wrapped;
  }
  return out;
}

export function checkHandlers(app: App): RpcHandlerMap {
  const actor = ({ principal, via }: RpcContext) => ({
    by: principal.id,
    identity: identityOf(principal),
    via,
  });
  function project(ctx: RpcContext, id: unknown) {
    if (typeof id !== 'string' || !id) throw new ApiError(400, 'projectId required');
    return app.project(ctx.principal, id).id;
  }
  function trialBinding(ctx: RpcContext, id: string, request: WizardFirstTrial) {
    // Reuse the owner-only projection before and after planning. Detection may
    // yield, select a new proposal or resolve the same key to a different command.
    const view: WizardFirstView = app.dispatch(
      ctx.principal,
      'wizard_first_get',
      { projectId: id },
      ctx.via,
      ctx.cookieSession,
    );
    const cp = view.saved.checkpoint,
      prep = view.preparation;
    const { wizard, items } = request;
    if (
      !wizard ||
      typeof wizard !== 'object' ||
      Array.isArray(wizard) ||
      Object.keys(wizard).length !== 3 ||
      Object.keys(request).length !== 3 ||
      !Array.isArray(items) ||
      !items.length ||
      items.some(
        (item) =>
          !item ||
          typeof item.key !== 'string' ||
          !item.key ||
          item.key.startsWith('user:') ||
          typeof item.command !== 'string' ||
          !item.command ||
          Object.keys(item).length !== 2,
      )
    )
      throw new ApiError(400, 'invalid first trial', 'invalid_trial');
    if (
      !cp ||
      cp.destination?.kind === 'draft' ||
      !prep ||
      !prep.revision ||
      !prep.branch ||
      cp.revision !== wizard.expectedRevision ||
      prep.digest !== wizard.preparationDigest ||
      !prep.openProposalId ||
      prep.openProposalId !== wizard.proposalId ||
      app.trials.active(id)
    )
      throw new ApiError(409, 'reload the current setup', 'wizard_first_changed');
    const { openProposal, targetBranch, proposalStale } = app.checks.get(id);
    if (
      !openProposal ||
      proposalStale ||
      openProposal.id !== prep.openProposalId ||
      openProposal.revision !== prep.revision ||
      targetBranch !== prep.branch ||
      openProposal.baseVersion !== (prep.checkSetVersion ?? 0) ||
      !items.every((item) =>
        openProposal.detection.candidates.some(
          (c) => c.key === item.key && c.resolvedCommand === item.command,
        ),
      )
    )
      throw new ApiError(409, 'review the current proposal', 'check_set_changed');
    return {
      branch: targetBranch,
      revision: prep.revision,
      manifestDigest: openProposal.manifestDigest,
    };
  }
  return wrapHandlers({
    checks_detect: (ctx, a) => {
      if (identityOf(ctx.principal) !== 'user' || (!isLocal(ctx.via) && ctx.via !== 'mcp'))
        throw new ApiError(403, 'check detection requires local user or user MCP');
      return app.checks.detect(project(ctx, a.projectId));
    },
    checks_get: (ctx, a) => {
      const id = project(ctx, a.projectId);
      if (a.items !== undefined) return app.checks.preview(id, a.baseVersion, a.items);
      return app.checks.get(id, app.trials.active(id));
    },
    checks_trial: async (ctx, a) => {
      const id = project(ctx, a.projectId);
      const first: WizardFirstTrial | undefined = Object.hasOwn(a, 'wizard')
        ? (a as WizardFirstTrial)
        : undefined;
      if (first) trialBinding(ctx, id, first);
      const target = await app.checks.trialPlan(id, a.items);
      if (first) {
        const current = trialBinding(ctx, id, first);
        if (
          target.branch !== current.branch ||
          target.revision !== current.revision ||
          target.manifestDigest !== current.manifestDigest ||
          target.items.length !== first.items.length ||
          target.items.some(
            (item, i) =>
              item.key !== first.items[i].key || item.resolvedCommand !== first.items[i].command,
          )
        )
          throw new ApiError(409, 'review the current commands', 'check_set_changed');
      }
      if (app.draining) throw new ApiError(409, 'service is draining', 'service_draining');
      project(ctx, id);
      return app.trials.start(id, target, target.items);
    },
    checks_confirm: (ctx, a) => {
      if (typeof a.idempotencyKey !== 'string' || !a.idempotencyKey.trim())
        throw new ApiError(400, 'idempotencyKey required', 'missing_idempotency_key');
      return app.checks.confirm(
        project(ctx, a.projectId),
        a.baseVersion,
        a.items,
        a.previewDigest,
        actor(ctx),
        a.idempotencyKey,
      );
    },
    checks_proposal_dismiss: (ctx, a) =>
      app.checks.dismiss(project(ctx, a.projectId), a.proposalId, actor(ctx)),
    target_branch_set: (ctx, a) =>
      app.checks.setBranch(project(ctx, a.projectId), a.branch, actor(ctx)),
    deps_get: (ctx, a) => app.caches.get(project(ctx, a.projectId)),
    deps_cache_build: (ctx, a) => {
      if (app.draining) throw new ApiError(409, 'service is draining', 'service_draining');
      return app.caches.build(
        {
          projectId: project(ctx, a.projectId),
          ecosystem: a.ecosystem,
          lockfileHash: a.lockfileHash,
          idempotencyKey: a.idempotencyKey,
        },
        actor(ctx),
      );
    },
    deps_scripts_set: (ctx, a) => {
      if (identityOf(ctx.principal) !== 'user') throw new ApiError(403, 'user identity required');
      return app.caches.setScripts(project(ctx, a.projectId), a.allowed, actor(ctx));
    },
  });
}

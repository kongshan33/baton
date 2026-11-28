import { CheckSetError } from '../checks/sets.js';
import { DependencyCacheError } from '../checks/deps.js';
import type { App, RpcContext, RpcHandler, RpcHandlerMap } from './app.js';
import { identityOf, isLocal } from './permissions.js';
import { ApiError } from './types.js';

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
  return wrapHandlers({
    checks_detect: (ctx, a) => {
      if (identityOf(ctx.principal) !== 'user' || (!isLocal(ctx.via) && ctx.via !== 'mcp'))
        throw new ApiError(403, 'check detection requires local user or user MCP');
      return app.checks.detect(project(ctx, a.projectId));
    },
    checks_get: (ctx, a) => {
      const id = project(ctx, a.projectId);
      if (a.items !== undefined) return app.checks.preview(id, a.baseVersion, a.items);
      return app.checks.get(id);
    },
    checks_trial: async (ctx, a) => {
      const id = project(ctx, a.projectId);
      const target = await app.checks.trialPlan(id, a.items);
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

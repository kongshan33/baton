import type { Store } from '../store/store.js';
import {
  allNeedsYou,
  formatNoticeSummary,
  inProgress,
  listNeedsYou,
  needsYou,
  type MergeEntrySnapshot,
  type NeedsYouContext,
  type NeedsYouListItem,
  type NeedsYouTaskInput,
} from '../projects/projects.js';
import { hasProjectAccess, projectAccess } from './auth.js';
import { ApiError, type Principal } from './types.js';

export {
  formatNoticeSummary,
  inProgress,
  listNeedsYou,
  needsYou,
  type MergeEntrySnapshot,
  type NeedsYouContext,
  type NeedsYouListItem,
  type NeedsYouTaskInput,
};

/** Only wildcard-project principals (`projects = ['*']`) may query cross-project summaries (R23.3, R23.7). */
export function requireWildcardProjects(p: Principal) {
  if (p.role !== 'owner' || !p.projects.includes('*')) {
    throw new ApiError(403, 'cross-project summary requires wildcard project access');
  }
}

export function handleNeedsYouList(
  store: Store,
  principal: Principal,
  args: Record<string, unknown>,
) {
  const projectId = args.projectId;
  if (projectId === undefined) requireWildcardProjects(principal);
  else {
    if (typeof projectId !== 'string' || !projectId) throw new ApiError(400, 'invalid projectId');
    projectAccess(principal, projectId);
  }
  const cursor = typeof args.cursor === 'string' && args.cursor ? args.cursor : undefined;
  const limit =
    typeof args.limit === 'number' && Number.isInteger(args.limit) ? args.limit : undefined;
  try {
    return listNeedsYou(store, { cursor, limit, projectId, taskIds: principal.taskIds });
  } catch (e) {
    throw new ApiError(400, e instanceof Error ? e.message : 'invalid cursor');
  }
}

export function visibleNeeds(store: Store, p: Principal) {
  return allNeedsYou(store, { taskIds: p.taskIds }).filter((item) =>
    hasProjectAccess(p, item.projectId),
  );
}

/** Reconstruct a same-origin link using the open projection, never a caller-provided URL. */
export function needTarget(item: NeedsYouListItem) {
  const params = new URL(item.link, 'http://localhost').searchParams;
  if (item.taskId && params.has('task')) {
    params.delete('task');
    params.set(
      item.kind === 'open_question'
        ? 'draft'
        : item.kind === 'human_acceptance'
          ? 'report'
          : 'running',
      item.taskId,
    );
  }
  params.set('project', item.projectId);
  params.set('itemId', item.itemId);
  params.set('needKind', item.kind);
  params.set('needAt', String(item.createdAt));
  if (item.requestId) params.set('requestId', item.requestId);
  if (item.retry) params.set('decisionId', item.retry.decisionId);
  return '/?' + params;
}

export function resolveNeed(
  store: Store,
  p: Principal,
  projectId: string,
  taskId: string,
  itemId: string,
  query: URLSearchParams,
) {
  const item = visibleNeeds(store, p).find(
    (n) =>
      n.projectId === projectId &&
      (!taskId || n.taskId === taskId) &&
      (n.itemId === itemId || n.requestId === itemId),
  );
  if (item) {
    const target = needTarget(item);
    const current = new URL(target, 'http://localhost').searchParams;
    // Legacy notifications carried the request id itself as itemId.
    if (
      (!item.requestId || item.requestId === itemId || query.get('requestId') === item.requestId) &&
      ['requestId', 'decisionId', 'needKind', 'needAt', 'entry'].every(
        (key) => !query.has(key) || query.get(key) === current.get(key),
      )
    )
      return target;
  }
  return (
    '/?' + new URLSearchParams({ project: projectId, view: 'needs', itemId, needKind: 'expired' })
  );
}

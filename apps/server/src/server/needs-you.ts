import type { MergeBlock } from '../domain/types.js';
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

// An outstanding Git result is not a new human action. Don't invent a todo or
// certify an empty inbox while the controller is still reconciling it.
function checkEmptyInbox(store: Store, p: Principal, projectId?: string) {
  if (!store.hasOperations) return;
  const unresolved = store.db
    .prepare(
      `SELECT e.project_id, e.task_id FROM merge_entries e
       JOIN projects p ON p.id=e.project_id AND p.lifecycle='active'
       WHERE e.state <> 'cancelled' AND (
         e.push_error IN ('awaiting_remote_proof','unconfirmed') OR EXISTS (
           SELECT 1 FROM operations o WHERE o.owner='merge:' || e.id
             AND o.task_id=e.task_id AND o.state='unknown'
         )
       )`,
    )
    .all();
  if (
    unresolved.some(
      (row) =>
        (!projectId || projectId === row.project_id) &&
        hasProjectAccess(p, String(row.project_id)) &&
        (!p.taskIds || p.taskIds.includes(String(row.task_id))),
    )
  )
    throw new ApiError(503, 'merge reconciliation pending');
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
  if (!store.db.isOpen) throw new ApiError(503, 'inbox unavailable');
  let page;
  try {
    page = listNeedsYou(store, { cursor, limit, projectId, taskIds: principal.taskIds });
  } catch (e) {
    if (cursor) throw new ApiError(400, 'invalid cursor');
    throw e;
  }
  if (!cursor && !page.items.length) checkEmptyInbox(store, principal, projectId);
  return page;
}

export function visibleNeeds(store: Store, p: Principal) {
  if (!store.db.isOpen) throw new ApiError(503, 'inbox unavailable');
  const items = allNeedsYou(store, { taskIds: p.taskIds }).filter((item) =>
    hasProjectAccess(p, item.projectId),
  );
  if (!items.length) checkEmptyInbox(store, p);
  return items;
}

export function isMergeBlockNeed(
  item: NeedsYouListItem,
): item is NeedsYouListItem & { taskId: string; mergeBlock: MergeBlock } {
  const block = item.mergeBlock;
  return (
    item.kind === 'merge_blocked' &&
    !!item.taskId &&
    !!block &&
    !!block.entryId &&
    Number.isSafeInteger(block.generation) &&
    block.generation > 0 &&
    item.itemId === `merge:${block.entryId}:${block.generation}` &&
    item.createdAt === block.firstSeen
  );
}

export function expiredNeedTarget(project: string, itemId: string) {
  return '/?' + new URLSearchParams({ project, view: 'needs', itemId, needKind: 'expired' });
}

/** Reconstruct a same-origin link using the open projection, never a caller-provided URL. */
export function needTarget(item: NeedsYouListItem) {
  if (item.kind === 'merge_blocked') {
    if (!isMergeBlockNeed(item)) return expiredNeedTarget(item.projectId, item.itemId);
    return (
      '/?' +
      new URLSearchParams({
        project: item.projectId,
        view: 'merge',
        entry: item.mergeBlock.entryId,
        itemId: item.itemId,
        generation: String(item.mergeBlock.generation),
        needKind: item.kind,
        needAt: String(item.createdAt),
      })
    );
  }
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
  projectAccess(p, projectId);
  if (taskId && p.taskIds && !p.taskIds.includes(taskId))
    throw new ApiError(403, 'task access denied');
  const item = allNeedsYou(store, { projectId, taskIds: p.taskIds }).find(
    (n) =>
      n.projectId === projectId &&
      (!taskId || n.taskId === taskId) &&
      (n.itemId === itemId || n.requestId === itemId),
  );
  if (item) {
    const target = needTarget(item);
    const current = new URL(target, 'http://localhost').searchParams;
    // Unlike legacy links, a merge notice must carry the full original locator.
    // The task travels in the exchange envelope, not as a competing Web route.
    if (item.kind === 'merge_blocked' || itemId.startsWith('merge:') || query.has('generation')) {
      if (
        isMergeBlockNeed(item) &&
        item.taskId === taskId &&
        item.itemId === itemId &&
        ['project', 'view', 'entry', 'itemId', 'generation'].every((key) => query.has(key)) &&
        [...query].every(
          ([key, value]) => query.getAll(key).length === 1 && current.get(key) === value,
        )
      )
        return target;
      return expiredNeedTarget(projectId, itemId);
    }
    // Legacy notifications carried the request id itself as itemId.
    if (
      (!item.requestId || item.requestId === itemId || query.get('requestId') === item.requestId) &&
      ['requestId', 'decisionId', 'needKind', 'needAt', 'entry'].every(
        (key) => !query.has(key) || query.get(key) === current.get(key),
      )
    )
      return target;
  }
  return expiredNeedTarget(projectId, itemId);
}

import { sizeBlock } from './review-split.js';
import { tr } from '../domain/i18n.js';
import type { InputRequest, MergeBlock, RoutingRetry, Task } from '../domain/types.js';
import type { Store } from '../store/store.js';
import {
  allNeedsYou,
  formatNoticeSummary,
  inProgress,
  needsYou,
  readAllProjectRows,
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

function routingRetry(request: InputRequest): RoutingRetry | undefined {
  const meta = request.meta;
  if (
    meta?.action === 'retry_routing' &&
    typeof meta.decisionId === 'string' &&
    (meta.reason === 'no_eligible' || meta.reason === 'quota_limited')
  )
    return {
      action: 'retry_routing',
      requestId: request.id,
      decisionId: meta.decisionId,
      reason: meta.reason,
    };
}

interface NeedScope {
  projectId?: string;
  taskIds?: string[];
}

function compareId(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

// The project switcher summarizes tasks. Today and the bell count requests instead.
// Keep the shared notices and queue generations, replacing only the first-request shortcut.
export function inboxItems(
  store: Store,
  scope: NeedScope,
  principal?: Principal,
): NeedsYouListItem[] {
  if (!store.db.isOpen) throw new ApiError(503, 'inbox unavailable');
  const projects = new Map(
    readAllProjectRows(store)
      .filter(
        (p) =>
          p.lifecycle === 'active' &&
          (scope.projectId === undefined || p.id === scope.projectId) &&
          (!principal || hasProjectAccess(principal, p.id)),
      )
      .map((p) => [p.id, p.name]),
  );
  if (!projects.size) return [];
  const permitted = scope.taskIds && new Set(scope.taskIds);
  const tasks = new Map(
    store
      .all<Task>('tasks')
      .filter((task) => projects.has(task.projectId) && (!permitted || permitted.has(task.id)))
      .map((task) => [task.id, task]),
  );
  const items = new Map<string, NeedsYouListItem>();
  const add = (item: NeedsYouListItem) => {
    const key = JSON.stringify([item.projectId, item.itemId]);
    if (!items.has(key)) items.set(key, { ...item, link: needTarget(item) });
  };

  // An answered size blocker still needs a concrete decision. Suppress the generic
  // waiting_input fallback and link only the latest request for the measured candidate.
  const requests = store.all<InputRequest & { createdAt?: number }>('requests');
  const splits = new Map<string, string>();
  for (const request of requests) {
    const task = tasks.get(request.taskId);
    if (task?.status === 'WAITING_INPUT' && sizeBlock(store, task, request))
      splits.set(task.id, request.id);
  }

  // Limit repository policy observations to authorized projects, even on the menu path.
  const shared =
    principal && !(principal.role === 'owner' && principal.projects.includes('*'))
      ? [...projects.keys()].flatMap((projectId) => allNeedsYou(store, { ...scope, projectId }))
      : allNeedsYou(store, scope);
  for (const item of shared) {
    if (item.requestId || !projects.has(item.projectId)) continue;
    if (item.kind === 'waiting_input' && item.taskId && splits.has(item.taskId)) continue;
    if (item.taskId !== null && tasks.get(item.taskId)?.projectId !== item.projectId) continue;
    add(item);
  }

  function addRequest(
    task: Task,
    itemId: string,
    requestId: string,
    kind: string,
    summary: string,
    createdAt: number,
    retry?: RoutingRetry,
  ) {
    const projectId = task.projectId;
    const projectName = projects.get(projectId)!;
    add({
      itemId,
      requestId,
      projectId,
      projectName,
      taskId: task.id,
      kind,
      summary,
      createdAt,
      ...(retry ? { retry } : {}),
      ...(task.goal && task.goal !== summary ? { taskTitle: task.goal } : {}),
      noticeSummary: formatNoticeSummary(projectName, summary),
      link: '/?' + new URLSearchParams({ project: projectId, task: task.id }),
    });
  }

  // Store.all follows insertion order. Include closed requests so that a sibling never
  // inherits the original task-level ID. Only a routing retry can replace a consumed one.
  const taskNotices = new Map<string, 'retry' | 'taken'>();
  for (const request of requests) {
    const task = tasks.get(request.taskId);
    if (!task || task.status === 'CANCELLED' || task.status === 'FAILED') continue;
    const retry = routingRetry(request);
    const previous = taskNotices.get(task.id);
    const original = !previous || (previous === 'retry' && !!retry);
    if (original)
      taskNotices.set(
        task.id,
        retry && request.status === 'answered' && request.answer === 'retry_routing'
          ? 'retry'
          : 'taken',
      );
    const split = splits.get(task.id) === request.id;
    if (request.status !== 'open' && !split) continue;
    addRequest(
      task,
      original && task.status !== 'DONE' ? 'task:' + task.id : 'request:' + request.id,
      request.id,
      split ? 'review_split' : request.kind === 'acceptance' ? 'human_acceptance' : 'question',
      split
        ? tr(
            '改动超出审查上限，请核对拆分方案。',
            'The change exceeds the review limit. Review the split plan.',
          )
        : request.question,
      request.createdAt ?? 0,
      retry,
    );
  }
  for (const row of store.db
    .prepare("SELECT id, task_id, created_at, doc FROM open_questions WHERE state='open'")
    .all()) {
    const task = tasks.get(String(row.task_id));
    if (!task || task.status === 'CANCELLED' || task.status === 'FAILED') continue;
    let summary = tr('有待确认的问题', 'Question awaiting confirmation');
    try {
      const q = JSON.parse(String(row.doc));
      const text = q.text ?? q.question ?? q.prompt;
      if (typeof text === 'string' && text) summary = text;
    } catch {
      // A damaged prompt must not hide an outstanding question.
    }
    addRequest(
      task,
      'question:' + row.id,
      String(row.id),
      'open_question',
      summary,
      Number(row.created_at),
    );
  }
  return [...items.values()].sort(
    (a, b) =>
      a.createdAt - b.createdAt ||
      compareId(a.itemId, b.itemId) ||
      compareId(a.projectId, b.projectId),
  );
}

/** Preserve the needs_you_list cursor independently of Today and service event cursors. */
export function listNeedsYou(
  store: Store,
  options: NeedScope & { cursor?: string; limit?: number } = {},
) {
  let after: { createdAt: number; itemId: string; projectId?: string } | undefined;
  if (options.cursor) {
    try {
      after = JSON.parse(Buffer.from(options.cursor, 'base64url').toString('utf8'));
    } catch {
      throw new ApiError(400, 'invalid cursor');
    }
    if (
      !after ||
      !Number.isFinite(after.createdAt) ||
      typeof after.itemId !== 'string' ||
      (after.projectId !== undefined && typeof after.projectId !== 'string')
    )
      throw new ApiError(400, 'invalid cursor');
  }
  const all = inboxItems(store, options);
  const start = after
    ? all.findIndex(
        (n) =>
          n.createdAt > after.createdAt ||
          (n.createdAt === after.createdAt &&
            (n.itemId > after.itemId ||
              (n.itemId === after.itemId &&
                after.projectId !== undefined &&
                n.projectId > after.projectId))),
      )
    : 0;
  if (start < 0) return { items: [], nextCursor: null };
  const limit = Math.min(Math.max(options.limit ?? 200, 1), 500);
  const items = all.slice(start, start + limit);
  const last = items.at(-1);
  const nextCursor =
    last && start + items.length < all.length
      ? Buffer.from(
          JSON.stringify({
            createdAt: last.createdAt,
            itemId: last.itemId,
            projectId: last.projectId,
          }),
        ).toString('base64url')
      : null;
  return { items, nextCursor };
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
  const page = listNeedsYou(store, { cursor, limit, projectId, taskIds: principal.taskIds });
  if (!cursor && !page.items.length) checkEmptyInbox(store, principal, projectId);
  return page;
}

export function visibleNeeds(store: Store, p: Principal) {
  const items = inboxItems(store, { taskIds: p.taskIds }, p);
  if (!items.length) checkEmptyInbox(store, p);
  return items;
}

export function projectNeeds(
  store: Store,
  principal: Principal,
  projectId: string,
): NeedsYouListItem[] {
  projectAccess(principal, projectId);
  const items = inboxItems(store, { projectId, taskIds: principal.taskIds });
  if (!items.length) checkEmptyInbox(store, principal, projectId);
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
  const item = inboxItems(store, { projectId, taskIds: p.taskIds }).find(
    (n) =>
      n.projectId === projectId &&
      (!taskId || n.taskId === taskId) &&
      (n.itemId === itemId ||
        n.requestId === itemId ||
        (n.taskId && itemId === 'task:' + n.taskId && n.requestId === query.get('requestId'))) &&
      (!query.has('requestId') || n.requestId === query.get('requestId')),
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
        (key) =>
          !query.has(key) ||
          (query.getAll(key).length === 1 && query.get(key) === current.get(key)),
      )
    )
      return target;
  }
  return expiredNeedTarget(projectId, itemId);
}

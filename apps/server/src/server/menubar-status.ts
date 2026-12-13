import { hash } from '../domain/hash.js';
import { readAllProjectRows } from '../projects/projects.js';
import type { Store } from '../store/store.js';
import { hasProjectAccess } from './auth.js';
import { visibleNeeds } from './needs-you.js';
import { todayMenuCounts, type TodayProvider } from './today-shared.js';
import { ApiError, type Principal, type TodayMenubarStatus } from './types.js';

/** The route supplies App.activeExecutions() (including trials and cache builds). */
export function menubarStatus(
  store: Store,
  principal: Principal,
  executions: readonly { projectId: string; id?: string; taskId?: string; runId?: string | null }[],
  draining: boolean,
  provider?: TodayProvider,
  now = Date.now(),
) {
  if (!store.db.isOpen) throw new ApiError(503, 'inbox unavailable');
  // Keep the old four-field reply for callers without a projection. A failed
  // projection must propagate to the client, never fall back to stale counts.
  const today = provider && todayMenuCounts(store, principal, provider, now);
  const needs = today ? [] : visibleNeeds(store, principal);
  const active = new Set(
    today?.projects.map((project) => project.projectId) ??
      readAllProjectRows(store)
        .filter(
          (project) => project.lifecycle === 'active' && hasProjectAccess(principal, project.id),
        )
        .map((project) => project.id),
  );
  const taskIds = principal.taskIds && new Set(principal.taskIds);
  const runs = executions.filter(({ projectId, id, taskId, runId }) => {
    if (!active.has(projectId)) return false;
    if (!taskIds) return true;
    if (taskId) return taskIds.has(taskId);
    if (id && taskIds.has(id)) return true;
    // Git and check workers use an owner key instead of a task id.
    if (!id || !runId || !store.hasOperations) return false;
    const op = store.db
      .prepare('SELECT task_id FROM operations WHERE id=? AND owner=?')
      .get(runId, id);
    return typeof op?.task_id === 'string' && taskIds.has(op.task_id);
  });
  const body = {
    running: true,
    needsYou: today?.decisions ?? needs.length,
    activeRuns: runs.length,
    draining,
    ...(today && { awaitingAcceptance: today.acceptance, today }),
  } satisfies Partial<TodayMenubarStatus>;
  // Snapshot IDs cover all visible rows. Bind scope even for an empty project
  // list, and include legacy item identities and runs when totals are unchanged.
  const scope = [
    principal.id,
    principal.role,
    principal.identity,
    principal.channelClass,
    principal.generation,
    [...principal.projects].sort(),
    principal.taskIds?.slice().sort(),
    [...active].sort(),
  ];
  const items = needs.map((item) => [item.projectId, item.taskId, item.itemId, item.requestId]);
  const workers = runs
    .map(({ projectId, id, taskId, runId }) => JSON.stringify([projectId, id, taskId, runId]))
    .sort();
  const etag = '"' + hash(JSON.stringify([scope, body, items, workers])) + '"';
  return { body, etag };
}

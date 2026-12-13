import { hash } from '../domain/hash.js';
import { visibleNeeds } from './needs-you.js';
import { readAllProjectRows } from '../projects/projects.js';
import type { Store } from '../store/store.js';
import { hasProjectAccess } from './auth.js';
import type { Principal } from './types.js';

/** The route supplies App.activeExecutions() (including trials and cache builds). */
export function menubarStatus(
  store: Store,
  principal: Principal,
  executions: readonly { projectId: string; id?: string; taskId?: string; runId?: string | null }[],
  draining: boolean,
) {
  const needs = visibleNeeds(store, principal);
  const projects = readAllProjectRows(store).filter(
    (project) => project.lifecycle === 'active' && hasProjectAccess(principal, project.id),
  );
  const active = new Set(projects.map((project) => project.id));
  const taskIds = principal.taskIds && new Set(principal.taskIds);
  const body = {
    running: true,
    needsYou: needs.length,
    activeRuns: executions.filter(({ projectId, id, taskId, runId }) => {
      if (!active.has(projectId)) return false;
      if (!taskIds) return true;
      if (taskId) return taskIds.has(taskId);
      if (id && taskIds.has(id)) return true;
      // Git and check workers use an owner key instead of a task id.
      if (!id || !runId || !store.hasOperations) return false;
      const op = store.db
        .prepare('SELECT task_id FROM operations WHERE id=? AND owner=?')
        .get(runId, id);
      return !!op && taskIds.has(String(op.task_id));
    }).length,
    draining,
  };
  // A replacement can change the destination without changing the count.
  const items = needs.map((item) => [item.projectId, item.taskId, item.itemId, item.requestId]);
  const etag = '"' + hash(JSON.stringify([body, items])) + '"';
  return { body, etag };
}

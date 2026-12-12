import { createHash } from 'node:crypto';
import { visibleNeeds } from './needs-you.js';
import { readAllProjectRows } from '../projects/projects.js';
import type { Store } from '../store/store.js';
import { hasProjectAccess } from './auth.js';
import type { Principal } from './types.js';

/** The route supplies App.activeExecutions() (including trials and cache builds). */
export function menubarStatus(
  store: Store,
  principal: Principal,
  executions: readonly { projectId: string }[],
  draining: boolean,
) {
  const projects = readAllProjectRows(store).filter(
    (project) => project.lifecycle === 'active' && hasProjectAccess(principal, project.id),
  );
  const active = new Set(projects.map((project) => project.id));
  const body = {
    running: true,
    needsYou: visibleNeeds(store, principal).length,
    activeRuns: executions.filter((execution) => active.has(execution.projectId)).length,
    draining,
  };
  const etag = '"' + createHash('sha256').update(JSON.stringify(body)).digest('hex') + '"';
  return { body, etag };
}

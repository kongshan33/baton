import { createHash } from 'node:crypto';
import { listProjects } from '../projects/projects.js';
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
  const projects = listProjects(store, (id) => hasProjectAccess(principal, id)).filter(
    (project) => project.lifecycle === 'active',
  );
  const active = new Set(projects.map((project) => project.id));
  const body = {
    running: true,
    needsYou: projects.reduce((count, project) => count + project.needsYouCount, 0),
    activeRuns: executions.filter((execution) => active.has(execution.projectId)).length,
    draining,
  };
  const etag = '"' + createHash('sha256').update(JSON.stringify(body)).digest('hex') + '"';
  return { body, etag };
}

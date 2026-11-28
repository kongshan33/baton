import { api } from './api';
/** Only the local user's choice is remembered as the last project (`project_select`). */
export interface Remember {
  canSelect: boolean;
}
/** Records `projectId` as the last selected project; a refusal or failure only loses the memory. */
export async function rememberProject(projectId: string, { canSelect }: Remember) {
  if (!canSelect) return;
  try {
    await api('project_select', { projectId });
  } catch {
    // The switch itself still happens; the service keeps the previous choice.
  }
}
/** Opens `href` in the same tab, remembering the project first when it changes (R23.8). */
export async function openIn(projectId: string, href: string, from: string, remember: Remember) {
  if (projectId !== from) await rememberProject(projectId, remember);
  location.assign(href);
}
export const projectHref = (projectId: string) =>
  '/?' + new URLSearchParams({ project: projectId });

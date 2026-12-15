import type {
  InspectionChoice,
  InspectionPlan,
  InspectionSelectionOptions,
  InspectionWorkspace,
} from '../types';

export const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
export const digest = /^[a-f0-9]{64}$/;

export function relativeFile(path: string) {
  return (
    typeof path === 'string' &&
    !!path.trim() &&
    !/[\x00-\x1f\x7f\\]|^[A-Za-z]:/.test(path) &&
    path
      .split('/')
      .every((part) => !!part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git')
  );
}

function validChoice(choice: InspectionChoice) {
  return (
    relativeFile(choice?.path) &&
    ['index', 'worktree', 'untracked'].includes(choice.version) &&
    typeof choice.digest === 'string' &&
    !!choice.digest.trim()
  );
}

export function validMenu(menu: InspectionSelectionOptions, projectId: string) {
  if (
    menu?.projectId !== projectId ||
    typeof menu.branch !== 'string' ||
    !menu.branch.trim() ||
    !objectId.test(menu.head) ||
    !Array.isArray(menu.choices) ||
    !Array.isArray(menu.excluded) ||
    !menu.excluded.every((item) => item && typeof item.reason === 'string' && item.kind)
  )
    return false;
  const seen = new Set<string>();
  for (const choice of menu.choices) {
    if (!validChoice(choice)) return false;
    const key = JSON.stringify([choice.path, choice.version]);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

// The opaque digest is specific to one version of one path. Never rebuild it
// from a filename or copy arbitrary fields from the selection response.
export function matchesMenu(menu: InspectionSelectionOptions, workspace: InspectionWorkspace) {
  return (
    workspace.head === menu.head &&
    workspace.entries.length > 0 &&
    new Set(workspace.entries.map((e) => e.path)).size === workspace.entries.length &&
    workspace.entries.every(({ path, version, digest }) =>
      menu.choices.some((c) => path === c.path && version === c.version && digest === c.digest),
    )
  );
}

export function validSource(plan: InspectionPlan) {
  if (
    !Array.isArray(plan.files) ||
    !Array.isArray(plan.excluded) ||
    !Array.isArray(plan.checks) ||
    !Array.isArray(plan.limitations) ||
    !Array.isArray(plan.authors?.excludedFamilies) ||
    !Array.isArray(plan.authors.excludedIntegrations) ||
    ![plan.base, plan.source].every(
      (ref) => ref?.branch && objectId.test(ref.commit) && objectId.test(ref.tree),
    )
  )
    return false;
  if (plan.kind === 'commit') return plan.selection === undefined;
  const manifest = plan.selection;
  if (
    plan.kind !== 'selection' ||
    !manifest ||
    manifest.head !== plan.base.commit ||
    plan.source.commit !== manifest.head ||
    plan.source.branch !== plan.base.branch ||
    !Array.isArray(manifest.entries) ||
    !manifest.entries.length
  )
    return false;
  const paths = new Set<string>();
  const previous = new Set<string>();
  for (const entry of manifest.entries) {
    if (
      !validChoice(entry) ||
      paths.has(entry.path) ||
      (entry.previousPath !== undefined && !relativeFile(entry.previousPath)) ||
      (entry.mode === null
        ? entry.contentDigest !== null
        : !['100644', '100755'].includes(entry.mode) ||
          typeof entry.contentDigest !== 'string' ||
          !entry.contentDigest.trim())
    )
      return false;
    paths.add(entry.path);
    if (entry.previousPath) previous.add(entry.previousPath);
  }
  // A rename may include a separate deletion for the old path in either order.
  return plan.files.every(
    (file) =>
      paths.has(file.path) &&
      (file.change !== 'renamed' || !!file.previousPath) &&
      (!file.previousPath || previous.has(file.previousPath) || paths.has(file.previousPath)),
  );
}

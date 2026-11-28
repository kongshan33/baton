import { realpathSync } from 'node:fs';
import { relative, isAbsolute } from 'node:path';
import type { Policy } from './types.js';
export function workspaceAllowed(policy: Policy, workspace: string) {
  try {
    const path = realpathSync(workspace);
    return (
      policy.workspaces.includes(path) ||
      (policy.workspaceRoots ?? []).some((root) => {
        const rel = relative(realpathSync(root), path);
        return !rel.startsWith('..') && !isAbsolute(rel);
      })
    );
  } catch {
    return false;
  }
}

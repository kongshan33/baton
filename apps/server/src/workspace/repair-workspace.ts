import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Conflict, type InspectionPlan, type Task } from '../domain/types.js';
import { requireRepairAuthorization, snapshotDigest } from '../store/inspections.js';
import type { Store } from '../store/store.js';
import {
  inspectionFreshness,
  inspectionObjects,
  materializeInspection,
  verifyRepairTree,
} from './inspection.js';

function requireMatch(condition: unknown): asserts condition {
  if (!condition) throw new Conflict('repair workspace or approved source changed');
}

// Never run source hooks, checkout filters or the user's Git environment during import.
function localGit(cwd: string, args: string[]) {
  const r = spawnSync(
    '/usr/bin/git',
    ['--no-pager', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
    {
      cwd,
      encoding: 'utf8',
      timeout: 20000,
      maxBuffer: 1024 * 1024,
      env: {
        PATH: '/usr/bin:/bin',
        LC_ALL: 'C',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_NO_REPLACE_OBJECTS: '1',
        GIT_NO_LAZY_FETCH: '1',
        GIT_TERMINAL_PROMPT: '0',
        GIT_ALLOW_PROTOCOL: '',
        GIT_OPTIONAL_LOCKS: '0',
      },
    },
  );
  requireMatch(!r.error && r.status === 0);
  return r.stdout.trim();
}

function makeWritable(directory: string) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) makeWritable(path);
    else {
      requireMatch(entry.isFile());
      chmodSync(path, lstatSync(path).mode & 0o100 ? 0o700 : 0o600);
    }
  }
}

/** HEAD stays on the approved base. The private index and bytes include the imported change.
 * A crash may leave an incomplete directory. Never overwrite it or resume from a partial tree. */
export function prepareRepairWorkspace(
  store: Store,
  task: Task,
  plan: InspectionPlan,
  repo: string,
  workspace: string,
) {
  requireRepairAuthorization(store, task);
  const link = task.linkedRepair;
  requireMatch(
    link &&
      plan.kind === 'commit' &&
      task.status === 'QUEUED' &&
      !task.activeRun &&
      plan.projectId === task.projectId &&
      snapshotDigest(plan) === link.snapshotDigest &&
      plan.base.commit === link.base.commit &&
      plan.source.tree === link.source.tree &&
      inspectionFreshness(store, plan) === 'current',
  );
  const source = inspectionObjects(store, task.projectId);
  requireMatch(
    realpathSync(repo) === source.root && source.repositoryDigest === plan.repositoryDigest,
  );
  const parent = dirname(workspace);
  requireMatch(
    join(parent, task.workspaceName ?? task.id) === workspace &&
      ![source.root, source.common].some(
        (root) => parent === root || parent.startsWith(root + '/'),
      ),
  );
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  requireMatch(realpathSync(parent) === parent);
  if (!existsSync(workspace)) {
    const copy = mkdtempSync(join(parent, '.repair-'));
    try {
      materializeInspection(store, plan, copy);
      makeWritable(copy);
      requireMatch(inspectionFreshness(store, plan) === 'current');
      localGit(repo, ['worktree', 'add', '--detach', '--no-checkout', workspace, plan.base.commit]);
      requireMatch(
        lstatSync(workspace).isDirectory() &&
          realpathSync(workspace) === workspace &&
          readdirSync(workspace).every((name) => name === '.git'),
      );
      chmodSync(workspace, 0o700);
      localGit(workspace, ['read-tree', plan.source.tree]);
      for (const name of readdirSync(copy)) renameSync(join(copy, name), join(workspace, name));
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  }
  requireMatch(
    realpathSync(workspace) === workspace &&
      lstatSync(join(workspace, '.git')).isFile() &&
      realpathSync(resolve(workspace, localGit(workspace, ['rev-parse', '--git-common-dir']))) ===
        source.common &&
      realpathSync(localGit(workspace, ['rev-parse', '--show-toplevel'])) === workspace &&
      localGit(workspace, ['rev-parse', '--abbrev-ref', 'HEAD']) === 'HEAD' &&
      localGit(workspace, ['rev-parse', 'HEAD']) === plan.base.commit &&
      localGit(workspace, ['write-tree']) === plan.source.tree &&
      verifyRepairTree(plan, workspace) &&
      inspectionFreshness(store, plan) === 'current',
  );
}

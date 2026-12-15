import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { taskStem } from '../domain/task-names.js';
import { Conflict, type Task } from '../domain/types.js';
import type { Store } from '../store/store.js';
import { git, type Workspaces } from './workspace.js';

export function availableName(stem: string, taken: Set<string>) {
  let name = stem;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = stem + '-' + n;
  return name;
}

// Both a branch with this name and a namespace below it prevent -b from succeeding.
export function occupiedBranches(repo: string) {
  const refs = git(repo, ['for-each-ref', '--format=%(refname)', 'refs/heads/baton']);
  const taken = new Set<string>();
  for (const ref of refs.split('\n')) {
    if (!ref) continue;
    if (ref === 'refs/heads/baton') throw new Conflict('branch baton blocks the baton/ namespace');
    taken.add(ref.split('/')[3].toLowerCase());
  }
  return taken;
}

/** Persist the choice before Git. Reopening a task must never allocate a second name. */
export function reserveTaskWorkspace(
  store: Store,
  task: Task,
  workspacesDir: string,
  repo: string,
) {
  if (
    task.status !== 'QUEUED' ||
    task.activeRun ||
    task.stopRequested ||
    basename(task.projectId) !== task.projectId ||
    !task.projectId ||
    ['.', '..'].includes(task.projectId)
  )
    throw new Conflict('task is not ready for a workspace');
  mkdirSync(workspacesDir, { recursive: true, mode: 0o700 });
  if (!lstatSync(workspacesDir).isDirectory()) throw new Conflict('invalid workspaces directory');
  const root = join(realpathSync(workspacesDir), task.projectId);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (realpathSync(root) !== root) throw new Conflict('invalid task workspace root');
  if (task.workspaceName || task.workspace) {
    const name = task.workspaceName ? taskStem(task) : basename(task.workspace);
    const workspace = join(root, name);
    if (
      dirname(workspace) !== root ||
      (task.workspace && realpathSync(task.workspace) !== workspace)
    )
      throw new Conflict('task workspace changed');
    return { task, workspace };
  }

  // A linked repair must leave every source ref unchanged, including the set of branches.
  const taken = task.linkedRepair ? new Set<string>() : occupiedBranches(repo);
  for (const name of readdirSync(root)) taken.add(name.toLowerCase());
  const stem = taskStem(task);
  return store.tx(() => {
    const current = store.get<Task>('tasks', task.id);
    if (
      !current ||
      current.workspace ||
      current.workspaceName ||
      current.version !== task.version ||
      current.status !== 'QUEUED' ||
      current.stopRequested ||
      current.activeRun ||
      current.projectId !== task.projectId
    )
      throw new Conflict('task changed before workspace creation');
    for (const other of store.all<Task>('tasks')) {
      if (other.projectId !== task.projectId) continue;
      if (other.workspaceName) taken.add(other.workspaceName.toLowerCase());
      else if (other.workspace) taken.add(basename(other.workspace).toLowerCase());
    }
    current.workspaceName = availableName(stem, taken);
    store.put('tasks', task.id, current);
    return { task: current, workspace: join(root, current.workspaceName) };
  });
}

export function prepareDeveloperWorkspace(
  workspaces: Workspaces,
  task: Task,
  workspacesDir: string,
  repo: string,
  ref = 'HEAD',
): string {
  if (task.linkedRepair) throw new Conflict('repair workspace requires approved import');
  const binding = reserveTaskWorkspace(workspaces.core.store, task, workspacesDir, repo);
  const { workspace } = binding;
  const branch = binding.task.workspaceName ? 'baton/' + taskStem(binding.task) : null;
  const exists = existsSync(workspace);
  if (!exists) {
    if (!branch || task.workspace) throw new Conflict('task workspace missing');
    // Never use -B or --force. A concurrent creation outside the controller must fail closed.
    workspaces.create(repo, workspace, ref, branch);
  }
  const common = (cwd: string) =>
    realpathSync(resolve(cwd, git(cwd, ['rev-parse', '--git-common-dir'])));
  if (
    realpathSync(workspace) !== workspace ||
    !lstatSync(join(workspace, '.git')).isFile() ||
    realpathSync(git(workspace, ['rev-parse', '--show-toplevel'])) !== workspace ||
    common(workspace) !== common(repo) ||
    (branch && git(workspace, ['symbolic-ref', 'HEAD']) !== 'refs/heads/' + branch) ||
    (exists &&
      !task.workspace &&
      git(workspace, ['rev-parse', 'HEAD']) !== git(repo, ['rev-parse', ref + '^{commit}']))
  )
    throw new Conflict('task worktree or branch changed');
  return workspace;
}

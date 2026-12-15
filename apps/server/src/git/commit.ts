import { scan } from '../domain/secrets.js';
import type { Task } from '../domain/types.js';
import { taskBranch } from '../domain/task-names.js';
import { spawnSync } from 'node:child_process';
import { writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export interface GitIdentity {
  name: string;
  email: string;
}

export interface GitIdentityGateResult {
  ok: boolean;
  missing: Array<'user.name' | 'user.email'>;
  identity: GitIdentity | null;
}

/**
 * Pure environment builder for Baton-created commits (R25.7, R25.14, Property 77).
 * Strips ALL `GIT_*` variables from `serviceEnv`, explicitly sets author and committer to the
 * repository's configured user identity (never an Agent), and sets `GIT_TERMINAL_PROMPT=0`.
 */
export function commitEnv(
  serviceEnv: Readonly<Record<string, string | undefined>>,
  identity: GitIdentity,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(serviceEnv)) {
    if (v === undefined) continue;
    if (k.startsWith('GIT_')) continue;
    out[k] = v;
  }
  out.GIT_AUTHOR_NAME = identity.name;
  out.GIT_AUTHOR_EMAIL = identity.email;
  out.GIT_COMMITTER_NAME = identity.name;
  out.GIT_COMMITTER_EMAIL = identity.email;
  out.GIT_TERMINAL_PROMPT = '0';
  return out;
}

/** Reads `user.name` and `user.email` from the repository's git config (R25.14). */
export function readGitIdentity(repoPath: string): GitIdentityGateResult {
  const get = (key: string) => {
    const r = spawnSync('git', ['-C', repoPath, 'config', '--get', key], {
      encoding: 'utf8',
      timeout: 5_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    return r.status === 0 ? r.stdout.trim() : '';
  };
  const name = get('user.name');
  const email = get('user.email');
  const missing: Array<'user.name' | 'user.email'> = [];
  if (!name) missing.push('user.name');
  if (!email) missing.push('user.email');
  return {
    ok: missing.length === 0,
    missing,
    identity: missing.length === 0 ? { name, email } : null,
  };
}

/** Gate check for start buttons & project setup when `user.name` or `user.email` is missing (R25.14). */
export function gitIdentityGate(repoPath: string): GitIdentityGateResult {
  return readGitIdentity(repoPath);
}

/**
 * Creates a commit object using `git commit-tree` with the user's git identity (R25.1, R25.7).
 * Never reads or inherits Agent commits or author metadata.
 */
export function createCommitTree(input: {
  repoPath: string;
  tree: string;
  parent: string;
  message: string;
  identity: GitIdentity;
  extraArgs?: string[];
  envOverrides?: Record<string, string>;
  timeoutMs?: number;
}): { ok: true; commit: string } | { ok: false; exitCode: number | null; stderr: string } {
  const detected = scan(input.message);
  if (detected.length)
    return { ok: false, exitCode: null, stderr: 'commit_message_secret: ' + detected.join(', ') };
  const dir = mkdtempSync(join(tmpdir(), 'baton-commit-'));
  const msgFile = join(dir, 'COMMIT_MSG');
  try {
    writeFileSync(msgFile, input.message, 'utf8');
    const env = {
      ...commitEnv(process.env, input.identity),
      ...(input.envOverrides ?? {}),
    };
    const args = [
      '-C',
      input.repoPath,
      ...(input.extraArgs ?? []),
      'commit-tree',
      input.tree,
      '-p',
      input.parent,
      '-F',
      msgFile,
    ];
    const r = spawnSync('git', args, {
      encoding: 'utf8',
      timeout: input.timeoutMs ?? 20_000,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (r.status !== 0) {
      return { ok: false, exitCode: r.status, stderr: r.stderr ?? '' };
    }
    return { ok: true, commit: r.stdout.trim() };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Updates the bound task branch by compare-and-swap (R25.1).
 * A string is the historical task ID form, for legacy callers only.
 */
export function updateTaskBranchCas(
  repoPath: string,
  projectId: string,
  task: Task | string,
  newCommit: string,
  oldCommit?: string | null,
): { ok: boolean; ref: string; stderr: string } {
  if (typeof task !== 'string' && (task.projectId !== projectId || !taskBranch(task)))
    return { ok: false, ref: '', stderr: 'task has no bound branch in this project' };
  const ref =
    typeof task !== 'string' && task.workspaceName
      ? 'refs/heads/' + taskBranch(task)
      : `refs/heads/baton/${projectId}/${typeof task === 'string' ? task : task.id}`;
  const args = ['-C', repoPath, 'update-ref', ref, newCommit];
  if (oldCommit !== undefined) {
    args.push(oldCommit ?? '0'.repeat(40));
  }
  const r = spawnSync('git', args, {
    encoding: 'utf8',
    timeout: 10_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return { ok: r.status === 0, ref, stderr: r.stderr ?? '' };
}

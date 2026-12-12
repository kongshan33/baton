import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { tr } from '../domain/i18n.js';
import { redactGitOutput } from './sign.js';
import { runGitChild } from './git-child.js';

export const FORBIDDEN_PUSH_FLAGS = [
  '--force',
  '-f',
  '--force-with-lease',
  '--mirror',
  '--delete',
  '--no-verify',
] as const;

export type PushPlanRelation =
  | 'equal'
  | 'local_behind_remote'
  | 'local_ahead_mq_only'
  | 'local_ahead_user_commits'
  | 'diverged_mq_only'
  | 'fetch_failed';

export interface PushPlanInput {
  autoPushEnabled: boolean;
  hasUpstream: boolean;
  isRedirectedBranch: boolean;
  localRevision: string;
  remoteRevision: string | null;
  relation: PushPlanRelation;
  fetchErrorKind?: string | null;
}

export interface PushPlanDecision {
  targetRevisionAtStart: string;
  shouldPush: boolean;
  pushStatus: 'pushing' | 'failed' | 'not_pushed';
  reason: string | null;
}

/**
 * Pure merge-write push planner (design §20.4, R25.21～25.29, Property 78 & 79).
 */
export function pushPlan(input: PushPlanInput): PushPlanDecision {
  if (!input.autoPushEnabled || !input.hasUpstream || input.isRedirectedBranch) {
    const reason = input.isRedirectedBranch
      ? 'redirected_branch'
      : !input.hasUpstream
        ? 'no_upstream'
        : 'auto_push_disabled';
    return {
      targetRevisionAtStart: input.localRevision,
      shouldPush: false,
      pushStatus: 'not_pushed',
      reason,
    };
  }
  if (input.relation === 'fetch_failed' || !input.remoteRevision) {
    return {
      targetRevisionAtStart: input.localRevision,
      shouldPush: false,
      pushStatus: 'failed',
      reason: `fetch_failed:${input.fetchErrorKind ?? 'unknown'}`,
    };
  }
  if (input.relation === 'equal' || input.relation === 'local_behind_remote') {
    return {
      targetRevisionAtStart: input.remoteRevision,
      shouldPush: true,
      pushStatus: 'pushing',
      reason: null,
    };
  }
  if (input.relation === 'local_ahead_mq_only') {
    return {
      targetRevisionAtStart: input.localRevision,
      shouldPush: true,
      pushStatus: 'pushing',
      reason: null,
    };
  }
  if (input.relation === 'local_ahead_user_commits') {
    return {
      targetRevisionAtStart: input.localRevision,
      shouldPush: false,
      pushStatus: 'failed',
      reason: 'local_unpushed_commits',
    };
  }
  return {
    targetRevisionAtStart: input.localRevision,
    shouldPush: false,
    pushStatus: 'failed',
    reason: 'remote_diverged',
  };
}

/**
 * Pure fast-forward-only push argv builder (R25.23, Property 78).
 * Refspec NEVER carries `+`; argv NEVER contains force/mirror/delete/no-verify flags.
 */
export function pushArgv(
  hooksPath: string,
  remote: string,
  squashCommit: string,
  branch: string,
): string[] {
  const cleanBranch = branch.replace(/^refs\/heads\//, '').replace(/^\+/, '');
  const cleanCommit = squashCommit.replace(/^\+/, '');
  return [
    '-c',
    `core.hooksPath=${hooksPath}`,
    'push',
    '--porcelain',
    '--no-follow-tags',
    '--no-recurse-submodules',
    remote,
    `${cleanCommit}:refs/heads/${cleanBranch}`,
  ];
}

export type PushOutcomeKind =
  | 'ok'
  | 'non_fast_forward'
  | 'protected'
  | 'auth'
  | 'network'
  | 'timeout'
  | 'hook_failed'
  | 'unknown';

/** Pure classifier for `git push --porcelain` outcomes (R25.25～25.26). */
export function classifyPush(
  porcelain: string,
  exitCode: number | null,
  stderr: string,
): PushOutcomeKind {
  if (exitCode === 0) return 'ok';
  if (exitCode === null) return 'timeout';
  const combined = `${porcelain}\n${stderr}`.toLowerCase();
  if (
    /^!\s+.*(?:non-fast-forward|fetch first)/m.test(porcelain) ||
    combined.includes('non-fast-forward') ||
    combined.includes('fetch first')
  ) {
    return 'non_fast_forward';
  }
  if (combined.includes('pre-push') || combined.includes('hook declined')) {
    return 'hook_failed';
  }
  if (combined.includes('protected branch') || combined.includes('gh006')) {
    return 'protected';
  }
  if (
    combined.includes('401') ||
    combined.includes('403') ||
    combined.includes('authentication failed') ||
    combined.includes('permission denied') ||
    combined.includes('could not read username')
  ) {
    return 'auth';
  }
  if (
    combined.includes('could not resolve host') ||
    combined.includes('connection refused') ||
    combined.includes('network') ||
    combined.includes('timed out')
  ) {
    return 'network';
  }
  return 'unknown';
}

/** Human-readable push status label (R25.32). */
export function pushStatusLabel(entry: {
  state: string;
  pushStatus?: 'pushing' | 'pushed' | 'failed' | 'not_pushed' | null;
  pushError?: string | null;
  remoteName?: string | null;
  targetBranch: string;
  signWaitReason?: string | null;
}): string {
  if (entry.state === 'signing_wait') {
    const reason = entry.signWaitReason ?? 'locked';
    return tr(`等待签名解锁（${reason}）`, `Waiting for signing unlock (${reason})`);
  }
  if (entry.pushStatus === 'pushed') {
    const target = `${entry.remoteName ?? 'origin'}/${entry.targetBranch}`;
    return tr(`已推送到 ${target}`, `Pushed to ${target}`);
  }
  if (entry.pushStatus === 'pushing') return tr('推送中', 'Pushing');
  if (entry.pushStatus === 'failed') {
    const err = entry.pushError ?? 'unknown';
    return tr(`推送失败（${err}）`, `Push failed (${err})`);
  }
  const err = entry.pushError ?? 'auto_push_disabled';
  return tr(`未推送（${err}）`, `Not pushed (${err})`);
}

/**
 * Executes a fast-forward-only push from an isolated detached worktree (R25.23, Property 78 & 81).
 * Redacts credentials/tokens from all error strings.
 */
export function executePush(input: {
  repoPath: string;
  hooksPath: string;
  remote: string;
  squashCommit: string;
  branch: string;
  timeoutMs?: number;
}): { ok: boolean; kind: PushOutcomeKind; stderr: string; stdout: string } {
  const stageDir = mkdtempSync(join(tmpdir(), 'baton-push-'));
  const wt = join(stageDir, 'wt');
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    GIT_TERMINAL_PROMPT: '0',
    ...(process.env.GIT_SSH_COMMAND ? {} : { GIT_SSH_COMMAND: 'ssh -o BatchMode=yes' }),
  };
  try {
    const addWt = spawnSync(
      'git',
      ['-C', input.repoPath, 'worktree', 'add', '--detach', wt, input.squashCommit],
      { encoding: 'utf8', timeout: 20_000, env, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    if (addWt.status !== 0) {
      return {
        ok: false,
        kind: 'unknown',
        stdout: '',
        stderr: redactGitOutput(addWt.stderr ?? 'worktree add failed'),
      };
    }
    const argv = [
      '-C',
      wt,
      ...pushArgv(input.hooksPath, input.remote, input.squashCommit, input.branch),
    ];
    const r = runGitChild(argv, env, input.timeoutMs ?? 120_000);
    const stdout = redactGitOutput(r.stdout ?? '');
    const stderr = redactGitOutput(r.stderr ?? '');
    const kind = classifyPush(stdout, r.status, stderr);
    return { ok: kind === 'ok', kind, stdout, stderr };
  } finally {
    spawnSync('git', ['-C', input.repoPath, 'worktree', 'remove', '--force', wt], {
      encoding: 'utf8',
      timeout: 15_000,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    rmSync(stageDir, { recursive: true, force: true });
  }
}

/** Inspect the exact destination. An ancestry test alone cannot prove who created the range. */
export function inspectPushRange(
  repo: string,
  remote: string,
  branch: string,
  local: string,
  owned: (commit: string) => boolean,
) {
  const read = (args: string[], timeout = 20000) =>
    spawnSync('git', ['-C', repo, '--no-replace-objects', ...args], {
      encoding: 'utf8',
      timeout,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        GIT_TERMINAL_PROMPT: '0',
        GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes',
      },
    });
  const failed = (kind: string) => ({
    relation: 'fetch_failed' as const,
    remoteRevision: null,
    fetchErrorKind: kind,
    ahead: [] as string[],
  });
  if (
    !remote ||
    remote.startsWith('-') ||
    read(['check-ref-format', 'refs/remotes/' + remote + '/' + branch]).status !== 0
  )
    return failed('invalid_remote');
  // A separate push URL or multiple push URLs invalidate a proof about the fetch URL.
  const source = read(['remote', 'get-url', remote]),
    dest = read(['remote', 'get-url', '--push', '--all', remote]);
  if (
    source.status !== 0 ||
    dest.status !== 0 ||
    source.stdout !== dest.stdout ||
    !source.stdout.trim() ||
    read(['config', '--bool', '--get', 'remote.' + remote + '.mirror']).stdout.trim() === 'true'
  )
    return failed('unverified_destination');
  const tracking = 'refs/remotes/' + remote + '/' + branch;
  const fetch = runGitChild(
    [
      '-C',
      repo,
      '--no-replace-objects',
      'fetch',
      '--no-tags',
      '--no-recurse-submodules',
      remote,
      '+refs/heads/' + branch + ':' + tracking,
    ],
    {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes',
    },
    120000,
  );
  if (fetch.status !== 0)
    return failed(classifyPush(fetch.stdout ?? '', fetch.status, fetch.stderr ?? ''));
  const rev = read(['rev-parse', '--verify', tracking + '^{commit}']);
  if (rev.status !== 0) return failed('remote_revision_missing');
  const remoteRevision = rev.stdout.trim();
  const result = (relation: PushPlanRelation, ahead: string[] = []) => ({
    relation,
    remoteRevision,
    fetchErrorKind: null,
    ahead,
  });
  if (remoteRevision === local) return result('equal');
  const range = read(['rev-list', remoteRevision + '..' + local, '--']);
  if (range.status !== 0) return failed('history_unavailable');
  const ahead = range.stdout.split('\n').filter(Boolean);
  if (!ahead.length) return result('local_behind_remote');
  if (!ahead.every(owned)) return result('local_ahead_user_commits', ahead);
  const ff = read(['merge-base', '--is-ancestor', remoteRevision, local]);
  if (ff.status !== 0 && ff.status !== 1) return failed('history_unavailable');
  return result(ff.status === 0 ? 'local_ahead_mq_only' : 'diverged_mq_only', ahead);
}

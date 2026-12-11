import { scan } from '../domain/secrets.js';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { hash } from '../domain/hash.js';

export const FORBIDDEN_HOOK_SKIP_FLAGS = ['--no-verify', '-n', 'core.hooksPath=/dev/null'] as const;

export interface HookFingerprintEntry {
  name: string;
  path: string;
  sha256: string;
}

export interface CommitHookRunResult {
  ok: boolean;
  failedStage: 'pre-commit' | 'commit-msg' | null;
  hooksPath: string;
  hookFingerprint: HookFingerprintEntry[];
  inputTree: string;
  outputTree: string;
  hookModifiedFiles: string[];
  stdout: string;
  stderr: string;
  exitCode: number;
  preCommitKey: string | null;
}

/** Resolves the repository's absolute hooks path via `git rev-parse --git-path hooks` (R25.2). */
export function resolveHooksPath(repoPath: string): string {
  const r = spawnSync(
    'git',
    ['-C', repoPath, 'rev-parse', '--path-format=absolute', '--git-path', 'hooks'],
    {
      encoding: 'utf8',
      timeout: 5_000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    },
  );
  if (r.status === 0 && r.stdout.trim()) return r.stdout.trim();
  return resolve(repoPath, '.git', 'hooks');
}

/** Computes SHA-256 fingerprints of existing `pre-commit` and `commit-msg` hooks. */
export function computeHookFingerprint(hooksPath: string): HookFingerprintEntry[] {
  const out: HookFingerprintEntry[] = [];
  for (const name of ['pre-commit', 'commit-msg']) {
    const p = join(hooksPath, name);
    if (existsSync(p) && statSync(p).isFile()) {
      out.push({ name, path: p, sha256: hash(readFileSync(p)) });
    }
  }
  return out;
}

/** Pure argv builder for running a single git hook; NEVER emits `--no-verify`, `-n`, or `/dev/null` (Property 82). */
export function hookRunArgv(
  worktree: string,
  hooksPath: string,
  hookName: 'pre-commit' | 'commit-msg',
  extraArgs: string[] = [],
): string[] {
  return [
    '-C',
    worktree,
    '-c',
    `core.hooksPath=${hooksPath}`,
    'hook',
    'run',
    '--ignore-missing',
    hookName,
    ...(extraArgs.length ? ['--', ...extraArgs] : []),
  ];
}

function runGit(args: string[], timeoutMs = 300_000) {
  return spawnSync('git', args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * Executes `pre-commit` and `commit-msg` hooks in an isolated temporary detached worktree
 * checked out at `parent` with `tree` staged into index (R25.2～25.5, Property 82).
 *
 * - Never skips hooks (`--no-verify` does not exist anywhere in this path).
 * - If `pre-commit` modifies files, writes a new tree and reports `hookModifiedFiles`.
 * - If `pre-commit` fails, does not run `commit-msg`.
 * - Supports `skipPreCommit` ONLY when reusing a cached passing `preCommitKey` during `commit_message_resolve` (R25.35).
 */
export function runCommitHooks(input: {
  repoPath: string;
  parent: string;
  tree: string;
  message: string;
  timeoutMs?: number;
  reusePreCommitKey?: string | null;
}): CommitHookRunResult {
  const hooksPath = resolveHooksPath(input.repoPath);
  const fingerprint = computeHookFingerprint(hooksPath);
  const preCommitKey = hash(
    JSON.stringify({
      parent: input.parent,
      tree: input.tree,
      preCommit: fingerprint.find((h) => h.name === 'pre-commit')?.sha256 ?? 'none',
    }),
  );

  const secrets = scan(input.message);
  if (secrets.length)
    return {
      ok: false,
      failedStage: 'commit-msg',
      hooksPath,
      hookFingerprint: fingerprint,
      inputTree: input.tree,
      outputTree: input.tree,
      hookModifiedFiles: [],
      stdout: '',
      stderr: 'commit_message_secret: ' + secrets.join(', '),
      exitCode: 1,
      preCommitKey: null,
    };
  // Fast path: neither pre-commit nor commit-msg exists on disk -> pass immediately.
  if (fingerprint.length === 0) {
    return {
      ok: true,
      failedStage: null,
      hooksPath,
      hookFingerprint: fingerprint,
      inputTree: input.tree,
      outputTree: input.tree,
      hookModifiedFiles: [],
      stdout: '',
      stderr: '',
      exitCode: 0,
      preCommitKey,
    };
  }

  const stageDir = mkdtempSync(join(tmpdir(), 'baton-hooks-'));
  const wt = join(stageDir, 'wt');
  const msgFile = join(stageDir, 'COMMIT_MSG');
  writeFileSync(msgFile, input.message, 'utf8');

  try {
    const addWt = runGit(
      ['-C', input.repoPath, 'worktree', 'add', '--detach', wt, input.parent],
      20_000,
    );
    if (addWt.status !== 0) {
      throw new Error(`failed to create hook worktree: ${addWt.stderr}`);
    }
    const readTree = runGit(['-C', wt, 'read-tree', '-u', '--reset', input.tree], 20_000);
    if (readTree.status !== 0) {
      throw new Error(`failed to stage tree in hook worktree: ${readTree.stderr}`);
    }

    let combinedStdout = '';
    let combinedStderr = '';
    let outputTree = input.tree;
    let hookModifiedFiles: string[] = [];

    const reusePreCommit = input.reusePreCommitKey === preCommitKey;
    if (!reusePreCommit) {
      const pre = runGit(hookRunArgv(wt, hooksPath, 'pre-commit'), input.timeoutMs ?? 300_000);
      combinedStdout += pre.stdout ?? '';
      combinedStderr += pre.stderr ?? '';
      if (pre.status !== 0) {
        return {
          ok: false,
          failedStage: 'pre-commit',
          hooksPath,
          hookFingerprint: fingerprint,
          inputTree: input.tree,
          outputTree,
          hookModifiedFiles,
          stdout: combinedStdout,
          stderr: combinedStderr,
          exitCode: pre.status ?? 1,
          preCommitKey,
        };
      }
      runGit(['-C', wt, 'add', '-A'], 20_000);
      const wtTreeRes = runGit(['-C', wt, 'write-tree'], 20_000);
      if (wtTreeRes.status === 0) {
        outputTree = wtTreeRes.stdout.trim();
        if (outputTree !== input.tree) {
          const diffNames = runGit(
            ['-C', wt, 'diff', '--name-only', input.tree, outputTree],
            10_000,
          );
          hookModifiedFiles = (diffNames.stdout ?? '')
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean);
        }
      }
    }

    const msgHook = runGit(
      hookRunArgv(wt, hooksPath, 'commit-msg', [msgFile]),
      input.timeoutMs ?? 300_000,
    );
    combinedStdout += msgHook.stdout ?? '';
    combinedStderr += msgHook.stderr ?? '';
    if (msgHook.status !== 0) {
      return {
        ok: false,
        failedStage: 'commit-msg',
        hooksPath,
        hookFingerprint: fingerprint,
        inputTree: input.tree,
        outputTree,
        hookModifiedFiles,
        stdout: combinedStdout,
        stderr: combinedStderr,
        exitCode: msgHook.status ?? 1,
        preCommitKey,
      };
    }

    return {
      ok: true,
      failedStage: null,
      hooksPath,
      hookFingerprint: fingerprint,
      inputTree: input.tree,
      outputTree,
      hookModifiedFiles,
      stdout: combinedStdout,
      stderr: combinedStderr,
      exitCode: 0,
      preCommitKey,
    };
  } finally {
    runGit(['-C', input.repoPath, 'worktree', 'remove', '--force', wt], 15_000);
    rmSync(stageDir, { recursive: true, force: true });
  }
}

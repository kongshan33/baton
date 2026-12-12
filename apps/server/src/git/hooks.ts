import { runOfflineCheck } from '../workspace/offline-check.js';
import { scan } from '../domain/secrets.js';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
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
  control?: { controlDir: string; jobId: string };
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
  const temp = join(stageDir, 'tmp');
  mkdirSync(temp);
  const msgFile = join(temp, 'COMMIT_MSG');
  writeFileSync(msgFile, input.message, 'utf8');

  let removable = true;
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

    const meta = runGit(['-C', wt, 'rev-parse', '--absolute-git-dir']);
    if (meta.status !== 0) throw new Error('hook worktree metadata unavailable');
    const runHook = (name: 'pre-commit' | 'commit-msg', args: string[] = []) => {
      const logDir = join(stageDir, name);
      mkdirSync(logDir);
      const control = input.control && {
        ...input.control,
        controlDir: join(input.control.controlDir, name),
      };
      if (control) mkdirSync(control.controlDir, { mode: 0o700 });
      removable = false;
      const r = runOfflineCheck({
        control,
        stateDir: stageDir,
        cwd: wt,
        temp,
        logDir,
        argv: ['git', ...hookRunArgv(wt, hooksPath, name, args)],
        extraWritable: [wt, meta.stdout.trim()],
        timeoutMs: input.timeoutMs ?? 300000,
      });
      if (!r.cleanup?.quiescent) throw new Error('hook process cleanup unconfirmed');
      removable = true;
      return {
        stdout: r.stdout,
        stderr: r.error ?? r.stderr,
        status: r.cleanup?.quiescent && !r.error ? r.exitCode : null,
      };
    };
    let combinedStdout = '';
    let combinedStderr = '';
    let outputTree = input.tree;
    let hookModifiedFiles: string[] = [];

    const reusePreCommit = input.reusePreCommitKey === preCommitKey;
    if (!reusePreCommit) {
      const pre = runHook('pre-commit');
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
      if (runGit(['-C', wt, 'add', '-A'], 20_000).status !== 0)
        throw new Error('cannot inspect hook output');
      const wtTreeRes = runGit(['-C', wt, 'write-tree'], 20_000);
      if (wtTreeRes.status !== 0) throw new Error('cannot inspect hook tree');
      {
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

    const msgHook = runHook('commit-msg', [msgFile]);
    const changed = runGit([
      '-C',
      wt,
      'status',
      '--porcelain=v1',
      '--no-renames',
      '-z',
      '--untracked-files=all',
    ]);
    if (changed.status !== 0) throw new Error('cannot inspect commit-msg output');
    if (
      changed.stdout.split('\0').some((s) => s.length > 2 && s[1] !== ' ') ||
      runGit(['-C', wt, 'write-tree']).stdout.trim() !== outputTree
    ) {
      hookModifiedFiles = [
        ...new Set([
          ...hookModifiedFiles,
          ...changed.stdout
            .split('\0')
            .filter(Boolean)
            .map((s) => s.slice(3)),
        ]),
      ];
      if (!hookModifiedFiles.length) hookModifiedFiles.push('index');
    }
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
    if (removable) {
      runGit(['-C', input.repoPath, 'worktree', 'remove', '--force', wt], 15_000);
      rmSync(stageDir, { recursive: true, force: true });
    }
  }
}

/**
 * Offline check execution shared by `Workspaces.check`, trial runs and Merge_Queue reruns
 * (design 15.5, 15.6; R20.23). Every command runs under `checkProfile` through
 * `packages/harness/runtime/check.py` (new process group + TreeGuard). There is no unsandboxed
 * branch: when the platform or the self-test cannot confirm confinement the command does not run
 * and the result carries infra `sandbox_unavailable`.
 *
 * API (for checks/trial.ts and the workflow):
 * - `runOfflineCheck(options)` / `runOfflineCheckAsync(options)` → `OfflineCheckResult`
 * - `readCheckReport(format, run)` → report text for `extractFailures`
 * - `checkerRuntime()` → python and check.py paths
 *
 * Directory contract: `temp` and any explicitly granted `extraWritable` paths are the only
 * writable locations. `cwd` is read-only unless it is a separately granted trial worktree. `logDir` must exist, must not be inside any writable path, and receives
 * stdout/stderr, so the command cannot rewrite its own evidence.
 */
import { harnessPython } from '../domain/harness-python.js';
import { spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  closeSync,
  realpathSync,
} from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkProfile } from '../domain/sandbox.js';
import type { InfraReason, ReportFormat } from '../domain/types.js';
import { ensureSandboxSelftest } from './selftest.js';

/** R20 items: default 600 s, configurable 10–1800 s. P3 definitions keep their own 120 s bound. */
export const R20_DEFAULT_TIMEOUT_MS = 600_000;
export const R20_MIN_TIMEOUT_MS = 10_000;
export const R20_MAX_TIMEOUT_MS = 1_800_000;
/** R20 output limit; P3 checks keep the legacy 1 MiB default of check.py. */
export const R20_OUTPUT_LIMIT = 8 * 1024 * 1024;
export const LEGACY_OUTPUT_LIMIT = 1024 * 1024;
const REPORT_READ_LIMIT = 8 * 1024 * 1024;

export interface OfflineCheckOptions {
  /** Directory holding `sandbox-selftest.json` (the service state directory). */
  stateDir: string;
  cwd: string;
  temp: string;
  logDir: string;
  argv: string[];
  timeoutMs: number;
  /** Additional writable directories, e.g. the worktree's `.git/worktrees/<id>` metadata. */
  extraWritable?: string[];
  /** Overrides from the dependency mount (PATH prefix, VIRTUAL_ENV, PYTHONPATH). */
  env?: Record<string, string>;
  reportFormat?: ReportFormat;
  /** Parent-owned control files for supervisor cancellation and durable cleanup receipts. */
  control?: { controlDir: string; jobId: string };
  maxOutputBytes?: number;
  /** Test hook: replaces the self-test (never used by production callers). */
  selftest?: () => { ok: boolean; detail?: string };
}

export interface OfflineCheckResult {
  /** Infra when the command never ran; the run is then not a candidate failure (R20.25). */
  failureClass: 'infra' | null;
  infraReason: InfraReason | null;
  exitCode: number | null;
  error: string | null;
  stdout: string;
  stderr: string;
  stdoutPath?: string;
  stderrPath?: string;
  cleanup?: { quiescent: boolean; [k: string]: unknown };
  /** Path of the TAP file when `reportFormat` is tap. */
  tapPath?: string;
  /** Detail of a failed sandbox self-test, for logs only. */
  detail?: string;
}

function batonRoot() {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (;;) {
    const pkg = resolve(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        if (
          (JSON.parse(readFileSync(pkg, 'utf8')) as { name?: unknown }).name === '@baton/monorepo'
        )
          return dir;
      } catch {
        // keep walking up
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return resolve('.');
    dir = parent;
  }
}

/** Resolves the Python interpreter and check.py from Baton's install root regardless of cwd. */
export function checkerRuntime() {
  const root = batonRoot();
  return {
    python: harnessPython(root),
    script: resolve(root, 'packages/harness/runtime/check.py'),
  };
}

function infra(reason: InfraReason, detail?: string): OfflineCheckResult {
  return {
    failureClass: 'infra',
    infraReason: reason,
    exitCode: null,
    error: reason,
    stdout: '',
    stderr: '',
    cleanup: { quiescent: true },
    ...(detail ? { detail } : {}),
  };
}

/** Quotes one NODE_OPTIONS value when it contains whitespace. */
function nodeOption(value: string) {
  return /[\s"\\]/.test(value) ? JSON.stringify(value) : value;
}

function inside(path: string, root: string) {
  const r = relative(root, path);
  return r === '' || (!r.startsWith('..') && !isAbsolute(r));
}

interface Prepared {
  pythonArgs: string[];
  python: string;
  tapPath?: string;
  wallTimeout: number;
}

function prepare(o: OfflineCheckOptions): Prepared | OfflineCheckResult {
  if (!o.argv.length || o.argv.some((v) => typeof v !== 'string' || v.includes('\0')))
    throw new Error('invalid check argv');
  const selftest = o.selftest ? o.selftest() : ensureSandboxSelftest(o.stateDir);
  if (!selftest.ok) return infra('sandbox_unavailable', selftest.detail);
  const cwd = realpathSync(o.cwd),
    temp = realpathSync(o.temp),
    logDir = realpathSync(o.logDir);
  // A candidate check can read its snapshot but cannot alter it. Trials may explicitly
  // add their disposable worktree; a cwd alone is never a write grant.
  const writable = [temp, ...(o.extraWritable ?? []).map((p) => realpathSync(p))];
  if (writable.some((w) => inside(logDir, w)))
    throw new Error('check log directory must not be writable by the check');
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: temp,
    TMPDIR: temp,
    GIT_CEILING_DIRECTORIES: dirname(temp),
    CI: '1',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    PYTHONDONTWRITEBYTECODE: '1',
    ...(o.env ?? {}),
  };
  let tapPath: string | undefined;
  if (o.reportFormat === 'tap') {
    tapPath = resolve(temp, 'tap.txt');
    env.NODE_OPTIONS = [
      '--test-reporter=spec',
      '--test-reporter-destination=stdout',
      '--test-reporter=tap',
      '--test-reporter-destination=' + nodeOption(tapPath),
    ].join(' ');
  }
  const { python, script } = checkerRuntime();
  if (o.control && writable.some((w) => inside(realpathSync(o.control!.controlDir), w)))
    throw new Error('check control directory must not be writable by the check');
  const payload = {
    ...o.control,
    argv: ['/usr/bin/sandbox-exec', '-p', checkProfile({ writable }), ...o.argv],
    cwd,
    temp,
    logDir,
    env,
    timeout: o.timeoutMs,
    maxOutputBytes: o.maxOutputBytes ?? R20_OUTPUT_LIMIT,
  };
  return {
    python,
    pythonArgs: [script, JSON.stringify(payload)],
    tapPath,
    // The supervisor enforces the deadline; this outer bound only covers a wedged supervisor.
    wallTimeout: o.timeoutMs + 15_000,
  };
}

function parse(stdout: string, tapPath?: string): OfflineCheckResult {
  try {
    const observed = JSON.parse(stdout) as Omit<
      OfflineCheckResult,
      'failureClass' | 'infraReason' | 'tapPath'
    >;
    return { failureClass: null, infraReason: null, ...observed, ...(tapPath ? { tapPath } : {}) };
  } catch {
    return {
      failureClass: null,
      infraReason: null,
      exitCode: null,
      error: 'checker_supervisor_failed',
      stdout: '',
      stderr: '',
      // Without the supervisor's receipt, process-tree cleanup is unconfirmed.
      cleanup: { quiescent: false },
    };
  }
}

/** Synchronous variant for detached execution and standalone checks; blocks for at most `timeoutMs` + 15 s. */
export function runOfflineCheck(o: OfflineCheckOptions): OfflineCheckResult {
  const p = prepare(o);
  if ('failureClass' in p) return p;
  const r = spawnSync(p.python, p.pythonArgs, {
    encoding: 'utf8',
    timeout: p.wallTimeout,
    maxBuffer: 1_048_576,
  });
  return parse(r.stdout ?? '', p.tapPath);
}

/** Asynchronous variant for long-running trial jobs; never blocks the event loop. */
export function runOfflineCheckAsync(o: OfflineCheckOptions): Promise<OfflineCheckResult> {
  const p = prepare(o);
  if ('failureClass' in p) return Promise.resolve(p);
  return new Promise((done) => {
    const child = spawn(p.python, p.pythonArgs, { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    let size = 0;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d: string) => {
      size += d.length;
      if (size <= 1_048_576) out += d;
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), p.wallTimeout);
    child.on('error', () => {
      clearTimeout(timer);
      done(parse('', p.tapPath));
    });
    child.on('close', () => {
      clearTimeout(timer);
      done(parse(out, p.tapPath));
    });
  });
}

/** Reads a regular, non-symlink file under `root`, capped at 8 MiB; null otherwise. */
function readBounded(path: string, root: string): string | null {
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > REPORT_READ_LIMIT) return null;
    const real = realpathSync(path);
    if (!inside(real, realpathSync(root))) return null;
    const fd = openSync(real, 'r');
    try {
      const buf = Buffer.alloc(Math.min(st.size, REPORT_READ_LIMIT));
      const n = readSync(fd, buf, 0, buf.length, 0);
      return buf.subarray(0, n).toString('utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
}

/**
 * Returns the text `extractFailures` should parse: the TAP file for tap, the declared JUnit XML
 * (relative to `cwd`) for junit, otherwise stdout. Call before the stage is removed. An absent
 * or unreadable report returns '' so the extraction is judged incomplete.
 */
export function readCheckReport(
  format: ReportFormat | 'stdout',
  run: OfflineCheckResult,
  where: { cwd: string; temp: string; junitPath?: string | null },
): string {
  if (format === 'none') return '';
  if (format === 'tap') return (run.tapPath && readBounded(run.tapPath, where.temp)) || '';
  if (format === 'junit') {
    if (!where.junitPath) return '';
    const path = resolve(where.cwd, where.junitPath);
    return (existsSync(dirname(path)) && readBounded(path, where.cwd)) || '';
  }
  return (run.stdoutPath && readBounded(run.stdoutPath, dirname(run.stdoutPath))) || '';
}

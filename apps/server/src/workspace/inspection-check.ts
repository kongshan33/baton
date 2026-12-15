import { spawn, spawnSync, type ChildProcessByStdio } from 'node:child_process';
import {
  closeSync,
  constants,
  copyFileSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import type { Readable } from 'node:stream';
import { hash } from '../domain/hash.js';
import { checkProfile, sbplString, seatbeltCommand, SEATBELT_EXEC } from '../domain/sandbox.js';
import type { InspectionEvidence, InspectionPlan, InspectionTicket } from '../domain/types.js';
import type { Store } from '../store/store.js';
import {
  dependencyRoot,
  isWithin,
  lockfileOf,
  mountCheckDeps,
  npmLinkedPackages,
  readCaches,
  readDependencyFiles,
} from './check-deps.js';
import { verifyInspectionTree } from './inspection.js';
import { checkerRuntime, R20_OUTPUT_LIMIT } from './offline-check.js';
import { sandboxProbe } from './checker-runtime.js';
import { ensureSandboxSelftest } from './selftest.js';

interface Job {
  store: Store;
  directory: string;
  plan: InspectionPlan;
  ticket: InspectionTicket;
  index: number;
  cwd: string;
  stage: string;
  admitted(): boolean;
  command: string;
  timeout: number;
}

type Result = { quiescent: boolean; check: InspectionEvidence['checks'][number] };

function owner(ticket: InspectionTicket, index: number) {
  return hash(
    JSON.stringify([
      ticket.projectId,
      ticket.inspectionId,
      ticket.action,
      ticket.id,
      ticket.attempt,
      ticket.snapshotDigest,
      index,
    ]),
  );
}

function readPrivateFile(path: string, limit: number) {
  const st = lstatSync(path);
  if (!st.isFile() || st.nlink !== 1 || st.size > limit) throw new Error('invalid inspection file');
  return readFileSync(path);
}

function syncDirectory(path: string) {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

// No PID-based recovery. Only check.py can acknowledge the original job after TreeGuard.stop().
// An empty stage is pre-launch. An invalid intent or a missing receipt after launch
// keeps the entire private stage and holder until the controller can confirm quiescence.
export function reconcileInspectionCheck(
  ticket: InspectionTicket,
  index: number,
  stage: string,
  cancel: boolean,
): boolean {
  try {
    const control = join(stage, 'control');
    if (!lstatSync(stage).isDirectory()) return false;
    const info = lstatSync(control, { throwIfNoEntry: false });
    if (info && !info.isDirectory()) return false;
    const intent = join(control, 'intent');
    if (!info || !lstatSync(intent, { throwIfNoEntry: false })) {
      const logs = join(stage, 'logs');
      const output = lstatSync(logs, { throwIfNoEntry: false });
      return (
        (!info || !readdirSync(control).length) &&
        (!output || (output.isDirectory() && !readdirSync(logs).length))
      );
    }
    const jobId = owner(ticket, index);
    if (readPrivateFile(intent, 64).toString() !== jobId) return false;
    const receipt = join(control, 'receipt.json');
    if (lstatSync(receipt, { throwIfNoEntry: false })) {
      const data = JSON.parse(readPrivateFile(receipt, 64 * 1024).toString());
      return (
        data.jobId === jobId &&
        data.cleanup?.quiescent === true &&
        Array.isArray(data.cleanup.remaining) &&
        data.cleanup.remaining.length === 0 &&
        Array.isArray(data.cleanup.errors) &&
        data.cleanup.errors.length === 0
      );
    }
    if (cancel) {
      const path = join(control, 'cancel');
      if (!lstatSync(path, { throwIfNoEntry: false }))
        writeFileSync(path, jobId, { mode: 0o600, flag: 'wx', flush: true });
    }
  } catch {
    return false;
  }
  return false;
}

const basePath = [
  dirname(process.execPath),
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
  '/opt/homebrew/bin',
  '/usr/local/bin',
].join(':');

export function inspectionSandbox(
  directory: string,
  readable: string[],
  denied: string[],
  temp: string,
) {
  const tools = [
    '/System',
    '/bin',
    '/sbin',
    '/usr/bin',
    '/usr/sbin',
    '/usr/lib',
    '/usr/libexec',
    '/usr/share',
    '/Library/Developer/CommandLineTools',
    '/Library/Frameworks',
    '/opt/homebrew/Cellar',
    '/opt/homebrew/opt',
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/local/lib',
  ];
  const files = [
    realpathSync(process.execPath),
    '/private/var/select/sh',
    '/dev/null',
    '/dev/random',
    '/dev/urandom',
  ];
  const subpaths = (paths: string[]) =>
    paths.map((p) => '(subpath ' + sbplString(p) + ')').join(' ');
  // The normal offline profile permits loopback and host reads. Inspections admit neither.
  // Neither the service state nor the checked-out repository is granted here.
  const scope = {
    kind: 'inspection' as const,
    writable: [temp],
    tools,
    files,
    directory,
    readable: [temp, ...readable],
    denied,
  };
  const policy = [
    checkProfile({ ...scope, denyLoopback: true }),
    '(deny mach-lookup)',
    '(deny process-info*)',
    '(allow process-info* (target self))',
    '(deny signal)',
    '(allow signal (target self))',
    '(deny file-read*)',
    // macOS needs the root vnode to start a process and /bin/sh reads
    // its system selector. Literal matches never grant a subtree.
    '(allow file-read-data (literal "/"))',
    '(allow file-read* ' +
      subpaths(tools) +
      ' ' +
      files.map((p) => '(literal ' + sbplString(p) + ')').join(' ') +
      ')',
    '(deny file-read* ' + subpaths([directory]) + ')',
    '(allow file-read* ' + subpaths(scope.readable) + ')',
    '(deny file-read* ' + subpaths(denied) + ')',
  ].join('\n');
  return { scope, policy };
}

interface Run {
  exitCode: number | null;
  error: string | null;
  cleanup: { quiescent: boolean };
}

async function supervise(
  runtime: ReturnType<typeof checkerRuntime>,
  stage: string,
  env: Record<string, string>,
  timeout: number,
  payload: object,
): Promise<Run | null> {
  // Same trusted check.py, bounded pipes, deadline and process-tree owner as offline-check.
  // A runner failure after spawn is never interpreted as proof of a stop.
  const intent = join(stage, 'control', 'intent');
  let child: ChildProcessByStdio<null, Readable, null>;
  try {
    syncDirectory(dirname(intent));
    syncDirectory(stage);
    child = spawn(runtime.python, ['-I', '-B', runtime.script, JSON.stringify(payload)], {
      cwd: stage,
      env,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: timeout + 15_000,
      killSignal: 'SIGKILL',
    });
  } catch {
    rmSync(intent);
    return null;
  }
  return new Promise((resolve) => {
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (text) => {
      if (output.length <= 256 * 1024) output += text;
    });
    child.stdout.on('error', () => resolve(null));
    child.on('error', () => {
      if (!child.pid) {
        // spawn failed before starting any writer.
        try {
          rmSync(intent);
        } catch {
          /* retain on uncertainty */
        }
      }
      resolve(null);
    });
    child.on('close', (code) => {
      try {
        resolve(code === 0 && output.length <= 256 * 1024 ? JSON.parse(output) : null);
      } catch {
        resolve(null);
      }
    });
  });
}

// Recursive fs.cpSync creates directories using the process umask. Create
// every level privately, without changing the service-wide umask.
function copyInspectionTree(source: string, destination: string) {
  mkdirSync(destination, { mode: 0o700 });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = join(source, entry.name);
    const to = join(destination, entry.name);
    if (entry.isDirectory()) copyInspectionTree(from, to);
    else if (entry.isFile()) copyFileSync(from, to, constants.COPYFILE_EXCL);
    else throw new Error('unexpected inspection entry');
  }
}

export async function runInspectionCheck(job: Job): Promise<Result> {
  const { store, plan, ticket, index, cwd, command, timeout } = job;
  const id = plan.checks[index].id;
  const skip = (reason: string, quiescent = true): Result => ({
    quiescent,
    check: { id, outcome: 'not_run', reason, evidenceRef: null },
  });
  const stopped = () => reconcileInspectionCheck(ticket, index, job.stage, false);
  let ownedStage: string | undefined;
  try {
    const directory = realpathSync(job.directory);
    const stage = realpathSync(job.stage);
    if (
      !isWithin(directory, stage) ||
      !isWithin(directory, realpathSync(cwd)) ||
      !lstatSync(job.stage).isDirectory() ||
      readdirSync(stage).length ||
      !job.admitted()
    )
      return skip('inspection_check_unavailable', stopped());
    if (process.platform !== 'darwin' || !ensureSandboxSelftest(directory).ok)
      return skip('sandbox_unavailable');

    ownedStage = stage;
    const tree = join(stage, 'tree'),
      temp = join(stage, 'temp');
    const controlDir = join(stage, 'control'),
      logDir = join(stage, 'logs');
    if (!verifyInspectionTree(plan, cwd)) return skip('inspection_tree_changed');
    copyInspectionTree(cwd, tree);
    if (!verifyInspectionTree(plan, tree)) return skip('inspection_tree_changed');
    for (const dir of [temp, logDir, controlDir]) mkdirSync(dir, { mode: 0o700 });

    // mountCheckDeps never builds. Supply a no-op miss handler to avoid even proposing a cache.
    const files = readDependencyFiles(tree);
    if ('symlink' in files) return skip('lockfile_unsupported');
    const locks = lockfileOf(files.files);
    const caches = readCaches(store, plan.projectId).filter((row) =>
      locks.some((lock) => lock.hash === row.lockfileHash && lock.ecosystem === row.ecosystem),
    );
    const root = dependencyRoot(directory, plan.projectId);
    if (caches.some((c) => c.state === 'ready') && realpathSync(root) !== root)
      return skip('dependency_cache_missing');
    const mounted = mountCheckDeps(tree, directory, plan.projectId, caches, () => {}, basePath);
    if (!mounted.ok) return skip(mounted.reason);
    const lock = files.files['package-lock.json'];
    const overlays = mounted.readOnly.length && lock ? ['', ...npmLinkedPackages(lock)] : [];

    const env = {
      PATH: basePath,
      HOME: temp,
      TMPDIR: temp,
      CI: '1',
      NO_COLOR: '1',
      FORCE_COLOR: '0',
      GIT_CEILING_DIRECTORIES: stage,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      PYTHONDONTWRITEBYTECODE: '1',
      npm_config_offline: 'true',
      ...mounted.env,
    };
    // Keep the registered worktree and its Git metadata out even if either lives inside
    // a system tool prefix. Service files must remain outside every granted prefix.
    const repo = store.db
      .prepare(
        "SELECT repo_path,git_common_dir FROM projects WHERE id=? AND lifecycle='active' AND repo_status='ok'",
      )
      .get(plan.projectId);
    if (!repo) return skip('inspection_check_unavailable');
    const denied = [
      realpathSync(String(repo.repo_path)),
      realpathSync(String(repo.git_common_dir)),
    ];
    const { scope, policy } = inspectionSandbox(
      directory,
      [tree, ...mounted.readOnly],
      denied,
      temp,
    );
    const shell = ['/bin/sh', '-c'];
    const runtime = checkerRuntime();
    const clean = { PATH: '/usr/bin:/bin', HOME: temp, TMPDIR: temp };
    if (
      !isAbsolute(runtime.python) ||
      !lstatSync(runtime.script).isFile() ||
      spawnSync(runtime.python, ['-I', '-B', '-c', 'import psutil'], {
        cwd: stage,
        env: clean,
        timeout: 5000,
        stdio: 'ignore',
      }).status !== 0
    )
      return skip('checker_runtime_unavailable');
    if (
      sandboxProbe(
        SEATBELT_EXEC,
        policy,
        scope,
        [
          ...shell,
          'test -r . && ! test -r ../control && ! test -r "$1" && ! test -r "$2"',
          'inspection-probe',
          ...denied,
        ],
        clean,
        5000,
        tree,
      ).status !== 0
    )
      return skip('sandbox_unavailable');

    if (!job.admitted()) return skip('inspection_check_unavailable');
    const jobId = owner(ticket, index);
    writeFileSync(join(controlDir, 'intent'), jobId, { mode: 0o600, flag: 'wx', flush: true });
    const supervisorEnv = process.env.BATON_CHECK_PEER
      ? { ...clean, BATON_CHECK_PEER: process.env.BATON_CHECK_PEER }
      : clean;
    const result = await supervise(runtime, stage, supervisorEnv, timeout, {
      scope,
      jobId,
      controlDir,
      logDir,
      cwd: tree,
      temp,
      argv: seatbeltCommand(policy, [...shell, command]),
      env,
      timeout,
      maxOutputBytes: R20_OUTPUT_LIMIT,
    });
    if (!stopped()) return skip('stop_unconfirmed', false);
    // Only entries created by the read-only npm overlay can be detached, after stop.
    for (const path of overlays) {
      if (realpathSync(join(tree, path)) !== join(tree, path))
        return skip('inspection_tree_changed');
      rmSync(join(tree, path, 'node_modules'), { recursive: true, force: true });
    }
    if (!verifyInspectionTree(plan, tree)) return skip('inspection_tree_changed');
    if (result?.cleanup?.quiescent !== true) return skip('checker_unavailable');
    const logs = ['stdout', 'stderr'].map((name) =>
      hash(readPrivateFile(join(logDir, name), R20_OUTPUT_LIMIT)),
    );
    const evidenceRef =
      'check:' + hash(JSON.stringify([jobId, id, result.exitCode, result.error, logs]));
    if (result.error !== null || !Number.isInteger(result.exitCode)) {
      const reason = ['interrupted', 'timeout', 'output_limit'].includes(result.error ?? '')
        ? result.error!
        : 'checker_unavailable';
      return { quiescent: true, check: { id, outcome: 'not_run', reason, evidenceRef } };
    }
    const passed = result.exitCode === 0;
    return {
      quiescent: true,
      check: {
        id,
        outcome: passed ? 'passed' : 'failed',
        reason: passed ? null : 'check_failed',
        evidenceRef,
      },
    };
  } catch {
    return stopped() ? skip('inspection_check_unavailable') : skip('stop_unconfirmed', false);
  } finally {
    // Keep the small ownership receipt for restart. Do not accumulate a whole tree and
    // private output per item. The controller owns the final recursive cleanup and retry.
    if (ownedStage && stopped()) {
      try {
        if (realpathSync(ownedStage) === ownedStage) {
          for (const dir of ['tree', 'logs', 'temp'])
            rmSync(join(ownedStage, dir), { recursive: true, force: true });
        }
      } catch {
        // The controller cannot settle until it has removed the whole private copy.
      }
    }
  }
}

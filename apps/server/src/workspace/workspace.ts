import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  appendFileSync,
  writeFileSync,
  statSync,
  openSync,
  closeSync,
  copyFileSync,
  rmSync,
  realpathSync,
  existsSync,
  chmodSync,
  accessSync,
  constants,
} from 'node:fs';
import { resolve, join, isAbsolute, delimiter, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { Core } from '../core/core.js';
import {
  Conflict,
  type Candidate,
  type CheckRun,
  type InputRequest,
  type ReportFormat,
  type Task,
} from '../domain/types.js';
import { hash } from '../domain/hash.js';
import { detectScopeViolations } from '../domain/scope.js';
import {
  LEGACY_OUTPUT_LIMIT,
  R20_OUTPUT_LIMIT,
  readCheckReport,
  runOfflineCheck,
  type OfflineCheckResult,
} from './offline-check.js';
import { prepareCheckDeps } from './check-deps.js';

export interface CheckOptions {
  /** R20 items (task 16.22): report format for failure extraction and the 8 MiB limit. */
  reportFormat?: ReportFormat;
  junitPath?: string | null;
  itemKey?: string;
  checkSetVersion?: number | null;
  manifestDrift?: boolean;
  /**
   * Failure extraction, injected by the caller: `extractFailures` lives in the checks layer,
   * which this layer cannot import.
   */
  extract?: (
    format: ReportFormat,
    output: string,
    root: string,
  ) => { complete: boolean; ids: string[] };
  /** Test hooks. */
  prepareDeps?: typeof prepareCheckDeps;
  selftest?: () => { ok: boolean; detail?: string };
}

function executableAvailable(command: string, path: string) {
  const candidates = isAbsolute(command)
    ? [command]
    : path.split(delimiter).map((p) => resolve(p, command));
  return candidates.some((p) => {
    try {
      accessSync(p, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  });
}
const generatedExcludes = [
  '__pycache__/',
  '*.pyc',
  '.pytest_cache/',
  '.mypy_cache/',
  '.ruff_cache/',
  '.DS_Store',
  '*.tsbuildinfo',
];

function gitOutput(
  cwd: string,
  args: string[],
  env: NodeJS.ProcessEnv = {},
  stdio: ['pipe' | number, 'pipe' | number, 'pipe'] = ['pipe', 'pipe', 'pipe'],
) {
  const r = spawnSync('git', ['-C', cwd, ...args], {
    env: { ...process.env, ...env },
    stdio,
    timeout: 20_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (r.status !== 0)
    throw new Conflict(`git ${args[0]} failed: ${r.error?.message ?? r.stderr.slice(0, 500)}`);
  return r.stdout;
}
export function git(cwd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  return gitOutput(cwd, args, env).toString().trim();
}

// Keep staging private. Seed tracked entries (including staged additions) without copying
// assume-unchanged flags or staged blob contents into the final worktree snapshot.
function freezeTree(workspace: string, base: string, dir: string) {
  const staging = mkdtempSync(join(dir, 'staging-'));
  const env = { GIT_INDEX_FILE: resolve(staging, 'index') };
  try {
    const rules = resolve(staging, 'generated.ignore');
    // A command-local core.excludesFile replaces Git's user ignore file. Carry its
    // rules forward so global ignores, info/exclude and per-directory rules still apply.
    const defaultConfig = process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
    const configured = gitOutput(workspace, [
      'config',
      '--null',
      '--path',
      '--default',
      join(defaultConfig, 'git', 'ignore'),
      '--get',
      'core.excludesFile',
    ])
      .toString()
      .slice(0, -1);
    const userRules = isAbsolute(configured)
      ? configured
      : resolve(git(workspace, ['rev-parse', '--show-toplevel']), configured);
    if (configured && statSync(userRules, { throwIfNoEntry: false })?.isFile())
      writeFileSync(rules, readFileSync(userRules));
    appendFileSync(rules, '\n' + generatedExcludes.join('\n') + '\n');
    // Feed stage entries through a file so a large repository does not exceed the stdout limit.
    git(workspace, ['read-tree', base], env);
    const entries = resolve(staging, 'tracked');
    const out = openSync(entries, 'w');
    try {
      gitOutput(workspace, ['ls-files', '--full-name', '--stage', '-z'], {}, ['pipe', out, 'pipe']);
    } finally {
      closeSync(out);
    }
    const input = openSync(entries, 'r');
    try {
      gitOutput(workspace, ['update-index', '-z', '--index-info'], env, [input, 'pipe', 'pipe']);
    } finally {
      closeSync(input);
    }
    git(workspace, ['-c', 'core.excludesFile=' + rules, 'add', '-A', '--', '.'], env);
    // Paths still addable under the original rules were excluded by Baton alone.
    const excluded = gitOutput(
      workspace,
      ['ls-files', '--full-name', '--others', '--exclude-standard', '-z'],
      env,
    )
      .toString()
      .split('\0')
      .slice(0, -1);
    return { tree: git(workspace, ['write-tree'], env), excluded };
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
export class Workspaces {
  constructor(
    readonly core: Core,
    readonly artifacts: string,
  ) {
    mkdirSync(artifacts, { recursive: true, mode: 0o700 });
  }
  create(repo: string, destination: string, ref = 'HEAD') {
    const root = realpathSync(repo);
    git(root, ['worktree', 'add', '--detach', resolve(destination), ref]);
    return realpathSync(destination);
  }
  private stopped(t: Task) {
    if (t.activeRun || this.core.facts(t.id).ownership.length)
      throw new Conflict('active writer prevents candidate freeze');
    const attempts = this.core.facts(t.id).attempts;
    if (
      !attempts.length ||
      attempts.some(
        (a) => a.status !== 'stopped' || this.core.driver.inspect(a.runId) !== 'stopped',
      )
    )
      throw new Conflict('stop evidence required');
  }
  freeze(taskId: string, baseline = false): Candidate {
    const t = this.core.task(taskId);
    const verifyStopped = (task: Task) => {
      if (baseline) {
        if (
          task.activeRun ||
          this.core.facts(task.id).ownership.length ||
          this.core.facts(task.id).attempts.length
        )
          throw new Conflict('baseline must precede managed execution');
      } else this.stopped(task);
    };
    verifyStopped(t);
    const base = git(t.workspace, ['rev-parse', 'HEAD']);
    const dir = mkdtempSync(join(this.artifacts, 'freeze-'));
    const { tree, excluded } = freezeTree(t.workspace, base, dir);
    const archive = resolve(dir, 'candidate.tar');
    git(t.workspace, ['archive', '--format=tar', '-o', archive, tree]);
    const changedFiles = baseline
      ? []
      : git(t.workspace, ['diff', '--name-only', base, tree])
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
    const scopeViolations =
      !baseline && t.scopePaths?.length ? detectScopeViolations(changedFiles, t.scopePaths) : [];
    const candidate: Candidate = {
      id: randomUUID(),
      taskId,
      projectId: t.projectId,
      specVersion: t.specVersion,
      tree,
      excluded_generated: excluded,
      ...(scopeViolations.length ? { scopeViolations } : {}),
      base,
      archive,
      sha256: hash(readFileSync(archive)),
      createdAt: Date.now(),
      purpose: baseline ? 'baseline' : 'implementation',
      inputSeq: t.inputSeq,
      policyVersion: this.core.facts(t.id).currentPolicy?.version,
      writerRunId: this.core
        .facts(t.id)
        .attempts.filter((a) => ['IMPLEMENT', 'REPAIR', 'PLAN'].includes(a.phase))
        .at(-1)?.runId,
    };
    chmodSync(archive, 0o400);
    this.core.store.tx(() => {
      const current = this.core.task(taskId);
      if (current.version !== t.version) throw new Conflict('task changed during freeze');
      verifyStopped(current);
      this.core.store.put('candidates', candidate.id, candidate);
      if (scopeViolations.length > 0) {
        const now = this.core.now();
        current.status = 'WAITING_INPUT';
        current.statusChangedAt = now;
        current.version++;
        this.core.store.put('tasks', current.id, current);
        const req: InputRequest = {
          id: randomUUID(),
          taskId: current.id,
          question: `Candidate modified files outside scope_paths: ${scopeViolations.join(', ')}`,
          answer: null,
          status: 'open',
          specVersion: current.specVersion,
          kind: 'scope_violation',
          options: ['expand_scope', 'reject_expansion'],
          meta: { candidateId: candidate.id, files: scopeViolations },
        };
        this.core.store.put('requests', req.id, req);
        this.core.store.sql(
          'INSERT INTO events(id,task_id,version,kind,body) VALUES (?,?,?,?,?)',
          randomUUID(),
          current.id,
          current.version,
          'scope_violation',
          JSON.stringify({ candidateId: candidate.id, files: scopeViolations }),
        );
      }
    });
    return candidate;
  }
  latest(taskId: string) {
    return (
      this.core.store
        .all<Candidate>('candidates')
        .filter((c) => c.taskId === taskId)
        .at(-1) ?? null
    );
  }
  /**
   * Runs one trusted check on a disposable extracted candidate snapshot, offline (R20.23, design 15.6).
   * Only the disposable snapshot directory (`stage/snapshot`, for build/test outputs like `dist/`)
   * and `temp` are writable; the immutable candidate archive, mounted dependency cache, logs, and
   * repository remain read-only. When the sandbox or the dependency cache is unavailable the command
   * does not run and the CheckRun records `failureClass: 'infra'` instead of a failure (R20.24, R20.25).
   */
  check(
    candidateId: string,
    argv: string[],
    timeout = 20_000,
    options: CheckOptions = {},
  ): CheckRun {
    const c = this.core.store.get<Candidate>('candidates', candidateId);
    if (!c || !argv.length || argv.some((v) => typeof v !== 'string' || v.includes('\0')))
      throw new Conflict('invalid check');
    if (hash(readFileSync(c.archive)) !== c.sha256)
      throw new Conflict('candidate artifact modified');
    const id = randomUUID();
    const startedAt = Date.now();
    const stage = mkdtempSync(join(this.artifacts, 'check-'));
    let canRemove = true;
    try {
      const cwd = join(stage, 'snapshot');
      const temp = join(stage, 'tmp');
      const runLogs = join(stage, 'logs');
      mkdirSync(cwd);
      mkdirSync(temp);
      mkdirSync(runLogs, { mode: 0o700 });
      const untar = spawnSync('tar', ['-xf', c.archive, '-C', cwd], { timeout: 10_000 });
      if (untar.status !== 0) throw new Conflict('candidate extraction failed');
      const stateDir = dirname(this.artifacts);
      let observed: OfflineCheckResult;
      let lockfileHash: string | null = null;
      const deps = (options.prepareDeps ?? prepareCheckDeps)(
        this.core.store,
        c.projectId,
        cwd,
        'candidate:' + c.id,
        id,
      );
      if (!deps.ok) {
        lockfileHash = deps.lockfileHash ?? null;
        observed = {
          failureClass: 'infra',
          infraReason: deps.reason,
          exitCode: null,
          error: deps.reason,
          stdout: '',
          stderr: '',
          cleanup: { quiescent: true },
        };
      } else if (!executableAvailable(argv[0], deps.env.PATH ?? process.env.PATH ?? '')) {
        observed = {
          failureClass: null,
          infraReason: null,
          exitCode: null,
          error: 'checker_executable_missing',
          stdout: '',
          stderr: '',
          cleanup: { quiescent: true },
        };
      } else {
        canRemove = false;
        observed = runOfflineCheck({
          stateDir,
          cwd,
          temp,
          logDir: runLogs,
          extraWritable: [cwd],
          argv,
          timeoutMs: timeout,
          env: deps.env,
          reportFormat: options.reportFormat,
          maxOutputBytes: options.reportFormat ? R20_OUTPUT_LIMIT : LEGACY_OUTPUT_LIMIT,
          selftest: options.selftest,
        });
        canRemove = observed.cleanup?.quiescent === true;
      }
      const format = options.reportFormat;
      const extraction =
        format && observed.failureClass !== 'infra' && options.extract
          ? options.extract(
              format,
              readCheckReport(format, observed, { cwd, temp, junitPath: options.junitPath }),
              realpathSync(cwd),
            )
          : null;
      const result: CheckRun = {
        id,
        taskId: c.taskId,
        candidateId,
        definitionHash: hash(JSON.stringify(argv)),
        argv,
        exitCode: observed.exitCode,
        passed:
          observed.failureClass !== 'infra' &&
          observed.exitCode === 0 &&
          !observed.error &&
          observed.cleanup?.quiescent === true,
        error: observed.error,
        stdout: observed.stdout,
        stderr: observed.stderr,
        cleanup: observed.cleanup,
        startedAt,
        failureClass: observed.failureClass,
        infraReason: observed.infraReason,
        lockfileHash,
        itemKey: options.itemKey ?? null,
        checkSetVersion: options.checkSetVersion ?? null,
        extraction,
        ...(options.manifestDrift !== undefined ? { manifestDrift: options.manifestDrift } : {}),
      };
      const logs = resolve(this.artifacts, 'logs');
      mkdirSync(logs, { recursive: true, mode: 0o700 });
      result.logs = {};
      for (const [name, path] of [
        ['stdout', observed.stdoutPath],
        ['stderr', observed.stderrPath],
      ])
        if (path && existsSync(path)) {
          const target = resolve(logs, result.id + '.' + name);
          copyFileSync(path, target);
          const bytes = readFileSync(target);
          result.logs[name!] = { path: target, sha256: hash(bytes), bytes: bytes.length };
        }
      this.core.store.tx(() => this.core.store.put('checks', result.id, result));
      return result;
    } finally {
      // The dependency mount is a symlink; rmSync removes the link, never the cache behind it.
      if (canRemove) rmSync(stage, { recursive: true, force: true });
    }
  }
  restore(candidateId: string, destination: string) {
    const c = this.core.store.get<Candidate>('candidates', candidateId);
    if (!c || !existsSync(destination) || hash(readFileSync(c.archive)) !== c.sha256)
      throw new Conflict('invalid candidate restore');
    const r = spawnSync('tar', ['-xf', c.archive, '-C', destination], { timeout: 10_000 });
    if (r.status !== 0) throw new Conflict('restore failed');
  }
}

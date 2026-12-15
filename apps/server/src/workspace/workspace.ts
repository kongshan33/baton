import { release } from 'node:os';
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  appendFileSync,
  writeFileSync,
  statSync,
  lstatSync,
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
import {
  oracleInputs,
  acceptanceEnvironment,
  installOracleFiles,
  type OracleOverlay,
} from './acceptance-oracle.js';
import type { AcceptanceObservation, LineMutation } from '../domain/types.js';
import { perform, activeOperation } from '../core/operations.js';
import {
  mountCheckDeps,
  prepareCheckDeps,
  readCaches,
  recordMissing,
  type MissingMount,
  type DependencyCacheRow,
} from './check-deps.js';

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
  acceptanceTagsFromReport?: (format: ReportFormat, report: string) => string[];
  acceptance?: {
    oracleFiles: string[];
    observe: (format: ReportFormat, report: string, exit: number) => AcceptanceObservation[];
  };
  overlay?: OracleOverlay[];
  mutation?: LineMutation;
  qualitySeed?: string;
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

export function changedTreePaths(workspace: string, base: string, tree: string): string[] {
  return gitOutput(workspace, ['diff', '--no-renames', '--name-only', '-z', base, tree, '--'])
    .toString()
    .split('\0')
    .filter(Boolean);
}

export function matchesFrozenTree(workspace: string, candidate: Candidate) {
  return (
    git(workspace, ['rev-parse', 'HEAD']) === candidate.base &&
    freezeTree(workspace, candidate.base, dirname(candidate.archive)).tree === candidate.tree
  );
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
/** Check immutable archives without creating a driver or changing a terminal task. */
export class CandidateChecks {
  constructor(
    readonly store: Core['store'],
    readonly artifacts: string,
  ) {
    mkdirSync(artifacts, { recursive: true, mode: 0o700 });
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
    return this.runCheck(candidateId, argv, timeout, options, false);
  }

  /** The caller seals probe outcomes in a Gate 3 receipt, outside the ordinary CheckRun set. */
  probe(candidateId: string, argv: string[], timeout: number, options: CheckOptions) {
    return this.runCheck(candidateId, argv, timeout, options, true);
  }

  /** Blind commands and their raw output stay out of CheckRun records and user-visible logs. */
  checkBlind(candidateId: string, argv: string[], timeout: number) {
    const run = this.runCheck(candidateId, argv, timeout, {}, true);
    return {
      exitCode: run.exitCode,
      durationMs: Math.max(0, Date.now() - run.startedAt),
      ...(run.error ||
      run.failureClass === 'infra' ||
      !(run.cleanup as { quiescent?: boolean })?.quiescent
        ? { errorKind: 'env' as const }
        : {}),
    };
  }

  private runCheck(
    candidateId: string,
    argv: string[],
    timeout: number,
    options: CheckOptions,
    blind: boolean,
  ): CheckRun {
    const c = this.store.get<Candidate>('candidates', candidateId);
    if (!c || !argv.length || argv.some((v) => typeof v !== 'string' || v.includes('\0')))
      throw new Conflict('invalid check');
    const task = this.store.get<Task>('tasks', c.taskId)!;
    const tags = (task.acceptanceItems ?? []).flatMap((a) =>
      a.verify.kind === 'acceptance_test' ? [a.verify.testTag] : [],
    );
    const input: CheckInput = {
      sourceRepo: blind
        ? undefined
        : this.store.get<{ repo: string }>('projects', c.projectId)?.repo,
      c,
      argv,
      timeout,
      options,
      blind,
      artifacts: this.artifacts,
      workspace: task.workspace,
      tags,
      extract: !!options.extract,
      selftest: options.selftest?.(),
      caches: readCaches(this.store, c.projectId),
      stateDir: dirname(this.store.path),
    };
    const { run, missing } = perform(
      this.store,
      'check',
      input,
      () => ({
        run: executeCheck(input, (cwd, id) =>
          (options.prepareDeps ?? prepareCheckDeps)(
            this.store,
            c.projectId,
            cwd,
            'candidate:' + c.id,
            id,
          ),
        ),
        missing: [] as MissingMount[],
      }),
      {
        candidateId,
        recordCheck: !blind,
        timeoutMs: timeout,
        key: [candidateId, argv, options, blind],
      },
    );
    if (missing.length)
      recordMissing(this.store, c.projectId, run.id, 'candidate:' + c.id, missing, {});
    if (!blind) this.store.tx(() => this.store.put('checks', run.id, run));
    return run;
  }
}

export interface CheckInput {
  sourceRepo?: string;
  c: Candidate;
  argv: string[];
  timeout: number;
  options: CheckOptions;
  blind: boolean;
  artifacts: string;
  selftest?: { ok: boolean; detail?: string };
  workspace: string;
  tags: string[];
  extract: boolean;
  caches: DependencyCacheRow[];
  stateDir: string;
}

export function executeIsolatedCheck(
  input: CheckInput,
  control: { jobId: string; controlDir: string },
) {
  const missing: MissingMount[] = [];
  if (input.selftest && !input.selftest.ok) input.options.selftest = () => input.selftest!;
  const run = executeCheck(
    input,
    (cwd) =>
      mountCheckDeps(cwd, input.stateDir, input.c.projectId, input.caches, (rows) =>
        missing.push(...rows),
      ),
    control,
  );
  if (input.blind) {
    run.argv = [];
    run.stdout = '';
    run.stderr = '';
  }
  return { run, missing };
}

function executeCheck(
  input: CheckInput,
  prepare: (cwd: string, id: string) => ReturnType<typeof prepareCheckDeps>,
  control?: { jobId: string; controlDir: string },
): CheckRun {
  const { c, argv, timeout, options, blind, workspace, artifacts } = input;
  const candidateId = c.id;
  if (hash(readFileSync(c.archive)) !== c.sha256) throw new Conflict('candidate artifact modified');
  const id = control?.jobId ?? randomUUID();
  const startedAt = Date.now();
  const stage = mkdtempSync(join(artifacts, 'check-'));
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
    if (options.overlay?.length) installOracleFiles(workspace, cwd, options.overlay);
    const mutation = options.mutation;
    if (mutation) {
      const root = realpathSync(cwd),
        path = resolve(root, mutation.file);
      if (
        !path.startsWith(root + '/') ||
        realpathSync(path) !== path ||
        !lstatSync(path).isFile() ||
        lstatSync(path).nlink !== 1
      )
        throw new Conflict('mutation target is not a regular snapshot file');
      const lines = readFileSync(path, 'utf8').split('\n');
      const original = lines[mutation.line - 1];
      if (original === undefined || original.replace(/\r$/, '') !== mutation.before)
        throw new Conflict('mutation line mismatch');
      lines[mutation.line - 1] = mutation.after + (original.endsWith('\r') ? '\r' : '');
      writeFileSync(path, lines.join('\n'));
    }
    const preexistingJunit = options.junitPath && existsSync(resolve(cwd, options.junitPath));
    const stateDir = dirname(artifacts);
    let observed: OfflineCheckResult;
    let lockfileHash: string | null = null;
    const deps = prepare(cwd, id);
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
        failureClass: 'infra',
        infraReason: 'checker_executable_missing',
        exitCode: null,
        error: 'checker_executable_missing',
        stdout: '',
        stderr: '',
        cleanup: { quiescent: true },
      };
    } else {
      canRemove = false;
      observed = runOfflineCheck({
        sourceRepo: blind ? undefined : input.sourceRepo,
        control,
        stateDir,
        cwd,
        temp,
        logDir: runLogs,
        extraWritable: [cwd],
        argv,
        timeoutMs: timeout,
        env: options.qualitySeed
          ? {
              ...deps.env,
              BATON_TEST_SEED: options.qualitySeed,
              PYTHONHASHSEED: options.qualitySeed,
            }
          : deps.env,
        reportFormat: options.reportFormat,
        maxOutputBytes: options.reportFormat ? R20_OUTPUT_LIMIT : LEGACY_OUTPUT_LIMIT,
        selftest: options.selftest,
      });
      canRemove = observed.cleanup?.quiescent === true;
    }
    const format = options.reportFormat;
    const fallbackFormat = options.acceptanceTagsFromReport ? 'stdout' : 'none';
    const report = readCheckReport(
      format && format !== 'none' ? format : fallbackFormat,
      observed,
      { cwd, temp, junitPath: options.junitPath },
    );
    const extraction =
      format && observed.failureClass !== 'infra' && options.extract
        ? options.extract(format, report, realpathSync(cwd))
        : null;
    const passed =
      observed.failureClass !== 'infra' &&
      observed.exitCode === 0 &&
      !observed.error &&
      observed.cleanup?.quiescent === true;
    const acceptanceObservation =
      options.acceptance &&
      deps.ok &&
      !preexistingJunit &&
      !observed.error &&
      !observed.failureClass &&
      observed.exitCode != null &&
      observed.cleanup?.quiescent &&
      format !== 'pytest' &&
      format !== 'eslint' &&
      format !== 'ruff'
        ? {
            tests: options.acceptance.observe(format ?? 'none', report, observed.exitCode),
            oracleHash: oracleInputs(
              workspace,
              c.tree,
              argv,
              options.acceptance.oracleFiles,
              options.overlay,
            ),
            environmentHash: acceptanceEnvironment(cwd, argv, deps.env, deps.readOnly),
          }
        : undefined;
    const result: CheckRun = {
      ...(observed.failureClass !== 'infra' && observed.exitCode !== null
        ? {
            platform: {
              os: process.platform,
              arch: process.arch,
              release: release(),
              runner: 'seatbelt' as const,
            },
          }
        : {}),
      ...(acceptanceObservation ? { acceptanceObservation } : {}),
      id,
      taskId: c.taskId,
      candidateId,
      definitionHash: hash(JSON.stringify(argv)),
      argv,
      exitCode: observed.exitCode,
      passed,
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
      ...(options.acceptanceTagsFromReport && !preexistingJunit && passed
        ? { passedTestTags: options.acceptanceTagsFromReport(format ?? 'none', report) }
        : {}),
      ...(options.manifestDrift !== undefined ? { manifestDrift: options.manifestDrift } : {}),
    };
    if (blind) return result;
    const logs = resolve(artifacts, 'logs');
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

    return result;
  } finally {
    // The dependency mount is a symlink; rmSync removes the link, never the cache behind it.
    if (canRemove) rmSync(stage, { recursive: true, force: true });
  }
}

export class Workspaces extends CandidateChecks {
  constructor(
    readonly core: Core,
    artifacts: string,
  ) {
    super(core.store, artifacts);
  }
  create(repo: string, destination: string, ref = 'HEAD', branch?: string) {
    const root = realpathSync(repo);
    const mode = branch ? ['--no-track', '-b', branch] : ['--detach'];
    git(root, ['worktree', 'add', ...mode, resolve(destination), ref]);
    return realpathSync(destination);
  }
  private stopped(t: Task) {
    if (
      t.activeRun ||
      activeOperation(this.store, 'task:' + t.id) ||
      this.core.facts(t.id).ownership.length
    )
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
  freeze(
    taskId: string,
    baseline = false,
    options: { base?: string; committedOnly?: boolean } = {},
  ): Candidate {
    const t = this.core.task(taskId);
    const verifyStopped = (task: Task) => {
      if (baseline) {
        if (
          task.activeRun ||
          this.core.facts(task.id).ownership.length ||
          (!options.committedOnly && this.core.facts(task.id).attempts.length)
        )
          throw new Conflict('baseline must precede managed execution');
        if (options.committedOnly && this.core.facts(task.id).attempts.length) this.stopped(task);
      } else this.stopped(task);
    };
    verifyStopped(t);
    const base = options.base ?? git(t.workspace, ['rev-parse', 'HEAD']);
    const dir = mkdtempSync(join(this.artifacts, 'freeze-'));
    const { tree, excluded } =
      baseline && options.committedOnly
        ? { tree: git(t.workspace, ['rev-parse', base + '^{tree}']), excluded: [] }
        : freezeTree(t.workspace, base, dir);
    const archive = resolve(dir, 'candidate.tar');
    git(t.workspace, ['archive', '--format=tar', '-o', archive, tree]);
    const changedFiles = baseline ? [] : changedTreePaths(t.workspace, base, tree);
    // Repair consent lists literal files. Replacing a file with a directory cannot widen scope.
    const scopeViolations = baseline
      ? []
      : t.linkedRepair
        ? changedFiles.filter((file) => !t.scopePaths?.includes(file))
        : t.scopePaths?.length
          ? detectScopeViolations(changedFiles, t.scopePaths)
          : [];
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
        .filter((c) => c.taskId === taskId && c.kind !== 'replay')
        .at(-1) ?? null
    );
  }
  restore(candidateId: string, destination: string) {
    const c = this.core.store.get<Candidate>('candidates', candidateId);
    if (!c || !existsSync(destination) || hash(readFileSync(c.archive)) !== c.sha256)
      throw new Conflict('invalid candidate restore');
    const r = spawnSync('tar', ['-xf', c.archive, '-C', destination], { timeout: 10_000 });
    if (r.status !== 0) throw new Conflict('restore failed');
  }
}

/**
 * Dependency cache build jobs and the "allow dependency install scripts" switch (design 15.6, R20.27～20.34).
 *
 * API for the server layer (RPC registration lives there, not here):
 * - `deps_get` -> `caches.get(projectId)`; read-only, projectAccess.
 * - `deps_cache_build` -> `caches.build({ projectId, ecosystem, lockfileHash?, idempotencyKey }, { by, via, identity })`.
 *   Returns `{ jobId, existing }` once the row is `building`; the build runs asynchronously.
 *   `caches.wait(jobId)` resolves with the final `BuildOutcome` (CLI waits on it).
 *   HIGH_RISK `deps_cache_build` must be checked by the caller; this class also rejects non-local `via`.
 * - `deps_scripts_set` -> `caches.setScripts(projectId, allowed, actor)`; returns `{ allowed, changed }`.
 *   Enabling requires HIGH_RISK `dependency_scripts_enable` in the server; this class also rejects
 *   enabling unless `via` is `command_center` or `cli` (and `identity`, when given, is `user`).
 *   Show `DEPENDENCY_SCRIPTS_NOTICE` before confirming.
 * - Startup: call `caches.recover()` once, before serving.
 * - `caches.onReady(listener)`: fired after a cache becomes ready so waiting checks can re-run.
 * Errors are `DependencyCacheError` with `code`: `invalid` (400), `not_found` (404),
 * `forbidden_channel` (403), `conflict` (409).
 *
 * Lookup and read-only mounting for checks (`prepareCheckDeps`, `resolveDependencyCache`, `lockfileOf`) live
 * in `../workspace/check-deps.ts` so `Workspaces.check` can use them; they are re-exported here.
 */
import { harnessPython } from '../domain/harness-python.js';
import { execFile, spawnSync } from 'node:child_process';
import { publishJobProgress } from '../store/project-jobs.js';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { buildProfile, SEATBELT_EXEC, seatbeltCommand } from '../domain/sandbox.js';
import { hash } from '../domain/hash.js';
import type { Candidate } from '../domain/types.js';
import type { Store } from '../store/store.js';
import {
  dependencyRoot,
  isWithin,
  LOCKFILE_OF,
  MANIFEST_OF,
  npmLinkedPackages,
  type DependencyCacheState,
  type DependencyEcosystem,
} from '../workspace/check-deps.js';

export {
  lockfileOf,
  resolveDependencyCache,
  prepareCheckDeps,
  dependencyRoot,
  type DependencyEcosystem,
  type DependencyCacheState,
  type DependencyFiles,
  type DependencyResolution,
  type Lockfile,
  type PrepareCheckDepsResult,
  type PrepareCheckDepsOptions,
  type DependencyCacheMissing,
} from '../workspace/check-deps.js';

export const DEPENDENCY_SCRIPTS_NOTICE = '依赖的安装脚本将在沙箱内运行，你需要自行审计该项目的依赖';
export const DEFAULT_BUILD_TIMEOUT_MS = 600_000;
export const MIN_BUILD_TIMEOUT_MS = 60_000;
export const MAX_BUILD_TIMEOUT_MS = 1_800_000;
export const BUILD_LOG_LIMIT_BYTES = 8 * 1024 * 1024;

export type DependencyActorVia = 'command_center' | 'cli' | 'mcp' | 'agent';
export interface DependencyActor {
  by: string;
  via: DependencyActorVia;
  identity?: string;
}

export class DependencyCacheError extends Error {
  constructor(
    readonly code: 'invalid' | 'not_found' | 'forbidden_channel' | 'conflict',
    message: string,
  ) {
    super(message);
  }
}

const LOCAL_VIA = new Set<DependencyActorVia>(['command_center', 'cli']);

/** Pure: install argv for an ecosystem (design 15.6 step 3). */
export function buildCommand(ecosystem: DependencyEcosystem, scriptsAllowed: boolean): string[] {
  if (ecosystem === 'npm')
    return scriptsAllowed
      ? ['npm', 'ci', '--no-audit', '--no-fund']
      : ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'];
  if (ecosystem === 'uv')
    return scriptsAllowed
      ? ['uv', 'sync', '--frozen', '--no-install-project']
      : ['uv', 'sync', '--frozen', '--no-install-project', '--no-build'];
  throw new DependencyCacheError('invalid', `unsupported ecosystem ${String(ecosystem)}`);
}

/** Pure: the only environment a build sees (design 15.6 step 4). */
export function buildEnv(root: string, buildDir: string, path: string): Record<string, string> {
  return {
    PATH: path,
    HOME: join(root, '_home'),
    TMPDIR: join(root, '_tmp'),
    npm_config_cache: join(root, '_downloads', 'npm'),
    UV_CACHE_DIR: join(root, '_downloads', 'uv'),
    UV_PROJECT_ENVIRONMENT: join(buildDir, 'venv'),
  };
}

export interface BuildJobSpec {
  jobId: string;
  projectId: string;
  ecosystem: DependencyEcosystem;
  root: string;
  buildDir: string;
  argv: string[];
  env: Record<string, string>;
  timeoutMs: number;
  maxOutputBytes: number;
  /** Directory the runner writes `stdout`/`stderr` into (outside the sandbox profile). */
  outputDir: string;
}
export interface BuildRunResult {
  exitCode: number | null;
  /** `timeout`, `output_limit`, or another runner error. */
  error: string | null;
  quiescent: boolean;
  stdoutPath?: string;
  stderrPath?: string;
}
export type BuildRunner = (
  spec: BuildJobSpec,
  onPid: (pid: number) => void,
) => Promise<BuildRunResult>;

export interface BuildOutcome {
  jobId: string;
  projectId: string;
  ecosystem: DependencyEcosystem;
  lockfileHash: string;
  state: 'ready' | 'failed' | 'building';
  failure?: string;
  logRef: string | null;
  durationMs: number;
}

export interface DependencyCachesOptions {
  python?: string;
  checkScript?: string;
  now?: () => number;
  /** 60 000～1 800 000 ms, default 600 000. */
  timeoutMs?: number;
  /** PATH given to the build; defaults to `process.env.PATH`. */
  path?: string;
  platform?: NodeJS.Platform;
  sandboxExec?: string;
  /** Test seam; the default runs check.py under sandbox-exec. */
  runner?: BuildRunner;
  /** Directories the build must not read (e.g. `state/tokens`); defaults to `<stateDir>/tokens`. */
  denyRead?: string[];
}

interface CacheRowRaw {
  project_id: string;
  lockfile_hash: string;
  ecosystem: DependencyEcosystem;
  path: string | null;
  built_at: number | null;
  scripts_allowed: number;
  log_ref: string | null;
  state: DependencyCacheState;
  trigger: string;
  source_ref: string;
  job_id: string | null;
  failure: string | null;
  confirmed_by: string | null;
  confirmed_via: string | null;
  created_at: number;
  updated_at: number;
}

export interface DependencyCacheView {
  ecosystem: DependencyEcosystem;
  lockfileHash: string;
  state: DependencyCacheState;
  trigger: string;
  sourceRef: string;
  path: string | null;
  builtAt: number | null;
  scriptsAllowed: boolean;
  logRef: string | null;
  jobId: string | null;
  failure: string | null;
  confirmedBy: string | null;
  confirmedVia: string | null;
  updatedAt: number;
}

export interface DependencyStatus {
  projectId: string;
  allowDependencyScripts: boolean;
  targetRevision: string | null;
  /** Current lockfiles on the target branch (empty when the repo cannot be read). */
  lockfiles: {
    ecosystem: DependencyEcosystem;
    path: string;
    hash: string;
    state: DependencyCacheState | null;
  }[];
  caches: DependencyCacheView[];
  lastLogRef: string | null;
  error?: string;
}

const view = (r: CacheRowRaw): DependencyCacheView => ({
  ecosystem: r.ecosystem,
  lockfileHash: r.lockfile_hash,
  state: r.state,
  trigger: r.trigger,
  sourceRef: r.source_ref,
  path: r.path,
  builtAt: r.built_at,
  scriptsAllowed: r.scripts_allowed === 1,
  logRef: r.log_ref,
  jobId: r.job_id,
  failure: r.failure,
  confirmedBy: r.confirmed_by,
  confirmedVia: r.confirmed_via,
  updatedAt: r.updated_at,
});

/** Only the recovery workflow can supply this checked, in-process grant. */
interface CandidateBuild {
  candidateId: string;
  archiveDigest: string;
  scripts: boolean;
  current: () => boolean;
}

export class DependencyCaches {
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private readonly listeners = new Set<(o: BuildOutcome) => void>();
  private readonly running = new Map<string, Promise<BuildOutcome>>();
  private readonly cancelled = new Set<string>();

  constructor(
    private readonly store: Store,
    private readonly stateDir: string,
    private readonly options: DependencyCachesOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    const t = options.timeoutMs ?? DEFAULT_BUILD_TIMEOUT_MS;
    if (!Number.isInteger(t) || t < MIN_BUILD_TIMEOUT_MS || t > MAX_BUILD_TIMEOUT_MS)
      throw new DependencyCacheError(
        'invalid',
        'dependency build timeout must be 60～1800 seconds',
      );
    this.timeoutMs = t;
  }

  /** Registers a listener for caches that became ready; returns an unsubscribe function. */
  onReady(listener: (o: BuildOutcome) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Waits for all in-flight build promises launched by this instance to settle. */
  async drain() {
    await Promise.allSettled([...this.running.values()]);
  }

  /** Active builds across projects (`state = 'building'`). */
  activeBuilds(): { jobId: string; projectId: string }[] {
    const v = (this.store.db.prepare('PRAGMA user_version').get() as { user_version: number })
      .user_version;
    if (v < 6) return [];
    const rows = this.store.db
      .prepare(
        "SELECT job_id AS jobId, project_id AS projectId FROM dependency_caches WHERE state='building'",
      )
      .all() as { jobId: string | null; projectId: string }[];
    return rows
      .filter((r): r is { jobId: string; projectId: string } => typeof r.jobId === 'string')
      .map((r) => ({ jobId: r.jobId, projectId: r.projectId }));
  }

  /** Signals cancellation to every active build via its supervisor control directory. */
  cancelAll() {
    const failures: { taskId: string; reason: string }[] = [];
    for (const b of this.activeBuilds()) {
      this.cancelled.add(b.jobId);
      const control = join(this.stateDir, 'logs', 'deps', b.projectId, `${b.jobId}.out`);
      if (existsSync(control)) {
        try {
          writeFileSync(join(control, 'cancel'), '', { mode: 0o600 });
        } catch {
          /* Output directory may have been cleaned up concurrently. */
        }
      }
      if (!this.running.has(b.jobId)) {
        failures.push({
          taskId: 'deps:' + b.jobId,
          reason: 'dependency build stop unconfirmed',
        });
      }
    }
    return failures;
  }

  /** Resolves when the job ends; resolves immediately from the row when the job is not running here. */
  async wait(jobId: string): Promise<BuildOutcome | undefined> {
    const p = this.running.get(jobId);
    if (p) return p;
    const r = this.store.db.prepare('SELECT * FROM dependency_caches WHERE job_id=?').get(jobId) as
      | CacheRowRaw
      | undefined;
    if (!r || (r.state !== 'ready' && r.state !== 'failed')) return undefined;
    return {
      jobId,
      projectId: r.project_id,
      ecosystem: r.ecosystem,
      lockfileHash: r.lockfile_hash,
      state: r.state,
      ...(r.failure ? { failure: r.failure } : {}),
      logRef: r.log_ref,
      durationMs: 0,
    };
  }

  private project(projectId: string) {
    const r = this.store.db
      .prepare(
        'SELECT id, doc, repo_path, target_branch, allow_dependency_scripts FROM projects WHERE id=?',
      )
      .get(projectId) as
      | {
          id: string;
          doc: string;
          repo_path: string | null;
          target_branch: string | null;
          allow_dependency_scripts: number;
        }
      | undefined;
    if (!r) throw new DependencyCacheError('not_found', 'project not found');
    const doc = JSON.parse(String(r.doc)) as { repo?: string };
    return {
      repo: r.repo_path ?? doc.repo ?? null,
      targetBranch: r.target_branch ?? 'HEAD',
      allowScripts: r.allow_dependency_scripts === 1,
    };
  }

  private git(repo: string, args: string[]) {
    const r = spawnSync('git', ['-C', repo, ...args], {
      encoding: 'buffer',
      timeout: 10_000,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (r.status !== 0) return undefined;
    return r.stdout;
  }

  private targetRevision(repo: string, branch: string) {
    const out = this.git(repo, ['rev-parse', '--verify', '--end-of-options', `${branch}^{commit}`]);
    return out ? out.toString('utf8').trim() : undefined;
  }

  /** Reads `path` at a source ref: a git revision, or `candidate:<id>` (frozen archive). */
  private readSource(
    projectId: string,
    repo: string | null,
    sourceRef: string,
    path: string,
  ): Buffer | undefined {
    if (sourceRef.startsWith('candidate:')) {
      const c = this.store.get<Candidate>('candidates', sourceRef.slice('candidate:'.length));
      if (
        !c ||
        c.projectId !== projectId ||
        !existsSync(c.archive) ||
        hash(readFileSync(c.archive)) !== c.sha256
      )
        return undefined;
      const r = spawnSync('tar', ['-xOf', c.archive, path], {
        encoding: 'buffer',
        timeout: 10_000,
        maxBuffer: 64 * 1024 * 1024,
      });
      return r.status === 0 ? r.stdout : undefined;
    }
    if (!repo || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(sourceRef)) return undefined;
    // Reject symlinks in the tree: mode 120000.
    const ls = this.git(repo, ['ls-tree', sourceRef, '--', path]);
    if (!ls || !ls.toString('utf8').startsWith('100')) return undefined;
    return this.git(repo, ['show', `${sourceRef}:${path}`]);
  }

  /** An unchanged dependency set may still use the existing project cache controls. */
  matchesBase(
    projectId: string,
    candidateId: string,
    ecosystem: DependencyEcosystem,
    lockHash: string,
  ) {
    const c = this.store.get<Candidate>('candidates', candidateId);
    if (!c || c.projectId !== projectId) return false;
    try {
      const repo = this.project(projectId).repo;
      const from = 'candidate:' + candidateId;
      const lock = this.readSource(projectId, repo, from, LOCKFILE_OF[ecosystem]);
      if (!lock || hash(lock) !== lockHash) return false;
      const files = [
        LOCKFILE_OF[ecosystem],
        MANIFEST_OF[ecosystem],
        ...(ecosystem === 'npm'
          ? npmLinkedPackages(lock.toString('utf8')).map((p) => p + '/package.json')
          : []),
      ];
      return files.every((file) => {
        const frozen = this.readSource(projectId, repo, from, file);
        const base = this.readSource(projectId, repo, c.base, file);
        return !!frozen && !!base && frozen.equals(base);
      });
    } catch {
      return false;
    }
  }

  /** deps_get: current lockfile hashes on the target branch, cache rows, proposals, switch value. */
  get(projectId: string, previewBranch?: string): DependencyStatus {
    const p = this.project(projectId);
    const rows = this.store.db
      .prepare(
        'SELECT * FROM dependency_caches WHERE project_id=? ORDER BY updated_at DESC, ecosystem, lockfile_hash',
      )
      .all(projectId) as unknown as CacheRowRaw[];
    const caches = rows.map(view);
    const status: DependencyStatus = {
      projectId,
      allowDependencyScripts: p.allowScripts,
      targetRevision: null,
      lockfiles: [],
      caches,
      lastLogRef: caches.find((c) => c.logRef)?.logRef ?? null,
    };
    const rev = p.repo ? this.targetRevision(p.repo, previewBranch ?? p.targetBranch) : undefined;
    if (!rev) return { ...status, error: 'target_revision_unavailable' };
    status.targetRevision = rev;
    for (const ecosystem of ['npm', 'uv'] as const) {
      const content = this.readSource(projectId, p.repo, rev, LOCKFILE_OF[ecosystem]);
      if (!content) continue;
      const h = hash(content);
      status.lockfiles.push({
        ecosystem,
        path: LOCKFILE_OF[ecosystem],
        hash: h,
        state: caches.find((c) => c.ecosystem === ecosystem && c.lockfileHash === h)?.state ?? null,
      });
    }
    return status;
  }

  /** deps_scripts_set. Writes the row and `dependency_scripts.changed` only when the value changes. */
  setScripts(projectId: string, allowed: boolean, actor: DependencyActor) {
    if (typeof allowed !== 'boolean')
      throw new DependencyCacheError('invalid', 'allowed must be a boolean');
    if (
      allowed &&
      (!LOCAL_VIA.has(actor.via) || (actor.identity !== undefined && actor.identity !== 'user'))
    )
      throw new DependencyCacheError(
        'forbidden_channel',
        'enabling dependency install scripts requires the local user',
      );
    return this.store.tx(() => {
      const before = this.project(projectId).allowScripts;
      if (before === allowed) return { allowed, changed: false };
      this.store.sql(
        'UPDATE projects SET allow_dependency_scripts=? WHERE id=?',
        allowed ? 1 : 0,
        projectId,
      );
      this.emit(projectId, 'dependency_scripts.changed', {
        by: actor.by,
        via: actor.via,
        at: this.now(),
        from: before,
        to: allowed,
      });
      return { allowed, changed: true };
    });
  }

  private emit(projectId: string, kind: string, data: unknown) {
    if (data && typeof data === 'object' && 'jobId' in data && typeof data.jobId === 'string')
      publishJobProgress(this.store, data.jobId, this.now());
    this.store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      `${kind}:${randomUUID()}`,
      projectId,
      null,
      kind,
      JSON.stringify(data),
    );
  }

  /** deps_cache_build: confirm and start a build (design 15.6 steps 1～7). */
  build(
    args: {
      projectId: string;
      ecosystem: DependencyEcosystem;
      lockfileHash?: string;
      idempotencyKey: string;
    },
    actor: DependencyActor,
    queuedJobId?: string,
    grant?: CandidateBuild,
  ): {
    jobId: string;
    existing: boolean;
    lockfileHash: string;
    scriptsAllowed: boolean;
    command: string[];
  } {
    const { projectId, ecosystem, idempotencyKey } = args;
    if (ecosystem !== 'npm' && ecosystem !== 'uv')
      throw new DependencyCacheError('invalid', 'ecosystem must be npm or uv');
    if (typeof idempotencyKey !== 'string' || !idempotencyKey)
      throw new DependencyCacheError('invalid', 'idempotencyKey is required');
    if (args.lockfileHash !== undefined && !/^[0-9a-f]{64}$/.test(args.lockfileHash))
      throw new DependencyCacheError('invalid', 'lockfileHash must be a sha256 hex digest');
    if (!LOCAL_VIA.has(actor.via) || (actor.identity !== undefined && actor.identity !== 'user'))
      throw new DependencyCacheError(
        'forbidden_channel',
        'dependency cache builds are accepted only from the local user',
      );
    dependencyRoot(this.stateDir, projectId);
    const p = this.project(projectId);

    // Repo reads happen before the transaction; the transaction re-checks state.
    let lockfileHash = args.lockfileHash;
    let revision: string | undefined;
    const existingRow = () =>
      lockfileHash
        ? (this.store.db
            .prepare(
              'SELECT * FROM dependency_caches WHERE project_id=? AND ecosystem=? AND lockfile_hash=?',
            )
            .get(projectId, ecosystem, lockfileHash) as CacheRowRaw | undefined)
        : undefined;
    revision = !grant && p.repo ? this.targetRevision(p.repo, p.targetBranch) : undefined;
    if (!lockfileHash || !existingRow()) {
      if (!revision)
        throw new DependencyCacheError('conflict', 'target branch revision unavailable');
      if (!lockfileHash) {
        const content = this.readSource(projectId, p.repo, revision, LOCKFILE_OF[ecosystem]);
        if (!content)
          throw new DependencyCacheError(
            'conflict',
            `${LOCKFILE_OF[ecosystem]} not found on target branch`,
          );
        lockfileHash = hash(content);
      }
    }
    const key = lockfileHash;

    const started = this.store.tx(() => {
      const row = existingRow();
      const scripts = this.project(projectId).allowScripts;
      if (grant) {
        if (
          queuedJobId ||
          !grant.current() ||
          row?.source_ref !== 'candidate:' + grant.candidateId ||
          row.state !== 'proposed' ||
          row.trigger !== 'cache_miss' ||
          row.job_id ||
          scripts !== grant.scripts ||
          this.store.get<Candidate>('candidates', grant.candidateId)?.sha256 !== grant.archiveDigest
        )
          throw new DependencyCacheError('conflict', 'dependency authorization changed');
      } else if (
        row?.source_ref.startsWith('candidate:') &&
        !this.matchesBase(projectId, row.source_ref.slice('candidate:'.length), ecosystem, key)
      ) {
        throw new DependencyCacheError(
          'conflict',
          'confirm changed dependencies on the original request',
        );
      }
      const prior = this.store.db
        .prepare(
          "SELECT id, ref_id FROM project_jobs WHERE project_id=? AND kind='deps_build' AND json_extract(progress,'$.idempotencyKey')=?",
        )
        .get(projectId, idempotencyKey) as { id: string; ref_id: string } | undefined;
      if (prior && grant)
        throw new DependencyCacheError('conflict', 'dependency ticket already used');
      if (prior && prior.id !== queuedJobId) {
        const r = this.store.db
          .prepare('SELECT * FROM dependency_caches WHERE job_id=?')
          .get(prior.id) as CacheRowRaw | undefined;
        if (!r) throw new DependencyCacheError('conflict', 'idempotency key reused');
        return {
          jobId: prior.id,
          existing: true,
          lockfileHash: r.lockfile_hash,
          scriptsAllowed: r.scripts_allowed === 1,
          ecosystem: r.ecosystem,
        };
      }
      const building = this.store.db
        .prepare("SELECT * FROM dependency_caches WHERE project_id=? AND state='building'")
        .get(projectId) as CacheRowRaw | undefined;
      if (building && grant)
        throw new DependencyCacheError('conflict', 'dependency build in progress');
      if (building)
        return {
          jobId: building.job_id!,
          existing: true,
          lockfileHash: building.lockfile_hash,
          scriptsAllowed: building.scripts_allowed === 1,
          ecosystem: building.ecosystem,
        };
      const jobId = queuedJobId ?? randomUUID();
      const now = this.now();
      if (!row) {
        this.store.sql(
          `INSERT INTO dependency_caches(project_id, lockfile_hash, ecosystem, scripts_allowed, state, trigger, source_ref,
             job_id, confirmed_by, confirmed_via, created_at, updated_at)
           VALUES (?,?,?,?,'building','user_request',?,?,?,?,?,?)`,
          projectId,
          key,
          ecosystem,
          scripts ? 1 : 0,
          revision!,
          jobId,
          actor.by,
          actor.via,
          now,
          now,
        );
      } else {
        this.store.sql(
          `UPDATE dependency_caches SET state='building', job_id=?, confirmed_by=?, confirmed_via=?, scripts_allowed=?,
             failure=NULL, updated_at=? WHERE project_id=? AND ecosystem=? AND lockfile_hash=?`,
          jobId,
          actor.by,
          actor.via,
          scripts ? 1 : 0,
          now,
          projectId,
          ecosystem,
          key,
        );
      }
      if (queuedJobId) {
        const claimed = this.store.sql(
          "UPDATE project_jobs SET state='running',progress=json_set(progress,'$.phase','preparing'),updated_at=? WHERE project_id=? AND id=? AND kind='deps_build' AND state='queued' AND ref_id=?",
          now,
          projectId,
          queuedJobId,
          ecosystem + ':' + key,
        );
        if (!claimed.changes) throw new DependencyCacheError('conflict', 'queued build changed');
      } else
        this.store.sql(
          `INSERT INTO project_jobs(id, project_id, kind, ref_id, state, progress, created_at, updated_at)
         VALUES (?,?,'deps_build',?,'running',?,?,?)`,
          jobId,
          projectId,
          `${ecosystem}:${key}`,
          JSON.stringify({ idempotencyKey, phase: 'preparing' }),
          now,
          now,
        );
      this.emit(projectId, 'dependency_cache.build_started', {
        jobId,
        by: actor.by,
        via: actor.via,
        ecosystem,
        lockfileHash: key,
        scriptsAllowed: scripts,
      });
      return { jobId, existing: false, lockfileHash: key, scriptsAllowed: scripts, ecosystem };
    });

    if (!started.existing) {
      const promise = this.run(
        projectId,
        started.ecosystem,
        started.lockfileHash,
        started.jobId,
        started.scriptsAllowed,
        grant ? undefined : revision,
        grant,
      );
      this.running.set(started.jobId, promise);
      void promise.finally(() => {
        this.running.delete(started.jobId);
        this.cancelled.delete(started.jobId);
      });
    }
    return {
      jobId: started.jobId,
      existing: started.existing,
      lockfileHash: started.lockfileHash,
      scriptsAllowed: started.scriptsAllowed,
      command: buildCommand(started.ecosystem, started.scriptsAllowed),
    };
  }

  private async run(
    projectId: string,
    ecosystem: DependencyEcosystem,
    lockfileHash: string,
    jobId: string,
    scriptsAllowed: boolean,
    fallbackRevision: string | undefined,
    grant?: CandidateBuild,
  ): Promise<BuildOutcome> {
    const startedAt = this.now();
    const logsDir = join(this.stateDir, 'logs', 'deps', projectId);
    const logRef = join(logsDir, `${jobId}.log`);
    let wroteLog = false;
    let buildDir: string | undefined;
    let root: string | undefined;
    let canRelease = true;
    const fail = (failure: string): BuildOutcome => {
      if (!canRelease) {
        this.store.sql(
          "UPDATE dependency_caches SET failure=?, updated_at=? WHERE job_id=? AND state='building'",
          'cleanup_not_quiescent',
          this.now(),
          jobId,
        );
        return {
          jobId,
          projectId,
          ecosystem,
          lockfileHash,
          state: 'building',
          failure: 'cleanup_not_quiescent',
          logRef: null,
          durationMs: this.now() - startedAt,
        };
      }
      if (buildDir && root) removeOwned(root, buildDir);
      const now = this.now();
      this.store.tx(() => {
        this.store.sql(
          `UPDATE dependency_caches SET state='failed', failure=?, log_ref=?, updated_at=? WHERE job_id=? AND state='building'`,
          failure,
          wroteLog ? logRef : null,
          now,
          jobId,
        );
        this.store.sql(
          "UPDATE project_jobs SET state='failed', error=?, updated_at=? WHERE id=?",
          failure,
          now,
          jobId,
        );
        this.emit(projectId, 'dependency_cache.build_completed', {
          jobId,
          ecosystem,
          lockfileHash,
          result: 'failed',
          failure,
          durationMs: now - startedAt,
          logRef: wroteLog ? logRef : null,
        });
      });
      return {
        jobId,
        projectId,
        ecosystem,
        lockfileHash,
        state: 'failed',
        failure,
        logRef: wroteLog ? logRef : null,
        durationMs: now - startedAt,
      };
    };
    try {
      await Promise.resolve();
      const platform = this.options.platform ?? process.platform;
      const sandboxExec = this.options.sandboxExec ?? SEATBELT_EXEC;
      if (
        !this.options.runner &&
        (platform !== 'darwin' || sandboxExec !== SEATBELT_EXEC || !existsSync(sandboxExec))
      )
        return fail('sandbox_unavailable');

      const row = this.store.db
        .prepare('SELECT * FROM dependency_caches WHERE job_id=?')
        .get(jobId) as unknown as CacheRowRaw | undefined;
      if (!row) return fail('job_missing');
      const p = this.project(projectId);
      if (
        grant &&
        (!grant.current() ||
          row.source_ref !== 'candidate:' + grant.candidateId ||
          row.state !== 'building' ||
          row.lockfile_hash !== lockfileHash ||
          row.ecosystem !== ecosystem ||
          row.scripts_allowed !== Number(grant.scripts) ||
          p.allowScripts !== grant.scripts ||
          this.store.get<Candidate>('candidates', grant.candidateId)?.sha256 !==
            grant.archiveDigest)
      )
        return fail('dependency_authorization_changed');
      const rootPath = dependencyRoot(this.stateDir, projectId);
      for (const d of ['_home', '_tmp', join('_downloads', 'npm'), join('_downloads', 'uv')])
        mkdirSync(join(rootPath, d), { recursive: true, mode: 0o700 });
      root = realpathSync(rootPath);
      if (lstatSync(rootPath).isSymbolicLink()) return fail('cache_root_symlink');
      const dir = join(root, ecosystem, lockfileHash, jobId);
      mkdirSync(join(root, ecosystem, lockfileHash), { recursive: true, mode: 0o700 });
      mkdirSync(dir, { mode: 0o700 });
      if (!isWithin(root, realpathSync(dir))) return fail('cache_path_invalid');
      buildDir = dir;

      // The row's source_ref first (the Candidate or revision that proposed it), then the current target revision.
      const sources = [
        row.source_ref,
        ...(!row.source_ref.startsWith('candidate:') &&
        fallbackRevision &&
        fallbackRevision !== row.source_ref
          ? [fallbackRevision]
          : []),
      ];
      let mismatch = false;
      let picked: { ref: string; manifest: Buffer; lock: Buffer } | undefined;
      for (const ref of sources) {
        const lock = this.readSource(projectId, p.repo, ref, LOCKFILE_OF[ecosystem]);
        if (!lock) continue;
        if (hash(lock) !== lockfileHash) {
          mismatch = true;
          continue;
        }
        const manifest = this.readSource(projectId, p.repo, ref, MANIFEST_OF[ecosystem]);
        if (manifest) {
          picked = { ref, manifest, lock };
          break;
        }
      }
      if (!picked) return fail(mismatch ? 'lockfile_hash_mismatch' : 'source_unavailable');
      writeFileSync(join(dir, MANIFEST_OF[ecosystem]), picked.manifest, {
        flag: 'wx',
        mode: 0o600,
      });
      writeFileSync(join(dir, LOCKFILE_OF[ecosystem]), picked.lock, { flag: 'wx', mode: 0o600 });

      if (ecosystem === 'npm') {
        for (const pkg of npmLinkedPackages(picked.lock.toString('utf8'))) {
          const manifest = this.readSource(projectId, p.repo, picked.ref, `${pkg}/package.json`);
          if (!manifest) return fail('workspace_manifest_missing');
          mkdirSync(join(dir, pkg), { recursive: true });
          writeFileSync(join(dir, pkg, 'package.json'), manifest, { flag: 'wx', mode: 0o600 });
        }
      }
      mkdirSync(logsDir, { recursive: true, mode: 0o700 });
      const outputDir = join(logsDir, `${jobId}.out`);
      mkdirSync(outputDir, { mode: 0o700 });
      const denyRead = this.options.denyRead ?? [join(this.stateDir, 'tokens')];
      const existingDeny = denyRead.filter((d) => existsSync(d)).map((d) => realpathSync(d));
      const profile = buildProfile(root, existingDeny.length ? { denyRead: existingDeny } : {});
      const spec: BuildJobSpec = {
        jobId,
        projectId,
        ecosystem,
        root,
        buildDir: dir,
        argv: seatbeltCommand(profile, buildCommand(ecosystem, scriptsAllowed), sandboxExec),
        env: buildEnv(root, dir, this.options.path ?? process.env.PATH ?? '/usr/bin:/bin'),
        timeoutMs: this.timeoutMs,
        maxOutputBytes: BUILD_LOG_LIMIT_BYTES,
        outputDir,
      };
      const runner = this.options.runner ?? this.defaultRunner();
      this.store.sql(
        "UPDATE project_jobs SET progress=json_set(progress,'$.phase','dispatched') WHERE id=?",
        jobId,
      );
      publishJobProgress(this.store, jobId, this.now());
      if (this.cancelled.has(jobId)) {
        rmSync(outputDir, { recursive: true, force: true });
        return fail('cancelled');
      }
      canRelease = false;
      const result = await runner(spec, (pid) =>
        this.store.sql(
          "UPDATE project_jobs SET progress=json_set(progress,'$.pid',?), updated_at=? WHERE id=?",
          pid,
          this.now(),
          jobId,
        ),
      );
      if (!result.quiescent) return fail('cleanup_not_quiescent');
      canRelease = true;
      this.store.sql(
        "UPDATE project_jobs SET progress=json_set(progress,'$.phase','quiescent') WHERE id=?",
        jobId,
      );
      wroteLog = writeLog(logRef, outputDir);
      if (result.error) return fail(result.error);
      if (result.exitCode !== 0) return fail(`exit_${result.exitCode}`);
      const artifact = join(dir, ecosystem === 'npm' ? 'node_modules' : 'venv');
      if (!existsSync(artifact)) return fail('build_output_missing');
      const ch = spawnSync('chmod', ['-R', 'a-w', dir], { timeout: 120_000 });
      if (ch.status !== 0) return fail('chmod_failed');
      if (!wroteLog) return fail('log_unavailable');

      const now = this.now();
      this.store.tx(() => {
        this.store.sql(
          `UPDATE dependency_caches SET state='ready', path=?, built_at=?, log_ref=?, failure=NULL, updated_at=?
           WHERE job_id=? AND state='building'`,
          dir,
          now,
          logRef,
          now,
          jobId,
        );
        this.store.sql(
          "UPDATE project_jobs SET state='passed', updated_at=? WHERE id=?",
          now,
          jobId,
        );
        this.emit(projectId, 'dependency_cache.build_completed', {
          jobId,
          ecosystem,
          lockfileHash,
          result: 'ready',
          durationMs: now - startedAt,
          logRef,
        });
      });
      // TODO(15.6 step 6): delete earlier build dirs of this key once no running check references them.
      const outcome: BuildOutcome = {
        jobId,
        projectId,
        ecosystem,
        lockfileHash,
        state: 'ready',
        logRef,
        durationMs: now - startedAt,
      };
      for (const l of this.listeners) {
        try {
          l(outcome);
        } catch {
          // A listener failure must not undo a committed ready row.
        }
      }
      return outcome;
    } catch (e) {
      return fail(`internal:${(e as Error).message.slice(0, 200)}`);
    }
  }

  private defaultRunner(): BuildRunner {
    const root = batonRoot();
    const python = this.options.python ?? harnessPython(root);
    const script = this.options.checkScript ?? resolve(root, 'packages/harness/runtime/check.py');
    return (spec, onPid) =>
      new Promise((done) => {
        const child = execFile(
          python,
          [
            script,
            JSON.stringify({
              argv: spec.argv,
              cwd: spec.buildDir,
              temp: spec.outputDir,
              env: spec.env,
              timeout: spec.timeoutMs,
              maxOutputBytes: spec.maxOutputBytes,
              jobId: spec.jobId,
              controlDir: spec.outputDir,
            }),
          ],
          // Python itself gets only PATH; check.py hands `spec.env` to the build.
          {
            env: { PATH: spec.env.PATH },
            encoding: 'utf8',
            timeout: spec.timeoutMs + 30_000,
            maxBuffer: 1_048_576,
          },
          (error, stdout) => {
            try {
              const o = JSON.parse(stdout) as {
                exitCode: number | null;
                error: string | null;
                cleanup?: { quiescent?: boolean };
                stdoutPath?: string;
                stderrPath?: string;
              };
              done({
                exitCode: o.exitCode,
                error: o.error,
                quiescent: o.cleanup?.quiescent === true,
                stdoutPath: o.stdoutPath,
                stderrPath: o.stderrPath,
              });
            } catch {
              done({
                exitCode: null,
                error: error ? 'runner_failed' : 'runner_output_invalid',
                quiescent: false,
              });
            }
          },
        );
        if (child.pid) onPid(child.pid);
      });
  }

  /** Request a stop through the private supervisor directory. Retain unknown and legacy owners. */
  async recover(): Promise<{ interrupted: string[]; unconfirmed: string[] }> {
    const rows = this.store.db
      .prepare("SELECT * FROM dependency_caches WHERE state='building'")
      .all() as unknown as CacheRowRaw[];
    const interrupted: string[] = [];
    const unconfirmed: string[] = [];
    for (const r of rows) {
      const jobId = r.job_id!;
      if (this.running.has(jobId)) continue;
      const job = this.store.db
        .prepare('SELECT progress FROM project_jobs WHERE id=?')
        .get(jobId) as { progress: string } | undefined;
      const phase = job ? (JSON.parse(job.progress) as { phase?: string }).phase : undefined;
      const control = join(this.stateDir, 'logs', 'deps', r.project_id, `${jobId}.out`);
      let stopped = phase === 'preparing' || phase === 'quiescent';
      if (phase === 'dispatched' && existsSync(control)) {
        writeFileSync(join(control, 'cancel'), '', { mode: 0o600 });
        const deadline = Date.now() + 6_000;
        while (Date.now() < deadline) {
          if (existsSync(join(control, 'receipt.json'))) {
            try {
              const receipt = JSON.parse(readFileSync(join(control, 'receipt.json'), 'utf8'));
              stopped = receipt.jobId === jobId && receipt.cleanup?.quiescent === true;
            } catch {
              /* A malformed receipt provides no stop confirmation. */
            }
            break;
          }
          await delay(50);
        }
      }
      if (!stopped) {
        this.store.sql(
          "UPDATE dependency_caches SET failure='cleanup_not_quiescent', updated_at=? WHERE job_id=? AND state='building'",
          this.now(),
          jobId,
        );
        unconfirmed.push(jobId);
        continue;
      }
      // Keep stop evidence durable across a second restart during directory removal.
      this.store.sql(
        "UPDATE project_jobs SET progress=json_set(progress,'$.phase','quiescent') WHERE id=?",
        jobId,
      );
      try {
        const rootPath = dependencyRoot(this.stateDir, r.project_id);
        if (existsSync(rootPath) && !lstatSync(rootPath).isSymbolicLink()) {
          const root = realpathSync(rootPath);
          removeOwned(root, join(root, r.ecosystem, r.lockfile_hash, jobId));
        }
        rmSync(join(this.stateDir, 'logs', 'deps', r.project_id, `${jobId}.out`), {
          recursive: true,
          force: true,
        });
      } catch {
        // Directory cleanup is best effort; the row still becomes interrupted.
      }
      const now = this.now();
      this.store.tx(() => {
        this.store.sql(
          "UPDATE dependency_caches SET state='interrupted', failure='interrupted', updated_at=? WHERE job_id=? AND state='building'",
          now,
          jobId,
        );
        this.store.sql(
          "UPDATE project_jobs SET state='interrupted', updated_at=? WHERE id=? AND state='running'",
          now,
          jobId,
        );
      });
      interrupted.push(jobId);
    }
    return { interrupted, unconfirmed };
  }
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

/** Concatenates runner stdout/stderr into one log capped at 8 MiB, then removes the output dir. */
function writeLog(logRef: string, outputDir: string): boolean {
  try {
    const fd = openSync(logRef, 'wx', 0o600);
    let left = BUILD_LOG_LIMIT_BYTES;
    try {
      for (const name of ['stdout', 'stderr']) {
        const p = join(outputDir, name);
        const header = Buffer.from(`--- ${name} ---\n`);
        if (left < header.length) break;
        writeSync(fd, header);
        left -= header.length;
        if (!existsSync(p)) continue;
        const body = readFileSync(p);
        const slice = body.subarray(0, Math.max(0, Math.min(body.length, left)));
        writeSync(fd, slice);
        left -= slice.length;
      }
    } finally {
      closeSync(fd);
    }
    return true;
  } catch {
    return false;
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
}

/** Removes `dir` only when it canonically lies strictly under `root` and is not a symlink. */
function removeOwned(root: string, dir: string) {
  try {
    if (!existsSync(dir) || lstatSync(dir).isSymbolicLink()) return;
    const real = realpathSync(dir);
    if (real === root || !isWithin(root, real)) return;
    spawnSync('chmod', ['-R', 'u+w', real], { timeout: 120_000 });
    rmSync(real, { recursive: true, force: true });
  } catch {
    // Leave the directory; recover() or an operator can remove it.
  }
}

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { hash } from '../domain/hash.js';
import type { FailureExtraction } from '../domain/check-verdict.js';
import type { InfraReason, ReportFormat } from '../domain/types.js';
import type { Store } from '../store/store.js';
import { prepareCheckDeps, type PrepareCheckDepsOptions } from '../workspace/check-deps.js';
import {
  R20_DEFAULT_TIMEOUT_MS,
  R20_MIN_TIMEOUT_MS,
  R20_MAX_TIMEOUT_MS,
  runOfflineCheckAsync,
  readCheckReport,
  type OfflineCheckResult,
} from '../workspace/offline-check.js';
import { extractFailures } from './failures.js';

interface TrialTarget {
  repo: string;
  branch: string;
  revision: string;
  manifestDigest: string;
}
export interface TrialInput {
  key: string;
  resolvedCommand: string;
  reportFormat: ReportFormat;
  junitPath?: string | null;
  timeoutMs?: number;
}
type TrialItem = TrialInput & {
  id: string;
  timeoutMs: number;
  phase: 'queued' | 'preparing' | 'running' | 'stopped' | 'done';
  startedAt?: number;
};
export interface TrialJob {
  id: string;
  projectId: string;
  target: TrialTarget;
  items: TrialItem[];
  state: 'running' | 'completed' | 'interrupted';
  createdAt: number;
  confirmOnPass?: ConfirmOnPassOptions;
}
interface TrialResult {
  result: 'pass' | 'baseline_fail' | 'timeout' | 'infra' | 'interrupted';
  quiescent: boolean;
  extraction?: FailureExtraction;
  reason?: InfraReason;
  lockfileHash?: string;
  suggestion?: string;
}
export interface TrialOptions {
  run?: typeof runOfflineCheckAsync;
  onMissing?: PrepareCheckDepsOptions['onMissing'];
  minTimeoutMs?: number;
  /** Synchronous post-completion hook; the wizard runs checks_confirm for passing items here. */
  onItemCompleted?: (job: TrialJob) => void;
  onJobCompleted?: (job: TrialJob) => void;
}

/** Passed to `start` when a trial job enables its passing items once the job completes (R24.10). */
export interface ConfirmOnPassOptions {
  decisionId: string;
  /** Item keys to enable when their trial result is a quiescent pass. */
  keys: string[];
  by: string;
  via: string;
}

function watchSuggestion(command: string) {
  // A single tool at the end of a pipeline cannot replace the full check.
  if (/[;&|\n]/.test(command)) return '检查各步骤是否开启监听模式，保留完整命令单次运行';
  if (/\bvitest\b/.test(command)) return 'vitest run';
  const once = command.replace(/(^|\s)(?:--watchAll|--watch|-w)(?=\s|$)/g, '').trim();
  return once === command ? '改用单次运行参数' : once;
}

function classify(
  run: OfflineCheckResult,
  item: TrialItem,
  cwd: string,
  temp: string,
): TrialResult {
  const quiescent = run.cleanup?.quiescent === true;
  if (run.failureClass === 'infra' && run.infraReason)
    return { result: 'infra', reason: run.infraReason, quiescent };
  if (run.error === 'timeout' || !quiescent)
    return { result: 'timeout', suggestion: watchSuggestion(item.resolvedCommand), quiescent };
  if (run.error !== null || run.exitCode === null) return { result: 'interrupted', quiescent };
  if (run.exitCode === 0) return { result: 'pass', quiescent };
  const text = readCheckReport(item.reportFormat, run, { cwd, temp, junitPath: item.junitPath });
  return {
    result: 'baseline_fail',
    quiescent,
    extraction: extractFailures(item.reportFormat, text, realpathSync(cwd)),
  };
}

function git(repo: string, args: string[], env?: NodeJS.ProcessEnv) {
  return execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    timeout: 20_000,
    maxBuffer: 1_048_576,
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  }).trim();
}

// A private object database borrows immutable objects from the registered repository. Both the
// detached worktree and its writable administrative files belong exclusively to this trial.
function checkout(target: TrialTarget, stage: string, cwd: string, temp: string) {
  const objects = realpathSync(
    git(target.repo, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']),
  );
  if (/[\r\n]/.test(objects)) throw new Error('invalid git object directory');
  const env = {
    PATH: process.env.PATH,
    HOME: temp,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  };
  const repository = join(stage, 'repository.git');
  const format = git(target.repo, ['rev-parse', '--show-object-format']);
  git(stage, ['init', '--bare', '--template=', '--object-format=' + format, repository], env);
  writeFileSync(join(repository, 'objects', 'info', 'alternates'), objects + '\n', { flag: 'wx' });
  git(repository, ['worktree', 'add', '--detach', cwd, target.revision], env);
  return git(cwd, ['rev-parse', '--absolute-git-dir'], env);
}

export class CheckTrials {
  private running = new Map<string, Promise<void>>();
  private cancelled = new Set<string>();
  private stateDir: string;
  constructor(
    private store: Store,
    private options: TrialOptions = {},
  ) {
    this.stateDir = dirname(store.path);
  }

  get(id: string) {
    return this.store.get<TrialJob>('check_trial_jobs', id);
  }
  async wait(id: string) {
    await this.running.get(id);
    return this.get(id);
  }
  async drain() {
    await Promise.allSettled([...this.running.values()]);
  }
  activeJobs() {
    const v = (this.store.db.prepare('PRAGMA user_version').get() as { user_version: number })
      .user_version;
    if (v < 6) return [];
    return this.store
      .all<TrialJob>('check_trial_jobs')
      .filter((j) => j.state === 'running' || j.items.some((i) => i.phase !== 'done'));
  }
  active(projectId: string) {
    return this.activeJobs().find((j) => j.projectId === projectId);
  }
  cancelAll() {
    const failures: { taskId: string; reason: string }[] = [];
    for (const job of this.activeJobs()) {
      this.cancelled.add(job.id);
      if (!this.running.has(job.id)) {
        this.interrupt(job);
        if (this.active(job.projectId)?.id === job.id)
          failures.push({ taskId: 'trial:' + job.id, reason: 'trial stop unconfirmed' });
        continue;
      }
      for (const item of job.items) {
        if (item.phase !== 'running') continue;
        try {
          writeFileSync(join(this.paths(job, item).controlDir, 'cancel'), '');
        } catch {
          /* Control directory may not exist yet or was already cleaned up. */
        }
      }
    }
    return failures;
  }
  start(
    projectId: string,
    target: TrialTarget,
    items: TrialInput[],
    confirm?: ConfirmOnPassOptions,
  ) {
    if (!/^[\w.-]+$/.test(projectId) || projectId === '.' || projectId === '..')
      throw new Error('invalid trial project');
    if (
      confirm &&
      (new Set(confirm.keys).size !== confirm.keys.length ||
        confirm.keys.some((key) => !items.some((i) => i.key === key)))
    )
      throw new Error('invalid trial confirm');
    this.recover(projectId);
    const active = this.active(projectId);
    if (active && confirm) throw new Error('trial_already_running');
    if (active) return active;
    if (!items.length || new Set(items.map((i) => i.key)).size !== items.length)
      throw new Error('invalid trial items');
    if (
      !/^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(target.revision) ||
      git(target.repo, [
        'rev-parse',
        '--verify',
        '--end-of-options',
        `refs/heads/${target.branch}^{commit}`,
      ]) !== target.revision
    )
      throw new Error('target_revision_changed');
    const job: TrialJob = {
      id: randomUUID(),
      projectId,
      target: {
        repo: target.repo,
        branch: target.branch,
        revision: target.revision,
        manifestDigest: target.manifestDigest,
      },
      state: 'running',
      createdAt: Date.now(),
      confirmOnPass: confirm,
      items: items.map((item) => {
        const timeoutMs = item.timeoutMs ?? R20_DEFAULT_TIMEOUT_MS;
        const minTimeout = this.options.minTimeoutMs ?? R20_MIN_TIMEOUT_MS;
        if (
          !Number.isInteger(timeoutMs) ||
          timeoutMs < minTimeout ||
          timeoutMs > R20_MAX_TIMEOUT_MS ||
          !item.resolvedCommand.trim() ||
          item.resolvedCommand.includes('\0')
        )
          throw new Error('invalid trial definition');
        return { ...item, timeoutMs, id: randomUUID(), phase: 'queued' };
      }),
    };
    this.save(job);
    const pending = new Promise<void>((r) => setImmediate(r))
      .then(async () => {
        const saved = this.get(job.id);
        if (!saved || saved.state !== 'running') return;
        for (const item of saved.items) {
          if (this.cancelled.has(saved.id)) {
            this.interrupt(saved);
            return;
          }
          await this.execute(saved, item);
          this.options.onItemCompleted?.(saved);
          if (item.phase !== 'done' || this.cancelled.has(saved.id)) {
            this.interrupt(saved);
            return;
          }
        }
        this.store.tx(() => {
          saved.state = 'completed';
          this.save(saved);
          this.options.onJobCompleted?.(saved);
        });
      })
      .finally(() => {
        this.running.delete(job.id);
        this.cancelled.delete(job.id);
      });
    this.running.set(job.id, pending);
    // The next recover() retries reconciliation from the last durable phase on storage errors.
    void pending.catch(() => {});
    return job;
  }
  private save(job: TrialJob) {
    this.store.put('check_trial_jobs', job.id, job);
  }
  private paths(job: TrialJob, item: TrialItem) {
    const stage = join(this.stateDir, 'trials', job.projectId, item.id);
    return {
      stage,
      cwd: join(stage, 'wt'),
      temp: join(stage, 'tmp'),
      controlDir: join(stage, 'control'),
      logDir: join(this.stateDir, 'artifacts', 'logs', 'trials', item.id),
    };
  }
  private record(job: TrialJob, item: TrialItem, r: TrialResult) {
    const at = Date.now();
    const duration = item.startedAt ? Math.max(0, at - item.startedAt) : 0;
    const logs = this.paths(job, item).logDir;
    this.store.tx(() => {
      const inserted = this.store.sql(
        `INSERT OR IGNORE INTO check_trials(id,project_id,item_key,resolved_command_hash,timeout_ms,target_branch,target_revision,manifest_digest,result,extraction,failure_ids_json,watch_suspected,suggestion,infra_reason,lockfile_hash,cleanup_quiescent,duration_ms,log_ref,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        item.id,
        job.projectId,
        item.key,
        hash(item.resolvedCommand),
        item.timeoutMs,
        job.target.branch,
        job.target.revision,
        job.target.manifestDigest,
        r.result,
        r.extraction ? (r.extraction.complete ? 'complete' : 'unavailable') : null,
        r.extraction?.complete ? JSON.stringify(r.extraction.ids) : null,
        Number(r.result === 'timeout'),
        r.suggestion ?? null,
        r.reason ?? null,
        r.lockfileHash ?? null,
        Number(r.quiescent),
        duration,
        existsSync(logs) ? logs : null,
        at,
      );
      if (inserted.changes)
        this.store.sql(
          `INSERT INTO feed(source,project_id,kind,doc) VALUES(?,?,?,?)`,
          `check_trial.completed:${item.id}`,
          job.projectId,
          'check_trial.completed',
          JSON.stringify({
            trialId: item.id,
            jobId: job.id,
            key: item.key,
            result: r.result,
            durationMs: duration,
            idCount: r.extraction?.ids.length ?? 0,
            at,
          }),
        );
      if (r.quiescent) {
        item.phase = 'stopped';
        this.store.sql('UPDATE check_trials SET cleanup_quiescent=1 WHERE id=?', item.id);
      }
      this.save(job);
    });
    if (item.phase === 'stopped') this.release(job, item);
  }
  private release(job: TrialJob, item: TrialItem) {
    // Removing this private stage prunes its one worktree and registration without interpreting
    // gitdir pointers in metadata that the check was allowed to write.
    rmSync(this.paths(job, item).stage, { recursive: true, force: true });
    item.phase = 'done';
    this.save(job);
  }
  private async execute(job: TrialJob, item: TrialItem) {
    const { stage, cwd, temp, controlDir, logDir } = this.paths(job, item);
    item.phase = 'preparing';
    item.startedAt = Date.now();
    this.save(job);
    let result: TrialResult;
    let launched = false;
    try {
      for (const dir of [temp, controlDir, logDir])
        mkdirSync(dir, { recursive: true, mode: 0o700 });
      const metadata = checkout(job.target, stage, cwd, temp);
      const deps = prepareCheckDeps(this.store, job.projectId, cwd, job.target.revision, item.id, {
        stateDir: this.stateDir,
        onMissing: this.options.onMissing,
      });
      if (!deps.ok)
        result = {
          result: 'infra',
          reason: deps.reason,
          lockfileHash: deps.lockfileHash,
          quiescent: true,
        };
      else if (this.cancelled.has(job.id)) result = { result: 'interrupted', quiescent: true };
      else {
        item.phase = 'running';
        this.save(job);
        launched = true;
        const run = await (this.options.run ?? runOfflineCheckAsync)({
          sourceRepo: job.target.repo,
          stateDir: this.stateDir,
          cwd,
          temp,
          logDir,
          extraWritable: [cwd, metadata],
          env: deps.env,
          argv: ['/bin/sh', '-c', item.resolvedCommand],
          timeoutMs: item.timeoutMs,
          reportFormat: item.reportFormat,
          control: { controlDir, jobId: item.id },
        });
        result = classify(run, item, cwd, temp);
      }
    } catch {
      result = launched
        ? { result: 'interrupted', quiescent: false }
        : { result: 'infra', reason: 'worktree_failed', quiescent: true };
    }
    this.record(job, item, result);
  }
  private interrupt(job: TrialJob) {
    job.state = 'interrupted';
    this.save(job);
    this.options.onJobCompleted?.(job);
    for (const item of job.items) {
      if (item.phase === 'done') continue;
      if (item.phase === 'stopped') {
        this.release(job, item);
        continue;
      }
      let quiescent = item.phase !== 'running';
      if (!quiescent) {
        const { controlDir } = this.paths(job, item);
        try {
          writeFileSync(join(controlDir, 'cancel'), '');
          const receipt = JSON.parse(readFileSync(join(controlDir, 'receipt.json'), 'utf8'));
          quiescent = receipt?.jobId === item.id && receipt.cleanup?.quiescent === true;
        } catch {
          /* Keep the project slot and stage while the supervisor has no matching receipt. */
        }
      }
      this.record(job, item, { result: 'interrupted', quiescent });
    }
  }
  recover(projectId?: string) {
    for (const job of this.store.all<TrialJob>('check_trial_jobs')) {
      if (projectId && job.projectId !== projectId) continue;
      if (
        !this.running.has(job.id) &&
        (job.state === 'running' || job.items.some((i) => i.phase !== 'done'))
      )
        this.interrupt(job);
    }
  }
}

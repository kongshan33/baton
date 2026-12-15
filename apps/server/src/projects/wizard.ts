import { randomUUID } from 'node:crypto';
import { hash } from '../domain/hash.js';
import { certificationSlotBlocker } from '../agents/integrations.js';
import { Registry } from '../agents/registry.js';
import { CheckSets } from '../checks/sets.js';
import { CheckTrials, type ConfirmOnPassOptions, type TrialJob } from '../checks/trial.js';
import { DependencyCaches, type DependencyActor, type DependencyStatus } from '../checks/deps.js';
import { REQUIRED_CAPABILITIES } from '../domain/integration.js';
import type { DraftIntent, Integration, WizardPreparation } from '../domain/types.js';
import type { Detection } from '../checks/detect.js';
import { publishJobProgress } from '../store/project-jobs.js';
import type { Store } from '../store/store.js';
import { readProjectRow, type GitProbeRunner, defaultGitProbeRunner } from './projects.js';
import { knowledgeOptions, proposeDocuments } from './wizard-knowledge.js';
import { refreshRules } from './rules.js';
import { CERTIFY_QUOTA_NOTICE, type DiscoveredHarness, type HarnessKind } from './discover.js';
import { canReadOffline, prepareFirst, registeredRepo } from './wizard-preparation.js';

export type WizardStep = 'setup' | 'agents' | 'knowledge' | 'done';
export type WizardAction = 'confirm' | 'skip' | 'advance';

export type WizardActor = DependencyActor;

export type CertifyFn = (
  registry: Registry,
  config: Integration,
  role: 'developer' | 'reviewer',
  signal: AbortSignal,
  recordProbe: (directory: string) => void,
) => Promise<void>;

export interface WizardOptions {
  checks: CheckSets;
  trials: CheckTrials;
  caches: DependencyCaches;
  directory: string;
  discover: (registry: Registry) => Promise<DiscoveredHarness[]>;
  certify: CertifyFn;
  certifyCoordinator?: (config: Integration, signal: AbortSignal) => Promise<void>;
  issueCredentials: (directory: string, projectId: string) => void;
  gitRunner?: GitProbeRunner;
  now?: () => number;
  draining?: () => boolean;
}

export class WizardError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

interface WizardRow {
  project_id: string;
  step: WizardStep;
  completed: string;
  last_idempotency_key: string | null;
  updated_at: number;
}

interface JobRow {
  id: string;
  project_id: string;
  kind: 'detect' | 'deps_build' | 'trial' | 'certify';
  ref_id: string | null;
  state: 'queued' | 'running' | 'passed' | 'failed' | 'interrupted';
  progress: string;
  error: string | null;
  created_at: number;
  updated_at: number;
}

interface ProposalLike {
  id: string;
  targetRevision: string;
  manifestDigest: string;
  detection: Detection;
}

const CERTIFY_ROLES = ['developer', 'reviewer'] as const;

/**
 * Persisted import wizard state machine and the `project_jobs` index (design DD-19, R24.2～
 * R24.19). The setup confirm is one shot: target branch, dependency cache builds, the trial job
 * with confirm-on-pass, Git settings, lifecycle=active and per-project MCP credentials. Slow steps
 * run as background jobs; `wizard_advance` skips forward and completed steps can be reviewed but
 * not reverted.
 */
export class ImportWizard {
  private readonly certifyAborts = new Map<string, AbortController>();
  private readonly certifyRunning = new Map<string, Promise<void>>();
  private readonly certifyProjects = new Map<string, string>();
  private readonly trialChains = new Map<string, Promise<void>>();
  private readonly detections = new Map<
    string,
    { branch: string; work: Promise<ProposalLike | null> }
  >();
  private stopping = false;
  private coordinatorCertifier?: (config: Integration, signal: AbortSignal) => Promise<void>;

  constructor(
    private readonly store: Store,
    private readonly options: WizardOptions,
  ) {
    this.coordinatorCertifier = options.certifyCoordinator;
  }

  setCoordinatorCertifier(fn: (config: Integration, signal: AbortSignal) => Promise<void>) {
    this.coordinatorCertifier = fn;
  }

  private now() {
    return (this.options.now ?? Date.now)();
  }

  private registry() {
    return new Registry(this.store);
  }

  private git(repoPath: string, args: string[]) {
    const runner = this.options.gitRunner ?? defaultGitProbeRunner;
    const r = runner(repoPath, args);
    return r.status === 0 ? r.stdout.replace(/\r?\n$/, '') : null;
  }

  private emit(projectId: string, kind: string, doc: Record<string, unknown>) {
    this.store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES(?,?,NULL,?,?)',
      `${kind}:${randomUUID()}`,
      projectId,
      kind,
      JSON.stringify(doc),
    );
  }

  private wizardRow(projectId: string) {
    return this.store.db
      .prepare('SELECT * FROM import_wizards WHERE project_id=?')
      .get(projectId) as unknown as WizardRow | undefined;
  }

  /** A read never advances the legacy wizard or starts discovery, trials or certification. */
  firstPreparation(projectId: string, intent: DraftIntent): WizardPreparation {
    if (!['complete', 'inspect', 'repair'].includes(intent))
      throw new WizardError(400, 'invalid_intent');
    const project = readProjectRow(this.store, projectId);
    if (!project || project.lifecycle === 'removed')
      throw new WizardError(404, 'project_not_found');
    const row = this.wizardRow(projectId);
    if (!row && project.lifecycle === 'importing') throw new WizardError(404, 'wizard_missing');
    return prepareFirst({
      store: this.store,
      options: this.options,
      project,
      intent,
      completed: row ? JSON.parse(row.completed) : [],
      jobs: this.jobs(projectId),
      branch: (repo) => this.defaultBranch(repo, project.targetBranch ?? undefined),
    });
  }

  /** The owner RPC holds the checkpoint revision and decision receipt transaction. */
  activateFirst(projectId: string, actor: WizardActor): void {
    if (
      actor.via !== 'command_center' ||
      (actor.identity !== undefined && actor.identity !== 'user') ||
      !actor.by?.trim()
    )
      throw new WizardError(403, 'forbidden_channel');
    if (this.stopping || this.options.draining?.()) throw new WizardError(409, 'service_draining');
    this.store.tx(() => {
      const project = readProjectRow(this.store, projectId);
      if (!project || project.lifecycle === 'removed')
        throw new WizardError(404, 'project_not_found');
      if (project.lifecycle === 'active') return;
      if (project.lifecycle !== 'importing') throw new WizardError(409, 'project_not_importing');
      if (!this.wizardRow(projectId)) throw new WizardError(404, 'wizard_missing');
      if (!registeredRepo(project, this.options.gitRunner))
        throw new WizardError(409, 'repo_unavailable');
      this.store.sql(
        "UPDATE projects SET lifecycle='active' WHERE id=? AND lifecycle='importing'",
        projectId,
      );
      this.emit(projectId, 'project.activated', {
        projectId,
        at: this.now(),
        by: actor.by,
        via: actor.via,
      });
    });
  }

  private job(jobId: string) {
    return this.store.db.prepare('SELECT * FROM project_jobs WHERE id=?').get(jobId) as unknown as
      | JobRow
      | undefined;
  }

  /** `wizard_pending`: wizards whose project is importing or whose step is not done (R24.19). */
  pending() {
    const rows = this.store.db
      .prepare(
        `SELECT w.project_id AS projectId, w.step, w.completed, w.updated_at, p.lifecycle,
                json_extract(p.doc,'$.name') AS name, p.repo_path AS repoPath
           FROM import_wizards w JOIN projects p ON p.id = w.project_id
          WHERE p.lifecycle = 'importing' OR w.step <> 'done'
          ORDER BY p.added_at, p.id`,
      )
      .all() as unknown as {
      projectId: string;
      step: WizardStep;
      completed: string;
      updated_at: number;
      lifecycle: string;
      name: string;
      repoPath: string | null;
    }[];
    return rows.map((r) => ({
      projectId: r.projectId,
      name: r.name,
      repoPath: r.repoPath,
      lifecycle: r.lifecycle,
      step: r.step,
      completed: JSON.parse(r.completed) as string[],
      updatedAt: r.updated_at,
    }));
  }

  review(projectId: string) {
    const row = this.wizardRow(projectId);
    if (!row) throw new WizardError(404, 'wizard_missing');
    const read = (prefix: string, field: string) => {
      const value = this.store.db
        .prepare(
          'SELECT json_extract(doc, ?) AS value FROM service_meta WHERE instr(id,?)=1 LIMIT 1',
        )
        .get(field, prefix + projectId + ':')?.value;
      return value ? JSON.parse(String(value)) : null;
    };
    return {
      step: row.step,
      completed: JSON.parse(row.completed) as string[],
      decision: read('wizard-setup:', '$.decision'),
      kinds: read('wizard-agents:', '$.result.kinds'),
    };
  }

  /** `project_jobs_list`: the index table view for one project (R24.17). */
  jobs(projectId: string) {
    if (!readProjectRow(this.store, projectId)) throw new WizardError(404, 'project_not_found');
    const rows = this.store.db
      .prepare('SELECT * FROM project_jobs WHERE project_id=? ORDER BY created_at, id')
      .all(projectId) as unknown as JobRow[];
    return rows.map((r) => ({
      id: r.id,
      projectId: r.project_id,
      kind: r.kind,
      refId: r.ref_id,
      state: r.state,
      progress: JSON.parse(r.progress) as Record<string, unknown>,
      error: r.error,
      retry:
        r.state === 'failed' || r.state === 'interrupted'
          ? (
              {
                detect: 'wizard_detect',
                deps_build: 'deps_cache_build',
                trial: 'wizard_trial_retry',
                certify: 'wizard_certify_retry',
              } as const
            )[r.kind]
          : null,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  private receipt<T>(key: string) {
    return this.store.get<T>('service_meta', key);
  }

  private advanceReceipt(
    projectId: string,
    from: string,
    action: string,
    idempotencyKey: string,
    paths: string[],
  ) {
    const receiptKey = `wizard-advance:${projectId}:${hash(idempotencyKey)}`;
    const prior = this.receipt<{ from: string; action: string; paths?: string[]; result: unknown }>(
      receiptKey,
    );
    if (prior) {
      if (
        prior.from !== from ||
        prior.action !== action ||
        JSON.stringify(prior.paths ?? []) !== JSON.stringify(paths)
      )
        throw new WizardError(409, 'idempotency_conflict');
      return { key: receiptKey, result: prior.result };
    }
    return { key: receiptKey, result: undefined };
  }

  /**
   * `wizard_advance`: moves forward when `from` matches the current step; the same
   * idempotencyKey returns the first result, so duplicate and out-of-order submits never apply
   * twice (DD-19). Setup only accepts `skip` (R24.11).
   */
  advance(
    projectId: string,
    from: unknown,
    action: unknown,
    idempotencyKey: unknown,
    actor: WizardActor,
    paths: string[] = [],
  ) {
    if (
      !Array.isArray(paths) ||
      paths.some((p) => typeof p !== 'string') ||
      new Set(paths).size !== paths.length ||
      (paths.length && (from !== 'knowledge' || action !== 'advance'))
    )
      throw new WizardError(400, 'invalid_documents');
    if (typeof from !== 'string' || !['setup', 'agents', 'knowledge', 'done'].includes(from))
      throw new WizardError(400, 'invalid_from');
    if (typeof action !== 'string' || !['skip', 'advance'].includes(action))
      throw new WizardError(400, 'invalid_action');
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim() || idempotencyKey.length > 200)
      throw new WizardError(400, 'idempotencyKey required');
    const receipt = this.advanceReceipt(
      projectId,
      from as string,
      action,
      idempotencyKey.trim(),
      paths,
    );
    if (receipt.result !== undefined) return receipt.result;
    return this.store.tx(() => {
      const row = this.wizardRow(projectId);
      if (!row) throw new WizardError(404, 'wizard_missing');
      if (row.step !== from) throw new WizardError(409, 'step_changed', { step: row.step });
      if (row.step === 'setup' && action !== 'skip')
        throw new WizardError(409, 'setup_requires_confirm');
      if (row.step === 'done') throw new WizardError(409, 'wizard_done');
      const next: WizardStep =
        row.step === 'setup' ? 'agents' : row.step === 'agents' ? 'knowledge' : 'done';
      const completed = JSON.parse(row.completed) as string[];
      completed.push(`${row.step}:${action}`);
      const at = this.now();
      const activated =
        row.step === 'setup' &&
        this.store.sql(
          "UPDATE projects SET lifecycle='active' WHERE id=? AND lifecycle='importing'",
          projectId,
        ).changes;
      this.store.sql(
        'UPDATE import_wizards SET step=?,completed=?,last_idempotency_key=?,updated_at=? WHERE project_id=?',
        next,
        JSON.stringify(completed),
        idempotencyKey.trim(),
        at,
        projectId,
      );
      let memories: string[] = [];
      if (paths.length) {
        const { repo, revision } = this.documentTarget(projectId);
        try {
          memories = proposeDocuments(this.store, projectId, repo, revision, paths, at);
        } catch (error) {
          throw new WizardError(400, error instanceof Error ? error.message : 'invalid_document');
        }
      }
      const result = {
        projectId,
        from: row.step,
        to: next,
        action,
        at,
        ...(memories.length ? { memories } : {}),
      };
      this.store.put('service_meta', receipt.key, { from, action, paths, result });
      this.emit(projectId, 'import_wizard.advanced', {
        from: row.step,
        step: next,
        action,
        by: actor.by,
        via: actor.via,
        at,
      });
      if (activated)
        this.emit(projectId, 'project.activated', { projectId, at, by: actor.by, via: actor.via });
      return result;
    });
  }

  private documentTarget(projectId: string) {
    const project = readProjectRow(this.store, projectId);
    if (!project?.repoPath) throw new WizardError(404, 'project_not_found');
    const ref = project.targetBranch ? 'refs/heads/' + project.targetBranch : 'HEAD';
    const revision = this.git(project.repoPath, ['rev-parse', '--verify', ref + '^{commit}']);
    if (!revision) throw new WizardError(409, 'target_revision_unavailable');
    return { repo: project.repoPath, revision };
  }
  knowledge(projectId: string) {
    const { repo, revision } = this.documentTarget(projectId);
    return knowledgeOptions(this.store, projectId, repo, revision);
  }

  private defaultBranch(repoPath: string, explicit: string | undefined) {
    const branches = (
      this.git(repoPath, ['for-each-ref', '--format=%(refname:strip=2)', 'refs/heads']) ?? ''
    )
      .split('\n')
      .filter(Boolean);
    if (explicit !== undefined) {
      if (
        typeof explicit !== 'string' ||
        !explicit ||
        explicit.startsWith('-') ||
        explicit.includes('\0') ||
        !branches.includes(explicit) ||
        !this.git(repoPath, ['rev-parse', '--verify', `refs/heads/${explicit}^{commit}`])
      )
        throw new WizardError(400, 'invalid_target_branch');
      return explicit;
    }
    const remoteHead = this.git(repoPath, [
      'symbolic-ref',
      '--short',
      'refs/remotes/origin/HEAD',
    ])?.replace(/^origin\//, '');
    if (remoteHead && branches.includes(remoteHead)) return remoteHead;
    if (branches.length === 1) return branches[0];
    throw new WizardError(409, 'ambiguous_branch', { branches });
  }

  /** Runs check detection and commit-rule recognition (read-only, idempotent; R24.16, 24.19). */
  async preview(projectId: string, requested?: string) {
    const project = readProjectRow(this.store, projectId);
    if (!project?.repoPath || !this.wizardRow(projectId))
      throw new WizardError(404, 'wizard_missing');
    if (project.gitCommonDir && !registeredRepo(project, this.options.gitRunner))
      throw new WizardError(409, 'repo_unavailable');
    const branch = this.defaultBranch(
      project.repoPath,
      requested ?? project.targetBranch ?? undefined,
    );
    const proposal = await this.detect(projectId, branch);
    if (!proposal) throw new WizardError(409, 'detect_failed');
    return { branch, proposal, lockfiles: this.options.caches.get(projectId, branch).lockfiles };
  }

  detect(projectId: string, branch: string): Promise<ProposalLike | null> {
    const existing = this.detections.get(projectId);
    if (existing) {
      return existing.branch === branch
        ? existing.work
        : existing.work.then(() => this.detect(projectId, branch));
    }
    const work = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => this.runDetect(projectId, branch))
      .finally(() => this.detections.delete(projectId));
    this.detections.set(projectId, { branch, work });
    return work;
  }

  private async runDetect(projectId: string, branch: string) {
    if (!this.store.db.isOpen) return null;
    const project = readProjectRow(this.store, projectId);
    if (!project?.repoPath || !this.wizardRow(projectId)) return null;
    if (
      !this.store.db
        .prepare("SELECT id FROM project_jobs WHERE project_id=? AND kind='detect'")
        .get(projectId)
    )
      queueDetectJob(this.store, projectId, branch);
    const row = this.store.db
      .prepare("SELECT * FROM project_jobs WHERE project_id=? AND kind='detect'")
      .get(projectId) as unknown as JobRow | undefined;
    if (!row) return null;
    try {
      if (project.gitCommonDir && !registeredRepo(project, this.options.gitRunner))
        throw new Error('repo_unavailable');
      if (!canReadOffline(project.repoPath, this.options.gitRunner))
        throw new Error('offline_read_unavailable');
      if (
        project.targetBranch &&
        branch !== project.targetBranch &&
        project.lifecycle !== 'importing'
      )
        throw new Error('target_branch_changed');
      const revision = this.git(project.repoPath, [
        'rev-parse',
        '--verify',
        `refs/heads/${branch}^{commit}`,
      ]);
      if (!revision) throw new Error('target_revision_unavailable');
      const open = this.options.checks.get(projectId).openProposal;
      if (row.state === 'passed' && open?.revision === revision)
        return { ...open, targetRevision: revision };
      this.progress(row.id, 'running', { branch });
      const proposal =
        open?.revision === revision
          ? { ...open, targetRevision: revision }
          : await this.options.checks.detect(projectId, 'project_added', branch);
      if (!proposal) throw new Error('proposal_unavailable');
      refreshRules(this.store, projectId, project.repoPath, revision);
      this.progress(row.id, 'passed', {
        branch,
        revision,
        proposalId: proposal.id,
      });
      return proposal;
    } catch (error) {
      if (this.store.db.isOpen && this.job(row.id)) this.fail(row.id, error);
      return null;
    }
  }

  private fail(id: string, error: unknown) {
    const reason = error instanceof Error ? error.message : 'job_failed';
    this.progress(id, this.stopping ? 'interrupted' : 'failed', { reason }, reason);
  }

  private progress(
    jobId: string,
    state: JobRow['state'],
    progress: Record<string, unknown>,
    error: string | null = null,
  ) {
    const at = this.now();
    this.store.tx(() => {
      this.store.sql(
        'UPDATE project_jobs SET state=?,error=?,progress=json_patch(progress,?),updated_at=? WHERE id=?',
        state,
        error,
        JSON.stringify(progress),
        at,
        jobId,
      );
      publishJobProgress(this.store, jobId, at);
    });
  }

  private validRemote(repoPath: string, remote: string | null) {
    if (remote === null) return true;
    if (typeof remote !== 'string' || !remote || remote.includes('\0')) return false;
    const remotes = (this.git(repoPath, ['remote']) ?? '').split('\n').filter(Boolean);
    return remotes.includes(remote);
  }

  /** `git_settings_set` for active projects (R25.15, R25.28). */
  setGitSettings(
    projectId: string,
    input: {
      pushRemote?: string | null;
      pushAfterMerge?: boolean;
      requireSigning?: boolean;
      signRetrySeconds?: number;
    },
    actor: WizardActor,
  ) {
    const project = readProjectRow(this.store, projectId);
    if (!project || project.lifecycle === 'removed')
      throw new WizardError(404, 'project_not_found');
    if (project.lifecycle !== 'active')
      throw new WizardError(409, 'project_not_active', { lifecycle: project.lifecycle });
    const next = { ...project };
    if (input.pushRemote !== undefined) {
      if (!project.repoPath || !this.validRemote(project.repoPath, input.pushRemote))
        throw new WizardError(400, 'invalid_push_remote');
      next.pushRemote = input.pushRemote;
    }
    if (input.pushAfterMerge !== undefined) {
      if (typeof input.pushAfterMerge !== 'boolean')
        throw new WizardError(400, 'invalid_push_after_merge');
      next.pushAfterMerge = input.pushAfterMerge;
    }
    if (input.requireSigning !== undefined) {
      if (typeof input.requireSigning !== 'boolean')
        throw new WizardError(400, 'invalid_require_signing');
      next.requireSigning = input.requireSigning;
    }
    if (input.signRetrySeconds !== undefined) {
      if (
        !Number.isInteger(input.signRetrySeconds) ||
        input.signRetrySeconds < 10 ||
        input.signRetrySeconds > 3600
      )
        throw new WizardError(400, 'invalid_sign_retry_seconds');
      next.signRetrySeconds = input.signRetrySeconds;
    }
    const before = {
      pushRemote: project.pushRemote,
      pushAfterMerge: project.pushAfterMerge,
      requireSigning: project.requireSigning,
      signRetrySeconds: project.signRetrySeconds,
    };
    const after = {
      pushRemote: next.pushRemote,
      pushAfterMerge: next.pushAfterMerge,
      requireSigning: next.requireSigning,
      signRetrySeconds: next.signRetrySeconds,
    };
    const changed = JSON.stringify(before) !== JSON.stringify(after);
    const at = this.now();
    this.store.tx(() => {
      this.store.sql(
        'UPDATE projects SET push_remote=?,push_after_merge=?,require_signing=?,sign_retry_seconds=? WHERE id=?',
        next.pushRemote,
        next.pushAfterMerge ? 1 : 0,
        next.requireSigning ? 1 : 0,
        next.signRetrySeconds,
        projectId,
      );
      if (changed)
        this.emit(projectId, 'git_settings.changed', {
          from: before,
          to: after,
          by: actor.by,
          via: actor.via,
          at,
        });
    });
    return { ...after, changed };
  }

  /**
   * `import_setup_confirm` (HIGH_RISK `import_setup`): the single confirmation covering target
   * branch, dependency cache builds, the confirm-on-pass trial job, Git settings, lifecycle=active
   * and per-project MCP credentials (R24.10).
   */
  async confirmSetup(
    projectId: string,
    input: {
      branch?: string;
      items?: string[];
      ecosystems?: string[];
      proposalId?: string;
      pushRemote?: string | null;
      pushAfterMerge?: boolean;
      requireSigning?: boolean;
      signRetrySeconds?: number;
      idempotencyKey: unknown;
    },
    actor: WizardActor,
  ) {
    if (
      typeof input.idempotencyKey !== 'string' ||
      !input.idempotencyKey.trim() ||
      input.idempotencyKey.length > 200
    )
      throw new WizardError(400, 'idempotencyKey required');
    const idempotencyKey = input.idempotencyKey.trim();
    const receiptKey = `wizard-setup:${projectId}:${hash(idempotencyKey)}`;
    const requestHash = hash(JSON.stringify(input));
    const prior = this.receipt<{ requestHash: string; result: unknown }>(receiptKey);
    if (prior) {
      if (prior.requestHash !== requestHash) throw new WizardError(409, 'idempotency_conflict');
      this.finishCredentials(projectId);
      return prior.result;
    }
    const project = readProjectRow(this.store, projectId);
    if (!project || project.lifecycle === 'removed')
      throw new WizardError(404, 'project_not_found');
    const row = this.wizardRow(projectId);
    if (!row) throw new WizardError(404, 'wizard_missing');
    if (row.step !== 'setup') throw new WizardError(409, 'step_changed', { step: row.step });
    if (!project.repoPath) throw new WizardError(409, 'repo_unavailable');
    const repoPath = project.repoPath;

    const branch = this.defaultBranch(repoPath, input.branch);
    const upstream = this.git(repoPath, ['config', '--get', `branch.${branch}.merge`]);
    const configuredRemote =
      upstream && this.git(repoPath, ['config', '--get', `branch.${branch}.remote`]);
    const settings = {
      pushRemote:
        input.pushRemote === undefined
          ? configuredRemote && configuredRemote !== '.'
            ? configuredRemote
            : null
          : input.pushRemote,
      pushAfterMerge: input.pushAfterMerge ?? true,
      requireSigning:
        input.requireSigning ?? Boolean(this.git(repoPath, ['config', '--get', 'user.signingkey'])),
      signRetrySeconds: input.signRetrySeconds ?? 60,
    };
    if (!this.validRemote(repoPath, settings.pushRemote))
      throw new WizardError(400, 'invalid_push_remote');
    if (typeof settings.pushAfterMerge !== 'boolean')
      throw new WizardError(400, 'invalid_push_after_merge');
    if (typeof settings.requireSigning !== 'boolean')
      throw new WizardError(400, 'invalid_require_signing');
    if (
      !Number.isInteger(settings.signRetrySeconds) ||
      settings.signRetrySeconds < 10 ||
      settings.signRetrySeconds > 3600
    )
      throw new WizardError(400, 'invalid_sign_retry_seconds');

    // A preview may run before confirmation, but only the transaction below authorizes work.
    const proposal = await this.detect(projectId, branch);
    const replay = this.receipt<{ requestHash: string; result: unknown }>(receiptKey);
    if (replay) {
      if (replay.requestHash !== requestHash) throw new WizardError(409, 'idempotency_conflict');
      this.finishCredentials(projectId);
      return replay.result;
    }
    if (this.stopping || this.options.draining?.()) throw new WizardError(409, 'service_draining');
    const current = this.wizardRow(projectId);
    if (current?.step !== 'setup')
      throw new WizardError(409, 'step_changed', { step: current?.step });
    if (!proposal || (input.proposalId !== undefined && input.proposalId !== proposal.id))
      throw new WizardError(409, 'preview_changed');
    const candidates = proposal.detection.candidates;
    const keys = this.selection(
      input.items,
      candidates.map((c) => c.key),
    );
    const at = this.now();
    const deps: (DependencyStatus['lockfiles'][number] & { id: string })[] = [];
    const trialId = keys.length ? randomUUID() : null;
    const confirm: ConfirmOnPassOptions = {
      decisionId: receiptKey,
      keys,
      by: actor.by,
      via: actor.via,
    };
    const result = this.store.tx(() => {
      this.options.checks.setBranch(projectId, branch, actor);
      const status = this.options.caches.get(projectId);
      if (
        status.targetRevision !== proposal.targetRevision ||
        this.options.checks.get(projectId).openProposal?.id !== proposal.id
      )
        throw new WizardError(409, 'preview_changed');
      const ecosystems = this.selection(
        input.ecosystems,
        status.lockfiles.map((f) => f.ecosystem),
      );
      for (const file of status.lockfiles.filter((f) => ecosystems.includes(f.ecosystem))) {
        const id = randomUUID();
        deps.push({ ...file, id });
        this.store.sql(
          "INSERT INTO project_jobs(id,project_id,kind,ref_id,state,progress,created_at,updated_at) VALUES(?,?,'deps_build',?,'queued',?,?,?)",
          id,
          projectId,
          file.ecosystem + ':' + file.hash,
          JSON.stringify({ idempotencyKey: id }),
          at,
          at,
        );
        this.store.sql(
          'UPDATE dependency_caches SET confirmed_via=?,confirmed_by=?,source_ref=? WHERE project_id=? AND ecosystem=? AND lockfile_hash=?',
          actor.via,
          actor.by,
          proposal.targetRevision,
          projectId,
          file.ecosystem,
          file.hash,
        );
      }
      if (trialId) {
        this.store.sql(
          "INSERT INTO project_jobs(id,project_id,kind,state,progress,created_at,updated_at) VALUES(?,?,'trial','queued',?,?,?)",
          trialId,
          projectId,
          JSON.stringify({
            confirmOnPass: confirm,
            proposalId: proposal.id,
            total: keys.length,
            done: 0,
          }),
          at,
          at,
        );
      }
      const detect = this.store.db
        .prepare("SELECT id FROM project_jobs WHERE project_id=? AND kind='detect'")
        .get(projectId)!;
      const result = {
        projectId,
        from: 'setup',
        to: 'agents',
        action: 'confirm',
        branch,
        lifecycle: 'active',
        jobs: { detect: detect.id, deps: deps.map((f) => f.id), trial: trialId },
        at,
      };
      const activating = readProjectRow(this.store, projectId)?.lifecycle === 'importing';
      this.store.sql(
        'UPDATE projects SET lifecycle=?,push_remote=?,push_after_merge=?,require_signing=?,sign_retry_seconds=? WHERE id=?',
        'active',
        settings.pushRemote,
        settings.pushAfterMerge ? 1 : 0,
        settings.requireSigning ? 1 : 0,
        settings.signRetrySeconds,
        projectId,
      );
      const completed = JSON.parse(current.completed) as string[];
      completed.push('setup:confirm');
      this.store.sql(
        'UPDATE import_wizards SET step=?,completed=?,last_idempotency_key=?,updated_at=? WHERE project_id=?',
        'agents',
        JSON.stringify(completed),
        idempotencyKey,
        at,
        projectId,
      );
      this.store.put('service_meta', receiptKey, {
        requestHash,
        result,
        decision: {
          by: actor.by,
          via: actor.via,
          branch,
          revision: proposal.targetRevision,
          proposalId: proposal.id,
          keys,
          lockfiles: deps.map((d) => d.hash),
          settings,
        },
      });
      this.emit(projectId, 'import_wizard.advanced', {
        from: 'setup',
        step: 'agents',
        action: 'confirm',
        by: actor.by,
        via: actor.via,
        at,
      });
      if (activating)
        this.emit(projectId, 'project.activated', { projectId, at, by: actor.by, via: actor.via });
      this.emit(projectId, 'git_settings.changed', {
        from: {
          pushRemote: project.pushRemote,
          pushAfterMerge: project.pushAfterMerge,
          requireSigning: project.requireSigning,
          signRetrySeconds: project.signRetrySeconds,
        },
        to: settings,
        by: actor.by,
        via: actor.via,
        at,
      });
      this.store.put('service_meta', 'wizard-credentials:' + projectId, { projectId });
      return result;
    });
    const chain = (async () => {
      for (const file of deps) {
        try {
          if (this.stopping) throw new Error('service_draining');
          const build = this.options.caches.build(
            {
              projectId,
              ecosystem: file.ecosystem,
              lockfileHash: file.hash,
              idempotencyKey: file.id,
            },
            actor,
            file.id,
          );
          if (build.jobId !== file.id) throw new Error('dependency_build_busy');
          await this.options.caches.wait(file.id);
        } catch (error) {
          this.fail(file.id, error);
        }
      }
      if (!trialId) return;
      try {
        if (this.stopping) throw new Error('service_draining');
        const job = this.options.trials.start(
          projectId,
          {
            repo: repoPath,
            branch,
            revision: proposal.targetRevision,
            manifestDigest: proposal.manifestDigest,
          },
          candidates.filter((c) => keys.includes(c.key)),
          confirm,
        );
        this.store.sql('UPDATE project_jobs SET ref_id=? WHERE id=?', job.id, trialId);
        this.progress(trialId, 'running', {});
      } catch (error) {
        this.fail(trialId, error);
      }
    })().finally(() => this.trialChains.delete(projectId));
    this.trialChains.set(projectId, chain);
    this.finishCredentials(projectId);
    return result;
  }

  private selection(value: unknown, allowed: string[]) {
    if (value === undefined) return allowed;
    if (
      !Array.isArray(value) ||
      value.some((k) => !allowed.includes(k)) ||
      new Set(value).size !== value.length
    )
      throw new WizardError(400, 'invalid_selection');
    return value as string[];
  }

  private finishCredentials(projectId: string) {
    const key = 'wizard-credentials:' + projectId;
    if (!this.receipt(key)) return;
    this.options.issueCredentials(this.options.directory, projectId);
    this.store.sql('DELETE FROM service_meta WHERE id=?', key);
  }

  /**
   * Trial completion hook: enables the passing items as version 1 through `checks_confirm`, with
   * the import Decision as the confirmation source. Baseline failures and timeouts stay visible
   * in the checks view; no passes build no version (R24.10).
   */
  onTrialProgress(job: TrialJob) {
    if (!job.confirmOnPass) return;
    const row = this.store.db
      .prepare("SELECT id FROM project_jobs WHERE kind='trial' AND ref_id=? AND state='running'")
      .get(job.id);
    if (row)
      this.progress(String(row.id), 'running', {
        done: job.items.filter((i) => i.phase === 'done').length,
        total: job.items.length,
      });
  }

  onTrialCompleted(job: TrialJob) {
    const request = job.confirmOnPass;
    if (!request) return;
    const trialRow = this.store.db
      .prepare("SELECT * FROM project_jobs WHERE project_id=? AND kind='trial' AND ref_id=?")
      .get(job.projectId, job.id) as unknown as JobRow | undefined;
    if (!trialRow || trialRow.state !== 'running') return;
    if (job.state === 'interrupted') {
      this.progress(trialRow.id, 'interrupted', {}, 'trial_interrupted');
      return;
    }
    const rows = new Map(
      (
        this.store.db
          .prepare(
            'SELECT id,result,cleanup_quiescent FROM check_trials WHERE id IN (' +
              job.items.map(() => '?').join(',') +
              ')',
          )
          .all(...job.items.map((item) => item.id)) as {
          id: string;
          result: string;
          cleanup_quiescent: number;
        }[]
      ).map((r) => [r.id, r]),
    );
    const passing = job.items
      .filter(
        (item) =>
          request.keys.includes(item.key) &&
          rows.get(item.id)?.result === 'pass' &&
          rows.get(item.id)?.cleanup_quiescent === 1,
      )
      .map((item) => item.key);
    try {
      if (passing.length) {
        const current = this.options.checks.get(job.projectId);
        const authorized = JSON.parse(trialRow.progress);
        if (
          current.currentVersion !== null ||
          current.openProposal?.id !== authorized.proposalId ||
          current.targetBranch !== job.target.branch ||
          passing.some(
            (key) =>
              current.trials.find((t) => t.item_key === key)?.id !==
              job.items.find((i) => i.key === key)?.id,
          )
        )
          throw new Error('trial_stale');
        const baseVersion = 0;
        const selections = passing.map((key) => ({ key, required: true }));
        const preview = this.options.checks.preview(job.projectId, baseVersion, selections);
        this.options.checks.confirm(
          job.projectId,
          baseVersion,
          selections,
          preview.previewDigest,
          { by: request.by, via: request.via, identity: 'user', decisionId: request.decisionId },
          request.decisionId,
        );
      }
      this.progress(
        trialRow.id,
        passing.length ? 'passed' : 'failed',
        {
          done: job.items.length,
          phase: 'done',
          confirmed: passing.length,
        },
        passing.length ? null : 'no_passing_checks',
      );
    } catch (error) {
      // A stale proposal or superseded trial leaves the proposal open for the user.
      this.fail(trialRow.id, error);
    }
  }

  /** `wizard_agents_confirm`: registers discovered harnesses and certifies unverified roles. */
  async confirmAgents(
    projectId: string,
    input: { kinds?: string[]; idempotencyKey: unknown },
    actor: WizardActor,
  ) {
    if (
      typeof input.idempotencyKey !== 'string' ||
      !input.idempotencyKey.trim() ||
      input.idempotencyKey.length > 200
    )
      throw new WizardError(400, 'idempotencyKey required');
    const idempotencyKey = input.idempotencyKey.trim();
    const receiptKey = `wizard-agents:${projectId}:${hash(idempotencyKey)}`;
    const replay = () => {
      const prior = this.receipt<{ kinds: string[]; result: unknown }>(receiptKey);
      if (prior) {
        if (JSON.stringify(prior.kinds) !== JSON.stringify(input.kinds ?? null))
          throw new WizardError(409, 'idempotency_conflict');
        return prior.result;
      }
    };
    const prior = replay();
    if (prior) return prior;
    const row = this.wizardRow(projectId);
    if (!row) throw new WizardError(404, 'wizard_missing');
    if (row.step !== 'agents') throw new WizardError(409, 'step_changed', { step: row.step });
    const registry = this.registry();
    const discovered = await this.options.discover(registry);
    const repeated = replay();
    if (repeated) return repeated;
    if (this.stopping || this.options.draining?.()) throw new WizardError(409, 'service_draining');
    if (input.kinds !== undefined && !Array.isArray(input.kinds))
      throw new WizardError(400, 'invalid_kinds');
    const byKind = new Map(discovered.map((d) => [d.kind, d]));
    const kinds =
      input.kinds === undefined
        ? discovered.map((d) => d.kind)
        : ([
            ...new Set(input.kinds.map((kind) => String(kind).trim()).filter(Boolean)),
          ] as HarnessKind[]);
    for (const kind of kinds) {
      if (!byKind.has(kind)) throw new WizardError(400, 'unknown_harness', { kind });
    }
    const jobs: { jobId: string; config: Integration; roles: ('developer' | 'reviewer')[] }[] = [];
    const result = this.store.tx(() => {
      const current = this.wizardRow(projectId);
      if (!current || current.step !== 'agents')
        throw new WizardError(409, 'step_changed', { step: current?.step ?? 'done' });

      for (const kind of kinds) {
        const found = byKind.get(kind)!;
        const existing = this.store.get<Integration>('integrations', found.config.id);
        if (existing && existing.kind !== kind)
          throw new WizardError(409, 'integration_id_conflict');
        const config = registry.register(found.config);
        if (config.fingerprint !== found.fingerprint)
          throw new WizardError(409, 'integration_changed');
        this.checkCertificationSlot(config.id);
        const roles = this.missingRoles(config);
        if (!roles.length) continue;
        const jobId = randomUUID();
        const at = this.now();
        this.store.sql(
          `INSERT INTO project_jobs(id,project_id,kind,ref_id,state,progress,created_at,updated_at)
         VALUES(?,?,'certify',?,'queued',?,?,?)`,
          jobId,
          projectId,
          config.id,
          JSON.stringify({ done: 0, total: roles.length }),
          at,
          at,
        );
        jobs.push({ jobId, config, roles });
      }
      const at = this.now();
      const result = {
        projectId,
        from: 'agents',
        to: 'knowledge',
        action: 'confirm',
        kinds,
        jobs: jobs.map((j) => j.jobId),
        at,
      };
      const completed = JSON.parse(current.completed) as string[];
      completed.push('agents:confirm');
      this.store.sql(
        'UPDATE import_wizards SET step=?,completed=?,last_idempotency_key=?,updated_at=? WHERE project_id=?',
        'knowledge',
        JSON.stringify(completed),
        idempotencyKey,
        at,
        projectId,
      );
      this.store.put('service_meta', receiptKey, {
        kinds: input.kinds ?? null,
        result,
      });
      this.emit(projectId, 'import_wizard.advanced', {
        from: 'agents',
        step: 'knowledge',
        action: 'confirm',
        by: actor.by,
        via: actor.via,
        at,
      });
      return result;
    });
    for (const job of jobs) this.startCertify(job.jobId, projectId, job.config, job.roles);
    return result;
  }

  private missingRoles(config: Integration) {
    const registry = this.registry();
    return CERTIFY_ROLES.filter(
      (role) =>
        REQUIRED_CAPABILITIES[role].every((c) => config.declared.includes(c)) &&
        !registry.eligible(config.id, role),
    );
  }

  async discoverAgents(projectId: string) {
    if (this.wizardRow(projectId)?.step !== 'agents')
      throw new WizardError(409, 'agents_step_required');
    const found = await this.options.discover(this.registry());
    return {
      notice: CERTIFY_QUOTA_NOTICE,
      agents: found.map(({ config: _config, ...entry }) => entry),
    };
  }

  private checkCertificationSlot(integrationId: string) {
    const reason = certificationSlotBlocker(this.store, integrationId);
    if (reason) throw new WizardError(409, reason);
  }

  async retryTrial(projectId: string, id: string) {
    const row = this.job(id);
    if (!row || row.project_id !== projectId || row.kind !== 'trial')
      throw new WizardError(404, 'job_missing');
    if (!['interrupted', 'failed'].includes(row.state))
      throw new WizardError(409, 'job_not_retryable');
    const { confirmOnPass, proposalId } = JSON.parse(row.progress) as {
      confirmOnPass: ConfirmOnPassOptions;
      proposalId: string;
    };
    const receipt = this.receipt<{ decision: { revision: string; branch: string } }>(
      confirmOnPass.decisionId,
    );
    const target = await this.options.checks.trialPlan(
      projectId,
      confirmOnPass.keys.map((key) => ({ key })),
    );
    const state = this.options.checks.get(projectId);
    if (
      !receipt ||
      state.currentVersion !== null ||
      state.openProposal?.id !== proposalId ||
      target.revision !== receipt.decision.revision ||
      target.branch !== receipt.decision.branch
    )
      throw new WizardError(409, 'preview_changed');
    if (this.stopping || this.options.draining?.()) throw new WizardError(409, 'service_draining');
    if (!['interrupted', 'failed'].includes(this.job(id)?.state ?? ''))
      throw new WizardError(409, 'job_not_retryable');
    const job = this.options.trials.start(projectId, target, target.items, confirmOnPass);
    this.store.sql('UPDATE project_jobs SET ref_id=? WHERE id=?', job.id, id);
    this.progress(id, 'running', { done: 0, phase: 'running' });
    return { jobId: id };
  }

  retryCertify(projectId: string, id: string) {
    const job = this.job(id);
    if (job?.project_id !== projectId || job.kind !== 'certify' || !job.ref_id)
      throw new WizardError(404, 'job_missing');
    if (job.state !== 'failed' && job.state !== 'interrupted')
      throw new WizardError(409, 'job_not_retryable');
    this.checkCertificationSlot(job.ref_id);
    const config = this.registry().get(job.ref_id);
    if (Registry.signature(config) !== config.fingerprint)
      throw new WizardError(409, 'integration_changed');
    this.startCertify(id, projectId, config, this.missingRoles(config));
    return { jobId: id };
  }

  private startCertify(
    jobId: string,
    projectId: string,
    config: Integration,
    roles: ('developer' | 'reviewer')[],
  ) {
    const controller = new AbortController();
    this.certifyAborts.set(jobId, controller);
    const run = (async () => {
      let done = 0;
      try {
        this.progress(jobId, 'running', { done, total: roles.length });
        for (const role of roles) {
          controller.signal.throwIfAborted();
          await this.options.certify(this.registry(), config, role, controller.signal, (probe) => {
            this.store.sql(
              "UPDATE project_jobs SET progress=json_set(progress,'$.probe',?) WHERE id=?",
              probe,
              jobId,
            );
          });
          done++;
          this.progress(jobId, 'running', {
            done,
            total: roles.length,
          });
        }
        await this.runCoordinatorCertify(config, controller.signal);
        this.progress(jobId, 'passed', { done, total: roles.length });
      } catch (error) {
        if (!controller.signal.aborted && done > 0) {
          await this.runCoordinatorCertify(config, controller.signal);
        }
        this.fail(jobId, error);
      }
    })();
    this.certifyRunning.set(jobId, run);
    this.certifyProjects.set(jobId, projectId);
    void run.finally(() => {
      this.certifyRunning.delete(jobId);
      this.certifyAborts.delete(jobId);
      this.certifyProjects.delete(jobId);
    });
  }

  private async runCoordinatorCertify(config: Integration, signal: AbortSignal) {
    if (
      !this.coordinatorCertifier ||
      signal.aborted ||
      (config.kind !== 'claude' && config.kind !== 'codex')
    )
      return;
    try {
      await this.coordinatorCertifier(config, signal);
    } catch {
      // Coordinator certification failure is non-fatal to developer/reviewer qualification.
    }
  }

  /** `wizard_cancel`: an importing project has no tasks or credentials; delete its rows outright. */
  cancel(projectId: string, _actor: WizardActor) {
    const project = readProjectRow(this.store, projectId);
    if (!project || project.lifecycle === 'removed')
      throw new WizardError(404, 'project_not_found');
    if (project.lifecycle !== 'importing')
      throw new WizardError(409, 'project_not_importing', { lifecycle: project.lifecycle });
    if (!this.wizardRow(projectId)) throw new WizardError(404, 'wizard_missing');
    this.store.tx(() => {
      // Both A7 keys end in one SHA-256. Match the complete namespace, even
      // for project ids containing SQL metacharacters or another id as prefix.
      this.store.sql(
        `DELETE FROM service_meta WHERE substr(id,1,length(id)-64) IN (?,?)
         AND substr(id,-64) NOT GLOB '*[^0-9a-f]*'`,
        'wizard-first:' + projectId + ':',
        'wizard-first-write:' + projectId + ':',
      );
      this.store.sql('DELETE FROM dependency_caches WHERE project_id=?', projectId);
      this.store.sql('DELETE FROM manifest_hashes WHERE project_id=?', projectId);
      this.store.sql('DELETE FROM check_set_proposals WHERE project_id=?', projectId);
      this.store.sql('DELETE FROM project_rules WHERE project_id=?', projectId);
      this.store.sql('DELETE FROM import_wizards WHERE project_id=?', projectId);
      this.store.sql('DELETE FROM project_jobs WHERE project_id=?', projectId);
      this.store.sql('DELETE FROM projects WHERE id=?', projectId);
    });
    return { projectId, cancelled: true };
  }

  /** Startup recovery: read-only detect jobs re-run; every other queued/running job is interrupted. */
  async recoverJobs() {
    for (const row of this.store.db
      .prepare(
        "SELECT p.id FROM projects p JOIN service_meta m ON m.id='wizard-credentials:'||p.id WHERE p.lifecycle='active'",
      )
      .all())
      this.finishCredentials(String(row.id));
    const rows = this.store.db
      .prepare("SELECT * FROM project_jobs WHERE state IN ('queued','running')")
      .all() as unknown as JobRow[];
    for (const row of rows) {
      if (row.kind === 'detect') {
        const branch =
          JSON.parse(row.progress).branch ??
          readProjectRow(this.store, row.project_id)?.targetBranch;
        if (branch) await this.detect(row.project_id, branch);
        else this.fail(row.id, new Error('ambiguous_branch'));
        continue;
      }
      // The cache reconciler retains the slot when the supervisor cannot confirm a stop.
      if (
        row.kind === 'deps_build' &&
        this.options.caches.activeBuilds().some((b) => b.jobId === row.id)
      )
        continue;
      this.progress(row.id, 'interrupted', {}, 'service_restarted');
    }
  }

  activeJobs() {
    return [...this.certifyProjects].map(([id, projectId]) => ({ id: 'certify:' + id, projectId }));
  }

  cancelAll() {
    this.stopping = true;
    for (const controller of this.certifyAborts.values()) controller.abort();
  }

  async drain() {
    await Promise.allSettled([
      ...Array.from(this.detections.values(), (d) => d.work),
      ...this.certifyRunning.values(),
      ...this.trialChains.values(),
    ]);
  }
}

/** Creates the queued detection job for a newly validated repository (called from `addProject`). */
export function queueDetectJob(store: Store, projectId: string, branch: string | null) {
  const now = Date.now();
  store.sql(
    `INSERT INTO project_jobs(id,project_id,kind,ref_id,state,progress,created_at,updated_at)
     VALUES(?,?,'detect',NULL,?,?,?,?)`,
    randomUUID(),
    projectId,
    branch ? 'queued' : 'failed',
    JSON.stringify(branch ? { branch } : { reason: 'ambiguous_branch' }),
    now,
    now,
  );
}

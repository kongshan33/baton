import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { hash } from '../domain/hash.js';
import type { Store } from '../store/store.js';
import type { TrialJob } from './trial.js';
import {
  compareCodePoints,
  detectRevision,
  manifestDigest,
  type CheckCandidate,
  type Detection,
  type Use,
} from './detect.js';

export interface TrialSelection {
  key: string;
  timeoutMs?: number;
  use?: Use;
  command?: string;
  include?: boolean;
}
export interface TrialDefinition extends CheckCandidate {
  timeoutMs: number;
  includedFromExcluded: boolean;
}
export interface CheckSelection extends TrialSelection {
  required: boolean;
  knownFailure?: boolean;
}
export interface SetItem extends TrialDefinition {
  required: boolean;
  knownFailures: string[] | null;
  trialId: string | null;
}
interface Actor {
  by: string;
  via: string;
  identity?: string;
  decisionId?: string;
}
export class CheckSetError extends Error {
  constructor(
    readonly status: number,
    code: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

export function checkSetState(store: Store, projectId: string) {
  const row = store.db
    .prepare(
      `SELECT (SELECT max(version) FROM check_sets WHERE project_id=?) AS currentVersion,
    (SELECT id FROM check_set_proposals WHERE project_id=? AND state='open') AS openProposalId`,
    )
    .get(projectId, projectId);
  return row as { currentVersion: number | null; openProposalId: string | null };
}
export function checkSetGate(state: {
  currentVersion: number | null;
  openProposalId: string | null;
}) {
  if (state.currentVersion === null) return { ok: false, reason: 'check_set_missing' } as const;
  if (state.openProposalId !== null)
    return {
      ok: false,
      reason: 'check_set_proposal_open',
      proposalId: state.openProposalId,
    } as const;
  return { ok: true } as const;
}

// Trial provenance is stored with a new version, but rerunning an identical check does not change its definition.
function definition(item: SetItem) {
  return {
    key: item.key,
    use: item.use,
    source: item.source,
    command: item.command,
    resolvedCommand: item.resolvedCommand,
    reportFormat: item.reportFormat,
    junitPath: item.junitPath ?? null,
    timeoutMs: item.timeoutMs,
    required: item.required,
    knownFailures: item.knownFailures
      ? [...new Set(item.knownFailures)].sort(compareCodePoints)
      : null,
    includedFromExcluded: item.includedFromExcluded,
  };
}
export function checkSetDiff(current: SetItem[], next: SetItem[]) {
  const before = new Map(current.map((i) => [i.key, definition(i)]));
  const after = new Map(next.map((i) => [i.key, definition(i)]));
  type Definition = ReturnType<typeof definition>;
  const added: Definition[] = [],
    removed: Definition[] = [],
    changed: { before: Definition; after: Definition }[] = [];
  for (const key of [...new Set([...before.keys(), ...after.keys()])].sort(compareCodePoints)) {
    const a = before.get(key),
      b = after.get(key);
    if (!a && b) added.push(b);
    else if (a && !b) removed.push(a);
    else if (a && b && JSON.stringify(a) !== JSON.stringify(b))
      changed.push({ before: a, after: b });
  }
  return { added, removed, changed };
}
type Diff = ReturnType<typeof checkSetDiff>;
const hasDiff = (diff: Diff) => diff.added.length + diff.removed.length + diff.changed.length > 0;
export function isRelaxation(diff: Diff) {
  return (
    diff.removed.some((i) => i.required) ||
    diff.changed.some(
      ({ before, after }) =>
        (before.required &&
          (!after.required || before.resolvedCommand !== after.resolvedCommand)) ||
        after.knownFailures?.some((id) => !before.knownFailures?.includes(id)),
    ) ||
    diff.added.some((i) => i.knownFailures?.length)
  );
}

function git(repo: string, args: string[]) {
  return spawnSync('git', ['-C', repo, ...args], { timeout: 10_000, maxBuffer: 16 * 1024 * 1024 });
}
function gitText(repo: string, args: string[]) {
  const result = git(repo, args);
  return result.status === 0 ? result.stdout.toString('utf8').trim() : null;
}
function validBranch(repo: string, branch: string) {
  if (
    !branch ||
    branch.startsWith('-') ||
    branch.includes('\0') ||
    gitText(repo, ['check-ref-format', '--branch', branch]) !== branch
  )
    return false;
  return gitText(repo, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`]) !== null;
}
export function defaultTargetBranch(repo: string) {
  const remote = gitText(repo, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  const options = [
    remote?.replace(/^origin\//, ''),
    gitText(repo, ['symbolic-ref', '--short', 'HEAD']),
    'main',
    'master',
  ];
  return options.find((b): b is string => !!b && validBranch(repo, b)) ?? null;
}
const ROOT_FILES = [
  'package.json',
  'pyproject.toml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'uv.lock',
  'poetry.lock',
  'setup.cfg',
  'tox.ini',
  'pytest.ini',
  'conftest.py',
  'ruff.toml',
  '.ruff.toml',
  'mypy.ini',
  '.mypy.ini',
  'tsconfig.json',
  '.eslintrc',
  '.prettierrc',
  ...['js', 'mjs', 'cjs', 'ts', 'mts', 'cts'].map((ext) => `eslint.config.${ext}`),
  ...['js', 'cjs', 'json', 'yml', 'yaml'].map((ext) => `.eslintrc.${ext}`),
  ...['json', 'yml', 'yaml', 'json5', 'toml', 'js', 'cjs', 'mjs'].map(
    (ext) => `.prettierrc.${ext}`,
  ),
  ...['js', 'cjs', 'mjs'].map((ext) => `prettier.config.${ext}`),
];
// Hash committed bytes, including config files the detector reads by presence and each workspace manifest.
function manifestHashes(repo: string, revision: string) {
  const tree = git(repo, ['ls-tree', '-rz', '--name-only', revision, '--']);
  if (tree.status !== 0) throw new CheckSetError(409, 'manifest_unavailable');
  const paths = new Set(tree.stdout.toString('utf8').split('\0').filter(Boolean));
  const files = [...ROOT_FILES, ...[...paths].filter((p) => p.endsWith('/package.json'))];
  const hashes: Record<string, string> = {};
  for (const path of files) {
    if (!paths.has(path)) {
      hashes[path] = 'absent';
      continue;
    }
    const data = git(repo, ['show', `${revision}:${path}`]);
    if (data.status !== 0) throw new CheckSetError(409, 'manifest_unavailable');
    hashes[path] = hash(data.stdout);
  }
  return hashes;
}
interface ProposalRow {
  id: string;
  base_version: number;
  target_revision: string;
  manifest_digest: string;
  detection: string;
  diff: string;
  state: string;
}
interface TrialRow {
  id: string;
  item_key: string;
  resolved_command_hash: string;
  timeout_ms: number;
  target_revision: string;
  manifest_digest: string;
  result: string;
  cleanup_quiescent: number;
  extraction: string | null;
  failure_ids_json: string | null;
  suggestion: string | null;
  created_at: number;
}
function trialActions(trial: TrialRow) {
  if (trial.result === 'pass' && trial.cleanup_quiescent === 1) return ['enable', 'not_required'];
  if (trial.result === 'baseline_fail')
    return trial.extraction === 'complete' &&
      trial.cleanup_quiescent === 1 &&
      trial.failure_ids_json &&
      (JSON.parse(trial.failure_ids_json) as unknown[]).length
      ? ['fix', 'known_failure', 'not_required']
      : ['fix', 'not_required'];
  return ['retry', 'not_required'];
}
function requireLocal(actor: Actor) {
  if (
    (actor.via !== 'cli' && actor.via !== 'command_center') ||
    (actor.identity && actor.identity !== 'user')
  )
    throw new CheckSetError(403, 'local_user_required');
}
export class CheckSets {
  constructor(
    private readonly store: Store,
    private readonly options: {
      harnessExecutables?: () => string[];
      now?: () => number;
      trialTimeoutFile?: string;
    } = {},
  ) {}
  // Local defaults only. Never read timeout policy from a trial checkout or
  // rewrite the measured timeout on a job, receipt or confirmed check.
  private trialDefaults(projectId: string, confirmed: SetItem[]) {
    const file = this.options.trialTimeoutFile;
    const defaults = new Map<string, number>();
    if (!file) return defaults;
    try {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      if (!data || !Object.hasOwn(data, projectId)) return defaults;
      const section = data[projectId];
      if (!section || typeof section !== 'object' || Array.isArray(section)) throw new Error();
      for (const [key, seconds] of Object.entries(section)) {
        if (confirmed.some((item) => item.key === key && item.required)) continue;
        if (
          typeof seconds !== 'number' ||
          !Number.isInteger(seconds) ||
          seconds < 10 ||
          seconds > 1800
        )
          throw new Error();
        defaults.set(key, seconds * 1000);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw new CheckSetError(400, 'invalid_trial_timeouts');
    }
    return defaults;
  }
  private readonly manifests = new Map<
    string,
    { revision: string; repo: string; hashes: Record<string, string> }
  >();
  private hashes(projectId: string, target: { repo: string; revision: string }) {
    const cached = this.manifests.get(projectId);
    if (cached?.repo === target.repo && cached.revision === target.revision) return cached.hashes;
    const hashes = manifestHashes(target.repo, target.revision);
    this.manifests.set(projectId, { ...target, hashes });
    return hashes;
  }
  private now() {
    return (this.options.now ?? Date.now)();
  }
  private project(id: string) {
    const row = this.store.db
      .prepare(
        "SELECT target_branch AS branch, json_extract(doc,'$.repo') AS repo FROM projects WHERE id=?",
      )
      .get(id) as { repo: string; branch: string | null } | undefined;
    if (!row) throw new CheckSetError(404, 'project_not_found');
    return row;
  }
  private target(projectId: string, previewBranch?: string) {
    const project = this.project(projectId);
    if (previewBranch && project.branch && previewBranch !== project.branch)
      throw new CheckSetError(409, 'target_branch_changed');
    const branch = previewBranch ?? project.branch;
    const repo = project.repo;
    if (!branch) throw new CheckSetError(409, 'target_branch_unset');
    const revision = gitText(repo, ['rev-parse', '--verify', `refs/heads/${branch}^{commit}`]);
    if (!revision) throw new CheckSetError(409, 'target_revision_unavailable');
    return { branch, repo, revision };
  }
  private proposal(projectId: string) {
    return this.store.db
      .prepare('SELECT * FROM check_set_proposals WHERE project_id=? ORDER BY rowid DESC LIMIT 1')
      .get(projectId) as unknown as ProposalRow | undefined;
  }
  private items(projectId: string, version: number | null): SetItem[] {
    if (version === null) return [];
    return this.store.db
      .prepare(
        `SELECT id AS key,use,source,command,resolved_command AS resolvedCommand,required,report_format AS reportFormat,junit_path AS junitPath,
      timeout_ms AS timeoutMs,trial_id AS trialId,known_failures_json AS ids,included_from_excluded AS included FROM check_set_items WHERE project_id=? AND version=? ORDER BY id`,
      )
      .all(projectId, version)
      .map((row) => {
        const { ids, included, required, junitPath, ...base } = row;
        return {
          ...base,
          covers: [row.use],
          ...(junitPath ? { junitPath } : {}),
          includedFromExcluded: !!included,
          required: !!required,
          knownFailures: ids ? JSON.parse(String(ids)) : null,
        } as SetItem;
      });
  }
  private trials(projectId: string) {
    return this.store.db
      .prepare('SELECT * FROM check_trials WHERE project_id=? ORDER BY created_at DESC,rowid DESC')
      .all(projectId) as unknown as TrialRow[];
  }
  private emit(projectId: string, kind: string, doc: unknown) {
    this.store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES(?,?,NULL,?,?)',
      `${kind}:${randomUUID()}`,
      projectId,
      kind,
      JSON.stringify(doc),
    );
  }
  setBranch(projectId: string, branch: string, actor: Actor) {
    requireLocal(actor);
    return this.store.tx(() => {
      const p = this.project(projectId);
      if (typeof branch !== 'string' || !validBranch(p.repo, branch))
        throw new CheckSetError(400, 'invalid_target_branch');
      const owners = this.store.operationOwners(projectId);
      const count = this.store.db
        .prepare(
          `SELECT id, (state IN ('queued','rebasing','verifying','merging','waiting_clean_worktree','signing_wait','message_wait','pushing') OR push_status='pushing') AS busy FROM merge_entries WHERE project_id=?`,
        )
        .all(projectId)
        .filter((row) => row.busy || owners.has('merge:' + row.id)).length;
      if (count) throw new CheckSetError(409, 'active_merge_entries', { count });
      if (p.branch !== branch) {
        this.store.sql('UPDATE projects SET target_branch=? WHERE id=?', branch, projectId);
        this.emit(projectId, 'target_branch.changed', {
          ...actor,
          from: p.branch,
          to: branch,
          at: this.now(),
        });
      }
      return { branch };
    });
  }
  private isTrialStale(
    t: TrialRow,
    resolvedCommand: string | undefined,
    timeoutMs: number | undefined,
    targetRevision: string,
    digest: string,
    now: number,
  ) {
    if (resolvedCommand !== undefined && t.resolved_command_hash !== hash(resolvedCommand))
      return true;
    if (timeoutMs !== undefined && t.timeout_ms !== timeoutMs) return true;
    return (
      t.target_revision !== targetRevision &&
      (t.manifest_digest !== digest || t.created_at > now || now - t.created_at > 86400000)
    );
  }
  get(projectId: string, job?: TrialJob) {
    const { branch } = this.project(projectId),
      { currentVersion } = checkSetState(this.store, projectId);
    const p = this.proposal(projectId);
    const currentItems = this.items(projectId, currentVersion);
    const detection = p ? (JSON.parse(p.detection) as Detection) : null;
    const resolvedByKey = new Map<string, string>();
    for (const item of currentItems) resolvedByKey.set(item.key, item.resolvedCommand);
    if (detection) {
      for (const e of detection.excluded) resolvedByKey.set(e.key, e.resolvedCommand);
      for (const c of detection.candidates) resolvedByKey.set(c.key, c.resolvedCommand);
    }
    let currentTarget: { revision: string; digest: string } | null = null;
    if (branch) {
      try {
        const target = this.target(projectId);
        currentTarget = {
          revision: target.revision,
          digest: manifestDigest(this.hashes(projectId, target)),
        };
      } catch {
        currentTarget = null;
      }
    }
    const proposalStale = Boolean(
      currentTarget && (!p || p.manifest_digest !== currentTarget.digest),
    );
    const now = this.now();
    const seen = new Set<string>();
    const defaults = this.trialDefaults(projectId, currentItems);
    const trials = this.trials(projectId)
      .filter((t) => {
        if (seen.has(t.item_key)) return false;
        seen.add(t.item_key);
        return true;
      })
      .map((t) => ({
        ...t,
        actions: trialActions(t),
        ...(defaults.has(t.item_key) ? { nextTimeoutMs: defaults.get(t.item_key) } : {}),
        stale: currentTarget
          ? this.isTrialStale(
              t,
              resolvedByKey.get(t.item_key),
              undefined,
              currentTarget.revision,
              currentTarget.digest,
              now,
            )
          : false,
      }));
    // Keep activity separate from completed evidence. A branch change must
    // not attribute an old job's progress to the new target.
    const activeTrial =
      job?.projectId === projectId && job.state === 'running'
        ? {
            matchesTarget:
              job.target.branch === branch &&
              job.target.revision === currentTarget?.revision &&
              job.target.manifestDigest === currentTarget.digest,
            items: job.items.map(({ key, phase }) => ({
              key,
              phase: phase === 'done' || phase === 'queued' ? phase : 'running',
            })),
          }
        : null;
    return {
      activeTrial,
      currentVersion,
      items: currentItems,
      targetBranch: branch,
      proposalStale,
      openProposal:
        p?.state === 'open' && detection
          ? {
              id: p.id,
              baseVersion: p.base_version,
              revision: p.target_revision,
              manifestDigest: p.manifest_digest,
              detection,
              diff: JSON.parse(p.diff) as Diff,
            }
          : null,
      trials,
    };
  }
  async watch(projectId: string) {
    if (!this.project(projectId).branch) return null;
    return this.detect(projectId, 'manifest_changed');
  }
  async detect(
    projectId: string,
    trigger: 'project_added' | 'user_request' | 'manifest_changed' = 'user_request',
    previewBranch?: string,
  ) {
    const target = this.target(projectId, previewBranch);
    const old = this.store.db
      .prepare('SELECT path,sha256,observed_revision FROM manifest_hashes WHERE project_id=?')
      .all(projectId) as { path: string; sha256: string; observed_revision: string }[];
    if (
      trigger === 'manifest_changed' &&
      old.length &&
      old.every((f) => f.observed_revision === target.revision)
    )
      return null;
    const hashes = this.hashes(projectId, target);
    const digest = manifestDigest(hashes);
    const oldHashes: Record<string, string> = Object.fromEntries(
      old.map((r) => [r.path, r.sha256]),
    );
    if (trigger === 'manifest_changed' && digest === manifestDigest(oldHashes)) {
      this.store.sql(
        'UPDATE manifest_hashes SET observed_revision=?,observed_at=? WHERE project_id=?',
        target.revision,
        this.now(),
        projectId,
      );
      return null;
    }
    const detection = await detectRevision(target.repo, target.revision, {
      harnessExecutables: this.options.harnessExecutables?.() ?? [],
    });
    detection.manifestDigest = digest;
    return this.store.tx(() => {
      const current = this.target(projectId, previewBranch);
      if (current.branch !== target.branch || current.revision !== target.revision)
        throw new CheckSetError(409, 'target_revision_changed');
      const now = this.now();
      if (
        trigger === 'manifest_changed' &&
        this.store.db
          .prepare(
            'SELECT 1 FROM manifest_hashes WHERE project_id=? AND observed_revision=? LIMIT 1',
          )
          .get(projectId, target.revision)
      )
        return null;
      this.store.sql('DELETE FROM manifest_hashes WHERE project_id=?', projectId);
      for (const [p, h] of Object.entries(hashes))
        this.store.sql(
          'INSERT INTO manifest_hashes(project_id,path,sha256,observed_revision,observed_at) VALUES(?,?,?,?,?)',
          projectId,
          p,
          h,
          target.revision,
          now,
        );
      for (const [ecosystem, p] of [
        ['npm', 'package-lock.json'],
        ['uv', 'uv.lock'],
      ] as const) {
        const h = hashes[p];
        if (!h || h === 'absent' || h === oldHashes[p]) continue;
        const inserted = this.store.sql(
          `INSERT OR IGNORE INTO dependency_caches(project_id,ecosystem,lockfile_hash,state,trigger,source_ref,created_at,updated_at) VALUES(?,?,?,'proposed','lockfile_changed',?,?,?)`,
          projectId,
          ecosystem,
          h,
          target.revision,
          now,
          now,
        );
        if (inserted.changes)
          this.emit(projectId, 'dependency_cache.proposed', {
            ecosystem,
            lockfileHash: h,
            trigger: 'lockfile_changed',
            revision: target.revision,
            at: now,
          });
      }
      const state = checkSetState(this.store, projectId);
      const before = this.items(projectId, state.currentVersion),
        currentByKey = new Map(before.map((i) => [i.key, i]));
      const proposed: SetItem[] = detection.candidates.map((c) => {
        const prev = currentByKey.get(c.key);
        return {
          ...c,
          required: prev?.required ?? true,
          knownFailures: prev?.knownFailures ?? null,
          timeoutMs: prev?.timeoutMs ?? 600000,
          trialId: null,
          includedFromExcluded: false,
        };
      });
      proposed.push(
        ...before
          .filter(
            (i) =>
              i.source === 'user' ||
              (i.includedFromExcluded && detection.excluded.some((e) => e.key === i.key)),
          )
          .map((i) => {
            const e = detection.excluded.find((e) => e.key === i.key);
            return e ? { ...i, command: e.command, resolvedCommand: e.resolvedCommand } : i;
          }),
      );
      const diff = checkSetDiff(before, proposed);
      if (state.openProposalId)
        this.store.sql(
          "UPDATE check_set_proposals SET state='superseded',updated_at=? WHERE id=?",
          now,
          state.openProposalId,
        );
      if (trigger === 'manifest_changed' && !hasDiff(diff)) return null;
      const id = randomUUID();
      this.store.sql(
        `INSERT INTO check_set_proposals(id,project_id,base_version,trigger,target_revision,manifest_digest,detection,diff,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,'open',?,?)`,
        id,
        projectId,
        state.currentVersion ?? 0,
        trigger,
        target.revision,
        digest,
        JSON.stringify(detection),
        JSON.stringify(diff),
        now,
        now,
      );
      this.emit(projectId, 'check_set.proposed', {
        proposalId: id,
        trigger,
        revision: target.revision,
        at: now,
        summary: '检查集合待确认，处理该提议后才能启动新任务',
      });
      return {
        id,
        projectId,
        baseVersion: state.currentVersion ?? 0,
        targetRevision: target.revision,
        manifestDigest: digest,
        detection,
        diff,
      };
    });
  }
  private resolve(
    projectId: string,
    selections: TrialSelection[],
    detection: Detection,
    current: SetItem[],
  ) {
    const byKey = new Map(current.map((i) => [i.key, i]));
    const seen = new Set<string>();
    return selections.map((s): TrialDefinition => {
      if (!s || typeof s.key !== 'string' || seen.has(s.key))
        throw new CheckSetError(400, 'invalid_check_key');
      seen.add(s.key);
      const old = byKey.get(s.key);
      let candidate: CheckCandidate | undefined = detection.candidates.find((c) => c.key === s.key);
      let includedFromExcluded = false;
      const excluded = detection.excluded.find((c) => c.key === s.key);
      if (excluded) {
        if (s.include !== true)
          throw new CheckSetError(400, 'excluded_check_requires_include', { key: s.key });
        const use = s.use ?? old?.use ?? 'test';
        if (!['build', 'typecheck', 'lint', 'test'].includes(use))
          throw new CheckSetError(400, 'invalid_check_use');
        candidate = {
          key: s.key,
          command: excluded.command,
          resolvedCommand: excluded.resolvedCommand,
          use,
          covers: [use],
          source: s.key.startsWith('npm:') ? 'package_json' : 'pyproject',
          reportFormat: 'none',
        };
        includedFromExcluded = true;
      }
      if (/^user:[A-Za-z0-9_.-]+$/.test(s.key)) {
        const job = this.store.db
          .prepare(
            `SELECT j.value AS item FROM check_trial_jobs t,json_each(t.doc,'$.items') j WHERE json_extract(t.doc,'$.projectId')=? AND json_extract(j.value,'$.key')=? ORDER BY t.rowid DESC LIMIT 1`,
          )
          .get(projectId, s.key);
        const previous = job ? (JSON.parse(String(job.item)) as TrialDefinition) : old;
        const command = s.command ?? previous?.command,
          use = s.use ?? previous?.use;
        if (
          typeof command !== 'string' ||
          !command.trim() ||
          command.includes('\0') ||
          !use ||
          !['build', 'typecheck', 'lint', 'test'].includes(use)
        )
          throw new CheckSetError(400, 'invalid_user_check');
        candidate = {
          key: s.key,
          command,
          resolvedCommand: command,
          use,
          covers: [use],
          source: 'user',
          reportFormat: 'none',
        };
      }
      if (!candidate) throw new CheckSetError(400, 'check_not_a_candidate', { key: s.key });
      const timeoutMs = s.timeoutMs ?? old?.timeoutMs ?? 600000;
      if (!Number.isInteger(timeoutMs) || timeoutMs < 10000 || timeoutMs > 1800000)
        throw new CheckSetError(400, 'invalid_check_timeout');
      return { ...candidate, timeoutMs, includedFromExcluded };
    });
  }
  async trialPlan(projectId: string, selections: TrialSelection[]) {
    const target = this.target(projectId);
    const digest = manifestDigest(this.hashes(projectId, target));
    let p = this.proposal(projectId);
    if (!p || p.manifest_digest !== digest) {
      await this.detect(projectId);
      p = this.proposal(projectId);
    }
    if (!p || p.manifest_digest !== digest || this.target(projectId).revision !== target.revision)
      throw new CheckSetError(409, 'target_revision_changed');
    if (!Array.isArray(selections) || !selections.length)
      throw new CheckSetError(400, 'empty_trial');
    const current = this.items(projectId, checkSetState(this.store, projectId).currentVersion);
    const defaults = this.trialDefaults(projectId, current);
    const items = this.resolve(
      projectId,
      selections.map((s) => ({ ...s, timeoutMs: s.timeoutMs ?? defaults.get(s.key) })),
      JSON.parse(p.detection) as Detection,
      current,
    );
    return { ...target, manifestDigest: digest, items };
  }
  private plan(projectId: string, baseVersion: number | null, selections: CheckSelection[]) {
    const { currentVersion, openProposalId } = checkSetState(this.store, projectId);
    if ((baseVersion ?? 0) !== (currentVersion ?? 0))
      throw new CheckSetError(409, 'check_set_changed');
    if (!Array.isArray(selections) || selections.some((s) => !s || typeof s.required !== 'boolean'))
      throw new CheckSetError(400, 'invalid_items');
    if (!selections.some((s) => s.required)) throw new CheckSetError(409, 'check_set_empty');
    const target = this.target(projectId),
      proposal = this.proposal(projectId);
    const digest = manifestDigest(this.hashes(projectId, target));
    if (!proposal || proposal.manifest_digest !== digest)
      throw new CheckSetError(409, 'trial_stale');
    const before = this.items(projectId, currentVersion);
    const trials = this.trials(projectId),
      now = this.now();
    const detection = JSON.parse(proposal.detection) as Detection;
    const withTimeout = selections.map((s) => ({
      ...s,
      timeoutMs: s.timeoutMs ?? trials.find((t) => t.item_key === s.key)?.timeout_ms ?? 600000,
    }));
    const after = this.resolve(projectId, withTimeout, detection, before).map(
      (d, index): SetItem => {
        const s = selections[index]!;
        const t = trials.find((t) => t.item_key === s.key);
        if (
          !t ||
          this.isTrialStale(t, d.resolvedCommand, d.timeoutMs, target.revision, digest, now)
        )
          throw new CheckSetError(409, 'trial_stale', { key: s.key });
        let knownFailures: string[] | null = null;
        if (s.required && (t.result !== 'pass' || t.cleanup_quiescent !== 1)) {
          const ids: unknown = t.failure_ids_json ? JSON.parse(t.failure_ids_json) : null;
          if (
            t.result !== 'baseline_fail' ||
            !t.cleanup_quiescent ||
            t.extraction !== 'complete' ||
            s.knownFailure !== true ||
            d.reportFormat === 'none' ||
            !Array.isArray(ids) ||
            !ids.length ||
            ids.some((id) => typeof id !== 'string' || !id)
          )
            throw new CheckSetError(409, 'trial_not_eligible', { key: s.key });
          knownFailures = [...new Set(ids as string[])].sort(compareCodePoints);
        }
        return { ...d, required: s.required, trialId: t.id, knownFailures };
      },
    );
    const diff = checkSetDiff(before, after),
      relaxation = isRelaxation(diff);
    const previewDigest = hash(
      JSON.stringify({ projectId, baseVersion: currentVersion ?? 0, openProposalId, diff }),
    );
    return { before, after, diff, relaxation, previewDigest, currentVersion, openProposalId };
  }
  preview(projectId: string, baseVersion: number | null, selections: CheckSelection[]) {
    const { diff, relaxation, previewDigest } = this.plan(projectId, baseVersion, selections);
    return { diff, relaxation, previewDigest };
  }
  confirm(
    projectId: string,
    baseVersion: number | null,
    selections: CheckSelection[],
    previewDigest: string,
    actor: Actor,
    idempotencyKey?: string,
  ) {
    requireLocal(actor);
    return this.store.tx(() => {
      const receiptKey = idempotencyKey
        ? 'checks_confirm:' + hash(JSON.stringify([projectId, actor.by, idempotencyKey]))
        : null;
      const requestHash = hash(JSON.stringify([baseVersion, selections, previewDigest]));
      type Receipt = {
        requestHash: string;
        result: { version: number; changed: boolean; relaxation: boolean };
      };
      if (receiptKey) {
        const receipt = this.store.get<Receipt>('service_meta', receiptKey);
        if (receipt) {
          if (receipt.requestHash !== requestHash)
            throw new CheckSetError(409, 'idempotency_conflict');
          return receipt.result;
        }
      }
      const p = this.plan(projectId, baseVersion, selections),
        now = this.now();
      if (p.previewDigest !== previewDigest) throw new CheckSetError(409, 'preview_changed');
      let version = p.currentVersion ?? 0;
      if (hasDiff(p.diff)) {
        version++;
        this.store.sql(
          'INSERT INTO check_sets(project_id,version,created_at,created_by,channel,proposal_id) VALUES(?,?,?,?,?,?)',
          projectId,
          version,
          now,
          actor.by,
          actor.via,
          p.openProposalId,
        );
        for (const i of p.after)
          this.store.sql(
            `INSERT INTO check_set_items(project_id,version,id,use,command,resolved_command,source,known_failures_json,required,report_format,junit_path,timeout_ms,trial_id,included_from_excluded) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            projectId,
            version,
            i.key,
            i.use,
            i.command,
            i.resolvedCommand,
            i.source,
            i.knownFailures ? JSON.stringify(i.knownFailures) : null,
            Number(i.required),
            i.reportFormat,
            i.junitPath ?? null,
            i.timeoutMs,
            i.trialId,
            Number(i.includedFromExcluded),
          );
        this.emit(projectId, 'check_set.changed', {
          ...actor,
          at: now,
          version,
          fromVersion: p.currentVersion,
          toVersion: version,
          before: p.before,
          after: p.after,
          relaxation: p.relaxation,
        });
      }
      if (p.openProposalId)
        this.store.sql(
          "UPDATE check_set_proposals SET state='applied',updated_at=? WHERE id=?",
          now,
          p.openProposalId,
        );
      const result = { version, changed: hasDiff(p.diff), relaxation: p.relaxation };
      if (receiptKey) this.store.put('service_meta', receiptKey, { requestHash, result });
      return result;
    });
  }
  dismiss(projectId: string, proposalId: string, actor: Actor) {
    if (actor.identity && actor.identity !== 'user') throw new CheckSetError(403, 'user_required');
    return this.store.tx(() => {
      const now = this.now();
      if (
        !this.store.sql(
          "UPDATE check_set_proposals SET state='dismissed',updated_at=? WHERE id=? AND project_id=? AND state='open'",
          now,
          proposalId,
          projectId,
        ).changes
      )
        throw new CheckSetError(409, 'proposal_not_open');
      this.emit(projectId, 'check_set.proposal_dismissed', { ...actor, proposalId, at: now });
      return { proposalId, state: 'dismissed' };
    });
  }
}

import { readBasePolicy } from './base-policy.js';
import { taskBranch } from '../domain/task-names.js';
import { latestPolicySnapshot } from '../store/v08.js';
import { clearWizardCheckpoints } from '../store/wizard-first.js';
import { HEARTBEAT_TIMEOUT_MS } from '../store/delivery-signals.js';
import { SAMPLE_PERCENT } from '../store/delivery-audits.js';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync, rmSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import {
  Conflict,
  terminal,
  type Approval,
  type InputRequest,
  type MergeBlock,
  type RoutingRetry,
  type Pipeline,
  type Task,
} from '../domain/types.js';
import { hash } from '../domain/hash.js';
import { tr } from '../domain/i18n.js';
import type { Store } from '../store/store.js';
import { isPushUnknown } from '../workflow/merge.js';
import {
  countPurgeItems,
  createPurgeJob,
  retentionDays,
  retentionNotice,
  runPurge,
  type PurgeJob,
  type RetentionNotice,
} from '../store/retention.js';

export type ProjectLifecycle = 'importing' | 'active' | 'removing' | 'removed';
export type RepoStatus = 'ok' | 'unavailable';

export interface ProjectDoc {
  id: string;
  name: string;
  repo: string;
  workflow: Pick<Pipeline, 'developer' | 'reviewers' | 'checks' | 'humanRequired'> & {
    maxInfraRetries?: number;
  };
}

export interface ProjectRow {
  id: string;
  name: string;
  repo: string;
  workflow: ProjectDoc['workflow'];
  repoPath: string | null;
  gitCommonDir: string | null;
  addedAt: number | null;
  lifecycle: ProjectLifecycle;
  repoStatus: RepoStatus;
  maxParallel: number | null;
  targetBranch: string | null;
  allowDependencyScripts: boolean;
  pushRemote: string | null;
  pushAfterMerge: boolean;
  requireSigning: boolean;
  signRetrySeconds: number;
}

export interface MergeEntrySnapshot {
  mergeBlock?: MergeBlock;
  pushUnknown?: boolean;
  id: string;
  projectId: string;
  taskId: string;
  state: string;
  pushStatus?: string | null;
  localSync?: string | null;
  createdAt?: number;
  updatedAt?: number;
}

export interface NeedsYouContext {
  openRequestTaskIds?: ReadonlySet<string>;
  openQuestionTaskIds?: ReadonlySet<string>;
  pendingAcceptanceTaskIds?: ReadonlySet<string>;
  mergeEntriesByTask?: ReadonlyMap<string, readonly MergeEntrySnapshot[]>;
}

export type NeedsYouTaskInput = Pick<Task, 'id' | 'status'> & {
  phase?: Task['phase'];
  hasOpenQuestion?: boolean;
  awaitingAcceptance?: boolean;
  mergeEntries?: readonly MergeEntrySnapshot[];
};

const NEEDS_YOU_MERGE_STATES = new Set([
  'conflict',
  'waiting_clean_worktree',
  'signing_wait',
  'message_wait',
]);

const ACTIVE_MERGE_STATES = new Set([
  'queued',
  'rebasing',
  'verifying',
  'conflict',
  'waiting_clean_worktree',
  'merging',
  'signing_wait',
  'message_wait',
  'pushing',
]);

/** Project removal must also wait between attempts to sync a delivered entry. */
export function isActiveMergeEntry(
  entry: Pick<MergeEntrySnapshot, 'state' | 'pushStatus' | 'localSync'>,
): boolean {
  return (
    ACTIVE_MERGE_STATES.has(entry.state) ||
    entry.pushStatus === 'failed' ||
    entry.pushStatus === 'pushing' ||
    entry.localSync === 'pending'
  );
}

function mergeEntryNeedsYou(entry: MergeEntrySnapshot): string | null {
  if (entry.mergeBlock) return 'merge_blocked';
  if (entry.pushUnknown) return 'push_unknown';
  if (NEEDS_YOU_MERGE_STATES.has(entry.state)) return entry.state;
  if (entry.pushStatus === 'failed') return 'push_failed';
  if (['merged', 'reverted'].includes(entry.state) && entry.localSync === 'pending')
    return 'local_sync_pending';
  return null;
}

/**
 * Single "Needs You" predicate shared by `projects_list`, `tasks_list`, Command_Center and
 * `needs_you_list` (design 17 & 18, R13.4, R22.3, R23.7).
 */
export function needsYou(task: NeedsYouTaskInput, ctx?: NeedsYouContext): boolean {
  if (!terminal.has(task.status)) {
    if (task.status === 'WAITING_INPUT') return true;
    if (task.hasOpenQuestion || ctx?.openRequestTaskIds?.has(task.id)) return true;
    if (ctx?.openQuestionTaskIds?.has(task.id)) return true;
    if (task.awaitingAcceptance || ctx?.pendingAcceptanceTaskIds?.has(task.id)) return true;
  }
  const entries = task.mergeEntries ?? ctx?.mergeEntriesByTask?.get(task.id) ?? [];
  for (const entry of entries) {
    if (mergeEntryNeedsYou(entry) !== null) return true;
  }
  return false;
}

/** "In progress" predicate from design section 17: non-terminal and `!needsYou(task)` (R22.3). */
export function inProgress(task: NeedsYouTaskInput, ctx?: NeedsYouContext): boolean {
  return !terminal.has(task.status) && !needsYou(task, ctx);
}

/** Prefixes a Notice summary with `[<projectName>]` across desktop and in-app channels (R23.7). */
export function formatNoticeSummary(projectName: string, summary: string): string {
  const prefix = `[${projectName}]`;
  return summary.startsWith(prefix) ? summary : `${prefix} ${summary}`;
}

export type InitialProjectPrefs =
  | { lastProjectId?: string | null; last_project_id?: string | null }
  | string
  | null
  | undefined;

export type InitialProjectResult<P> =
  | { kind: 'project'; projectId: string; project: P }
  | { kind: 'wizard' };

function codePointCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareProjectOrder(
  a: { id: string; addedAt?: number | null },
  b: { id: string; addedAt?: number | null },
): number {
  const ta = a.addedAt ?? 0;
  const tb = b.addedAt ?? 0;
  if (ta !== tb) return ta - tb;
  return codePointCompare(a.id, b.id);
}

/**
 * Pure initial-project selector (design 18, R23.11, Property 70):
 * returns `last_project_id` when it is still `active`, else the earliest `(added_at, id)` `active`
 * project, else `{ kind: 'wizard' }`.
 */
export function initialProject<
  P extends { id: string; addedAt?: number | null; lifecycle?: ProjectLifecycle | string },
>(prefs: InitialProjectPrefs, projects: readonly P[]): InitialProjectResult<P> {
  const lastId =
    typeof prefs === 'string' ? prefs : (prefs?.lastProjectId ?? prefs?.last_project_id ?? null);
  const active = projects
    .filter((p) => (p.lifecycle ?? 'active') === 'active')
    .slice()
    .sort(compareProjectOrder);
  if (!active.length) return { kind: 'wizard' };
  if (lastId) {
    const chosen = active.find((p) => p.id === lastId);
    if (chosen) return { kind: 'project', projectId: chosen.id, project: chosen };
  }
  return { kind: 'project', projectId: active[0].id, project: active[0] };
}

interface RawProjectRow {
  id: string;
  doc: string;
  repo_path: string | null;
  git_common_dir: string | null;
  added_at: number | null;
  lifecycle: ProjectLifecycle;
  repo_status: RepoStatus;
  max_parallel: number | null;
  target_branch: string | null;
  allow_dependency_scripts: number;
  push_remote: string | null;
  push_after_merge: number;
  require_signing: number;
  sign_retry_seconds: number;
}

export function readProjectRow(store: Store, projectId: string): ProjectRow | undefined {
  const r = store.db
    .prepare(
      `SELECT id, doc, repo_path, git_common_dir, added_at, lifecycle, repo_status, max_parallel,
              target_branch, allow_dependency_scripts, push_remote, push_after_merge,
              require_signing, sign_retry_seconds
         FROM projects WHERE id = ?`,
    )
    .get(projectId) as unknown as RawProjectRow | undefined;
  if (!r) return undefined;
  return parseProjectRow(r);
}

function parseProjectRow(r: RawProjectRow): ProjectRow {
  const doc = JSON.parse(String(r.doc)) as ProjectDoc;
  return {
    id: r.id,
    name: doc.name,
    repo: doc.repo,
    workflow: doc.workflow,
    repoPath: r.repo_path ?? doc.repo ?? null,
    gitCommonDir: r.git_common_dir ?? null,
    addedAt: r.added_at ?? null,
    lifecycle: r.lifecycle ?? 'active',
    repoStatus: r.repo_status ?? 'ok',
    maxParallel: r.max_parallel ?? null,
    targetBranch: r.target_branch ?? null,
    allowDependencyScripts: Boolean(r.allow_dependency_scripts),
    pushRemote: r.push_remote ?? null,
    pushAfterMerge: r.push_after_merge !== 0,
    requireSigning: Boolean(r.require_signing),
    signRetrySeconds: r.sign_retry_seconds ?? 60,
  };
}

export function readAllProjectRows(store: Store): ProjectRow[] {
  const rows = store.db
    .prepare(
      `SELECT id, doc, repo_path, git_common_dir, added_at, lifecycle, repo_status, max_parallel,
              target_branch, allow_dependency_scripts, push_remote, push_after_merge,
              require_signing, sign_retry_seconds
         FROM projects`,
    )
    .all() as unknown as RawProjectRow[];
  return rows.map(parseProjectRow).sort(compareProjectOrder);
}

export function buildNeedsYouContext(store: Store): {
  ctx: NeedsYouContext;
  requestInfoByTask: Map<
    string,
    { id: string; question: string; createdAt: number; retry?: RoutingRetry }
  >;
  questionInfoByTask: Map<string, { id: string; createdAt: number; summary: string }>;
} {
  const openRequestTaskIds = new Set<string>();
  const requestInfoByTask = new Map<
    string,
    { id: string; question: string; createdAt: number; retry?: RoutingRetry }
  >();
  for (const r of store.all<InputRequest & { createdAt?: number }>('requests')) {
    if (r.status === 'open') {
      openRequestTaskIds.add(r.taskId);
      const rAt = r.createdAt ?? 0;
      const prev = requestInfoByTask.get(r.taskId);
      if (!prev || rAt < prev.createdAt) {
        requestInfoByTask.set(r.taskId, {
          id: r.id,
          question: r.question,
          ...(r.meta?.action === 'retry_routing' &&
          typeof r.meta.decisionId === 'string' &&
          (r.meta.reason === 'no_eligible' || r.meta.reason === 'quota_limited')
            ? {
                retry: {
                  action: 'retry_routing',
                  requestId: r.id,
                  decisionId: r.meta.decisionId,
                  reason: r.meta.reason,
                },
              }
            : {}),
          createdAt: rAt,
        });
      }
    }
  }
  const openQuestionTaskIds = new Set<string>();
  const questionInfoByTask = new Map<string, { id: string; createdAt: number; summary: string }>();
  const qRows = store.db
    .prepare("SELECT id, task_id, created_at, doc FROM open_questions WHERE state = 'open'")
    .all() as { id: string; task_id: string; created_at: number; doc: string }[];
  for (const q of qRows) {
    openQuestionTaskIds.add(q.task_id);
    const prev = questionInfoByTask.get(q.task_id);
    if (!prev || q.created_at < prev.createdAt) {
      let summary = tr('有待确认的问题', 'Question awaiting confirmation');
      try {
        const parsed = JSON.parse(String(q.doc)) as { question?: string; prompt?: string };
        summary = parsed.question ?? parsed.prompt ?? summary;
      } catch {
        // Keep default summary.
      }
      questionInfoByTask.set(q.task_id, { id: q.id, createdAt: q.created_at, summary });
    }
  }
  const approvedCandidateIds = new Set<string>();
  for (const a of store.all<Approval>('approvals')) {
    approvedCandidateIds.add(`${a.taskId}:${a.candidateId}:${a.specVersion}`);
  }
  const pendingAcceptanceTaskIds = new Set<string>();
  const pipelines = new Map<string, Pipeline>();
  for (const p of store.all<Pipeline>('pipelines')) pipelines.set(p.id, p);
  for (const t of store.all<Task>('tasks')) {
    if (terminal.has(t.status)) continue;
    const p = pipelines.get(t.id);
    if (
      t.phase === 'FINALIZE' &&
      p?.humanRequired &&
      p.candidateId &&
      !approvedCandidateIds.has(`${t.id}:${p.candidateId}:${t.specVersion}`)
    ) {
      pendingAcceptanceTaskIds.add(t.id);
    }
  }
  const mergeEntriesByTask = new Map<string, MergeEntrySnapshot[]>();
  // Read open generations once for the whole inbox. Older stores have no block table.
  const blocks = new Map<string, MergeBlock>();
  if (store.hasMergeBlocks) {
    const rows = store.db
      .prepare(
        `SELECT entry_id AS entryId, generation, reason, first_seen AS firstSeen,
          target_ref AS targetRef, expected_head AS expectedHead, operation_id AS operationId
         FROM merge_entry_blocks WHERE cleared_at IS NULL`,
      )
      .all() as unknown as MergeBlock[];
    for (const row of rows) blocks.set(row.entryId, { ...row });
  }
  const unknownPush = store.hasOperations
    ? `CASE WHEN m.push_status='pushing' THEN EXISTS (
         SELECT 1 FROM operations o WHERE o.owner='merge:' || m.id AND o.task_id=m.task_id
           AND o.state='unknown' AND json_extract(o.doc,'$.action')='push'
       ) END`
    : '0';
  const mRows = store.db
    .prepare(
      `SELECT m.id, m.project_id, m.task_id, m.state, m.push_status, m.push_error, m.local_sync,
              m.created_at, m.updated_at, ${unknownPush} AS unknown_push
         FROM merge_entries m JOIN tasks t ON t.id=m.task_id AND t.project_id=m.project_id
        ORDER BY m.position ASC, m.created_at ASC`,
    )
    .all() as {
    id: string;
    project_id: string;
    task_id: string;
    state: string;
    push_status: string | null;
    push_error: string | null;
    unknown_push: number | null;
    local_sync: string | null;
    created_at: number;
    updated_at: number;
  }[];
  for (const m of mRows) {
    const list = mergeEntriesByTask.get(m.task_id) ?? [];
    const mergeBlock = ACTIVE_MERGE_STATES.has(m.state) ? blocks.get(m.id) : undefined;
    const pushUnknown =
      m.unknown_push ||
      ((m.push_status === 'failed' || m.push_status === 'pushing') && isPushUnknown(m.push_error));
    list.push({
      ...(mergeBlock ? { mergeBlock } : {}),
      ...(pushUnknown ? { pushUnknown: true } : {}),
      id: m.id,
      projectId: m.project_id,
      taskId: m.task_id,
      state: m.state,
      pushStatus: m.push_status,
      localSync: m.local_sync,
      createdAt: m.created_at,
      updatedAt: m.updated_at,
    });
    mergeEntriesByTask.set(m.task_id, list);
  }
  return {
    ctx: {
      openRequestTaskIds,
      openQuestionTaskIds,
      pendingAcceptanceTaskIds,
      mergeEntriesByTask,
    },
    requestInfoByTask,
    questionInfoByTask,
  };
}

export function readLastProjectId(store: Store): string | null {
  const row = store.db.prepare("SELECT value FROM ui_prefs WHERE key = 'last_project_id'").get() as
    | { value: string }
    | undefined;
  return row ? String(row.value) : null;
}

/**
 * `project_select`: updates only `ui_prefs.last_project_id` and returns the project snapshot.
 * Never mutates tasks, Attempts, MergeEntries or background jobs (R23.6, Property 68).
 */
export function selectProject(store: Store, projectId: string, now = Date.now()) {
  const row = readProjectRow(store, projectId);
  if (!row || row.lifecycle === 'removed') throw new Conflict('project missing');
  store.tx(() => {
    store.sql(
      `INSERT INTO ui_prefs(key, value, updated_at) VALUES ('last_project_id', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      projectId,
      now,
    );
  });
  const [view] = listProjects(store, (id) => id === projectId);
  return view;
}

export interface ListedProject {
  id: string;
  name: string;
  workflow: ProjectDoc['workflow'];
  lifecycle: Exclude<ProjectLifecycle, 'removed'>;
  repoStatus: RepoStatus;
  repoPath: string | null;
  targetBranch: string | null;
  addedAt: number | null;
  inProgressCount: number;
  needsYouCount: number;
  notices: NeedsYouListItem[];
  lastSelected: boolean;
}

/**
 * `projects_list`: returns `importing`, `active` and `removing` projects ordered by `(added_at, id)`,
 * with `inProgressCount` and `needsYouCount` computed from the shared section-17 predicates (R23.1).
 */
export function listProjects(
  store: Store,
  canAccess: (projectId: string) => boolean,
): ListedProject[] {
  const lastId = readLastProjectId(store);
  const { ctx } = buildNeedsYouContext(store);
  const tasksByProject = new Map<string, Task[]>();
  for (const t of store.all<Task>('tasks')) {
    const list = tasksByProject.get(t.projectId) ?? [];
    list.push(t);
    tasksByProject.set(t.projectId, list);
  }
  const visible = readAllProjectRows(store).filter(
    (p): p is ProjectRow & { lifecycle: Exclude<ProjectLifecycle, 'removed'> } =>
      p.lifecycle !== 'removed' && canAccess(p.id),
  );
  const notices = projectNotices(store, visible);
  return visible.map((p) => {
    const pTasks = tasksByProject.get(p.id) ?? [];
    let inProgressCount = 0;
    let needsYouCount = 0;
    for (const t of pTasks) {
      if (needsYou(t, ctx)) needsYouCount++;
      else if (!terminal.has(t.status)) inProgressCount++;
    }
    return {
      id: p.id,
      name: p.name,
      workflow: p.workflow,
      lifecycle: p.lifecycle,
      repoStatus: p.repoStatus,
      repoPath: p.repoPath,
      targetBranch: p.targetBranch,
      addedAt: p.addedAt,
      inProgressCount,
      needsYouCount: needsYouCount + (notices.get(p.id)?.length ?? 0),
      notices: notices.get(p.id) ?? [],
      lastSelected: lastId === p.id,
    };
  });
}

export interface NeedsYouListItem {
  mergeBlock?: MergeBlock;
  requestId?: string;
  retry?: RoutingRetry;
  itemId: string;
  projectId: string;
  projectName: string;
  taskId: string | null;
  kind: string;
  taskTitle?: string;
  summary: string;
  noticeSummary: string;
  createdAt: number;
  link: string;
}

// The menu and Web poll the same list. Share a short-lived display observation between reads;
// policy trust and execution gates always read the base themselves.
const policyNoticeCache = new WeakMap<
  Store,
  Map<
    string,
    {
      repo: string;
      branch: string | null;
      expiresAt: number;
      trustedHash: string | undefined;
      hash: string | null;
    }
  >
>();
function noticePolicyHash(
  store: Store,
  project: ProjectRow,
  trustedHash: string | undefined,
): string | null {
  let projects = policyNoticeCache.get(store);
  if (!projects) {
    projects = new Map();
    policyNoticeCache.set(store, projects);
  }
  const repo = project.repoPath ?? project.repo;
  const branch = project.targetBranch;
  const cached = projects.get(project.id);
  if (
    cached &&
    cached.repo === repo &&
    cached.branch === branch &&
    cached.trustedHash === trustedHash &&
    Date.now() < cached.expiresAt
  )
    return cached.hash;
  const hash = existsSync(repo) ? readBasePolicy(repo, branch).policyHash : null;
  projects.set(project.id, { repo, branch, hash, trustedHash, expiresAt: Date.now() + 2000 });
  return hash;
}

/** Derive actionable project notices from the same pending rows used by confirmation. */
function projectNotices(store: Store, projects: ProjectRow[]) {
  const byId = new Map(projects.filter((p) => p.lifecycle === 'active').map((p) => [p.id, p]));
  const notices = new Map<string, NeedsYouListItem[]>();
  for (const p of byId.values()) {
    if (p.repoStatus !== 'unavailable') {
      const trustedHash = latestPolicySnapshot(store, p.id)?.policyHash;
      const policyHash = noticePolicyHash(store, p, trustedHash);
      if (policyHash && policyHash !== trustedHash) {
        const summary = tr(
          '检查目标分支上的项目策略变更',
          'Review the policy change on the target branch',
        );
        notices.set(p.id, [
          {
            itemId: 'policy:' + p.id,
            projectId: p.id,
            projectName: p.name,
            taskId: null,
            kind: 'policy_change',
            summary,
            noticeSummary: formatNoticeSummary(p.name, summary),
            createdAt: p.addedAt ?? 0,
            link:
              '/?' + new URLSearchParams({ project: p.id, view: 'settings', section: 'policy' }),
          },
        ]);
      }
      continue;
    }
    const summary = tr(
      `仓库不可用：${p.repoPath ?? p.repo}`,
      `Repository unavailable: ${p.repoPath ?? p.repo}`,
    );
    notices.set(p.id, [
      {
        itemId: `repo:${p.id}`,
        projectId: p.id,
        projectName: p.name,
        taskId: null,
        kind: 'repo_unavailable',
        summary,
        noticeSummary: formatNoticeSummary(p.name, summary),
        createdAt: p.addedAt ?? 0,
        link: `/?project=${encodeURIComponent(p.id)}&view=settings`,
      },
    ]);
  }
  for (const row of store.db
    .prepare(
      `SELECT s.*, (SELECT m.task_id FROM merge_entries m
    WHERE m.project_id=s.project_id AND m.state IN ('merged','reverted') ORDER BY m.merged_at DESC LIMIT 1) AS task
    FROM delivery_streams s WHERE contiguous<highest OR heartbeat_at<=?`,
    )
    .all(Date.now() - HEARTBEAT_TIMEOUT_MS)) {
    const project = byId.get(String(row.project_id));
    if (!project) continue;
    const gap = Number(row.contiguous) < Number(row.highest);
    const summary = gap
      ? tr(
          `交付事件缺少第 ${Number(row.contiguous) + 1} 号，源端已到 ${row.highest}`,
          `Delivery event ${Number(row.contiguous) + 1} missing; source at ${row.highest}`,
        )
      : tr('交付事件转发心跳超时', 'Delivery forwarder heartbeat overdue');
    const params = new URLSearchParams({ project: project.id });
    if (row.task) params.set('report', String(row.task));
    const list = notices.get(project.id) ?? [];
    list.push({
      itemId: 'delivery-stream:' + project.id,
      projectId: project.id,
      projectName: project.name,
      taskId: row.task ? String(row.task) : null,
      kind: 'delivery_stream',
      summary,
      noticeSummary: formatNoticeSummary(project.name, summary),
      createdAt: Number(row.heartbeat_at ?? 0),
      link: '/?' + params,
    });
    notices.set(project.id, list);
  }
  const rows = store.db
    .prepare(
      `
    SELECT project_id, id, 'check_set_proposal' AS kind, NULL AS ecosystem, created_at
    FROM check_set_proposals WHERE state='open'
    UNION ALL
    SELECT project_id, lockfile_hash AS id, 'dependency_cache_proposal', ecosystem, created_at
    FROM dependency_caches WHERE state='proposed'
    UNION ALL
    SELECT t.project_id, t.id, 'check_trial_' || t.result, t.item_key, t.created_at
    FROM check_trials t
    WHERE t.result IN ('baseline_fail','timeout')
      AND EXISTS (SELECT 1 FROM project_jobs p JOIN check_trial_jobs j ON j.id=p.ref_id, json_each(j.doc,'$.items') i
                  WHERE p.project_id=t.project_id AND p.kind='trial' AND json_extract(i.value,'$.id')=t.id)
      AND t.rowid=(SELECT latest.rowid FROM check_trials latest WHERE latest.project_id=t.project_id
                   AND latest.item_key=t.item_key ORDER BY latest.created_at DESC, latest.rowid DESC LIMIT 1)
      AND NOT EXISTS (SELECT 1 FROM check_set_items i WHERE i.project_id=t.project_id AND i.trial_id=t.id)
    UNION ALL
    SELECT project_id,task_id,'green_sample',NULL,drawn_at FROM green_samples s WHERE draw < ${SAMPLE_PERCENT}
      AND NOT EXISTS (SELECT 1 FROM delivery_audits a WHERE a.kind='sample' AND a.ref=s.task_id)
    ORDER BY created_at, project_id, kind, id`,
    )
    .all();
  for (const row of rows) {
    const project = byId.get(String(row.project_id));
    if (!project) continue;
    const id = String(row.id);
    const params = new URLSearchParams({ project: project.id, view: 'settings' });
    const kind = String(row.kind);
    let summary: string;
    if (kind === 'green_sample') {
      params.delete('view');
      params.set('report', id);
      summary = tr('全绿交付已抽中，等待人工深审', 'Green delivery selected for human audit');
    } else if (kind === 'check_set_proposal') {
      params.set('proposal', id);
      summary = tr('确认必需检查集合', 'Confirm required check set');
    } else if (kind.startsWith('check_trial_')) {
      params.set('trial', id);
      summary =
        kind === 'check_trial_timeout'
          ? tr(`${row.ecosystem} 试跑超时`, `${row.ecosystem} trial timed out`)
          : tr(`${row.ecosystem} 试跑基线失败`, `${row.ecosystem} baseline check failed`);
    } else {
      params.set('ecosystem', String(row.ecosystem));
      params.set('lockfileHash', id);
      summary = tr(
        `构建 ${row.ecosystem} 依赖缓存 · ${id}`,
        `Build ${row.ecosystem} dependency cache · ${id}`,
      );
    }
    const list = notices.get(project.id) ?? [];
    list.push({
      itemId: `${kind}:${project.id}:${row.ecosystem ?? ''}:${id}`,
      projectId: project.id,
      projectName: project.name,
      taskId: kind === 'green_sample' ? id : null,
      kind,
      summary,
      noticeSummary: formatNoticeSummary(project.name, summary),
      createdAt: Number(row.created_at),
      link: '/?' + params,
    });
    notices.set(project.id, list);
  }
  return notices;
}

/**
 * Computes the cross-project "Needs You" list across all `active` projects using the exact same
 * `needsYou` predicate, ordered by `(createdAt ASC, itemId ASC)` (R23.7, R23.8, Property 70).
 */
export function allNeedsYou(
  store: Store,
  options: { projectId?: string; taskIds?: string[] } = {},
) {
  const { ctx, requestInfoByTask, questionInfoByTask } = buildNeedsYouContext(store);
  const activeProjects = new Map<string, ProjectRow>();
  for (const p of readAllProjectRows(store)) {
    if (p.lifecycle === 'active' && (!options.projectId || p.id === options.projectId))
      activeProjects.set(p.id, p);
  }
  const visibleTasks = options.taskIds && new Set(options.taskIds);
  const allItems = [...projectNotices(store, [...activeProjects.values()]).values()]
    .flat()
    .filter((item) => !visibleTasks || (item.taskId !== null && visibleTasks.has(item.taskId)));
  for (const t of store.all<Task>('tasks')) {
    const project = activeProjects.get(t.projectId);
    if (!project) continue;
    if ((visibleTasks && !visibleTasks.has(t.id)) || !needsYou(t, ctx)) continue;

    let kind = 'waiting_input';
    let createdAt = t.statusChangedAt ?? t.createdAt ?? 0;
    let summary = t.error ?? t.goal;
    let link = `/?project=${encodeURIComponent(project.id)}&task=${encodeURIComponent(t.id)}`;

    const entries = ctx.mergeEntriesByTask?.get(t.id) ?? [];
    const block = entries.find((e) => e.mergeBlock)?.mergeBlock;
    if (block) {
      const itemId = `merge:${block.entryId}:${block.generation}`;
      const reason =
        block.reason === 'target_missing'
          ? tr('原目标分支缺失', 'Original target branch missing')
          : block.reason === 'identity_missing'
            ? tr('Git 提交身份缺失', 'Git commit identity missing')
            : tr('无法核实合并条件', 'Unable to verify merge conditions');
      allItems.push({
        itemId,
        projectId: project.id,
        projectName: project.name,
        taskId: t.id,
        taskTitle: t.title || t.goal,
        kind: 'merge_blocked',
        mergeBlock: block,
        summary: tr(
          `${reason}，合并到 ${block.targetRef} 的队列已暂停。`,
          `${reason}. The queue for ${block.targetRef} is paused.`,
        ),
        noticeSummary: formatNoticeSummary(project.name, reason),
        createdAt: block.firstSeen,
        link:
          '/?' +
          new URLSearchParams({
            project: project.id,
            view: 'merge',
            entry: block.entryId,
            itemId,
            generation: String(block.generation),
          }),
      });
      continue;
    }
    const needingEntry = entries.find((e) => mergeEntryNeedsYou(e) !== null);
    const req = requestInfoByTask.get(t.id);
    const q = questionInfoByTask.get(t.id);

    if (!terminal.has(t.status) && req) {
      kind =
        store.get<InputRequest>('requests', req.id)?.kind === 'acceptance'
          ? 'human_acceptance'
          : 'question';
      createdAt = req.createdAt;
      summary = req.question;
    } else if (!terminal.has(t.status) && q) {
      kind = 'open_question';
      createdAt = q.createdAt;
      summary = q.summary;
    } else if (!terminal.has(t.status) && ctx.pendingAcceptanceTaskIds?.has(t.id)) {
      kind = 'human_acceptance';
      summary = tr(`待人工验收：${t.goal}`, `Awaiting human acceptance: ${t.goal}`);
    } else if (!terminal.has(t.status) && t.status === 'WAITING_INPUT') {
      kind = 'waiting_input';
      summary = t.error ?? tr(`等待处理：${t.goal}`, `Waiting for input: ${t.goal}`);
    } else if (needingEntry) {
      kind = mergeEntryNeedsYou(needingEntry)!;
      createdAt = needingEntry.updatedAt ?? needingEntry.createdAt ?? createdAt;
      summary = needingEntry.pushUnknown
        ? tr(
            '推送结果未知，等待核实远端。',
            'Push outcome unknown. Waiting for remote confirmation.',
          )
        : tr(`合并需要处理（${kind}）：${t.goal}`, `Merge needs attention (${kind}): ${t.goal}`);
      link = `/?project=${encodeURIComponent(project.id)}&view=merge&entry=${encodeURIComponent(needingEntry.id)}`;
    }

    allItems.push({
      itemId: `task:${t.id}`,
      ...(!terminal.has(t.status) && (req || q) ? { requestId: req?.id ?? q?.id } : {}),
      ...(!terminal.has(t.status) && req?.retry ? { retry: req.retry } : {}),
      projectId: project.id,
      projectName: project.name,
      taskId: t.id,
      kind,
      ...((req || q || t.error || needingEntry?.pushUnknown) && t.goal && t.goal !== summary
        ? { taskTitle: t.goal }
        : {}),
      summary,
      noticeSummary: formatNoticeSummary(project.name, summary),
      createdAt,
      link,
    });
  }

  allItems.sort((a, b) => a.createdAt - b.createdAt || codePointCompare(a.itemId, b.itemId));

  return allItems;
}

export function listNeedsYou(
  store: Store,
  options: { cursor?: string; limit?: number; projectId?: string; taskIds?: string[] } = {},
): { items: NeedsYouListItem[]; nextCursor: string | null } {
  const allItems = allNeedsYou(store, options);
  let startIndex = 0;
  if (options.cursor) {
    let parsed: { createdAt: number; itemId: string };
    try {
      parsed = JSON.parse(Buffer.from(options.cursor, 'base64url').toString('utf8'));
    } catch {
      throw new Conflict('invalid cursor');
    }
    if (typeof parsed.createdAt !== 'number' || typeof parsed.itemId !== 'string')
      throw new Conflict('invalid cursor');
    startIndex = allItems.findIndex(
      (item) =>
        item.createdAt > parsed.createdAt ||
        (item.createdAt === parsed.createdAt && codePointCompare(item.itemId, parsed.itemId) > 0),
    );
    if (startIndex === -1) return { items: [], nextCursor: null };
  }

  const limit = Math.min(Math.max(options.limit ?? 200, 1), 500);
  const slice = allItems.slice(startIndex, startIndex + limit);
  const last = slice.at(-1);
  const nextCursor =
    last && startIndex + limit < allItems.length
      ? Buffer.from(
          JSON.stringify({ createdAt: last.createdAt, itemId: last.itemId }),
          'utf8',
        ).toString('base64url')
      : null;
  return { items: slice, nextCursor };
}

export type GitProbeRunner = (
  repoPath: string,
  args: string[],
) => { status: number | null; stdout: string; stderr: string };

export const defaultGitProbeRunner: GitProbeRunner = (repoPath, args) => {
  // A service started inside a Git hook may inherit overrides for a different repository.
  const env = { ...process.env };
  for (const name of [
    'GIT_DIR',
    'GIT_COMMON_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
    'GIT_NAMESPACE',
  ])
    delete env[name];
  const r = spawnSync('git', ['-C', repoPath, ...args], {
    encoding: 'utf8',
    timeout: 10_000,
    env: {
      ...env,
      GIT_ALLOW_PROTOCOL: '',
      GIT_TERMINAL_PROMPT: '0',
      GIT_OPTIONAL_LOCKS: '0',
      GIT_NO_LAZY_FETCH: '1',
    },
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};

export const REPO_CHECK_INTERVAL_MS = 60_000;

/**
 * Checks each active project's repository availability using
 * `git -C <repo_path> rev-parse --path-format=absolute --git-common-dir` (10s timeout, R23.16).
 */
export function checkRepoAvailability(
  store: Store,
  options: { now?: number; force?: boolean; gitRunner?: GitProbeRunner } = {},
): { checked: number; transitions: { projectId: string; to: RepoStatus }[] } {
  const now = options.now ?? Date.now();
  if (!options.force) {
    const last = store.get<{ at: number }>('service_meta', 'repo_availability')?.at ?? 0;
    if (now - last < REPO_CHECK_INTERVAL_MS) return { checked: 0, transitions: [] };
  }
  const runner = options.gitRunner ?? defaultGitProbeRunner;
  const active = readAllProjectRows(store).filter((p) => p.lifecycle === 'active');
  const transitions: { projectId: string; to: RepoStatus }[] = [];

  for (const p of active) {
    const targetPath = p.repoPath;
    let ok = false;
    if (targetPath && (options.gitRunner || existsSync(targetPath))) {
      const r = runner(targetPath, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
      if (r.status === 0 && r.stdout.trim()) {
        const observed = r.stdout.trim();
        let matchesCommon = true;
        if (p.gitCommonDir) {
          const normObserved = existsSync(observed) ? realpathSync(observed) : resolve(observed);
          const normExpected = existsSync(p.gitCommonDir)
            ? realpathSync(p.gitCommonDir)
            : resolve(p.gitCommonDir);
          matchesCommon = normObserved === normExpected;
        }
        ok = matchesCommon;
      }
    }
    const nextStatus: RepoStatus = ok ? 'ok' : 'unavailable';
    if (nextStatus !== p.repoStatus) {
      store.tx(() => {
        store.sql('UPDATE projects SET repo_status = ? WHERE id = ?', nextStatus, p.id);
        const kind =
          nextStatus === 'unavailable' ? 'project.repo_unavailable' : 'project.repo_available';
        store.sql(
          'INSERT OR IGNORE INTO feed(source, project_id, task_id, kind, doc) VALUES (?, ?, NULL, ?, ?)',
          randomUUID(),
          p.id,
          kind,
          JSON.stringify({ projectId: p.id, repoPath: targetPath, at: now }),
        );
      });
      transitions.push({ projectId: p.id, to: nextStatus });
    }
  }
  store.tx(() => store.put('service_meta', 'repo_availability', { at: now }));
  return { checked: active.length, transitions };
}

export function isProjectSchedulable(store: Store, projectId: string): boolean {
  const row = readProjectRow(store, projectId);
  if (!row) return false;
  return row.lifecycle === 'active' && row.repoStatus === 'ok';
}

export class ProjectBusyError extends Conflict {
  constructor(
    readonly nonTerminalTasks: number,
    readonly activeMergeEntries: number,
  ) {
    super('project_busy');
  }
}

export function countProjectBusy(store: Store, projectId: string) {
  const owners = store.operationOwners(projectId);
  const nonTerminalTasks = store
    .all<Task>('tasks')
    .filter(
      (t) => t.projectId === projectId && (!terminal.has(t.status) || owners.has('task:' + t.id)),
    ).length;
  const mergeRows = store.db
    .prepare('SELECT id,state,push_status,local_sync FROM merge_entries WHERE project_id = ?')
    .all(projectId) as {
    id: string;
    state: string;
    push_status: string | null;
    local_sync: string | null;
  }[];
  const activeMergeEntries = mergeRows.filter(
    (m) =>
      owners.has('merge:' + m.id) ||
      isActiveMergeEntry({ state: m.state, pushStatus: m.push_status, localSync: m.local_sync }),
  ).length;
  return { nonTerminalTasks, activeMergeEntries };
}

function parsePorcelainWorktrees(stdout: string): { path: string; branch: string | null }[] {
  const out: { path: string; branch: string | null }[] = [];
  let currentPath: string | null = null;
  let currentBranch: string | null = null;
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      if (currentPath) out.push({ path: currentPath, branch: currentBranch });
      currentPath = null;
      currentBranch = null;
      continue;
    }
    if (line.startsWith('worktree ')) currentPath = line.slice('worktree '.length).trim();
    else if (line.startsWith('branch ')) currentBranch = line.slice('branch '.length).trim();
  }
  if (currentPath) out.push({ path: currentPath, branch: currentBranch });
  return out;
}

function normalizeMaybeRealpath(p: string): string {
  try {
    return existsSync(p) ? realpathSync(p) : resolve(p);
  } catch {
    return resolve(p);
  }
}

function inspectProjectGitArtifacts(
  store: Store,
  directory: string,
  project: ProjectRow,
  gitRunner: GitProbeRunner,
): { worktrees: { path: string; kept: true }[]; branches: { name: string; kept: true }[] } {
  const repoPath = project.repoPath;
  if (!repoPath || (!existsSync(repoPath) && gitRunner === defaultGitProbeRunner)) {
    return { worktrees: [], branches: [] };
  }
  const mainNorm = normalizeMaybeRealpath(repoPath);
  const managedRoot = normalizeMaybeRealpath(resolve(directory, 'workspaces', project.id));
  const projectTasks = store.all<Task>('tasks').filter((t) => t.projectId === project.id);
  const taskBranches = new Set(
    projectTasks.flatMap((task) => {
      const branch = task.workspaceName && taskBranch(task);
      return branch ? [branch] : [];
    }),
  );
  const taskWorkspaces = new Set(
    projectTasks
      .filter((t) => t.workspace)
      .map((t) => normalizeMaybeRealpath(t.workspace))
      .filter((w) => w !== mainNorm),
  );
  const branchPrefix = `refs/heads/baton/${project.id}/`;

  const wtRes = gitRunner(repoPath, ['worktree', 'list', '--porcelain']);
  const worktrees: { path: string; kept: true }[] = [];
  if (wtRes.status === 0) {
    for (const entry of parsePorcelainWorktrees(wtRes.stdout)) {
      const norm = normalizeMaybeRealpath(entry.path);
      if (norm === mainNorm) continue;
      const underManaged = norm === managedRoot || norm.startsWith(managedRoot + sep);
      const isTaskWt = taskWorkspaces.has(norm);
      const isBatonBranch = Boolean(
        entry.branch &&
          (entry.branch.startsWith(branchPrefix) ||
            taskBranches.has(entry.branch.replace(/^refs\/heads\//, ''))),
      );
      if (underManaged || isTaskWt || isBatonBranch) {
        worktrees.push({ path: entry.path, kept: true });
      }
    }
  }
  worktrees.sort((a, b) => codePointCompare(a.path, b.path));

  const brRes = gitRunner(repoPath, [
    'for-each-ref',
    '--format=%(refname:short)',
    'refs/heads/baton/',
  ]);
  const branches: { name: string; kept: true }[] = [];
  if (brRes.status === 0) {
    for (const line of brRes.stdout.split(/\r?\n/)) {
      const name = line.trim();
      if (name.startsWith(`baton/${project.id}/`) || taskBranches.has(name))
        branches.push({ name, kept: true });
    }
  }
  branches.sort((a, b) => codePointCompare(a.name, b.name));
  return { worktrees, branches };
}

export interface ProjectRemovePreview {
  projectId: string;
  projectName: string;
  nonTerminalTasks: number;
  activeMergeEntries: number;
  purgeCounts: Record<string, number>;
  worktrees: { path: string; kept: true }[];
  branches: { name: string; kept: true }[];
  repoUntouchedNotice: string;
  retentionNotice: RetentionNotice;
  previewDigest: string;
}

/**
 * `project_remove_preview`: read-only inspection of busy counts, Baton data counts, existing
 * Baton-created worktrees/branches (marked `kept: true`), and dynamic backup retention notice.
 */
export function previewProjectRemove(
  store: Store,
  directory: string,
  projectId: string,
  options: { now?: number; gitRunner?: GitProbeRunner } = {},
): ProjectRemovePreview {
  const project = readProjectRow(store, projectId);
  if (!project || project.lifecycle === 'removed') throw new Conflict('project missing');
  const now = options.now ?? Date.now();
  const runner = options.gitRunner ?? defaultGitProbeRunner;
  const { nonTerminalTasks, activeMergeEntries } = countProjectBusy(store, projectId);
  const purgeCounts = countPurgeItems(store, projectId);
  const { worktrees, branches } = inspectProjectGitArtifacts(store, directory, project, runner);
  const backupDays = retentionDays(store).backup;
  const notice = retentionNotice(backupDays, now);
  const previewDigest = hash(
    JSON.stringify({
      projectId,
      purgeCounts,
      worktrees: worktrees.map((w) => w.path),
      branches: branches.map((b) => b.name),
    }),
  );
  return {
    projectId,
    projectName: project.name,
    nonTerminalTasks,
    activeMergeEntries,
    purgeCounts,
    worktrees,
    branches,
    repoUntouchedNotice: tr(
      '仓库文件、分支、提交、Git 配置与工作目录不会被修改或删除。',
      'Repository files, branches, commits, Git configuration, and working directory will not be modified or deleted.',
    ),
    retentionNotice: notice,
    previewDigest,
  };
}

export function finalizeRemovingProject(
  store: Store,
  directory: string,
  projectId: string,
  meta: {
    by: string;
    via: string;
    counts: Record<string, number>;
    revokeCredentials?: (projectId: string) => string[];
  },
) {
  store.tx(() => {
    store.sql('DELETE FROM check_set_items WHERE project_id = ?', projectId);
    store.sql('DELETE FROM check_sets WHERE project_id = ?', projectId);
    store.sql('DELETE FROM check_trials WHERE project_id = ?', projectId);
    store.sql('DELETE FROM check_set_proposals WHERE project_id = ?', projectId);
    store.sql('DELETE FROM manifest_hashes WHERE project_id = ?', projectId);
    store.sql('DELETE FROM dependency_caches WHERE project_id = ?', projectId);
    store.sql("DELETE FROM review_settings WHERE scope = 'project' AND scope_id = ?", projectId);
    clearWizardCheckpoints(store, projectId);
    store.sql('DELETE FROM import_wizards WHERE project_id = ?', projectId);
    store.sql('DELETE FROM project_rules WHERE project_id = ?', projectId);
    store.sql('DELETE FROM project_jobs WHERE project_id = ?', projectId);
    store.sql(
      `UPDATE projects
          SET lifecycle = 'removed',
              target_branch = NULL,
              push_remote = NULL,
              push_after_merge = 1,
              require_signing = 0,
              allow_dependency_scripts = 0
        WHERE id = ?`,
      projectId,
    );
    const lastId = readLastProjectId(store);
    if (lastId === projectId) {
      store.sql("DELETE FROM ui_prefs WHERE key = 'last_project_id'");
    }
    store.sql(
      'INSERT OR IGNORE INTO feed(source, project_id, task_id, kind, doc) VALUES (?, ?, NULL, ?, ?)',
      randomUUID(),
      projectId,
      'project.removed',
      JSON.stringify({
        projectId,
        by: meta.by,
        via: meta.via,
        counts: meta.counts,
      }),
    );
  });
  rmSync(resolve(directory, 'deps', projectId), { recursive: true, force: true });
  const revokedCredentials = meta.revokeCredentials?.(projectId) ?? [];
  return { revokedCredentials };
}

export interface RemoveProjectParams {
  projectId: string;
  previewDigest: string;
  idempotencyKey: string;
  by: string;
  via: 'command_center' | 'cli';
}

export interface RemoveProjectResult {
  projectId: string;
  lifecycle: 'removing' | 'removed';
  purgeJobId: string;
  purgeStatus: PurgeJob['status'];
  counts: Record<string, number>;
  revokedCredentials: string[];
}

/**
 * `project_remove`: re-checks zero non-terminal tasks and zero active MergeEntries inside a
 * transaction, starts `PurgeJob`, and upon completion clears project settings, `state/deps/<id>/`
 * and per-project MCP/agent credentials without writing to the Git repository (R23.12～23.15).
 */
export function removeProject(
  store: Store,
  directory: string,
  params: RemoveProjectParams,
  options: {
    now?: number;
    gitRunner?: GitProbeRunner;
    revokeCredentials?: (projectId: string) => string[];
    purgeFault?: (part: 'body' | 'index' | 'snapshots' | 'launch_context') => void;
  } = {},
): RemoveProjectResult {
  const idemKey = `project_remove:${params.projectId}:${params.idempotencyKey}`;
  const cached = store.get<RemoveProjectResult>('service_meta', idemKey);
  if (cached) return cached;

  const now = options.now ?? Date.now();
  const currentPreview = previewProjectRemove(store, directory, params.projectId, {
    now,
    gitRunner: options.gitRunner,
  });

  // Re-count inside the transaction before mutating anything (R23.14, Property 71).
  let jobId = '';
  store.tx(() => {
    const row = readProjectRow(store, params.projectId);
    if (!row || row.lifecycle === 'removed') throw new Conflict('project missing');
    const { nonTerminalTasks, activeMergeEntries } = countProjectBusy(store, params.projectId);
    if (nonTerminalTasks > 0 || activeMergeEntries > 0) {
      throw new ProjectBusyError(nonTerminalTasks, activeMergeEntries);
    }
    if (
      store.hasInspections &&
      store.db
        .prepare("SELECT 1 FROM inspections WHERE project_id=? AND state IN ('queued','running')")
        .get(params.projectId)
    )
      throw new Conflict('inspection still owns execution');
    if (params.previewDigest !== currentPreview.previewDigest) {
      throw new Conflict('preview digest mismatch');
    }
    store.sql("UPDATE projects SET lifecycle = 'removing' WHERE id = ?", params.projectId);
    const job = createPurgeJob(store, params.projectId, now);
    jobId = job.id;
    store.put('service_meta', `project_remove_pending:${params.projectId}`, {
      jobId: job.id,
      by: params.by,
      via: params.via,
      idemKey,
    });
  });

  const finishedJob = runPurge(store, directory, jobId, now, options.purgeFault);
  let lifecycle: 'removing' | 'removed' = 'removing';
  let revokedCredentials: string[] = [];
  if (finishedJob.status === 'done') {
    const fin = finalizeRemovingProject(store, directory, params.projectId, {
      by: params.by,
      via: params.via,
      counts: finishedJob.counts,
      revokeCredentials: options.revokeCredentials,
    });
    revokedCredentials = fin.revokedCredentials;
    lifecycle = 'removed';
    store.tx(() => {
      store.db
        .prepare('DELETE FROM service_meta WHERE id = ?')
        .run(`project_remove_pending:${params.projectId}`);
    });
  }
  const result: RemoveProjectResult = {
    projectId: params.projectId,
    lifecycle,
    purgeJobId: finishedJob.id,
    purgeStatus: finishedJob.status,
    counts: finishedJob.counts,
    revokedCredentials,
  };
  store.tx(() => store.put('service_meta', idemKey, result));
  return result;
}

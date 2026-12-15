import { taskProgress } from './task-progress.js';
import { hash } from '../domain/hash.js';
import {
  terminal,
  type Attempt,
  type Candidate,
  type CheckRun,
  type Review,
  type Status,
  type Task,
} from '../domain/types.js';
import {
  buildNeedsYouContext,
  inProgress,
  needsYou,
  type MergeEntrySnapshot,
} from '../projects/projects.js';
import type { TaskMetrics } from '../store/interventions.js';
import type { Store } from '../store/store.js';
import { collectReportFacts, hasReportDeviation } from '../workflow/report.js';
import { projectAccess } from './auth.js';
import { ApiError, type Principal } from './types.js';

export type StatusFilter =
  | 'all'
  | 'in_progress'
  | 'needs_you'
  | 'done'
  | 'done_unmerged'
  | 'merged'
  | 'failed'
  | 'cancelled';

const VALID_FILTERS = new Set<StatusFilter>([
  'all',
  'in_progress',
  'needs_you',
  'done',
  'done_unmerged',
  'merged',
  'failed',
  'cancelled',
]);

export interface TaskListRow {
  progress?: string;
  taskId: string;
  title: string;
  status: Status;
  reverted: boolean;
  merged: boolean;
  executor: string | null;
  durationSeconds: number | null;
  deviation: boolean;
  evidencePurged: boolean;
  statusChangedAt: number;
  localDate: string; // YYYY-MM-DD in local timezone
}

export interface TaskListArgs {
  projectId: string;
  query?: string;
  statusFilter?: StatusFilter;
  cursor?: string;
  limit?: number;
  timeZone?: string;
}

export interface TaskListResult {
  rows: TaskListRow[];
  nextCursor: string | null;
}

interface DecodedCursor {
  s: number;
  id: string;
  d: string;
}

function paramsDigest(projectId: string, query: string, statusFilter: StatusFilter): string {
  return hash(JSON.stringify({ projectId, query, statusFilter }));
}

function encodeCursor(statusChangedAt: number, id: string, digest: string): string {
  return Buffer.from(JSON.stringify({ s: statusChangedAt, id, d: digest }), 'utf8').toString(
    'base64url',
  );
}

function decodeCursor(raw: string, expectedDigest: string): { s: number; id: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new ApiError(400, 'invalid cursor');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ApiError(400, 'invalid cursor');
  }
  const c = parsed as Partial<DecodedCursor>;
  if (
    typeof c.s !== 'number' ||
    !Number.isFinite(c.s) ||
    typeof c.id !== 'string' ||
    !c.id ||
    typeof c.d !== 'string' ||
    c.d !== expectedDigest
  ) {
    throw new ApiError(400, 'invalid cursor');
  }
  return { s: c.s, id: c.id };
}

function escapeLike(q: string): string {
  return q.replace(/\\/g, '\\\\').replace(/%/g, '\\%').replace(/_/g, '\\_');
}

/** Formats epoch ms as YYYY-MM-DD in the given (or local) timezone (R22.4). */
export function formatLocalDate(epochMs: number, timeZone?: string): string {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    ...(timeZone ? { timeZone } : {}),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(new Date(epochMs));
}

function taskTitle(t: Task): string {
  if (t.title) return t.title;
  return [...t.goal].slice(0, 80).join('');
}

function matchesStatusFilter(
  task: Task,
  filter: StatusFilter,
  entries: readonly MergeEntrySnapshot[],
  ctx: ReturnType<typeof buildNeedsYouContext>['ctx'],
): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'in_progress':
      return inProgress(task, ctx);
    case 'needs_you':
      return needsYou(task, ctx);
    case 'done':
      return task.status === 'DONE';
    case 'done_unmerged':
      return (
        task.status === 'DONE' &&
        !entries.some((e) => e.state === 'merged' || e.state === 'reverted')
      );
    case 'merged':
      return (
        task.status === 'DONE' &&
        entries.some((e) => e.state === 'merged' || e.state === 'reverted')
      );
    case 'failed':
      return task.status === 'FAILED';
    case 'cancelled':
      return task.status === 'CANCELLED';
  }
}

/**
 * Executes a callback inside a read-only SQLite transaction (no writes allowed).
 */
function readOnlyTx<T>(store: Store, fn: () => T): T {
  if (store.inTransaction) return fn();
  store.db.exec('BEGIN DEFERRED');
  try {
    const res = fn();
    store.db.exec('COMMIT');
    return res;
  } catch (err) {
    try {
      store.db.exec('ROLLBACK');
    } catch {
      // Ignore rollback errors if transaction already aborted.
    }
    throw err;
  }
}

/**
 * Paginated, searchable, filterable read-only task list (design §17, R22.1–R22.4, R22.9–R22.10,
 * Properties 61 & 62).
 */
export function tasksList(store: Store, principal: Principal, args: TaskListArgs): TaskListResult {
  if (typeof args.projectId !== 'string' || !args.projectId.trim()) {
    throw new ApiError(400, 'projectId required');
  }
  const projectId = args.projectId;
  projectAccess(principal, projectId);

  const statusFilter: StatusFilter = args.statusFilter ?? 'all';
  if (!VALID_FILTERS.has(statusFilter)) {
    throw new ApiError(400, 'invalid statusFilter');
  }

  const limit = args.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new ApiError(400, 'limit must be an integer between 1 and 100');
  }

  const query = typeof args.query === 'string' ? args.query : '';
  const digest = paramsDigest(projectId, query, statusFilter);
  const cursorObj =
    typeof args.cursor === 'string' && args.cursor.length > 0
      ? decodeCursor(args.cursor, digest)
      : null;

  return readOnlyTx(store, () => {
    // 1. Optional text search: >=3 code points -> FTS5 trigram phrase + LIKE recheck; <3 -> LIKE only
    let matchedTaskIds: Set<string> | null = null;
    const cpCount = [...query].length;
    if (cpCount > 0) {
      const likePattern = `%${escapeLike(query)}%`;
      if (cpCount >= 3) {
        const ftsPhrase = '"' + query.replace(/"/g, '""') + '"';
        const rows = store.db
          .prepare(
            `SELECT task_id FROM task_search
              WHERE project_id = ?
                AND task_search MATCH ?
                AND (title LIKE ? ESCAPE '\\' OR contract_text LIKE ? ESCAPE '\\')`,
          )
          .all(projectId, ftsPhrase, likePattern, likePattern) as { task_id: string }[];
        matchedTaskIds = new Set(rows.map((r) => String(r.task_id)));
      } else {
        const rows = store.db
          .prepare(
            `SELECT task_id FROM task_search
              WHERE project_id = ?
                AND (title LIKE ? ESCAPE '\\' OR contract_text LIKE ? ESCAPE '\\')`,
          )
          .all(projectId, likePattern, likePattern) as { task_id: string }[];
        matchedTaskIds = new Set(rows.map((r) => String(r.task_id)));
      }
      if (matchedTaskIds.size === 0) {
        return { rows: [], nextCursor: null };
      }
    }

    // 2. Fetch project tasks ordered by (coalesce(status_changed_at, 0) DESC, id DESC) with keyset cursor
    const rawTasks = (
      cursorObj
        ? store.db
            .prepare(
              `SELECT id, doc, coalesce(status_changed_at, 0) AS sca
                 FROM tasks
                WHERE project_id = ?
                  AND (coalesce(status_changed_at, 0) < ?
                       OR (coalesce(status_changed_at, 0) = ? AND id < ?))
                ORDER BY sca DESC, id DESC`,
            )
            .all(projectId, cursorObj.s, cursorObj.s, cursorObj.id)
        : store.db
            .prepare(
              `SELECT id, doc, coalesce(status_changed_at, 0) AS sca
                 FROM tasks
                WHERE project_id = ?
                ORDER BY sca DESC, id DESC`,
            )
            .all(projectId)
    ) as { id: string; doc: string; sca: number }[];

    if (rawTasks.length === 0) {
      return { rows: [], nextCursor: null };
    }

    const allowedTaskIds = principal.taskIds ? new Set(principal.taskIds) : null;
    const { ctx } = buildNeedsYouContext(store);

    // Pre-index attempts, metrics, and purged evidence for tasks in this project
    const attemptsByTask = new Map<string, Attempt[]>();
    for (const a of store.all<Attempt>('attempts')) {
      const list = attemptsByTask.get(a.taskId) ?? [];
      list.push(a);
      attemptsByTask.set(a.taskId, list);
    }

    const metricsByTask = new Map<string, TaskMetrics>();
    for (const m of store.all<TaskMetrics>('task_metrics')) {
      if (m.projectId === projectId) metricsByTask.set(m.id, m);
    }

    const purgedTaskIds = new Set<string>();
    for (const c of store.all<CheckRun>('checks')) {
      if (c.purgedAt != null) purgedTaskIds.add(c.taskId);
    }
    for (const r of store.all<Review>('reviews')) {
      if (r.purgedAt != null) purgedTaskIds.add(r.taskId);
    }
    for (const c of store.all<Candidate & { purgedAt?: number | null }>('candidates')) {
      if (c.purgedAt != null) purgedTaskIds.add(c.taskId);
    }

    const rows: TaskListRow[] = [];
    let hasMore = false;

    for (const raw of rawTasks) {
      const taskId = String(raw.id);
      if (allowedTaskIds && !allowedTaskIds.has(taskId)) continue;
      if (matchedTaskIds && !matchedTaskIds.has(taskId)) continue;

      const task = JSON.parse(String(raw.doc)) as Task;
      const entries = ctx.mergeEntriesByTask?.get(taskId) ?? [];
      if (!matchesStatusFilter(task, statusFilter, entries, ctx)) continue;

      if (rows.length >= limit) {
        hasMore = true;
        break;
      }

      const statusChangedAt = Number(raw.sca);
      const taskAttempts = (attemptsByTask.get(taskId) ?? []).sort(
        (a, b) => a.startedAt - b.startedAt,
      );
      const devAttempts = taskAttempts.filter(
        (a) => a.phase === 'PLAN' || a.phase === 'IMPLEMENT' || a.phase === 'REPAIR',
      );
      const lastDev = devAttempts.at(-1) ?? taskAttempts.at(-1) ?? null;
      const executor = lastDev ? lastDev.driver.name : null;

      const metric = metricsByTask.get(taskId);
      const durationSeconds = metric
        ? metric.totalSeconds
        : !terminal.has(task.status)
          ? Math.round((task.spentMs ?? 0) / 1000)
          : task.spentMs != null
            ? Math.round(task.spentMs / 1000)
            : null;

      const facts = collectReportFacts(store, taskId, false);
      const deviation = facts ? hasReportDeviation(facts) : false;

      const merging = entries.find(
        (e) =>
          e.pushStatus === 'pushing' ||
          !['failed', 'cancelled', 'merged', 'reverted'].includes(e.state),
      );
      const progress = taskProgress(
        store,
        task,
        merging?.pushStatus === 'pushing' ? 'pushing' : merging?.state,
        taskAttempts,
      );
      rows.push({
        ...(progress ? { progress: progress.summary } : {}),
        taskId,
        title: taskTitle(task),
        status: task.status,
        merged: entries.some((e) => e.state === 'merged'),
        reverted: entries.some((e) => e.state === 'reverted'),
        executor,
        durationSeconds,
        deviation,
        evidencePurged: purgedTaskIds.has(taskId),
        statusChangedAt,
        localDate: formatLocalDate(statusChangedAt, args.timeZone),
      });
    }

    const last = rows.at(-1);
    const nextCursor =
      hasMore && last ? encodeCursor(last.statusChangedAt, last.taskId, digest) : null;

    return { rows, nextCursor };
  });
}

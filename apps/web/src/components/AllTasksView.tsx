import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { cx } from '../cx';
import type { Status } from '../types';
import { ErrorLine } from './Message';
import s from './AllTasksView.module.css';

export type TaskStatusFilter =
  | 'all'
  | 'in_progress'
  | 'needs_you'
  | 'done_unmerged'
  | 'merged'
  | 'failed'
  | 'cancelled';

export interface TaskListRow {
  taskId: string;
  title: string;
  status: Status;
  reverted: boolean;
  executor: string | null;
  durationSeconds: number | null;
  deviation: boolean;
  evidencePurged: boolean;
  statusChangedAt: number;
  localDate: string;
  merged?: boolean;
}

export interface TasksListResponse {
  rows: TaskListRow[];
  nextCursor: string | null;
}

export interface AllTasksViewProps {
  projectId: string;
  projectName?: string;
  initialFilter?: TaskStatusFilter;
  onBack?: () => void;
  onOpenDraft: (taskId: string) => void;
  onOpenRunning: (taskId: string) => void;
  onOpenReport: (taskId: string) => void;
}

export const STATUS_FILTERS: { id: TaskStatusFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'in_progress', label: '进行中' },
  { id: 'needs_you', label: '需要你' },
  { id: 'done_unmerged', label: '已完成待合并' },
  { id: 'merged', label: '已合并' },
  { id: 'failed', label: '失败' },
  { id: 'cancelled', label: '已取消' },
];

const TERMINAL_STATUSES: ReadonlySet<Status> = new Set(['DONE', 'FAILED', 'CANCELLED']);

function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return '未开始';
  const clamped = Math.max(0, Math.round(seconds));
  if (clamped < 60) return `${clamped} 秒`;
  const minutes = Math.floor(clamped / 60);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem > 0 ? `${hours} 小时 ${rem} 分` : `${hours} 小时`;
}

function statusBadge(
  row: TaskListRow,
  activeFilter: TaskStatusFilter,
): { label: string; tone: string } {
  if (row.reverted) return { label: '已合并 · 已撤销', tone: s.statusMerged };
  if (row.status === 'DONE') {
    if (row.merged || activeFilter === 'merged') {
      return { label: '已合并', tone: s.statusMerged };
    }
    return { label: '已完成待合并', tone: s.statusDone };
  }
  if (row.status === 'FAILED') return { label: '失败', tone: s.statusFailed };
  if (row.status === 'CANCELLED') return { label: '已取消', tone: '' };
  if (row.status === 'DRAFT') return { label: '草稿', tone: s.statusNeed };
  if (row.status === 'WAITING_INPUT') return { label: '需要你', tone: s.statusNeed };
  if (row.status === 'PAUSED') return { label: '已暂停', tone: s.statusNeed };
  if (row.status === 'QUEUED') return { label: '排队中', tone: s.statusRun };
  return { label: '进行中', tone: s.statusRun };
}

function localDateKey(offsetDays = 0): string {
  const d = new Date(Date.now() - offsetDays * 86_400_000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDateGroup(localDate: string): string {
  if (localDate === localDateKey(0)) return `今天 · ${localDate}`;
  if (localDate === localDateKey(1)) return `昨天 · ${localDate}`;
  return localDate;
}

/**
 * Read-only All Tasks List view (Task 29.8, R22.1-R22.10).
 * Supports search, 7 status filters, localDate grouping, pagination, and in-page routing.
 */
export function AllTasksView({
  projectId,
  projectName,
  initialFilter = 'all',
  onBack,
  onOpenDraft,
  onOpenRunning,
  onOpenReport,
}: AllTasksViewProps) {
  const [filter, setFilter] = useState<TaskStatusFilter>(initialFilter);
  const [inputQuery, setInputQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [rows, setRows] = useState<TaskListRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reqSeq = useRef(0);

  useEffect(() => {
    setFilter(initialFilter);
  }, [initialFilter]);

  useEffect(() => {
    const trimmed = inputQuery.trim();
    if (trimmed === appliedQuery) return;
    const timer = setTimeout(() => setAppliedQuery(trimmed), 120);
    return () => clearTimeout(timer);
  }, [inputQuery, appliedQuery]);

  const fetchPage = useCallback(
    async (cursor: string | null, append: boolean) => {
      const seq = ++reqSeq.current;
      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const params: Record<string, unknown> = {
          projectId,
          statusFilter: filter,
        };
        if (appliedQuery) params.query = appliedQuery;
        if (cursor) params.cursor = cursor;
        const res = await api<TasksListResponse>('tasks_list', params);
        if (seq !== reqSeq.current) return;
        const pageRows = Array.isArray(res?.rows) ? res.rows : [];
        setRows((prev) => (append ? [...prev, ...pageRows] : pageRows));
        setNextCursor(res?.nextCursor ?? null);
      } catch (e) {
        if (seq !== reqSeq.current) return;
        setError(e instanceof Error ? e.message : '加载任务列表失败');
      } finally {
        if (seq === reqSeq.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [projectId, filter, appliedQuery],
  );

  useEffect(() => {
    void fetchPage(null, false);
  }, [fetchPage]);

  const groups = useMemo(() => {
    const out: { date: string; items: TaskListRow[] }[] = [];
    for (const row of rows) {
      const last = out[out.length - 1];
      if (!last || last.date !== row.localDate) {
        out.push({ date: row.localDate, items: [row] });
      } else {
        last.items.push(row);
      }
    }
    return out;
  }, [rows]);

  const handleOpenRow = (row: TaskListRow) => {
    if (row.status === 'DRAFT') {
      onOpenDraft(row.taskId);
      return;
    }
    if (TERMINAL_STATUSES.has(row.status)) {
      onOpenReport(row.taskId);
      return;
    }
    onOpenRunning(row.taskId);
  };

  return (
    <section className={s.root} aria-label="全部任务">
      {onBack && (
        <button type="button" className={s.back} onClick={onBack}>
          ← 今天
        </button>
      )}
      <div className={s.head}>
        <h1>全部任务</h1>
        <p className={s.sub}>
          {projectName
            ? `项目 ${projectName} 的所有任务，包括已经结束的。这里只看不改。`
            : '当前项目的所有任务，包括已经结束的。这里只看不改。'}
        </p>
      </div>

      <label className={s.search}>
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="#9E9E9E"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="m20 20-3.5-3.5" />
        </svg>
        <input
          type="search"
          autoComplete="off"
          value={inputQuery}
          onChange={(e) => setInputQuery(e.target.value)}
          placeholder="搜标题或契约内容，例如 登录、导出、src/auth"
          aria-label="搜索任务"
        />
      </label>

      <div className={s.chips} role="group" aria-label="按状态筛选">
        {STATUS_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            className={s.chip}
            aria-pressed={filter === f.id}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
          </button>
        ))}
      </div>

      <ErrorLine text={error} />

      <div aria-live="polite">
        {loading && !rows.length ? (
          <div className={s.empty}>正在加载任务…</div>
        ) : !rows.length ? (
          <div className={s.empty}>没有符合条件的任务。</div>
        ) : (
          groups.map((group) => (
            <div key={group.date} data-date-group={group.date}>
              <h2 className={s.groupTitle}>{formatDateGroup(group.date)}</h2>
              <ul className={s.list}>
                {group.items.map((row) => {
                  const badge = statusBadge(row, filter);
                  return (
                    <li key={row.taskId} className={s.item}>
                      <button type="button" className={s.row} onClick={() => handleOpenRow(row)}>
                        <span className={cx(s.status, badge.tone)}>{badge.label}</span>
                        <div className={s.main}>
                          <div className={s.titleRow}>
                            <b className={s.title}>{row.title}</b>
                            {row.deviation && <span className={s.tagWarn}>有偏差</span>}
                            {row.evidencePurged && (
                              <span className={s.tagMuted}>证据已过期清除</span>
                            )}
                          </div>
                          <div className={s.meta}>
                            {row.executor ?? '未分配'} · {formatDuration(row.durationSeconds)}
                          </div>
                        </div>
                        <span className={s.arrow} aria-hidden="true">
                          ›
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))
        )}
      </div>

      {nextCursor && (
        <button
          type="button"
          className={s.more}
          disabled={loadingMore}
          onClick={() => void fetchPage(nextCursor, true)}
        >
          {loadingMore ? '正在加载…' : '加载更早的任务'}
        </button>
      )}
    </section>
  );
}

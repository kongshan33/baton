import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from '../api';
import { cx } from '../cx';
import { tr as trStatic, useI18n, type Locale } from '../i18n';
import type { Status } from '../types';
import { TaskStats } from './TaskStats';
import { ErrorLine } from './Message';
import b from '../styles/button.module.css';
import s from './AllTasksView.module.css';
import { Empty } from './Empty';
import { PageHeader } from './PageHeader';
import { Skeleton } from './Skeleton';

export type TaskStatusFilter =
  | 'all'
  | 'in_progress'
  | 'needs_you'
  | 'done'
  | 'done_unmerged'
  | 'merged'
  | 'failed'
  | 'cancelled';

export interface TaskListRow {
  progress?: string;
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
  savedResults?: ReactNode;
  onAccessDenied?: () => void;
  initialFilter?: TaskStatusFilter;
  onFilterChange?: (filter: TaskStatusFilter) => void;
  onOpenDraft: (taskId: string) => void;
  onOpenRunning: (taskId: string) => void;
  onOpenReport: (taskId: string) => void;
}

export const STATUS_FILTERS: { id: TaskStatusFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'in_progress', label: '进行中' },
  { id: 'needs_you', label: '需要你' },
  { id: 'done', label: '已完成' },
  { id: 'done_unmerged', label: '已完成待合并' },
  { id: 'merged', label: '已合并' },
  { id: 'failed', label: '失败' },
  { id: 'cancelled', label: '已取消' },
];

const STATUS_FILTER_EN: Record<TaskStatusFilter, string> = {
  all: 'All',
  in_progress: 'In Progress',
  needs_you: 'Needs You',
  done: 'Done',
  done_unmerged: 'Done (Unmerged)',
  merged: 'Merged',
  failed: 'Failed',
  cancelled: 'Cancelled',
};

const TERMINAL_STATUSES: ReadonlySet<Status> = new Set(['DONE', 'FAILED', 'CANCELLED']);

function formatDuration(seconds: number | null, locale: Locale): string {
  if (seconds === null || !Number.isFinite(seconds))
    return trStatic('未开始', 'Not started', locale);
  const clamped = Math.max(0, Math.round(seconds));
  if (clamped < 60) return trStatic(`${clamped} 秒`, `${clamped}s`, locale);
  const minutes = Math.floor(clamped / 60);
  if (minutes < 60) return trStatic(`${minutes} 分钟`, `${minutes}m`, locale);
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem > 0
    ? trStatic(`${hours} 小时 ${rem} 分`, `${hours}h ${rem}m`, locale)
    : trStatic(`${hours} 小时`, `${hours}h`, locale);
}

function statusBadge(
  row: TaskListRow,
  activeFilter: TaskStatusFilter,
  locale: Locale,
): { label: string; tone: string } {
  if (row.reverted)
    return {
      label: trStatic('已合并 · 已撤销', 'Merged · Reverted', locale),
      tone: s.statusMerged,
    };
  if (row.status === 'DONE') {
    if (row.merged || activeFilter === 'merged') {
      return { label: trStatic('已合并', 'Merged', locale), tone: s.statusMerged };
    }
    return { label: trStatic('已完成待合并', 'Done (Unmerged)', locale), tone: s.statusDone };
  }
  if (row.status === 'FAILED')
    return { label: trStatic('失败', 'Failed', locale), tone: s.statusFailed };
  if (row.status === 'CANCELLED')
    return { label: trStatic('已取消', 'Cancelled', locale), tone: s.statusFailed };
  if (row.status === 'DRAFT') return { label: trStatic('草稿', 'Draft', locale), tone: '' };
  if (row.status === 'WAITING_INPUT')
    return { label: trStatic('需要你', 'Needs You', locale), tone: s.statusNeed };
  if (row.status === 'PAUSED') return { label: trStatic('已暂停', 'Paused', locale), tone: '' };
  if (row.status === 'QUEUED')
    return { label: trStatic('排队中', 'Queued', locale), tone: s.statusRun };
  return { label: trStatic('进行中', 'In Progress', locale), tone: s.statusRun };
}

function localDateKey(offsetDays = 0): string {
  const d = new Date(Date.now() - offsetDays * 86_400_000);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatDateGroup(localDate: string, locale: Locale): string {
  if (localDate === localDateKey(0)) return `${trStatic('今天', 'Today', locale)} · ${localDate}`;
  if (localDate === localDateKey(1))
    return `${trStatic('昨天', 'Yesterday', locale)} · ${localDate}`;
  return localDate;
}

/**
 * Read-only All Tasks List view (Task 29.8, R22.1-R22.10).
 * Supports search, 7 status filters, localDate grouping, pagination, and in-page routing.
 */
export function AllTasksView({
  projectId,
  projectName,
  savedResults,
  onAccessDenied,
  initialFilter = 'all',
  onFilterChange,
  onOpenDraft,
  onOpenRunning,
  onOpenReport,
}: AllTasksViewProps) {
  const { locale, isEn, tr } = useI18n();
  const [filter, setFilter] = useState<TaskStatusFilter>(initialFilter);
  const [inputQuery, setInputQuery] = useState('');
  const [appliedQuery, setAppliedQuery] = useState('');
  const [rows, setRows] = useState<TaskListRow[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const reqSeq = useRef(0);
  const accessDenied = useRef(onAccessDenied);
  accessDenied.current = onAccessDenied;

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
        setDenied(false);
        const pageRows = Array.isArray(res?.rows) ? res.rows : [];
        setRows((prev) => (append ? [...prev, ...pageRows] : pageRows));
        setNextCursor(res?.nextCursor ?? null);
      } catch (e) {
        if (seq !== reqSeq.current) return;
        if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
          setRows([]);
          setNextCursor(null);
          setDenied(true);
          accessDenied.current?.();
        }
        setError(
          e instanceof Error ? e.message : tr('加载任务列表失败', 'Failed to load task list'),
        );
      } finally {
        if (seq === reqSeq.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [projectId, filter, appliedQuery, tr],
  );

  useEffect(() => {
    void fetchPage(null, false);
    return () => {
      reqSeq.current++;
    };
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
    <section className={s.root} aria-label={tr('全部任务', 'All Tasks')}>
      <PageHeader
        inTopBar
        title={[tr('全部任务', 'All Tasks'), projectName].filter(Boolean).join(' · ')}
      />
      {!denied && savedResults}

      <label className={s.search}>
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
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
          placeholder={tr('搜索标题或契约', 'Search titles or contracts')}
          aria-label={tr('搜索任务', 'Search tasks')}
        />
      </label>

      <div className={s.chips} role="group" aria-label={tr('按状态筛选', 'Filter by status')}>
        {STATUS_FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            className={b.filter}
            aria-pressed={filter === f.id}
            onClick={() => {
              setFilter(f.id);
              onFilterChange?.(f.id);
            }}
          >
            {isEn ? STATUS_FILTER_EN[f.id] : f.label}
          </button>
        ))}
      </div>

      <ErrorLine text={error} />

      <div aria-live="polite">
        {loading && !rows.length ? (
          <Skeleton rows={4} label={tr('正在加载任务…', 'Loading tasks…')} />
        ) : error && !rows.length ? (
          <button type="button" className={b.secondary} onClick={() => void fetchPage(null, false)}>
            {tr('重新加载任务', 'Reload tasks')}
          </button>
        ) : !rows.length ? (
          <Empty className={s.empty} role="status">
            {tr('没有符合条件的任务。', 'No matching tasks.')}
          </Empty>
        ) : (
          groups.map((group) => (
            <div key={group.date} data-date-group={group.date}>
              <h2 className={s.groupTitle}>{formatDateGroup(group.date, locale)}</h2>
              <ul className={s.list}>
                {group.items.map((row) => {
                  const badge = statusBadge(row, filter, locale);
                  return (
                    <li key={row.taskId} className={s.item}>
                      <button type="button" className={s.row} onClick={() => handleOpenRow(row)}>
                        <span className={cx(s.status, badge.tone)}>{badge.label}</span>
                        <div className={s.main}>
                          <div className={s.titleRow}>
                            <b className={s.title}>{row.title}</b>
                            {row.deviation && (
                              <span className={s.tagWarn}>{tr('有偏差', 'Deviation')}</span>
                            )}
                            {row.evidencePurged && (
                              <span className={s.tagMuted}>
                                {tr('证据已过期清除', 'Evidence purged')}
                              </span>
                            )}
                          </div>
                          <div className={s.meta}>
                            {row.progress ?? row.executor ?? tr('未分配', 'Unassigned')} ·{' '}
                            {formatDuration(row.durationSeconds, locale)}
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
          disabled={loading || loadingMore}
          onClick={() => void fetchPage(nextCursor, true)}
        >
          {loadingMore ? tr('正在加载…', 'Loading…') : tr('加载更早的任务', 'Load older tasks')}
        </button>
      )}
      {!denied && <TaskStats projectId={projectId} />}
    </section>
  );
}

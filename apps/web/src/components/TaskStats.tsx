import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { useI18n } from '../i18n';
import b from '../styles/button.module.css';
import s from './AllTasksView.module.css';

interface StatsSnapshot {
  projectId: string;
  from: number;
  to: number;
  terminalTasks: number;
  done: number;
  failed: number;
  interventions: { total: number; perDoneTask: number | 'unknown' };
  totalSeconds: { sum: number; median: number | 'unknown'; unknown: number };
  successRate: number | 'unknown';
  failedByKind: Record<string, number>;
  falseBlockRate: { rate: number | null };
  reviewMissRate: { rate: number | null };
  waiverUsage: { rate: number | null };
  escapedDefects: { rate: number | null };
  greenSampling: { selected: number; completed: number };
}

function csvHref(stats: StatsSnapshot) {
  const columns = {
    project: stats.projectId,
    from: new Date(stats.from).toISOString(),
    to: new Date(stats.to).toISOString(),
    terminal: stats.terminalTasks,
    done: stats.done,
    failed: stats.failed,
    success_rate: stats.successRate,
    interventions: stats.interventions.total,
    interventions_per_done: stats.interventions.perDoneTask,
    total_seconds: stats.totalSeconds.sum,
    median_seconds: stats.totalSeconds.median,
    unknown_durations: stats.totalSeconds.unknown,
    failures_by_kind: JSON.stringify(stats.failedByKind),
    false_block: JSON.stringify(stats.falseBlockRate),
    review_miss: JSON.stringify(stats.reviewMissRate),
    waivers: JSON.stringify(stats.waiverUsage),
    escaped_defects: JSON.stringify(stats.escapedDefects),
    green_sampling: JSON.stringify(stats.greenSampling),
  };
  const cells = Object.values(columns).map((value) => {
    const cell = String(value);
    const safe = /^\s*[=+@-]|^[\t\r\n]/.test(cell) ? "'" + cell : cell;
    return '"' + safe.replaceAll('"', '""') + '"';
  });
  const csv = [Object.keys(columns).join(','), cells.join(','), ''].join('\r\n');
  return 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
}

export function TaskStats({ projectId }: { projectId: string }) {
  const { tr, locale } = useI18n();
  const [days, setDays] = useState(30);
  const stats = useQuery({
    queryKey: ['task-stats', projectId, days],
    queryFn: () => {
      const to = new Date();
      const from = new Date(to);
      from.setHours(0, 0, 0, 0);
      from.setDate(from.getDate() - days + 1);
      return api<StatsSnapshot>('stats_export', {
        projectId,
        from: from.toISOString(),
        to: to.toISOString(),
      });
    },
  });
  const data = stats.data;
  const unknown = tr('未知', 'Unknown');
  const summary = tr(`近 ${days} 天`, `Last ${days} days`);
  const format = (value: number | 'unknown') =>
    value === 'unknown' ? unknown : value.toLocaleString(locale, { maximumFractionDigits: 1 });
  const failures = Object.entries(data?.failedByKind ?? {}).sort((a, b) => b[1] - a[1]);
  return (
    <details
      className={s.stats}
      onToggle={(event) => {
        const panel = event.currentTarget;
        if (!panel.open) return;
        // The panel opens below the last task, often at the viewport edge.
        const motion = panel.getAnimations?.({ subtree: true }) ?? [];
        void Promise.allSettled(motion.map((animation) => animation.finished)).then(() => {
          if (panel.open && panel.isConnected) panel.scrollIntoView?.({ block: 'nearest' });
        });
      }}
    >
      <summary>
        <svg
          width="18"
          height="18"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M3 3v14h14M7 13V9m4 4V4m4 9V7" />
        </svg>
        <span className={s.statsLabel}>
          <strong>{tr('统计与导出 CSV', 'Statistics and CSV export')}</strong>
          <span>
            {summary}
            {data && tr(` · 交付 ${data.done}`, ` · ${data.done} delivered`)}
          </span>
        </span>
        <svg
          className={s.chevron}
          width="18"
          height="18"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m5 7.5 5 5 5-5" />
        </svg>
      </summary>
      <div className={s.statsBody}>
        <div className={s.statsActions}>
          <div role="group" aria-label={tr('统计时间范围', 'Statistics period')}>
            {[7, 30, 90].map((n) => (
              <button
                key={n}
                type="button"
                className={s.period}
                aria-pressed={days === n}
                onClick={() => setDays(n)}
              >
                {tr(`${n} 天`, `${n} days`)}
              </button>
            ))}
          </div>
          {data && (
            <a
              className={b.secondaryCompact}
              download={`baton-stats-${days}d.csv`}
              href={csvHref(data)}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M10 2v10m-4-4 4 4 4-4M3 13v3a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3" />
              </svg>
              {tr('导出 CSV', 'Export CSV')}
            </a>
          )}
        </div>
        {stats.isError && (
          <p role="alert">
            {stats.error.message}{' '}
            <button
              type="button"
              className={b.secondaryCompact}
              onClick={() => void stats.refetch()}
            >
              {tr('重试', 'Retry')}
            </button>
          </p>
        )}
        {stats.isPending && <p role="status">{tr('正在加载统计…', 'Loading statistics…')}</p>}
        {data && (
          <>
            <dl className={s.metrics}>
              <div>
                <dt>{tr('交付', 'Delivered')}</dt>
                <dd>
                  {data.done}
                  <small>{tr(`失败 ${data.failed}`, `${data.failed} failed`)}</small>
                </dd>
              </div>
              <div>
                <dt>{tr('成功率', 'Success rate')}</dt>
                <dd>
                  {data.successRate === 'unknown'
                    ? unknown
                    : data.successRate.toLocaleString(locale, {
                        style: 'percent',
                        maximumFractionDigits: 1,
                      })}
                  <small>
                    {data.done} / {data.terminalTasks}
                  </small>
                </dd>
              </div>
              <div>
                <dt>{tr('平均介入', 'Average interventions')}</dt>
                <dd>
                  {format(data.interventions.perDoneTask)}
                  <small>{tr('每个交付任务', 'Per delivered task')}</small>
                </dd>
              </div>
              <div>
                <dt>{tr('中位耗时', 'Median duration')}</dt>
                <dd>
                  {data.totalSeconds.median === 'unknown'
                    ? unknown
                    : tr(
                        `${format(data.totalSeconds.median)} 秒`,
                        `${format(data.totalSeconds.median)} s`,
                      )}
                  <small>
                    {tr(
                      `${data.totalSeconds.unknown} 项耗时未知`,
                      `${data.totalSeconds.unknown} unknown durations`,
                    )}
                  </small>
                </dd>
              </div>
            </dl>
            {failures.length > 0 && (
              <div aria-label={tr('失败原因', 'Failure reasons')} role="group">
                {failures.map(([kind, count]) => (
                  <div className={s.failure} key={kind}>
                    <span>{kind === 'unknown' ? unknown : kind}</span>
                    <meter min={0} max={data.failed} value={count} aria-label={kind} />
                    <span>{count}</span>
                  </div>
                ))}
              </div>
            )}
            <p className={s.meta}>
              {tr(
                '按任务结束时间统计。成功率为交付数除以交付与失败之和，耗时未知的任务不计入中位数。',
                'Grouped by finish time. Success rate is delivered divided by delivered plus failed. The median excludes unknown durations.',
              )}
            </p>
          </>
        )}
      </div>
    </details>
  );
}

import { useArrivals } from '../hooks/useArrivals';
import m from '../styles/motion.module.css';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import { allTasksUrl, phaseLabel, stateLabel, taskUrl, type Row } from '../model';
import type { TodayProcessing } from '../types';
import { Empty } from './Empty';
import sec from './Section.module.css';
import t from './TaskList.module.css';
import s from './TodaySections.module.css';

/** The work can outlive its task status while merging or while awaiting a confirmed stop. */
export function ProcessingRow({
  row,
  disabled,
  onProcessing,
}: {
  row: TodayProcessing;
  disabled?: boolean;
  onProcessing: (item: TodayProcessing) => void;
}) {
  const { tr, locale } = useI18n();
  const waiting = row.stopPending || row.status === 'QUEUED';
  function progress() {
    if (row.stopPending) return tr('等待停写', 'Awaiting stop');
    if (row.mergeEntryId) return tr('合并队列', 'Merge queue');
    if (row.status !== 'RUNNING') return stateLabel(row.status, locale);
    if (row.phase === 'VERIFY') return tr('检查中', 'Checking');
    return phaseLabel(row.phase, locale);
  }
  return (
    <li className={s.row}>
      <svg
        aria-hidden="true"
        viewBox="0 0 20 20"
        className={!waiting && row.status === 'RUNNING' ? s.processing : undefined}
      >
        {waiting ? (
          <>
            <circle cx="10" cy="10" r="8" />
            <path d="M10 5v5l3 2" />
          </>
        ) : (
          <path d="M10 2a8 8 0 0 1 0 16M5 16a8 8 0 0 1-3-6" />
        )}
      </svg>
      <div className={s.entry}>
        <div className={s.content}>
          <strong>{row.title}</strong>
          {row.summary !== row.title && <p>{row.summary}</p>}
        </div>
        <button
          type="button"
          disabled={disabled}
          className={s.open}
          onClick={() => onProcessing(row)}
        >
          {progress()}
        </button>
      </div>
    </li>
  );
}

const taskId = (row: Row) => row.task.id;
interface Props {
  rows: Row[] | null;
  projectId: string;
  onOpenAllTasks?: () => void;
  onOpenTask?: (taskId: string) => void;
}
export function RunningTasks({ rows, projectId, onOpenAllTasks, onOpenTask }: Props) {
  const { tr } = useI18n();
  const added = useArrivals(rows, taskId);
  return (
    <section className={sec.block} aria-labelledby="h-run">
      <div className={sec.head}>
        <h2 id="h-run" className={sec.title}>
          {tr('进行中', 'In Progress')}
        </h2>
        <span className={sec.sub}>
          {rows ? tr(`${rows.length} 个任务`, `${rows.length} tasks`) : ''}
        </span>
        <a
          className={sec.all}
          href={allTasksUrl(projectId)}
          onClick={
            onOpenAllTasks
              ? (e) => {
                  e.preventDefault();
                  onOpenAllTasks();
                }
              : undefined
          }
        >
          {tr('全部任务 →', 'All tasks →')}
        </a>
      </div>
      <ul className={t.tasks}>
        {rows && !rows.length && (
          <Empty as="li">{tr('没有进行中的任务。', 'No tasks in progress.')}</Empty>
        )}
        {rows?.map((r) => (
          <li key={r.task.id} className={cx(t.task, added.has(r.task.id) && m.arrival)}>
            <a
              className={t.row}
              href={taskUrl(projectId, r.task)}
              onClick={
                onOpenTask
                  ? (e) => {
                      e.preventDefault();
                      onOpenTask(r.task.id);
                    }
                  : undefined
              }
            >
              <span className={t.title}>{r.task.goal}</span>
              <span className={t.time}>
                {tr(`累计执行 ${r.minutes} 分钟`, `${r.minutes} min elapsed`)}
              </span>
              <span className={cx(t.meta, r.warn && t.warn)}>{r.description}</span>
              <span className={t.track} aria-hidden="true">
                {r.dots.map((dot, i) => (
                  <Step key={i} line={i > 0 ? r.lines[i] : null} dot={dot} />
                ))}
              </span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
function Step({ line, dot }: { line: boolean | null; dot: string }) {
  return (
    <>
      {line !== null && <i className={cx(t.ln, dot === 'cur' ? t.flow : line && t.done)} />}
      <span className={cx(t.dot, dot && t[dot])}>{dot === 'done' ? '✓' : ''}</span>
    </>
  );
}

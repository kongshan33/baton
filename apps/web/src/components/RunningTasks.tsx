import { useArrivals } from '../hooks/useArrivals';
import m from '../styles/motion.module.css';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import { allTasksUrl, taskUrl, type Row } from '../model';
import { Empty } from './Empty';
import sec from './Section.module.css';
import t from './TaskList.module.css';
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

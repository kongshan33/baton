import { cx } from '../cx';
import { allTasksUrl, taskUrl, type Row } from '../model';
import { Empty } from './Empty';
import sec from './Section.module.css';
import t from './TaskList.module.css';
interface Props {
  rows: Row[] | null;
  projectId: string;
  onOpenAllTasks?: () => void;
  onOpenTask?: (taskId: string) => void;
}
export function RunningTasks({ rows, projectId, onOpenAllTasks, onOpenTask }: Props) {
  return (
    <section className={sec.block} aria-labelledby="h-run">
      <div className={sec.head}>
        <h2 id="h-run" className={sec.title}>
          进行中
        </h2>
        <span className={sec.sub}>{rows ? rows.length + ' 个任务' : ''}</span>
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
          全部任务 →
        </a>
      </div>
      <ul className={t.tasks}>
        {rows && !rows.length && <Empty as="li">没有进行中的任务。</Empty>}
        {rows?.map((r) => (
          <li key={r.task.id} className={t.task}>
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
              <span className={t.time}>累计执行 {r.minutes} 分钟</span>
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
      {line !== null && <i className={cx(t.ln, line && t.done)} />}
      <span className={cx(t.dot, dot && t[dot])}>{dot === 'done' ? '✓' : ''}</span>
    </>
  );
}

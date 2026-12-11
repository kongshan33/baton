import { useEffect, useState, type RefObject } from 'react';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import { currentNeed, type Need } from '../model';
import b from '../styles/button.module.css';
import { Empty } from './Empty';
import d from './Deck.module.css';
import sec from './Section.module.css';
interface Props {
  needs: Need[] | null;
  projectId: string;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onOpenDraft?: (taskId: string) => void;
  onOpenTask?: (taskId: string) => void;
}
/** The "needs you" stack: one card at a time, "later" sends it to the back. */
export function NeedsYou({ needs, projectId, headingRef, onOpenDraft, onOpenTask }: Props) {
  const { tr } = useI18n();
  const [deferred, setDeferred] = useState<string[]>([]);
  const list = needs ?? [];
  const live = deferred.filter((id) => list.some((n) => n.id === id));
  useEffect(() => {
    if (live.length !== deferred.length) setDeferred(live);
  });
  const n = list.length;
  const card = currentNeed(list, live);
  return (
    <section className={sec.block} aria-labelledby="h-needs">
      <div className={sec.head}>
        <h2 id="h-needs" className={sec.title} tabIndex={-1} ref={headingRef}>
          {tr('需要你', 'Needs You')}
        </h2>
        <span className={cx(sec.count, needs && !n && sec.zero)}>{needs ? n : '…'}</span>
      </div>
      <div className={d.deck} aria-live="polite">
        {needs === null ? null : n === 0 ? (
          <Empty>
            <span className={d.tick}>✓</span>
            {tr('没有需要你处理的事项。', 'Nothing needs your attention.')}
          </Empty>
        ) : (
          card && (
            <>
              {Array.from({ length: Math.min(n - 1, 2) }, (_, k) => Math.min(n - 1, 2) - k).map(
                (i) => (
                  <div key={'layer' + i} className={cx(d.layer, i === 1 ? d.l1 : d.l2)} />
                ),
              )}
              <article className={d.card}>
                <div className={d.ct}>
                  <span className={d.kind}>{card.kind}</span>
                  <b className={d.title}>{card.task.goal}</b>
                  {n > 1 && (
                    <span className={d.more}>{tr(`还有 ${n - 1} 项`, `${n - 1} more`)}</span>
                  )}
                </div>
                <p className={d.text}>{card.text}</p>
                <div className={d.acts}>
                  <a
                    className={cx(b.primary, b.link)}
                    href={
                      '/?' +
                      new URLSearchParams({
                        project: projectId,
                        [card.task.status === 'DRAFT' ? 'draft' : 'running']: card.task.id,
                      })
                    }
                    onClick={
                      onOpenTask
                        ? (e) => {
                            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                            e.preventDefault();
                            onOpenTask(card.task.id);
                          }
                        : undefined
                    }
                  >
                    {tr('查看任务', 'View task')}
                  </a>
                  {onOpenDraft && card.task.status === 'DRAFT' && (
                    <button
                      type="button"
                      className={b.ghost}
                      onClick={() => onOpenDraft(card.task.id)}
                    >
                      {tr('打开草稿', 'Open draft')}
                    </button>
                  )}
                  {n > 1 && (
                    <button
                      type="button"
                      className={b.ghost}
                      onClick={() => setDeferred([...live.filter((id) => id !== card.id), card.id])}
                    >
                      {tr('稍后', 'Later')}
                    </button>
                  )}
                </div>
              </article>
            </>
          )
        )}
      </div>
    </section>
  );
}

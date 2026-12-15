import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { needId, useArrivals } from '../hooks/useArrivals';
import m from '../styles/motion.module.css';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import { currentNeed, needHref, needKindLabel } from '../model';
import b from '../styles/button.module.css';
import a from '../styles/alert.module.css';
import { Empty } from './Empty';
import { mergeNoticeText } from './mergeRecovery';
import d from './Deck.module.css';
import sec from './Section.module.css';
import type { NeedsYouItem, TodayDecision, TodayNeed, TodayViewControl } from '../types';
import { ErrorLine } from './Message';
import s from './TodaySections.module.css';

/** One card per object. Every request retains its own location and view revision. */
export function DecisionRow({
  row,
  disabled,
  onNeed,
  renderView,
}: {
  row: TodayDecision;
  disabled?: boolean;
  onNeed: (item: TodayNeed, href: string) => void;
  renderView?: (view: TodayViewControl) => ReactNode;
}) {
  const { tr, locale } = useI18n();
  const groupId = useId();
  const count = row.requests.length;
  return (
    <li className={s.row}>
      <span aria-hidden="true" className={a.warningIcon} />
      <div className={s.content}>
        {count > 1 && (
          <h3 id={groupId}>
            {row.title}
            <span className={s.count}>{tr(`${count} 条请求`, `${count} requests`)}</span>
          </h3>
        )}
        {row.requests.map((item, index) => {
          const label =
            item.retry?.action === 'retry_routing'
              ? tr('派工受阻', 'Dispatch blocked')
              : needKindLabel(item.kind, locale);
          const kind = label === item.kind ? tr('待处理', 'Action needed') : label;
          const text = mergeNoticeText(item);
          const title = count > 1 ? `${index + 1}. ${kind}` : row.title;
          const description = [text, row.summary, kind].find((value) => value && value !== title);
          const requestId = groupId + '-' + index;
          const href = needHref(item);
          return (
            <div key={item.itemId} className={cx(s.request, s.entry)}>
              <div id={requestId} className={s.content}>
                <strong>{title}</strong>
                {description && <p>{description}</p>}
              </div>
              <div className={s.actions}>
                {renderView?.(item.view)}
                <a
                  className={cx(b.secondary, b.link)}
                  href={disabled ? undefined : href}
                  aria-disabled={disabled || undefined}
                  aria-describedby={count > 1 ? groupId + ' ' + requestId : requestId}
                  onClick={(event) => {
                    if (disabled) return;
                    if (
                      event.metaKey ||
                      event.ctrlKey ||
                      event.shiftKey ||
                      event.altKey ||
                      event.button !== 0
                    )
                      return;
                    event.preventDefault();
                    onNeed(item, href);
                  }}
                >
                  {item.kind === 'review_split'
                    ? tr('核对拆分方案', 'Review split')
                    : tr('处理', 'Review')}
                </a>
              </div>
            </div>
          );
        })}
      </div>
    </li>
  );
}

interface Props {
  needs: NeedsYouItem[] | null;
  error: string | null;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onOpen: (item: NeedsYouItem, href: string) => void;
}
interface TopCard {
  item: NeedsYouItem;
  count: number;
}

interface Departure extends TopCard {
  reason: 'later' | 'removed';
}

/** The "needs you" stack: one card at a time, "later" sends it to the back. */
export function NeedsYou({ needs, error, headingRef, onOpen }: Props) {
  const { tr, locale } = useI18n();
  const [deferred, setDeferred] = useState<string[]>([]);
  const [leaving, setLeaving] = useState<Departure | null>(null);
  const previous = useRef<TopCard | null>(null);
  const added = useArrivals(needs, needId);
  const list = needs ?? [];
  const ids = new Set(list.map(needId));
  const live = deferred.filter((id) => ids.has(id));
  const n = list.length;
  const card = currentNeed(list, live);

  function depart(top: TopCard, reason: Departure['reason']) {
    if (window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches)
      setLeaving({ ...top, reason });
  }

  useLayoutEffect(() => {
    // Loading and resync are not removals. Keep local ordering across these gaps.
    if (!needs || error) {
      previous.current = null;
      setLeaving(null);
      return;
    }
    if (live.length !== deferred.length) setDeferred(live);
    const prior = previous.current;
    if (prior && !ids.has(prior.item.itemId)) depart(prior, 'removed');
    previous.current = card ? { item: card, count: n } : null;
  });

  // Keep the actual controls mounted for keyboard users. Only the inert copy departs.
  function renderCard(card: NeedsYouItem, n: number, Tag: 'article' | 'div') {
    return (
      <Tag className={d.card}>
        {Tag === 'article' && added.size > 0 && (
          <span
            key={added.values().next().value}
            aria-hidden="true"
            className={cx(d.highlight, m.attention)}
          />
        )}
        <div className={d.ct}>
          <span className={d.kind}>
            {card.retry?.action === 'retry_routing'
              ? tr('派工受阻', 'Dispatch blocked')
              : needKindLabel(card.kind, locale)}
          </span>
          <b className={d.title}>
            {card.taskTitle ?? (card.mergeBlock && card.taskId) ?? card.summary}
          </b>
          {n > 1 && <span className={d.more}>{tr(`还有 ${n - 1} 项`, `${n - 1} more`)}</span>}
        </div>
        {(card.taskTitle || card.mergeBlock) && (
          <p className={d.text}>
            {card.mergeBlock && card.projectName + ' · '}
            {mergeNoticeText(card)}
          </p>
        )}
        <div className={d.acts}>
          <a
            className={cx(b.primary, b.link)}
            href={needHref(card)}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              e.preventDefault();
              onOpen(card, needHref(card));
            }}
          >
            {card.kind === 'review_split'
              ? tr('核对拆分方案', 'Review split')
              : tr('去处理', 'Review item')}
          </a>
          {n > 1 && (
            <button
              type="button"
              className={b.ghost}
              title={tr('仅调整本页顺序，刷新后恢复', 'Reorder this page until refresh')}
              onClick={() => {
                depart({ item: card, count: n }, 'later');
                setDeferred([...live.filter((id) => id !== card.itemId), card.itemId]);
              }}
            >
              {tr('稍后', 'Later')}
            </button>
          )}
        </div>
      </Tag>
    );
  }

  return (
    <section className={sec.block} aria-labelledby="h-needs">
      <div className={sec.head}>
        <h2 id="h-needs" className={sec.title} tabIndex={-1} ref={headingRef}>
          {tr('需要你', 'Needs You')}
        </h2>
        <span className={sec.count}>{needs ? n || '—' : '…'}</span>
      </div>
      <ErrorLine text={error} />
      <div className={d.deck} aria-live="polite">
        {needs === null ? null : n === 0 ? (
          <Empty>
            {tr('暂无待办，待验收数量未知。', 'No pending requests. Review count unavailable.')}
          </Empty>
        ) : (
          card && (
            <>
              {Array.from({ length: Math.min(n - 1, 2) }, (_, k) => Math.min(n - 1, 2) - k).map(
                (i) => (
                  <div key={'layer' + i} className={cx(d.layer, i === 1 ? d.l1 : d.l2)} />
                ),
              )}
              {renderCard(card, n, 'article')}
            </>
          )
        )}
        {leaving && (
          <div
            className={cx(d.departure, leaving.reason === 'later' ? d.sink : d.dismiss)}
            key={leaving.item.itemId}
            aria-hidden="true"
            inert
            onAnimationEnd={(event) => {
              if (event.target === event.currentTarget) setLeaving(null);
            }}
          >
            {renderCard(leaving.item, leaving.count, 'div')}
          </div>
        )}
      </div>
    </section>
  );
}

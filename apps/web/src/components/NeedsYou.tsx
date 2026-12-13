import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { needId, useArrivals } from '../hooks/useArrivals';
import m from '../styles/motion.module.css';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import { currentNeed, needHref, needKindLabel } from '../model';
import b from '../styles/button.module.css';
import { Empty } from './Empty';
import { mergeNoticeText } from './mergeRecovery';
import d from './Deck.module.css';
import sec from './Section.module.css';
import type { NeedsYouItem } from '../types';
import { ErrorLine } from './Message';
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
            {tr('去处理', 'Review item')}
          </a>
          {n > 1 && (
            <button
              type="button"
              className={b.ghost}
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
        <span className={cx(sec.count, needs && !n && sec.zero)}>{needs ? n : '…'}</span>
      </div>
      <ErrorLine text={error} />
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

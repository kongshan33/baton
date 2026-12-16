import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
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
import type { NeedsYouItem, TodayDecision, TodayNeed, TodayViewControl } from '../types';
import { ErrorLine } from './Message';

const DANGER_KINDS = new Set([
  'push_failed',
  'conflict',
  'check_trial_baseline_fail',
  'repo_unavailable',
]);

interface DeckCardSnapshot {
  card: TodayDecision;
  remaining: number;
}

interface DeckDeparture extends DeckCardSnapshot {
  reason: 'later' | 'removed';
}

const decisionId = (card: TodayDecision) => card.key;

/** v2-style stacked card deck for projected decisions. Preserves every original request link and versioned action. */
export function DecisionDeck({
  items,
  totalCount,
  totalCards,
  disabled,
  onNeed,
  renderView,
}: {
  items: TodayDecision[];
  totalCount: number;
  totalCards: number;
  disabled?: boolean;
  onNeed: (item: TodayNeed, href: string) => void;
  renderView?: (view: TodayViewControl, options?: { compact?: boolean }) => ReactNode;
}) {
  const { tr, locale } = useI18n();
  const groupId = useId();
  const [cycled, setCycled] = useState<string[]>([]);
  const [leaving, setLeaving] = useState<DeckDeparture | null>(null);
  const previous = useRef<DeckCardSnapshot | null>(null);
  const added = useArrivals(items, decisionId);

  const keys = new Set(items.map(decisionId));
  const liveCycled = cycled.filter((key) => keys.has(key));
  const card =
    items.find((entry) => !liveCycled.includes(entry.key)) ??
    items.find((entry) => entry.key === liveCycled[0]) ??
    items[0];
  const remainingRequests = card ? Math.max(0, totalCount - card.requests.length) : 0;
  const hiddenCards = Math.max(items.length - 1, totalCards - 1, 0);
  const layers = Math.min(hiddenCards, 2);

  function depart(top: DeckCardSnapshot, reason: DeckDeparture['reason']) {
    if (window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches)
      setLeaving({ ...top, reason });
  }

  useLayoutEffect(() => {
    if (liveCycled.length !== cycled.length) setCycled(liveCycled);
    const prior = previous.current;
    if (prior && card && prior.card.key !== card.key) {
      depart(prior, keys.has(prior.card.key) ? 'later' : 'removed');
    }
    previous.current = card ? { card, remaining: remainingRequests } : null;
  });

  if (!card) return null;

  function kindInfo(item: TodayNeed) {
    const label =
      item.retry?.action === 'retry_routing'
        ? tr('派工受阻', 'Dispatch blocked')
        : needKindLabel(item.kind, locale);
    return {
      text: label === item.kind ? tr('待处理', 'Action needed') : label,
      danger: DANGER_KINDS.has(item.kind),
    };
  }

  function actionLink(item: TodayNeed, primary: boolean, describedBy: string) {
    const href = needHref(item);
    return (
      <a
        className={primary ? cx(b.primary, b.link) : cx(b.secondaryCompact, b.link)}
        href={disabled ? undefined : href}
        aria-disabled={disabled || undefined}
        aria-describedby={describedBy}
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
        {item.kind === 'review_split' ? tr('核对拆分方案', 'Review split') : tr('处理', 'Review')}
      </a>
    );
  }

  function cycleCurrent() {
    if (!card || items.length <= 1) return;
    setCycled([...liveCycled.filter((key) => key !== card.key), card.key]);
  }

  function renderCard(entry: TodayDecision, remaining: number, Tag: 'article' | 'div') {
    const count = entry.requests.length;
    const lead = entry.requests[0];
    const leadKind = kindInfo(lead);
    const singleDescription =
      count === 1
        ? [mergeNoticeText(lead), entry.summary, leadKind.text].find(
            (value) => value && value !== entry.title,
          )
        : undefined;
    const singleId = groupId + '-0';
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
          <span className={leadKind.danger ? d.kindDanger : d.kind}>{leadKind.text}</span>
          <strong id={Tag === 'article' ? groupId : undefined} className={d.title}>
            {entry.title}
          </strong>
          {count > 1 ? (
            <span className={d.more}>
              {tr(`${count} 条请求`, `${count} requests`)}
              {remaining > 0 ? tr(` · 还有 ${remaining} 项`, ` · ${remaining} more`) : ''}
            </span>
          ) : (
            remaining > 0 && (
              <span className={d.more}>{tr(`还有 ${remaining} 项`, `${remaining} more`)}</span>
            )
          )}
        </div>
        {count === 1 ? (
          <>
            {singleDescription && (
              <p id={Tag === 'article' ? singleId : undefined} className={d.text}>
                {singleDescription}
              </p>
            )}
            <div className={d.acts}>
              {actionLink(lead, true, singleDescription ? singleId : groupId)}
              {Tag === 'article' && renderView?.(lead.view, { compact: false })}
              {Tag === 'article' && items.length > 1 && lead.view.allowed[0] !== 'defer' && (
                <button
                  type="button"
                  className={b.ghost}
                  disabled={disabled}
                  onClick={cycleCurrent}
                >
                  {tr('下一项', 'Next')}
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            <div className={d.subList}>
              {entry.requests.map((item, index) => {
                const info = kindInfo(item);
                const text = mergeNoticeText(item);
                const title = `${index + 1}. ${info.text}`;
                const description = [text, entry.summary, info.text].find(
                  (value) => value && value !== title,
                );
                const requestId = groupId + '-' + index;
                return (
                  <div key={item.itemId} className={d.subItem}>
                    <div id={Tag === 'article' ? requestId : undefined} className={d.subBody}>
                      <strong>{title}</strong>
                      {description && <p>{description}</p>}
                    </div>
                    <div className={d.subActs}>
                      {Tag === 'article' && renderView?.(item.view, { compact: true })}
                      {actionLink(item, false, groupId + ' ' + requestId)}
                    </div>
                  </div>
                );
              })}
            </div>
            {Tag === 'article' && items.length > 1 && (
              <div className={d.deckFoot}>
                <button
                  type="button"
                  className={b.ghostCompact}
                  disabled={disabled}
                  onClick={cycleCurrent}
                >
                  {tr('下一项', 'Next')}
                </button>
              </div>
            )}
          </>
        )}
      </Tag>
    );
  }

  return (
    <div className={cx(d.deck, layers === 0 && d.single)} aria-live="polite">
      {Array.from({ length: layers }, (_, k) => layers - k).map((i) => (
        <div key={'layer' + i} className={cx(d.layer, i === 1 ? d.l1 : d.l2)} aria-hidden="true" />
      ))}
      {renderCard(card, remainingRequests, 'article')}
      {leaving && (
        <div
          className={cx(d.departure, leaving.reason === 'later' ? d.sink : d.dismiss)}
          key={leaving.card.key}
          aria-hidden="true"
          inert
          onAnimationEnd={(event) => {
            if (event.target === event.currentTarget) setLeaving(null);
          }}
        >
          {renderCard(leaving.card, leaving.remaining, 'div')}
        </div>
      )}
    </div>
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

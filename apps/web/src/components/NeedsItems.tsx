import { noticeId } from '../hooks/useArrivals';
import m from '../styles/motion.module.css';
import { cx } from '../cx';
import { useI18n, type Locale } from '../i18n';
import { needHref, needKindLabel } from '../model';
import type { NeedsYouItem } from '../types';
import { mergeNoticeText } from './mergeRecovery';
import { ChevronRightIcon } from './StatusIcons';
import s from './NeedsItems.module.css';
interface Props {
  items: NeedsYouItem[];
  added: ReadonlySet<string>;
  currentProjectId: string;
  /** Opens an item; items of another project switch to it first (R23.8). */
  onOpen: (item: NeedsYouItem, href: string) => void;
  /** Show the item time when available. */
  times?: boolean;
}
const time = (at: number, locale: Locale) =>
  at
    ? new Date(at).toLocaleString(locale === 'en' ? 'en-US' : 'zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';
/** One row per "needs you" item, labelled with its project (R23.7). */
export function NeedsItems({ items, added, currentProjectId, onOpen, times = true }: Props) {
  const { locale, tr } = useI18n();
  return (
    <ul className={s.list}>
      {items.map((item) => {
        const href = needHref(item);
        const other = item.projectId !== currentProjectId;
        return (
          <li key={noticeId(item)} className={added.has(noticeId(item)) ? m.arrival : undefined}>
            <a
              className={s.row}
              href={href}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                e.preventDefault();
                onOpen(item, href);
              }}
            >
              <span className={s.dot} aria-hidden="true" />
              <span className={s.main}>
                <span className={s.summary}>
                  {item.taskTitle ?? (item.mergeBlock && item.taskId) ?? item.summary}
                </span>
                {(item.taskTitle || item.mergeBlock) && (
                  <span className={s.detail}>{mergeNoticeText(item)}</span>
                )}
                <span className={s.meta}>
                  <span className={cx(s.project, other && s.other)}>
                    {item.projectName}
                    {other ? tr(' · 切换项目', ' · Switch project') : ''}
                  </span>
                  {times && item.createdAt ? (
                    <span className={s.time}>{time(item.createdAt, locale)}</span>
                  ) : null}
                </span>
              </span>
              <span className={s.aside}>
                <span className={s.kind}>
                  {item.retry?.action === 'retry_routing'
                    ? tr('派工受阻', 'Dispatch blocked')
                    : needKindLabel(item.kind, locale)}
                </span>
                <ChevronRightIcon />
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

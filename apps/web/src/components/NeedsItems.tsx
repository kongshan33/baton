import { cx } from '../cx';
import { needHref, needKinds } from '../model';
import type { NeedsYouItem } from '../types';
import s from './NeedsItems.module.css';
interface Props {
  items: NeedsYouItem[];
  currentProjectId: string;
  /** Opens an item; items of another project switch to it first (R23.8). */
  onOpen: (item: NeedsYouItem, href: string) => void;
  /** Show the item time (the local fallback has none). */
  times?: boolean;
}
const time = (at: number) =>
  at
    ? new Date(at).toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      })
    : '';
/** One row per "needs you" item, labelled with its project (R23.7). */
export function NeedsItems({ items, currentProjectId, onOpen, times = true }: Props) {
  return (
    <ul className={s.list}>
      {items.map((item) => {
        const href = needHref(item);
        const other = item.projectId !== currentProjectId;
        return (
          <li key={item.projectId + ':' + item.itemId} className={s.item}>
            <a
              className={s.row}
              href={href}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                e.preventDefault();
                onOpen(item, href);
              }}
            >
              <span className={s.dot} aria-hidden="true" />
              <span className={s.main}>
                <span className={s.summary}>{item.summary}</span>
                <span className={s.meta}>
                  <span className={cx(s.project, other && s.other)}>
                    {item.projectName}
                    {other ? ' · 切换项目' : ''}
                  </span>
                  {times && item.createdAt ? <span>{time(item.createdAt)}</span> : null}
                </span>
              </span>
              <span className={s.kind}>{needKinds[item.kind] ?? item.kind}</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}

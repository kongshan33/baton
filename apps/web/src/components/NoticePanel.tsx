import { useEffect, useRef } from 'react';
import { useI18n } from '../i18n';
import type { NeedsYouItem } from '../types';
import { NeedsItems } from './NeedsItems';
import s from './NoticePanel.module.css';
export interface NoticeData {
  items: NeedsYouItem[] | null;
  /** True when the items cover every project; false for the current project only. */
  allProjects: boolean;
  more: boolean;
  error: string | null;
}
interface Props {
  data: NoticeData;
  currentProjectId: string;
  onOpen: (item: NeedsYouItem, href: string) => void;
  /** `restoreFocus` is true when closed from the keyboard. */
  onClose: (restoreFocus: boolean) => void;
  /** The bell; clicks on it are left to its own toggle. */
  anchor: HTMLElement | null;
}
/** The bell's panel: "needs you" items of every project, each labelled with its project. */
export function NoticePanel({ data, currentProjectId, onOpen, onClose, anchor }: Props) {
  const { tr } = useI18n();
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    panel.current?.querySelector<HTMLElement>('a, button')?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close.current(true);
    const click = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !anchor?.contains(target)) close.current(false);
    };
    document.addEventListener('keydown', key);
    document.addEventListener('mousedown', click);
    return () => {
      document.removeEventListener('keydown', key);
      document.removeEventListener('mousedown', click);
    };
  }, [anchor]);
  const { items } = data;
  return (
    <div ref={panel} className={s.panel} role="dialog" aria-labelledby="notice-title">
      <div className={s.head}>
        <b id="notice-title">{tr('通知', 'Notifications')}</b>
        <span className={s.scope}>
          {data.allProjects ? tr('全部项目', 'All projects') : tr('当前项目', 'Current project')}
        </span>
      </div>
      {data.error && <p className={s.error}>{data.error}</p>}
      {items === null ? (
        <p className={s.empty}>{tr('正在读取…', 'Loading…')}</p>
      ) : items.length ? (
        <div className={s.body}>
          <p className={s.group}>{tr('需要你', 'Needs You')}</p>
          <NeedsItems items={items} currentProjectId={currentProjectId} onOpen={onOpen} />
          {data.more && (
            <p className={s.group}>
              {tr(
                '还有更多事项，先处理上面的。',
                'More items available; handle the ones above first.',
              )}
            </p>
          )}
        </div>
      ) : (
        <p className={s.empty}>
          <span aria-hidden="true">✓ </span>
          {tr(
            '没有需要你处理的事项。进行中的任务不会打扰你。',
            'Nothing needs your attention. Running tasks will not interrupt you.',
          )}
        </p>
      )}
      <p className={s.foot}>
        {tr('只列出需要你处理的事项', 'Only lists items requiring your attention')}
        {data.allProjects
          ? ''
          : tr(
              '；跨项目汇总需要本机全部项目的访问权限',
              '; cross-project summary requires access to all local projects',
            )}
        {tr('。', '.')}
      </p>
    </div>
  );
}

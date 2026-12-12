import type { ReactNode } from 'react';
import { cx } from '../cx';
import { useArrivals, needId } from '../hooks/useArrivals';
import type { NeedsYouItem } from '../types';
import type { Connection } from '../hooks/useTodayEvents';
import { useI18n } from '../i18n';
import s from './Header.module.css';

export interface HeaderProps {
  title: string;
  connection: Connection;
  notices?: ReactNode;
  needs?: NeedsYouItem[] | null;
  onBell?: (anchor: HTMLButtonElement) => void;
}
export function Header({
  title,
  connection,
  notices,
  needs: items,
  onBell,
  children,
}: HeaderProps & { children?: ReactNode }) {
  const { tr } = useI18n();
  const needs = items?.length;
  const added = useArrivals(items ?? null, needId);
  const bellLabel =
    needs === undefined
      ? tr('需要你处理的事项', 'Items needing your attention')
      : tr(`需要你处理的事项，${needs} 项`, `Items needing your attention, ${needs}`);
  return (
    <header className={s.top} data-connected={connection.connected}>
      {children}
      <span className={s.title} title={title}>
        {title}
      </span>
      {!connection.connected && (
        <span className={s.service} role="status">
          {connection.text}
        </span>
      )}
      {onBell && (
        <button
          className={s.bell}
          type="button"
          aria-label={bellLabel}
          title={bellLabel}
          aria-haspopup="dialog"
          aria-expanded={!!notices}
          onClick={(e) => onBell(e.currentTarget)}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M5 10a7 7 0 0 1 14 0c0 3.5.8 4.7 1.45 5.8A1.45 1.45 0 0 1 19.2 18H4.8a1.45 1.45 0 0 1-1.25-2.2C4.2 14.7 5 13.5 5 10ZM8.5 18a3.5 3.5 0 0 0 7 0" />
          </svg>
          {!!needs && (
            <span
              key={added.values().next().value}
              className={cx(s.badge, added.size > 0 && s.arrived)}
              aria-hidden="true"
            />
          )}
        </button>
      )}
      {notices}
    </header>
  );
}

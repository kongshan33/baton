import type { ReactNode } from 'react';
import { cx } from '../cx';
import s from './Empty.module.css';

export interface EmptyProps {
  as?: 'div' | 'li';
  className?: string;
  role?: 'status' | 'region';
  compact?: boolean;
  icon?: ReactNode;
  children: ReactNode;
}

export function Empty({ as: Tag = 'div', className, role, compact, icon, children }: EmptyProps) {
  return (
    <Tag className={cx(s.empty, compact && s.compact, className)} role={role}>
      {icon && (
        <span className={s.icon} aria-hidden="true">
          {icon}
        </span>
      )}
      {children}
    </Tag>
  );
}

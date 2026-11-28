import type { ReactNode } from 'react';
import s from './Empty.module.css';
export function Empty({ as: Tag = 'div', children }: { as?: 'div' | 'li'; children: ReactNode }) {
  return <Tag className={s.empty}>{children}</Tag>;
}

import type { ReactNode } from 'react';
import motion from '../styles/motion.module.css';
import s from './PageHeader.module.css';
interface Props {
  title: ReactNode;
  titleId?: string;
  inTopBar?: boolean;
  /** One line under the title: 13px secondary text. */
  sub?: ReactNode;
  /** Badges under the title. */
  meta?: ReactNode;
  /** At most one primary and two secondary actions; they move under the title when space runs out. */
  actions?: ReactNode;
}
/** Retain a level-one heading for navigation when the top bar already names this page. */
export function PageHeader({ title, titleId, inTopBar, sub, meta, actions }: Props) {
  if (inTopBar) {
    return (
      <>
        <h1 id={titleId} className={motion.srOnly}>
          {title}
        </h1>
        {sub && <p className={s.sub}>{sub}</p>}
        {meta && <div className={s.meta}>{meta}</div>}
        {actions && <div className={s.toolbar}>{actions}</div>}
      </>
    );
  }
  return (
    <header className={s.head}>
      <div className={s.main}>
        <h1 id={titleId} className={s.title}>
          {title}
        </h1>
        {sub && <p className={s.sub}>{sub}</p>}
        {meta && <div className={s.meta}>{meta}</div>}
      </div>
      {actions && <div className={s.acts}>{actions}</div>}
    </header>
  );
}

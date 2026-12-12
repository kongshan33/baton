import { cx } from '../cx';
import m from '../styles/motion.module.css';
interface Props {
  /** Announced to assistive technology and kept in the DOM; the bars are decorative. */
  label: string;
  /** `page`: title, sub line and content blocks. `list`: rows only. */
  shape?: 'page' | 'list';
  rows?: number;
}
/** Gray placeholder blocks shown while a page or list loads, so content does not jump in. */
export function Skeleton({ label, shape = 'list', rows = 3 }: Props) {
  return (
    <div role="status" className={m.skeleton}>
      <span className={m.srOnly}>{label}</span>
      {shape === 'page' && (
        <>
          <span className={cx(m.bar, m.mid)} aria-hidden="true" />
          <span className={cx(m.bar, m.short)} aria-hidden="true" />
        </>
      )}
      {Array.from({ length: rows }, (_, i) => (
        <span key={i} className={cx(m.bar, m.block)} aria-hidden="true" />
      ))}
    </div>
  );
}

import type { ReactNode } from 'react';
import { cx } from '../cx';
import b from '../styles/button.module.css';
import s from './ReturnBanner.module.css';

export interface ReturnBannerProps {
  /** Short context explaining where the user came from and what returning will do. */
  context: ReactNode;
  /** Explicit return button label (e.g. "返回草稿并重新检查", "返回任务 · 原事项"). */
  label: ReactNode;
  /** Click handler for returning to the origin flow. */
  onReturn: () => void;
  /** Visual tone: quiet info hairline by default, or warn for error/attention states. */
  tone?: 'info' | 'warn';
  disabled?: boolean;
  /** Accessible role for the context message (default "status"). */
  statusRole?: 'status' | 'alert';
}

/** Shared context return bar shown at the top of a page reached via a temporary detour. */
export function ReturnBanner({
  context,
  label,
  onReturn,
  tone = 'info',
  disabled,
  statusRole = 'status',
}: ReturnBannerProps) {
  return (
    <div className={cx(s.banner, tone === 'warn' && s.warn)} data-testid="return-banner">
      <span className={s.text} role={statusRole}>
        {context}
      </span>
      <button
        type="button"
        className={cx(b.secondaryCompact, s.action)}
        disabled={disabled}
        onClick={onReturn}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M15 6l-6 6 6 6" />
        </svg>
        {label}
      </button>
    </div>
  );
}

import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cx } from '../cx';
import type { ActionState } from '../hooks/useAction';
import { useI18n } from '../i18n';
import b from '../styles/button.module.css';
import s from './ActionButton.module.css';
interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> {
  state: ActionState;
  children: ReactNode;
  /** Shown while pending; the button is disabled meanwhile. */
  pendingLabel?: ReactNode;
  /** Shown after success, when the control stays on screen. Defaults to the normal label. */
  okLabel?: ReactNode;
  /** Failure reason shown beside the button. */
  error?: string | null;
  /** The write had no answer in time: the label says so and the button offers a retry. */
  timedOut?: boolean;
  /** When set, the control cannot be used; the reason is shown beside it instead of hiding it. */
  unavailable?: string | null;
  variant?: 'primary' | 'ghost';
}
/**
 * `actionButton(idle | pending | ok | failed, reason?)` from design 14: pending disables the button,
 * failure keeps it usable and shows the reason, and an unavailable control shows why.
 */
export function ActionButton({
  state,
  children,
  pendingLabel,
  okLabel,
  error,
  timedOut = false,
  unavailable,
  variant = 'primary',
  className,
  disabled,
  ...rest
}: Props) {
  const { tr } = useI18n();
  const resolvedPendingLabel = pendingLabel ?? tr('处理中', 'Working');
  const failed = state === 'failed';
  const reason = unavailable || (failed ? error : null);
  const label =
    state === 'pending' ? (
      <>
        <span className={s.spin} aria-hidden="true" />
        {resolvedPendingLabel}
      </>
    ) : failed && timedOut ? (
      tr('没有响应，重试', 'No response, retry')
    ) : state === 'ok' && okLabel ? (
      okLabel
    ) : (
      children
    );
  return (
    <span className={s.wrap}>
      <button
        {...rest}
        className={cx(variant === 'primary' ? b.primary : b.ghost, failed && s.failed, className)}
        disabled={disabled || state === 'pending' || !!unavailable}
        aria-busy={state === 'pending' || undefined}
        data-state={state}
      >
        {label}
      </button>
      <span className={cx(s.why, unavailable && s.off)} role={failed ? 'alert' : undefined}>
        {reason}
      </span>
    </span>
  );
}

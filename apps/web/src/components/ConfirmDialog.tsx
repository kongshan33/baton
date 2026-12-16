import { useEffect, useId, useRef, useState } from 'react';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import b from '../styles/button.module.css';
import s from './ConfirmDialog.module.css';

export interface ConfirmOptions {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'warning' | 'danger';
}

interface PendingConfirm extends ConfirmOptions {
  resolve: (confirmed: boolean) => void;
}

type Listener = (current: PendingConfirm | null) => void;

const listeners = new Set<Listener>();
const queue: PendingConfirm[] = [];
let active: PendingConfirm | null = null;

function emit() {
  for (const listener of listeners) listener(active);
}

function advance() {
  active = queue.shift() ?? null;
  emit();
}

function settle(confirmed: boolean) {
  const current = active;
  if (!current) return;
  active = null;
  current.resolve(confirmed);
  advance();
}

/**
 * Ask the user to confirm an action with Baton's restrained modal sheet.
 * Falls back to native confirm only if no ConfirmDialogHost is mounted (e.g. isolated unit tests).
 */
export function requestConfirm(options: ConfirmOptions): Promise<boolean> {
  if (listeners.size === 0) return Promise.resolve(window.confirm(options.message));
  return new Promise<boolean>((resolve) => {
    const entry: PendingConfirm = { ...options, resolve };
    if (!active) {
      active = entry;
      emit();
    } else {
      queue.push(entry);
    }
  });
}

function ToneIcon({ tone }: { tone: NonNullable<ConfirmOptions['tone']> }) {
  if (tone === 'danger') {
    return (
      <svg
        width="18"
        height="18"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <circle cx="10" cy="10" r="7.75" />
        <path d="m7.5 7.5 5 5m0-5-5 5" />
      </svg>
    );
  }
  if (tone === 'warning') {
    return (
      <svg
        width="18"
        height="18"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.65"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M8.68 3.65a1.52 1.52 0 0 1 2.64 0l6.42 11.12a1.52 1.52 0 0 1-1.32 2.28H3.58a1.52 1.52 0 0 1-1.32-2.28Z" />
        <path d="M10 7.75v3.75" />
        <circle cx="10" cy="14.15" r="0.85" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="10" cy="10" r="7.75" />
      <path d="M10 9.25v4.25" />
      <circle cx="10" cy="6.4" r="0.85" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** Mounted once at the app root to serve all confirmation prompts without native browser alerts. */
export function ConfirmDialogHost() {
  const { tr } = useI18n();
  const [current, setCurrent] = useState<PendingConfirm | null>(() => active);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const bodyId = useId();

  useEffect(() => {
    listeners.add(setCurrent);
    setCurrent(active);
    return () => {
      listeners.delete(setCurrent);
      if (listeners.size === 0) {
        if (active) {
          const pending = active;
          active = null;
          pending.resolve(false);
        }
        while (queue.length > 0) queue.shift()?.resolve(false);
      }
    };
  }, []);

  useEffect(() => {
    const el = dialogRef.current;
    if (!current || !el) return;
    previousFocus.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!el.open) el.showModal();
    cancelRef.current?.focus({ preventScroll: true });
    return () => {
      if (el.open) el.close();
      previousFocus.current?.focus({ preventScroll: true });
    };
  }, [current]);

  if (!current) return null;

  const tone = current.tone ?? 'warning';
  const title = current.title ?? tr('确认离开当前页面？', 'Leave this page?');
  const cancelLabel = current.cancelLabel ?? tr('继续留在此页', 'Stay');
  const confirmLabel = current.confirmLabel ?? tr('离开', 'Leave');

  return (
    <dialog
      ref={dialogRef}
      className={s.dialog}
      aria-labelledby={titleId}
      aria-describedby={bodyId}
      onCancel={(event) => {
        event.preventDefault();
        settle(false);
      }}
      onClick={(event) => {
        if (event.target === dialogRef.current) settle(false);
      }}
    >
      <div className={s.content}>
        <span
          className={cx(
            s.iconTile,
            tone === 'warning' && s.iconWarn,
            tone === 'danger' && s.iconDanger,
          )}
          aria-hidden="true"
        >
          <ToneIcon tone={tone} />
        </span>
        <div className={s.copy}>
          <h2 id={titleId} className={s.title}>
            {title}
          </h2>
          <p id={bodyId} className={s.message}>
            {current.message}
          </p>
        </div>
      </div>
      <div className={s.footer}>
        <button
          ref={cancelRef}
          type="button"
          className={b.secondaryCompact}
          onClick={() => settle(false)}
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          className={tone === 'danger' ? cx(b.danger, b.compact) : b.primaryCompact}
          onClick={() => settle(true)}
        >
          {confirmLabel}
        </button>
      </div>
    </dialog>
  );
}

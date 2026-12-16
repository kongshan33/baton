import { useId, useLayoutEffect, useRef } from 'react';
import { cx } from '../cx';
import { computePolicyDiffLines } from '../draft-model';
import { useAction } from '../hooks/useAction';
import { useI18n } from '../i18n';
import b from '../styles/button.module.css';
import { ActionButton } from './ActionButton';
import { CloseIcon } from './CloseIcon';
import { closeOnBackdropClick } from './dialogUtils';
import s from './PolicyDiffDrawer.module.css';

interface Props {
  open: boolean;
  baseBranch?: string | null;
  trustedHash?: string | null;
  currentHash?: string | null;
  trustedPolicy?: Record<string, unknown> | string | null;
  currentPolicy?: Record<string, unknown> | string | null;
  diff?: string | null;
  onTrust: () => Promise<void>;
  onClose: () => void;
}

/**
 * Slide-over Policy Diff confirmation drawer (Task 37.1, R33.2).
 * High-risk "信任并应用" writes a new locally trusted PolicySnapshot on the server.
 */
export function PolicyDiffDrawer({
  open,
  baseBranch,
  trustedHash,
  currentHash,
  trustedPolicy,
  currentPolicy,
  diff,
  onTrust,
  onClose,
}: Props) {
  const { tr } = useI18n();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const cancelBtn = useRef<HTMLButtonElement>(null);
  const trust = useAction(async () => {
    await onTrust();
  });
  const { reset } = trust;
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    const trigger = document.activeElement;
    reset();
    el.showModal();
    closeBtn.current?.focus();
    return () => {
      el.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, [open, reset]);

  const busy = trust.state === 'pending';
  useLayoutEffect(() => {
    // All controls are disabled while trust is being written. Keep Tab inside the modal.
    if (busy) dialog.current?.focus();
    else if (trust.state === 'failed') closeBtn.current?.focus();
  }, [busy, trust.state]);

  if (!open) return null;

  const lines = computePolicyDiffLines(trustedPolicy, currentPolicy, diff);

  return (
    <dialog
      ref={dialog}
      className={s.drawer}
      aria-labelledby={titleId}
      aria-busy={busy}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(event) => {
        if (!busy) closeOnBackdropClick(event, onClose);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return;
        const first = closeBtn.current;
        const last = cancelBtn.current;
        if (
          busy ||
          event.target === event.currentTarget ||
          (event.shiftKey ? event.target === first : event.target === last)
        ) {
          event.preventDefault();
          if (!busy) (event.shiftKey ? last : first)?.focus();
        }
      }}
    >
      <div className={s.header}>
        <div className={s.headerMain}>
          <h2 id={titleId} className={s.title}>
            {tr('策略变更确认（.baton/policy.json）', 'Confirm Policy Change (.baton/policy.json)')}
          </h2>
          <p className={s.subtitle}>
            {tr(
              `来自合并目标分支 ${baseBranch || 'base'}，在确认信任前不会执行新策略配置。`,
              `From target branch ${baseBranch || 'base'}. The new policy will not take effect until trusted.`,
            )}
          </p>
        </div>
        <button
          ref={closeBtn}
          type="button"
          className={cx(b.icon, s.close)}
          aria-label={tr('关闭策略变更抽屉', 'Close policy change drawer')}
          disabled={busy}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <div className={s.body}>
        <div className={s.hashes}>
          <div className={s.hashRow}>
            <span>{tr('已信任哈希：', 'Trusted hash: ')}</span>
            <code>{trustedHash || tr('尚无本地信任记录', 'No local trusted snapshot yet')}</code>
          </div>
          <div className={s.hashRow}>
            <span>{tr('当前 base 哈希：', 'Current base hash: ')}</span>
            <code>{currentHash || tr('未知', 'Unknown')}</code>
          </div>
        </div>
        <p className={s.notice}>
          {tr(
            '确认“信任并应用”属于高风险操作，仅限指挥台本机确认。应用后，门禁与策略检查将按该版本执行。',
            '"Trust & Apply" is a high-risk action and can only be confirmed locally in the Command Center. Once applied, gates and policy checks will use this version.',
          )}
        </p>
        <div className={s.diffWrap}>
          <div className={s.diffTitle}>{tr('策略差异（Diff）', 'Policy Diff')}</div>
          {lines.length ? (
            <div className={s.diffLines} data-testid="policy-diff">
              {lines.map((line, i) => (
                <div
                  key={i}
                  className={cx(
                    s.diffLine,
                    line.kind === 'add' && s.diffAdd,
                    line.kind === 'del' && s.diffDel,
                    line.kind === 'ctx' && s.diffCtx,
                  )}
                >
                  <span className={s.diffMark} aria-hidden="true">
                    {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                  </span>
                  <span>{line.text}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className={s.emptyDiff}>
              {tr(
                '无文本差异明细，请核对上方哈希变化。',
                'No text diff details available; verify the hash change above.',
              )}
            </p>
          )}
        </div>
      </div>
      <div className={s.footer}>
        <ActionButton
          type="button"
          state={trust.state}
          error={trust.error}
          timedOut={trust.timedOut}
          pendingLabel={tr('应用中…', 'Applying…')}
          onClick={() => void trust.run()}
        >
          {tr('信任并应用', 'Trust & Apply')}
        </ActionButton>
        <button ref={cancelBtn} type="button" className={b.ghost} disabled={busy} onClick={onClose}>
          {tr('取消', 'Cancel')}
        </button>
      </div>
    </dialog>
  );
}

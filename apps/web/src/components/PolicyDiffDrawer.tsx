import { useEffect, useRef } from 'react';
import { cx } from '../cx';
import { computePolicyDiffLines } from '../draft-model';
import { useAction } from '../hooks/useAction';
import b from '../styles/button.module.css';
import { ActionButton } from './ActionButton';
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
  const closeBtn = useRef<HTMLButtonElement>(null);
  const trust = useAction(async () => {
    await onTrust();
  });
  const { reset } = trust;
  const busyRef = useRef(false);
  busyRef.current = trust.state === 'pending';

  useEffect(() => {
    if (!open) return;
    reset();
    closeBtn.current?.focus();
  }, [open, reset]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busyRef.current) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const lines = computePolicyDiffLines(trustedPolicy, currentPolicy, diff);
  const busy = trust.state === 'pending';

  return (
    <>
      <div className={s.backdrop} onClick={() => !busy && onClose()} aria-hidden="true" />
      <aside
        className={s.drawer}
        role="dialog"
        aria-modal="true"
        aria-labelledby="policy-drawer-title"
      >
        <div className={s.header}>
          <div className={s.headerMain}>
            <h2 id="policy-drawer-title" className={s.title}>
              策略变更确认（.baton/policy.json）
            </h2>
            <p className={s.subtitle}>
              来自合并目标分支 {baseBranch || 'base'}，在确认信任前不会执行新策略配置。
            </p>
          </div>
          <button
            ref={closeBtn}
            type="button"
            className={s.close}
            aria-label="关闭策略变更抽屉"
            disabled={busy}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className={s.body}>
          <div className={s.hashes}>
            <div className={s.hashRow}>
              <span>已信任哈希：</span>
              <code>{trustedHash || '尚无本地信任记录'}</code>
            </div>
            <div className={s.hashRow}>
              <span>当前 base 哈希：</span>
              <code>{currentHash || '未知'}</code>
            </div>
          </div>
          <p className={s.notice}>
            确认“信任并应用”属于高风险操作，仅限指挥台本机确认。应用后，门禁与策略检查将按该版本执行。
          </p>
          <div className={s.diffWrap}>
            <div className={s.diffTitle}>策略差异（Diff）</div>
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
              <p className={s.emptyDiff}>无文本差异明细，请核对上方哈希变化。</p>
            )}
          </div>
        </div>
        <div className={s.footer}>
          <ActionButton
            type="button"
            state={trust.state}
            error={trust.error}
            timedOut={trust.timedOut}
            pendingLabel="应用中…"
            onClick={() => void trust.run()}
          >
            信任并应用
          </ActionButton>
          <button type="button" className={b.ghost} disabled={busy} onClick={onClose}>
            取消
          </button>
        </div>
      </aside>
    </>
  );
}

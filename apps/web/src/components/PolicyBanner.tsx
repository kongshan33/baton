import { shortHash } from '../draft-model';
import { useI18n } from '../i18n';
import s from './PolicyBanner.module.css';

interface Props {
  mismatch: boolean;
  baseBranch?: string | null;
  trustedHash?: string | null;
  currentHash?: string | null;
  onReview: () => void;
}

/**
 * Global topbar policy-change alert banner (Task 37.1, R33.2).
 * Shown whenever base `.baton/policy.json` hash differs from the project's locally trusted snapshot.
 */
export function PolicyBanner({ mismatch, baseBranch, trustedHash, currentHash, onReview }: Props) {
  const { locale, isEn, tr } = useI18n();
  if (!mismatch) return null;
  const branch = baseBranch || 'base';
  return (
    <div className={s.banner} role="alert" aria-live="polite" data-testid="policy-banner">
      <span className={s.icon} aria-hidden="true">
        !
      </span>
      <span className={s.text}>
        {isEn ? (
          <>
            <code>.baton/policy.json</code> on target branch {branch} has changed; auto-applying new
            policy is paused
          </>
        ) : (
          <>
            目标分支 {branch} 的 <code>.baton/policy.json</code> 已变更，已暂停自动应用新策略配置
          </>
        )}
      </span>
      {currentHash && (
        <span
          className={s.hash}
          title={tr(`当前哈希：${currentHash}`, `Current hash: ${currentHash}`)}
        >
          {shortHash(trustedHash, locale)} → {shortHash(currentHash, locale)}
        </span>
      )}
      <button type="button" className={s.action} onClick={onReview}>
        {tr('查看差异并确认', 'Review diff & confirm')}
      </button>
    </div>
  );
}

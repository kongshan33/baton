import { cx } from '../cx';
import type { Banner } from '../hooks/useTodayEvents';
import s from './ConnectionBanner.module.css';
const text: Record<Banner, string> = {
  reconnecting: '和本机服务的连接断了，正在重连…',
  'caught-up': '已重连，补上了断开期间的事件',
  resyncing: '断开太久，正在重新加载当前状态…',
  resynced: '已重新同步。断开期间的部分事件明细补不回来，当前状态是准确的',
  'resync-failed': '没能重新同步当前状态，页面上的内容可能不是最新的',
};
interface Props {
  banner: Banner | null;
  onDismiss: () => void;
}
/** The thin bar under the top bar; nothing is shown while the connection is healthy. */
export function ConnectionBanner({ banner, onDismiss }: Props) {
  const warn = banner === 'resynced' || banner === 'resync-failed';
  const moving = banner === 'reconnecting' || banner === 'resyncing';
  return (
    <div className={cx(s.bar, banner && s.show, warn && s.warn)} role="status" aria-live="polite">
      {banner && (
        <>
          <span className={cx(s.dot, moving && s.blink)} aria-hidden="true" />
          {text[banner]}
          {banner === 'resynced' && (
            <button type="button" onClick={onDismiss}>
              知道了
            </button>
          )}
          {banner === 'resync-failed' && (
            <button type="button" onClick={() => location.reload()}>
              刷新页面
            </button>
          )}
        </>
      )}
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n';
export interface Connection {
  text: string;
  connected: boolean;
}
type ConnectionKind = 'waiting' | 'connected' | 'reconnecting' | 'offline';
/**
 * The thin banner under the top bar (design-system 5, 「连接横幅」). `null` while the stream is
 * healthy. `resyncing` means the page is reloading the full snapshot and must not present the old
 * state as current (R13.9).
 */
export type Banner = 'reconnecting' | 'caught-up' | 'resyncing' | 'resynced' | 'resync-failed';
export interface LiveState {
  connection: Connection;
  banner: Banner | null;
  /** True while the full snapshot is being reloaded. */
  stale: boolean;
  dismiss: () => void;
}
/** How long the "caught up" banner stays before folding away. */
export const CAUGHT_UP_MS = 2600;
const RETRY_MS = 3000;
/**
 * Subscribes to the project's event stream and calls `onChange` whenever the service reports an
 * event (or the stream (re)opens). The last cursor is kept in sessionStorage so a reload resumes
 * instead of replaying history; while a stream stays open the browser resumes with
 * `Last-Event-ID` on its own.
 *
 * When the browser gives up on the stream (it does so on any non-200 answer, such as `410` for a
 * cursor that fell out of retention), the hook asks the service why. `410` or another refusal
 * means the gap cannot be filled: it reloads the full snapshot through `onResync`, then says
 * 已重新同步 (R13.9). A network failure keeps retrying.
 */
export function useTodayEvents(
  identityId: string | null,
  projectId: string | null,
  onChange: () => void | Promise<unknown>,
  onResync: () => Promise<unknown> = async () => onChange(),
): LiveState {
  const { tr } = useI18n();
  const [connectionKind, setConnectionKind] = useState<ConnectionKind>('waiting');
  const [banner, setBanner] = useState<Banner | null>(null);
  const [stale, setStale] = useState(false);
  const connection = useMemo<Connection>(() => {
    switch (connectionKind) {
      case 'connected':
        return { text: '', connected: true };
      case 'reconnecting':
        return { text: tr('连接恢复中…', 'Reconnecting…'), connected: false };
      case 'offline':
        return { text: tr('连接已中断', 'Disconnected'), connected: false };
      default:
        return { text: tr('等待连接', 'Connecting'), connected: false };
    }
  }, [connectionKind, tr]);
  const change = useRef(onChange);
  change.current = onChange;
  const resync = useRef(onResync);
  resync.current = onResync;
  useEffect(() => {
    if (!identityId || !projectId) return;
    const key = 'cursor:' + identityId + ':' + projectId;
    let stream: EventSource | undefined;
    let dropped = false;
    let gone = false;
    let resyncing = false;
    // Snapshot reloads since the stream last opened; a second refusal in a row stops the loop.
    let refusals = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = (fn: () => void, ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(fn, ms);
    };
    const query = () =>
      '/events?' + new URLSearchParams({ projectId, after: sessionStorage.getItem(key) ?? '0' });
    const open = () => {
      clearTimeout(timer);
      stream?.close();
      if (gone) return;
      const source = new EventSource(query());
      stream = source;
      let recovering = false;
      let refreshId = 0;
      async function refreshSource() {
        const id = ++refreshId;
        await change.current();
        // An event can supersede the first reconnect read. Only the most
        // recent refresh can lift the offline state and reveal the inbox.
        if (id === refreshId && recovering && !gone && !dropped && source === stream) {
          recovering = false;
          setBanner('caught-up');
          later(() => setBanner((b) => (b === 'caught-up' ? null : b)), CAUGHT_UP_MS);
        }
      }
      source.onopen = () => {
        if (gone || source !== stream) return;
        setConnectionKind('connected');
        recovering = dropped && !resyncing;
        dropped = false;
        refusals = 0;
        return refreshSource();
      };
      source.onerror = () => {
        if (gone || source !== stream) return;
        dropped = true;
        setConnectionKind('reconnecting');
        if (!resyncing) setBanner('reconnecting');
        // CONNECTING means the browser retries with Last-Event-ID; CLOSED means it gave up.
        if (stream && stream.readyState === 2) void diagnose();
      };
      source.onmessage = (e) => {
        if (gone || source !== stream || dropped) return;
        const cursor = JSON.parse(e.data).cursor;
        if (Number.isSafeInteger(cursor) && cursor > Number(sessionStorage.getItem(key) ?? 0))
          sessionStorage.setItem(key, String(cursor));
        void refreshSource();
      };
    };
    const diagnose = async () => {
      stream?.close();
      const ask = new AbortController();
      let status = 0;
      let body: unknown = null;
      try {
        const r = await fetch(query(), {
          signal: ask.signal,
          headers: { Accept: 'text/event-stream' },
        });
        status = r.status;
        if (!r.ok) body = await r.json().catch(() => null);
      } catch {
        status = 0;
      } finally {
        ask.abort();
      }
      if (gone) return;
      if (status === 0 || status === 200) return later(open, RETRY_MS);
      // A signed-out session: the next snapshot read answers 401 and the page starts over.
      if (status === 401)
        return void resync.current().catch(() => {
          if (!gone) setBanner('resync-failed');
        });
      const cursor = (body as { cursor?: unknown } | null)?.cursor;
      if (status === 410 && typeof cursor === 'number' && Number.isSafeInteger(cursor))
        sessionStorage.setItem(key, String(cursor));
      else sessionStorage.removeItem(key);
      if (++refusals > 1) {
        setBanner('resync-failed');
        return;
      }
      resyncing = true;
      setStale(true);
      setBanner('resyncing');
      try {
        await resync.current();
        if (gone) return;
        setBanner('resynced');
      } catch {
        if (gone) return;
        setBanner('resync-failed');
      } finally {
        resyncing = false;
        dropped = false;
        if (!gone) setStale(false);
      }
      if (!gone) open();
    };
    const offline = () => {
      clearTimeout(timer);
      stream?.close();
      dropped = true;
      setConnectionKind('offline');
      setBanner('reconnecting');
    };
    window.addEventListener('offline', offline);
    window.addEventListener('online', open);
    open();
    return () => {
      gone = true;
      clearTimeout(timer);
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', open);
      stream?.close();
    };
  }, [identityId, projectId]);
  const dismiss = useCallback(() => setBanner(null), []);
  return { connection, banner, stale, dismiss };
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { buildConsolePageUrl, readConsolePage, type ConsolePage } from '../navigate';

const leaving = 'baton:before-navigation';

/** Protect in-memory edits on both document unload and console navigation. */
export function useConfirmLeave(active: boolean, message: string) {
  const dirty = useRef(active);
  dirty.current = active;
  useEffect(() => {
    if (!active) return;
    const confirm = (event: Event) => {
      if (dirty.current && !event.defaultPrevented && !window.confirm(message))
        event.preventDefault();
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (!dirty.current) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener(leaving, confirm);
    window.addEventListener('beforeunload', unload);
    return () => {
      window.removeEventListener(leaving, confirm);
      window.removeEventListener('beforeunload', unload);
    };
  }, [active, message]);
  return dirty;
}

function canLeave() {
  return window.dispatchEvent(new Event(leaving, { cancelable: true }));
}

export function useConsolePage() {
  const [page, setPage] = useState(() => readConsolePage());
  useEffect(() => {
    const previous = location.href;
    const pop = () => {
      if (canLeave()) setPage(readConsolePage());
      else history.pushState(null, '', previous);
    };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, [page]);
  const openPage = useCallback((next: ConsolePage, replace = false) => {
    // A successful write retires the original revision in-place, keeping the same editor.
    const current = readConsolePage();
    const sameDraft =
      replace &&
      current.kind === 'draft' &&
      next.kind === 'draft' &&
      !next.handoff &&
      current.taskId === next.taskId;
    if (!sameDraft && !canLeave()) return;
    const url = buildConsolePageUrl(next);
    if (replace) history.replaceState(null, '', url);
    else history.pushState(null, '', url);
    setPage(next);
  }, []);
  return { page, openPage };
}

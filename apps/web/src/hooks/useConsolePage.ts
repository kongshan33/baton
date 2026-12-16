import { useCallback, useEffect, useRef, useState } from 'react';
import { requestConfirm, type ConfirmOptions } from '../components/ConfirmDialog';
import { getLocale } from '../i18n';
import { buildConsolePageUrl, readConsolePage, type ConsolePage } from '../navigate';

interface LeaveGuard {
  dirty: { current: boolean };
  message: string;
  options?: Omit<ConfirmOptions, 'message'>;
}

const leaveGuards = new Set<LeaveGuard>();

function activeLeaveGuard(): LeaveGuard | null {
  let latest: LeaveGuard | null = null;
  for (const guard of leaveGuards) {
    if (guard.dirty.current) latest = guard;
  }
  return latest;
}

interface PopInterceptor {
  onPop: () => void;
}

const popInterceptors: PopInterceptor[] = [];
let detourSeq = 0;

function consumePopInterceptor(): boolean {
  const top = popInterceptors.pop();
  if (!top) return false;
  top.onPop();
  return true;
}

/**
 * Intercept browser Back while an inline detour (e.g. Draft -> Settings) is open so
 * Back returns to the underlying view without triggering unsaved-leave prompts.
 */
export function useDetourBack(active: boolean, onBack: () => void) {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  useEffect(() => {
    if (!active) return;
    const seq = ++detourSeq;
    let popped = false;
    history.pushState({ batonDetour: seq }, '', location.href);
    const entry: PopInterceptor = {
      onPop: () => {
        popped = true;
        onBackRef.current();
      },
    };
    popInterceptors.push(entry);
    return () => {
      const idx = popInterceptors.indexOf(entry);
      if (idx >= 0) popInterceptors.splice(idx, 1);
      if (
        !popped &&
        typeof history.state === 'object' &&
        history.state !== null &&
        (history.state as { batonDetour?: unknown }).batonDetour === seq
      ) {
        history.replaceState(null, '', location.href);
      }
    };
  }, [active]);
}

/** Ask the user with Baton's confirmation sheet before discarding unsaved edits. */
export function confirmDiscard(message: string, options?: Omit<ConfirmOptions, 'message'>) {
  const en = getLocale() === 'en';
  return requestConfirm({
    title: en ? 'Discard unsaved changes?' : '放弃未保存的内容？',
    confirmLabel: en ? 'Discard & leave' : '放弃并离开',
    cancelLabel: en ? 'Keep editing' : '继续编辑',
    tone: 'warning',
    ...options,
    message,
  });
}

/** Protect in-memory edits on both document unload and console navigation. */
export function useConfirmLeave(
  active: boolean,
  message: string,
  options?: Omit<ConfirmOptions, 'message'>,
) {
  const dirty = useRef(active);
  dirty.current = active;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  useEffect(() => {
    if (!active) return;
    const guard: LeaveGuard = { dirty, message, options: optionsRef.current };
    leaveGuards.add(guard);
    const unload = (event: BeforeUnloadEvent) => {
      if (!dirty.current) return;
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', unload);
    return () => {
      leaveGuards.delete(guard);
      window.removeEventListener('beforeunload', unload);
    };
  }, [active, message]);
  return dirty;
}

export interface OpenPageOptions {
  replace?: boolean;
  /** Reset in-memory origin trail (e.g. top-level sidebar navigation). */
  clearTrail?: boolean;
  /** Override the recorded origin page (e.g. AllTasksView with its live filter). */
  from?: ConsolePage;
}

export type OpenPage = (next: ConsolePage, replaceOrOptions?: boolean | OpenPageOptions) => void;

function sameRoute(a: ConsolePage, b: ConsolePage): boolean {
  return buildConsolePageUrl(a, '', '/') === buildConsolePageUrl(b, '', '/');
}

export function useConsolePage() {
  const [page, setPage] = useState(() => readConsolePage());
  const [trail, setTrail] = useState<ConsolePage[]>([]);
  useEffect(() => {
    const previous = location.href;
    const pop = () => {
      if (consumePopInterceptor()) return;
      const guard = activeLeaveGuard();
      if (!guard) {
        const targetPage = readConsolePage();
        setTrail((prev) =>
          prev.length && sameRoute(prev[prev.length - 1], targetPage) ? prev.slice(0, -1) : [],
        );
        setPage(targetPage);
        return;
      }
      const targetUrl = location.href;
      const targetPage = readConsolePage();
      history.pushState(null, '', previous);
      void confirmDiscard(guard.message, guard.options).then((ok) => {
        if (!ok) return;
        history.replaceState(null, '', targetUrl);
        setTrail((prev) =>
          prev.length && sameRoute(prev[prev.length - 1], targetPage) ? prev.slice(0, -1) : [],
        );
        setPage(targetPage);
      });
    };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, [page]);
  const openPage: OpenPage = useCallback((next, replaceOrOptions = false) => {
    const opts: OpenPageOptions =
      typeof replaceOrOptions === 'boolean' ? { replace: replaceOrOptions } : replaceOrOptions;
    const replace = Boolean(opts.replace);
    // A successful write retires the original revision in-place, keeping the same editor.
    const current = readConsolePage();
    const sameDraft =
      replace &&
      current.kind === 'draft' &&
      next.kind === 'draft' &&
      !next.handoff &&
      current.taskId === next.taskId;
    const commit = () => {
      const url = buildConsolePageUrl(next);
      if (replace) history.replaceState(null, '', url);
      else history.pushState(null, '', url);
      if (opts.clearTrail) {
        setTrail([]);
      } else if (!replace) {
        setTrail((prev) => {
          if (prev.length && sameRoute(prev[prev.length - 1], next)) {
            return prev.slice(0, -1);
          }
          const source = opts.from ?? current;
          if (sameRoute(source, next)) return prev;
          if (source.kind === 'task' || (source.kind === 'home' && source.prefill)) return prev;
          const cleanSource: ConsolePage = source.kind === 'home' ? { kind: 'home' } : source;
          return [...prev.slice(-7), cleanSource];
        });
      }
      setPage(next);
    };
    if (sameDraft) {
      commit();
      return;
    }
    const guard = activeLeaveGuard();
    if (!guard) {
      commit();
      return;
    }
    void confirmDiscard(guard.message, guard.options).then((ok) => {
      if (ok) commit();
    });
  }, []);
  const previousPage = trail.length ? trail[trail.length - 1] : null;
  return { page, openPage, previousPage };
}

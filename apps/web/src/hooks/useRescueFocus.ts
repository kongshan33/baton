import { useLayoutEffect, useRef, type RefObject } from 'react';
/**
 * When the focused element is removed by a live update, keyboard users would be dropped at the top of
 * the page; send focus to `target` instead. Elements that React keeps (same key) keep focus on their own.
 */
export function useRescueFocus(target: RefObject<HTMLElement | null>) {
  const last = useRef<Element | null>(null);
  useLayoutEffect(() => {
    const onFocus = (e: FocusEvent) => {
      last.current = e.target as Element;
    };
    document.addEventListener('focusin', onFocus);
    return () => document.removeEventListener('focusin', onFocus);
  }, []);
  useLayoutEffect(() => {
    const gone = last.current;
    if (
      gone &&
      !gone.isConnected &&
      (!document.activeElement || document.activeElement === document.body)
    ) {
      last.current = null;
      target.current?.focus({ preventScroll: true });
    }
  });
}

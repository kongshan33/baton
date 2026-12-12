import { useSyncExternalStore } from 'react';

const query = '(prefers-reduced-motion: no-preference)';

function subscribe(listener: () => void) {
  const media = window.matchMedia?.(query);
  media?.addEventListener?.('change', listener);
  document.addEventListener('visibilitychange', listener);
  return () => {
    media?.removeEventListener?.('change', listener);
    document.removeEventListener('visibilitychange', listener);
  };
}

export function motionAllowed() {
  return !document.hidden && !!window.matchMedia?.(query).matches;
}

/** Suspend both event listeners and timers for decorative effects in hidden tabs. */
export function useMotion() {
  return useSyncExternalStore(subscribe, motionAllowed);
}

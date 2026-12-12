import { useCallback, useEffect, useRef, useState } from 'react';
import { motionAllowed, useMotion } from './useMotion';

export type Reaction = 'hop' | 'celebrate';

/** Keep feedback short-lived, even across the navigation following a successful write. */
export function useBatonReaction() {
  const visible = useMotion();
  const [event, setEvent] = useState<{ reaction: Reaction; taskId?: string } | null>(null);
  const play = useCallback((reaction: Reaction, taskId?: string) => {
    if (motionAllowed()) setEvent({ reaction, taskId });
  }, []);
  useEffect(() => {
    if (!event) return;
    if (!visible) {
      setEvent(null);
      return;
    }
    const timer = window.setTimeout(() => setEvent(null), 950);
    return () => clearTimeout(timer);
  }, [event, visible]);
  return { event: visible ? event : null, play, visible };
}

/** Null snapshots (including background tabs and reconnection) always establish a new baseline. */
export function useHomeReaction(projectId: string, needs: number | null, delivered: number | null) {
  const { event, play, visible } = useBatonReaction();
  const previous = useRef<{
    projectId: string;
    needs: number | null;
    delivered: number | null;
  } | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = visible ? { projectId, needs, delivered } : null;
    if (!visible || before?.projectId !== projectId) return;
    if (
      (before.needs && needs === 0) ||
      (before.delivered !== null && delivered !== null && delivered > before.delivered)
    ) {
      play('celebrate');
    }
  }, [visible, projectId, needs, delivered, play]);
  return { event, play };
}

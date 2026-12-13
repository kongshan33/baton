import { useLayoutEffect, useRef, useState } from 'react';
import type { NeedsYouItem } from '../types';

export const noticeId = (item: NeedsYouItem) => JSON.stringify([item.projectId, item.itemId]);
export const needId = (item: NeedsYouItem) => item.itemId;

/** Compare complete snapshots. A missing snapshot (e.g. a resync) resets the baseline. */
export function useArrivals<T>(items: readonly T[] | null, id: (item: T) => string) {
  const previous = useRef<Set<string> | null>(null);
  const [arrivals, setArrivals] = useState(() => new Set<string>());
  useLayoutEffect(() => {
    const before = previous.current;
    const current = items && new Set(items.map(id));
    previous.current = current;
    const added = new Set<string>();
    if (before && current) {
      for (const key of current) if (!before.has(key)) added.add(key);
    }
    setArrivals((old) => (old.size || added.size ? added : old));
  }, [items, id]);
  return arrivals;
}

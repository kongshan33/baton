import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import type { IdentityView, NeedsYouItem, NeedsYouListView } from '../types';
/** Poll external policy changes as well as notices outside the current project event stream. */
export const NEEDS_POLL_MS = 5000;
export interface NeedsYouSummary {
  /** Authorized items, or null before the first successful read. */
  items: NeedsYouItem[] | null;
  error: string | null;
}
/** Wildcard-project owners read the cross-project list (`needs_you_list`, R23.7). */
export const canReadAllProjects = (identity: IdentityView) =>
  identity.role === 'owner' && identity.projects.includes('*');
export function useNeedsYou(identity: IdentityView, projectId: string): NeedsYouSummary {
  const all = canReadAllProjects(identity);
  const list = useQuery({
    queryKey: ['needs-you', identity.id, all ? null : projectId],
    queryFn: async ({ signal }) => {
      const items = new Map<string, NeedsYouItem>();
      let cursor: string | null = null;
      do {
        const page: NeedsYouListView = await api(
          'needs_you_list',
          {
            ...(all ? {} : { projectId }),
            ...(cursor ? { cursor } : {}),
            limit: 500,
          },
          signal,
        );
        for (const item of page.items) {
          const key = JSON.stringify([item.projectId, item.itemId]);
          const previous = items.get(key);
          if (!previous || item.createdAt >= previous.createdAt) items.set(key, item);
        }
        cursor = page.nextCursor;
      } while (cursor);
      return [...items.values()];
    },
    refetchInterval: NEEDS_POLL_MS,
  });
  return { items: list.error ? null : (list.data ?? null), error: list.error?.message ?? null };
}

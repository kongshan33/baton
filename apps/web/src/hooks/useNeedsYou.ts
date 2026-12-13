import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { tr } from '../i18n';
import type {
  IdentityView,
  NeedsYouItem,
  NeedsYouListView,
  TodayMenuCounts,
  TodayProjection,
} from '../types';

// Menu snapshots are read-only and may have different control grants from
// the Web snapshot. Compare scope and totals, not hashes across these reads.
export function accountMatches(
  menu: TodayMenuCounts,
  active: readonly { id: string }[],
  projection: TodayProjection,
  items: readonly NeedsYouItem[],
) {
  const visible = new Set(active.map((p) => p.id));
  const perProject = new Map<string, number>();
  for (const item of items)
    perProject.set(item.projectId, (perProject.get(item.projectId) ?? 0) + 1);
  let decisions = 0,
    acceptance = 0;
  for (const { projectId, counts } of menu.projects) {
    if (!visible.delete(projectId) || counts.decisions !== (perProject.get(projectId) ?? 0))
      return false;
    if (
      projectId === projection.projectId &&
      (projection.counts.decisions !== counts.decisions ||
        projection.counts.acceptance !== counts.acceptance)
    )
      return false;
    decisions += counts.decisions;
    acceptance += counts.acceptance;
  }
  return (
    !visible.size &&
    decisions === items.length &&
    decisions === menu.decisions &&
    acceptance === menu.acceptance
  );
}
/** Poll external policy changes as well as notices outside the current project event stream. */
export const NEEDS_POLL_MS = 5000;
export interface NeedsYouSummary {
  /** Authorized items, or null before the first successful read. */
  items: NeedsYouItem[] | null;
  today?: TodayMenuCounts;
  error: string | null;
}
/** Wildcard-project owners read the cross-project list (`needs_you_list`, R23.7). */
export const canReadAllProjects = (identity: IdentityView) =>
  identity.role === 'owner' && identity.projects.includes('*');
export function useNeedsYou(
  identity: IdentityView,
  projectId: string,
  scope: string,
): NeedsYouSummary {
  const all = canReadAllProjects(identity);
  const list = useQuery({
    queryKey: ['needs-you', identity.id, all ? null : projectId, scope],
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const items = new Map<string, NeedsYouItem>();
      const seen = new Set<string>();
      let today: TodayMenuCounts | undefined;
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
        if (all && !cursor && page.today?.scope === 'account') today = page.today;
        for (const item of page.items) {
          if (!all && item.projectId !== projectId) continue;
          const key = JSON.stringify([item.projectId, item.itemId]);
          const previous = items.get(key);
          if (!previous || item.createdAt >= previous.createdAt) items.set(key, item);
        }
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor))
          throw new Error(
            tr('待办列表已变化，请刷新。', 'The inbox changed. Refresh and try again.'),
          );
        if (cursor) seen.add(cursor);
      } while (cursor);
      return { items: [...items.values()], today };
    },
    refetchInterval: NEEDS_POLL_MS,
  });
  return {
    items: list.error || !list.isFetchedAfterMount ? null : (list.data?.items ?? null),
    today: list.error || !list.isFetchedAfterMount ? undefined : list.data?.today,
    error: list.error?.message ?? null,
  };
}

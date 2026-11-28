import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import type { IdentityView, NeedsYouItem, NeedsYouListView } from '../types';
/** The event stream covers only the current project, so other projects are polled at this rate. */
export const CROSS_PROJECT_POLL_MS = 5000;
export interface NeedsYouSummary {
  /** Items of every project, or null when only the current project can be read. */
  items: NeedsYouItem[] | null;
  /** More items exist beyond the first page. */
  more: boolean;
  error: string | null;
}
/** Wildcard-project owners read the cross-project list (`needs_you_list`, R23.7). */
export const canReadAllProjects = (identity: IdentityView) =>
  identity.role === 'owner' && identity.projects.includes('*');
export function useNeedsYou(identity: IdentityView): NeedsYouSummary {
  const all = canReadAllProjects(identity);
  const list = useQuery({
    queryKey: ['needs-you'],
    queryFn: () => api<NeedsYouListView>('needs_you_list', { limit: 200 }),
    enabled: all,
    refetchInterval: CROSS_PROJECT_POLL_MS,
  });
  return {
    items: all ? (list.data?.items ?? null) : null,
    more: !!list.data?.nextCursor,
    error: list.error?.message ?? null,
  };
}

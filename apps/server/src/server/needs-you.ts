import type { Store } from '../store/store.js';
import {
  formatNoticeSummary,
  inProgress,
  listNeedsYou,
  needsYou,
  type MergeEntrySnapshot,
  type NeedsYouContext,
  type NeedsYouListItem,
  type NeedsYouTaskInput,
} from '../projects/projects.js';
import { ApiError, type Principal } from './types.js';

export {
  formatNoticeSummary,
  inProgress,
  listNeedsYou,
  needsYou,
  type MergeEntrySnapshot,
  type NeedsYouContext,
  type NeedsYouListItem,
  type NeedsYouTaskInput,
};

/** Only wildcard-project principals (`projects = ['*']`) may query cross-project summaries (R23.3, R23.7). */
export function requireWildcardProjects(p: Principal) {
  if (p.role !== 'owner' || !p.projects.includes('*')) {
    throw new ApiError(403, 'cross-project summary requires wildcard project access');
  }
}

export function handleNeedsYouList(
  store: Store,
  principal: Principal,
  args: Record<string, unknown>,
) {
  requireWildcardProjects(principal);
  const cursor = typeof args.cursor === 'string' && args.cursor ? args.cursor : undefined;
  const limit =
    typeof args.limit === 'number' && Number.isInteger(args.limit) ? args.limit : undefined;
  try {
    return listNeedsYou(store, { cursor, limit });
  } catch (e) {
    throw new ApiError(400, e instanceof Error ? e.message : 'invalid cursor');
  }
}

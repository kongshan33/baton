import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import { tr } from '../i18n';
import { isInspectionId } from '../navigate';
import type {
  TodayItem,
  TodayPage,
  TodayProjection,
  TodayQuery,
  TodaySection,
  TodayView,
} from '../types';

const sections: TodaySection[] = ['decisions', 'acceptance', 'processing', 'drafts', 'saved'];

function expired() {
  return new ApiError(tr('今天的事项已变化，请重新读取。', 'Today changed. Reload the list.'), 409);
}

// Same snapshot only. Replayed cards may carry overlapping sets of requests.
export function mergeTodayPages(
  first: TodayProjection,
  next?: TodayProjection,
  section?: TodaySection,
) {
  if (
    !first.snapshotId ||
    ![...sections, 'inspections' as const, 'decisionCards' as const].every(
      (name) => Number.isSafeInteger(first.counts?.[name]) && first.counts[name] >= 0,
    ) ||
    (next &&
      (next.projectId !== first.projectId ||
        next.snapshotId !== first.snapshotId ||
        !section ||
        !next.sections[section]))
  )
    throw expired();
  const seen = new Set<string>();
  const requests = new Set<string>();
  const pages: TodayProjection['sections'] = {};
  for (const name of sections) {
    const base = first.sections[name];
    const more = name === section ? next?.sections[name] : undefined;
    if (!base) continue;
    const rows = new Map<string, TodayItem>();
    for (const row of [...base.items, ...(more?.items ?? [])]) {
      if (row.projectId !== first.projectId || !row.key) throw expired();
      if (seen.has(row.key)) continue;
      const matches = (item: { projectId: string; taskId: string | null }) =>
        item.projectId === row.projectId && item.taskId === row.taskId;
      if (row.kind === 'decision') {
        const previous = rows.get(row.key);
        const unique = row.requests.filter((need) => {
          if (
            !matches(need) ||
            !matches(need.view.key) ||
            need.view.key.kind !== 'request' ||
            need.view.key.objectId !== need.itemId
          )
            throw expired();
          if (requests.has(need.itemId)) return false;
          requests.add(need.itemId);
          return true;
        });
        if (unique.length)
          rows.set(row.key, {
            ...row,
            requests: [...(previous?.kind === 'decision' ? previous.requests : []), ...unique],
          });
      } else if (!rows.has(row.key)) {
        if ('view' in row && row.view && !matches(row.view.key)) throw expired();
        if (
          row.kind === 'candidate' &&
          (!matches(row.locator) ||
            (row.view &&
              (row.view.key.kind !== 'candidate' ||
                row.view.key.objectId !== row.locator.candidateId ||
                row.view.key.version !== row.locator.resultVersion)))
        )
          throw expired();
        if (
          row.kind === 'inspection' &&
          (row.taskId !== null ||
            !isInspectionId(row.inspectionId) ||
            !/^[a-f0-9]{64}$/.test(row.reportVersion) ||
            row.view.key.kind !== 'inspection' ||
            row.view.key.objectId !== row.inspectionId ||
            row.view.key.version !== row.reportVersion)
        )
          throw expired();
        rows.set(row.key, row);
      }
    }
    for (const key of rows.keys()) seen.add(key);
    // Each row came from the same typed section. The next cursor may deliberately be null.
    const page: TodayPage<TodayItem> = {
      items: [...rows.values()],
      nextCursor: (more ?? base).nextCursor,
    };
    Object.assign(pages, { [name]: page });
  }
  return { ...first, sections: pages };
}

export async function readToday(query: TodayQuery, signal: AbortSignal) {
  const result = await api<TodayView>('today_get', query, signal);
  const p = result.projection;
  if (!p) return result;
  if (
    p.projectId !== query.projectId ||
    (query.section ? !p.sections[query.section] : sections.some((k) => !p.sections[k]))
  )
    throw expired();
  return { ...result, projection: mergeTodayPages(p) };
}

// The bell can request just one other project's acceptance page. Keep it separate
// from the selected project's full snapshot and discard it when the panel closes.
export function useTodayProjection(
  projectId: string,
  scope: string,
  acceptanceOnly = false,
  enabled = true,
) {
  const client = useQueryClient();
  const queryKey = ['today', projectId, scope, acceptanceOnly ? 'acceptance' : 'home'] as const;
  const today = useQuery({
    queryKey,
    enabled,
    queryFn: async ({ signal }) => {
      const next = await readToday(
        { projectId, ...(acceptanceOnly ? { section: 'acceptance' } : {}) },
        signal,
      );
      const previous = client.getQueryData<TodayView>(queryKey)?.projection;
      // An unchanged snapshot includes any additional pages the user has opened.
      return previous && previous.snapshotId === next.projection?.snapshotId
        ? { ...next, projection: previous }
        : next;
    },
    // Same-session report corrections need not change the task status or emit an event.
    refetchInterval: (query) =>
      !acceptanceOnly &&
      query.state.data?.projection?.sections.processing?.items.some(
        (row) =>
          row.status === 'RUNNING' ||
          row.status === 'RECOVERING' ||
          row.status === 'QUEUED' ||
          !!row.mergeEntryId,
      )
        ? 5000
        : false,
    gcTime: 0,
  });
  const [loading, setLoading] = useState<TodaySection | null>(null);
  const pending = useRef<AbortController | null>(null);
  const projection =
    !enabled || today.error || !today.isFetchedAfterMount ? undefined : today.data?.projection;
  useEffect(() => {
    setLoading(null);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [projection?.snapshotId, projectId, scope]);

  async function onMore(section: TodaySection) {
    const cursor = projection?.sections[section]?.nextCursor;
    if (!cursor || !projection || pending.current || today.isFetching) return;
    const controller = new AbortController();
    pending.current = controller;
    setLoading(section);
    try {
      const { projection: next } = await readToday(
        { projectId, section, cursor },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (!next || next.sections[section]?.nextCursor === cursor) throw expired();
      const merged = mergeTodayPages(projection, next, section);
      client.setQueryData<TodayView>(queryKey, (current) =>
        current?.projection === projection ? { ...current, projection: merged } : undefined,
      );
    } catch {
      // Drop the entire old view before re-reading, including on 403 and 409.
      if (
        !controller.signal.aborted &&
        client.getQueryData<TodayView>(queryKey)?.projection === projection
      )
        await client.resetQueries({ queryKey, exact: true });
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setLoading(null);
      }
    }
  }
  return { today, queryKey, projection, loading, onMore };
}

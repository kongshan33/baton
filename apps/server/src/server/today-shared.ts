import { hash } from '../domain/hash.js';
import {
  Conflict,
  type ReportLocator,
  type TodayViewChange,
  type TodayViewControl,
  type TodayViewKey,
  type TodayViewReceipt,
} from '../domain/types.js';
import { readAllProjectRows } from '../projects/projects.js';
import type { Store } from '../store/store.js';
import { writeTodayView } from '../store/today-views.js';
import { hasProjectAccess, projectAccess } from './auth.js';
import { isCommandCenterUser } from './permissions.js';
import {
  ApiError,
  type CallContext,
  type NeedsYouItem,
  type Principal,
  type TodayItem,
  type TodayMenuCounts,
  type TodayNoticeTarget,
  type TodayPage,
  type TodayProjection,
  type TodayQuery,
  type TodayRows,
  type TodaySection,
} from './types.js';

/** B supplies sorted, visible, grouped rows. Queries and notifications share this source. */
export type TodayProvider = (
  store: Store,
  principal: Principal,
  projectId: string,
  options: { now: number; canWrite: boolean },
) => TodayRows;

/** Bind an event to its original result before delivery. This grants no read or write access. */
export type TodayNoticeProvider = (
  store: Store,
  source: { projectId: string; taskId: string; sourceEventId: string },
  now: number,
) => TodayNoticeTarget | null;

export function todayObjectKey(projectId: string, taskId: string | null, itemId?: string): string {
  if (!taskId && !itemId) throw new Conflict('missing today object');
  return hash(JSON.stringify([projectId, taskId, taskId ? null : itemId]));
}

export function todayRequestKey(item: NeedsYouItem): TodayViewKey {
  const { projectId, taskId, itemId, kind, requestId, createdAt, mergeBlock } = item;
  return {
    projectId,
    taskId,
    kind: 'request',
    objectId: itemId,
    version: hash(
      JSON.stringify([
        projectId,
        taskId,
        itemId,
        kind,
        requestId,
        createdAt,
        mergeBlock?.generation,
      ]),
    ),
  };
}

export function reportTarget(locator: ReportLocator): string {
  return (
    '/?' +
    new URLSearchParams({
      project: locator.projectId,
      report: locator.taskId,
      ...(locator.candidateId ? { candidate: locator.candidateId } : {}),
      specVersion: String(locator.specVersion),
      resultVersion: locator.resultVersion,
      reportVersion: locator.reportVersion,
    })
  );
}

const sections: TodaySection[] = ['decisions', 'acceptance', 'processing', 'drafts', 'saved'];

function checkScope(principal: Principal, projectId: string, taskId: string | null) {
  projectAccess(principal, projectId);
  if (principal.taskIds && (!taskId || !principal.taskIds.includes(taskId)))
    throw new ApiError(403, 'task access denied');
}

function controls(item: TodayItem): TodayViewControl[] {
  if (item.kind === 'decision') return item.requests.map((need) => need.view);
  return 'view' in item && item.view ? [item.view] : [];
}

/** Never count or page a projection from another project or a broader task scope. */
function checkRows(principal: Principal, projectId: string, rows: TodayRows) {
  projectAccess(principal, projectId);
  const keys = new Set<string>();
  const requests = new Set<string>();
  for (const section of sections) {
    for (const item of rows[section]) {
      checkScope(principal, projectId, item.taskId);
      const matches = (subject: { projectId: string; taskId: string | null }) =>
        subject.projectId === projectId && subject.taskId === item.taskId;
      if (
        !matches(item) ||
        (item.kind === 'candidate' && !matches(item.locator)) ||
        controls(item).some((view) => !matches(view.key))
      )
        throw new ApiError(403, 'today scope mismatch');
      if (keys.has(item.key)) throw new ApiError(503, 'duplicate today object');
      keys.add(item.key);
      if (item.kind !== 'decision') continue;
      if (!item.requests.length) throw new ApiError(503, 'empty decision');
      for (const need of item.requests) {
        if (!matches(need)) throw new ApiError(403, 'today request scope mismatch');
        if (requests.has(need.itemId)) throw new ApiError(503, 'duplicate today request');
        requests.add(need.itemId);
      }
    }
  }
  return requests.size;
}

export function paginateToday(
  principal: Principal,
  rows: TodayRows,
  query: TodayQuery,
): TodayProjection {
  const { projectId, section, cursor, limit = 20 } = query;
  if (
    !validId(projectId) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    (section !== undefined && !sections.includes(section)) ||
    (cursor !== undefined && (!section || typeof cursor !== 'string' || cursor.length > 160))
  )
    throw new ApiError(400, 'invalid today query');
  const decisions = checkRows(principal, projectId, rows);
  const snapshotId = hash(
    JSON.stringify([
      'today-v1',
      principal.id,
      principal.role,
      principal.identity,
      principal.channelClass,
      principal.generation,
      [...principal.projects].sort(),
      principal.taskIds?.slice().sort(),
      projectId,
      rows,
    ]),
  );
  const encode = (name: TodaySection, offset: number) =>
    offset + '.' + hash(JSON.stringify([snapshotId, name, offset]));
  let start = 0;
  if (cursor !== undefined && section) {
    if (!/^[1-9]\d{0,14}\.[0-9a-f]{64}$/.test(cursor))
      throw new ApiError(400, 'invalid today cursor');
    start = Number(cursor.split('.')[0]);
    if (cursor !== encode(section, start) || start >= rows[section].length)
      throw new ApiError(409, 'refresh today', 'today_snapshot_changed');
  }
  function page<T extends TodayItem>(name: TodaySection, items: T[]): TodayPage<T> {
    const end = start + limit;
    return {
      items: items.slice(start, end),
      nextCursor: end < items.length ? encode(name, end) : null,
    };
  }
  const pages: TodayProjection['sections'] = {};
  if (!section || section === 'decisions') pages.decisions = page('decisions', rows.decisions);
  if (!section || section === 'acceptance') pages.acceptance = page('acceptance', rows.acceptance);
  if (!section || section === 'processing') pages.processing = page('processing', rows.processing);
  if (!section || section === 'drafts') pages.drafts = page('drafts', rows.drafts);
  if (!section || section === 'saved') pages.saved = page('saved', rows.saved);
  return {
    projectId,
    snapshotId,
    sections: pages,
    counts: {
      decisions,
      decisionCards: rows.decisions.length,
      acceptance: rows.acceptance.length,
      inspections: rows.acceptance.filter((item) => item.kind === 'inspection').length,
      processing: rows.processing.length,
      drafts: rows.drafts.length,
      saved: rows.saved.length,
    },
  };
}

export function todayMenuCounts(
  store: Store,
  principal: Principal,
  provider: TodayProvider,
  now: number,
): TodayMenuCounts {
  const projects = readAllProjectRows(store)
    .filter((p) => p.lifecycle === 'active' && hasProjectAccess(principal, p.id))
    .map(({ id: projectId }) => {
      const rows = provider(store, principal, projectId, { now, canWrite: false });
      const { counts, snapshotId } = paginateToday(principal, rows, { projectId });
      return { projectId, counts, snapshotId };
    });
  return {
    scope: 'account',
    projects,
    decisions: projects.reduce((n, p) => n + p.counts.decisions, 0),
    acceptance: projects.reduce((n, p) => n + p.counts.acceptance, 0),
  };
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 512 && value.trim() === value
  );
}

function parseViewChange(input: Record<string, unknown>): TodayViewChange {
  const { key, expectedRevision, action } = input;
  if (
    Object.keys(input).length !== 3 ||
    !key ||
    typeof key !== 'object' ||
    Array.isArray(key) ||
    typeof expectedRevision !== 'number' ||
    !Number.isSafeInteger(expectedRevision) ||
    expectedRevision < 0
  )
    throw new ApiError(400, 'invalid today change');
  const { projectId, taskId, kind, objectId, version } = key as Record<string, unknown>;
  if (
    Object.keys(key).length !== 5 ||
    !validId(projectId) ||
    (taskId !== null && !validId(taskId)) ||
    !validId(objectId) ||
    typeof version !== 'string' ||
    !/^[a-f0-9]{64}$/.test(version) ||
    (kind !== 'request' && kind !== 'candidate' && kind !== 'inspection') ||
    (kind === 'candidate' && !taskId) ||
    (action !== 'defer' &&
      action !== 'clear_defer' &&
      action !== 'save' &&
      action !== 'restore' &&
      action !== 'mark_read' &&
      action !== 'mark_unread')
  )
    throw new ApiError(400, 'invalid today change');
  return { key: { projectId, taskId, kind, objectId, version }, expectedRevision, action };
}

export function applyTodayChange(
  store: Store,
  ctx: CallContext,
  cookieSession: string | undefined,
  input: Record<string, unknown>,
  provider: TodayProvider,
  now: number,
): TodayViewReceipt {
  const { principal } = ctx;
  if (!cookieSession || !isCommandCenterUser(ctx) || principal.role !== 'owner')
    throw new ApiError(403, 'command center session required', 'channel_not_allowed');
  const change = parseViewChange(input);
  const { projectId, taskId, kind, objectId, version } = change.key;
  checkScope(principal, projectId, taskId);
  try {
    return store.tx(() => {
      const rows = provider(store, principal, projectId, { now, canWrite: true });
      checkRows(principal, projectId, rows);
      for (const section of sections) {
        for (const item of rows[section]) {
          if (item.taskId !== taskId) continue;
          const control = controls(item).find(
            ({ key }) => key.kind === kind && key.objectId === objectId && key.version === version,
          );
          if (control) return writeTodayView(store, principal.id, change, now, control.allowed);
        }
      }
      throw new Conflict('expired today item');
    });
  } catch (error) {
    if (error instanceof Conflict)
      throw new ApiError(409, 'refresh today', 'today_snapshot_changed');
    throw error;
  }
}

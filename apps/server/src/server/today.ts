import { activeOperation, intentOf } from '../core/operations.js';
import { tr } from '../domain/i18n.js';
import { terminal, type Task } from '../domain/types.js';
import type { Store } from '../store/store.js';
import { todayControl } from '../store/today-views.js';
import { reportProject, reportSnapshot } from '../workflow/report-actions.js';
import { inboxItems, projectNeeds } from './needs-you.js';
import { channelOf, identityOf } from './permissions.js';
import {
  reportTarget,
  todayObjectKey,
  todayRequestKey,
  type TodayNoticeProvider,
  type TodayProvider,
} from './today-shared.js';
import type { TodayDecision, TodayNeed, TodayRows } from './types.js';

const stable = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
function needOrder(a: TodayNeed, b: TodayNeed) {
  const left = a.view.laterAt,
    right = b.view.laterAt;
  return (
    Number(left !== null) - Number(right !== null) ||
    (left ?? a.createdAt) - (right ?? b.createdAt) ||
    stable(a.itemId, b.itemId)
  );
}

interface Merge {
  id: string;
  task_id: string;
  state: string;
  updated_at: number;
}

function processing(store: Store, task: Task, entry: Merge | undefined, canWrite: boolean) {
  const operation = activeOperation(store, entry ? 'merge:' + entry.id : 'task:' + task.id);
  const stopPending = !!(task.stopRequested || operation?.cancel_by);
  const protectedMerge =
    entry &&
    (['signing', 'merging', 'pushing'].includes(entry.state) ||
      (operation && ['sign', 'push', 'sync'].includes(intentOf(operation).action)));
  const summary = stopPending
    ? tr('正在等待停止写入', 'Waiting for writes to stop')
    : entry
      ? tr(`合并队列 · ${entry.state}`, `Merge queue · ${entry.state}`)
      : operation && intentOf(operation).action === 'check'
        ? tr('正在检查', 'Checking')
        : task.status === 'PAUSED' && task.workflowFault
          ? task.workflowFault === 'review_dispatch'
            ? tr(
                '审查派工异常，原改动已保留，可重试审查。',
                'Review dispatch paused. Changes preserved. Retry review.',
              )
            : tr(
                '系统异常，任务已暂停。可查看详情并重试。',
                'System error. Check task details to retry.',
              )
          : task.status + ' · ' + task.phase;
  const params: Record<string, string> = entry
    ? { project: task.projectId, view: 'merge', entry: entry.id }
    : { project: task.projectId, running: task.id };
  return {
    kind: 'processing' as const,
    status: task.status,
    phase: task.phase,
    summary,
    stopPending,
    canCancel:
      canWrite && !stopPending && !protectedMerge && (!!entry || !terminal.has(task.status)),
    mergeEntryId: entry?.id ?? null,
    updatedAt:
      entry?.updated_at ?? task.stopRequestedAt ?? task.statusChangedAt ?? task.createdAt ?? 0,
    path: '/?' + new URLSearchParams(params),
  };
}

/** Build the complete authorized snapshot before the shared cursor or menu counts are applied. */
export const projectToday: TodayProvider = (store, principal, projectId, { now, canWrite }) => {
  const needs = projectNeeds(store, principal, projectId);
  const rows: TodayRows = { decisions: [], acceptance: [], processing: [], drafts: [], saved: [] };
  if (!store.db.prepare("SELECT 1 FROM projects WHERE id=? AND lifecycle='active'").get(projectId))
    return rows;
  const writable = canWrite && principal.role === 'owner' && identityOf(principal) === 'user';
  const permitted = principal.taskIds && new Set(principal.taskIds);
  const tasks = new Map<string, Task>();
  for (const row of store.db
    .prepare('SELECT id,doc FROM tasks WHERE project_id=?')
    .all(projectId)) {
    if (permitted && !permitted.has(String(row.id))) continue;
    const task = JSON.parse(String(row.doc)) as Task;
    if (task.id === row.id && task.projectId === projectId) tasks.set(task.id, task);
  }

  // projectNeeds has already deduplicated project + itemId. Defer changes only order.
  const groups = new Map<string, TodayDecision>();
  for (const item of needs) {
    const { taskId, itemId } = item;
    const key = todayObjectKey(projectId, taskId, itemId);
    const task = taskId && tasks.get(taskId);
    const request = {
      ...item,
      view: todayControl(store, principal.id, todayRequestKey(item), writable),
    };
    const group = groups.get(key);
    if (group) group.requests.push(request);
    else
      groups.set(key, {
        key,
        projectId,
        taskId,
        kind: 'decision',
        requests: [request],
        title: task ? task.title || task.goal : item.projectName,
        summary: item.summary,
        path: item.link,
        updatedAt: item.createdAt,
      });
  }
  for (const group of groups.values()) {
    const first = group.requests.sort(needOrder)[0];
    group.path = first.link;
    group.summary = first.summary;
    group.updatedAt = first.createdAt;
    rows.decisions.push(group);
  }
  rows.decisions.sort((a, b) => needOrder(a.requests[0], b.requests[0]) || stable(a.key, b.key));

  const merging = new Map<string, Merge>();
  const active = store.db
    .prepare(
      `SELECT id,task_id,CASE WHEN push_status='pushing' THEN 'pushing' ELSE state END AS state,
        updated_at FROM merge_entries WHERE project_id=? AND (
        state NOT IN ('cancelled','failed','merged','reverted') OR
        (state IN ('merged','reverted') AND push_status='pushing')
      ) ORDER BY position,id`,
    )
    .all(projectId) as unknown as Merge[];
  for (const entry of active)
    if (tasks.has(entry.task_id) && !merging.has(entry.task_id)) merging.set(entry.task_id, entry);
  let project: ReturnType<typeof reportProject> | undefined;
  for (const task of tasks.values()) {
    const taskId = task.id;
    const key = todayObjectKey(projectId, taskId);
    if (groups.has(key)) continue;
    const base = {
      key,
      projectId,
      taskId,
      title: task.title || task.goal,
      summary: task.goal,
      updatedAt: task.statusChangedAt ?? task.createdAt ?? 0,
    };
    const entry = merging.get(taskId);
    if (entry || task.stopRequested || (!terminal.has(task.status) && task.status !== 'DRAFT')) {
      rows.processing.push({ ...base, ...processing(store, task, entry, writable) });
    } else if (task.status === 'DRAFT') {
      rows.drafts.push({
        ...base,
        kind: 'draft',
        path: '/?' + new URLSearchParams({ project: projectId, draft: taskId }),
      });
    } else if (task.status === 'DONE') {
      project ??= reportProject(store, projectId);
      const { decision, invalidReason } = reportSnapshot(
        store,
        task,
        project,
        now,
        principal.id,
        writable,
      );
      const { locator, view, disposition } = decision;
      if (
        disposition.returned ||
        ['merged', 'reverted'].includes(disposition.enqueued?.state ?? '')
      )
        continue;
      const section = view && view.savedAt !== null ? rows.saved : rows.acceptance;
      section.push({
        ...base,
        kind: 'candidate',
        locator,
        view,
        invalidReason,
        path: reportTarget(locator),
        updatedAt: view?.savedAt ?? base.updatedAt,
      });
    }
  }
  if (
    store.hasInspections &&
    !permitted &&
    principal.role === 'owner' &&
    identityOf(principal) === 'user' &&
    channelOf(principal) === 'local'
  ) {
    const reports = store.db
      .prepare(
        `SELECT id,updated_at,json_extract(doc,'$.reportVersion') AS version,
      json_extract(doc,'$.clearedAt') AS cleared FROM inspections WHERE project_id=? AND state='reported'`,
      )
      .all(projectId);
    for (const row of reports) {
      const inspectionId = String(row.id),
        reportVersion = String(row.version);
      const view = todayControl(
        store,
        principal.id,
        {
          projectId,
          taskId: null,
          kind: 'inspection',
          objectId: inspectionId,
          version: reportVersion,
        },
        writable && row.cleared === null,
      );
      const section = view.readAt === null && row.cleared === null ? rows.acceptance : rows.saved;
      section.push({
        key: todayObjectKey(projectId, null, inspectionId),
        kind: 'inspection',
        taskId: null,
        inspectionId,
        reportVersion,
        projectId,
        view,
        title: tr('固定提交检查', 'Commit inspection'),
        summary:
          row.cleared === null
            ? tr('只读报告，打开后核对来源。', 'Read-only report. Open to check the source.')
            : tr('证据已清理', 'Evidence cleared'),
        path:
          '/?' +
          new URLSearchParams({ project: projectId, inspection: inspectionId, reportVersion }),
        updatedAt: Number(row.updated_at),
      });
    }
  }
  for (const section of [rows.acceptance, rows.processing, rows.drafts, rows.saved])
    section.sort((a, b) => b.updatedAt - a.updatedAt || stable(a.key, b.key));
  return rows;
};

/** A completion cursor identifies one sealed gate. Never upgrade an old event to a new result. */
export const todayNotice: TodayNoticeProvider = (
  store,
  { projectId, taskId, sourceEventId },
  now,
) => {
  if (!/^core:[1-9]\d*$/.test(sourceEventId)) return null;
  const task = store.get<Task>('tasks', taskId);
  if (!task || task.id !== taskId || task.projectId !== projectId || task.status !== 'DONE')
    return null;
  // A pending audit or request takes precedence over an acceptance banner.
  if (inboxItems(store, { projectId, taskIds: [taskId] }).some((item) => item.taskId === taskId))
    return null;
  const { completionCursor, decision } = reportSnapshot(
    store,
    task,
    reportProject(store, projectId),
    now,
  );
  const { locator } = decision;
  if (
    !completionCursor ||
    sourceEventId !== 'core:' + completionCursor ||
    !locator.candidateId ||
    decision.disposition.enqueued ||
    decision.disposition.returned
  )
    return null;
  return {
    kind: 'candidate',
    projectId,
    taskId,
    itemId: locator.candidateId,
    resultVersion: locator.resultVersion,
    reportVersion: locator.reportVersion,
    path: reportTarget(locator),
  };
};

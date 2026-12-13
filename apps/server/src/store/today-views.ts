import {
  Conflict,
  type TodayViewAction,
  type TodayViewChange,
  type TodayViewControl,
  type TodayViewKey,
  type TodayViewReceipt,
  type TodayViewState,
} from '../domain/types.js';
import type { Store } from './store.js';

function lookup(store: Store, actor: string, key: TodayViewKey) {
  if (!store.hasTodayViews) return;
  const row = store.db
    .prepare(
      `SELECT task_id,revision,later_at,saved_at,read_at,last_action FROM today_views
       WHERE principal_id=? AND project_id=? AND kind=? AND object_id=? AND version=?`,
    )
    .get(actor, key.projectId, key.kind, key.objectId, key.version);
  if (row && row.task_id !== key.taskId) throw new Conflict('today view task mismatch');
  return row;
}

function state(row: ReturnType<typeof lookup>): TodayViewState {
  return {
    revision: Number(row?.revision ?? 0),
    laterAt: row?.later_at == null ? null : Number(row.later_at),
    savedAt: row?.saved_at == null ? null : Number(row.saved_at),
    readAt: row?.read_at == null ? null : Number(row.read_at),
  };
}

function nextAction(key: TodayViewKey, current: TodayViewState): TodayViewAction {
  switch (key.kind) {
    case 'request':
      return current.laterAt === null ? 'defer' : 'clear_defer';
    case 'candidate':
      return current.savedAt === null ? 'save' : 'restore';
    case 'inspection':
      return current.readAt === null ? 'mark_read' : 'mark_unread';
  }
}

/** The caller supplies the authenticated principal and current, visible object. */
export function todayControl(
  store: Store,
  actor: string,
  key: TodayViewKey,
  canWrite: boolean,
): TodayViewControl {
  const current = state(lookup(store, actor, key));
  return {
    key,
    ...current,
    allowed: canWrite && store.hasTodayViews ? [nextAction(key, current)] : [],
  };
}

/** Call only after rebuilding the authorized projection inside this transaction. */
export function writeTodayView(
  store: Store,
  actor: string,
  change: TodayViewChange,
  now: number,
  allowed: readonly TodayViewAction[],
): TodayViewReceipt {
  if (!store.inTransaction || !store.hasTodayViews) throw new Conflict('v12 transaction required');
  const { key, action, expectedRevision } = change;
  const { projectId, taskId, kind, objectId, version } = key;
  if (!store.db.prepare("SELECT 1 FROM projects WHERE id=? AND lifecycle='active'").get(projectId))
    throw new Conflict('inactive project');
  if (
    taskId !== null &&
    !store.db.prepare('SELECT 1 FROM tasks WHERE project_id=? AND id=?').get(projectId, taskId)
  )
    throw new Conflict('today view task mismatch');
  const row = lookup(store, actor, key);
  const current = state(row);
  if (row?.last_action === action && expectedRevision + 1 === current.revision)
    return { applied: true, duplicate: true, revision: current.revision };
  if (
    expectedRevision !== current.revision ||
    action !== nextAction(key, current) ||
    !allowed.includes(action)
  )
    throw new Conflict('stale today view');
  const revision = current.revision + 1;
  store.db
    .prepare(
      `INSERT INTO today_views(principal_id, project_id, task_id, kind, object_id, version,
       revision, later_at, saved_at, read_at, last_action) VALUES (?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(principal_id, project_id, kind, object_id, version) DO UPDATE SET
       revision=excluded.revision, later_at=excluded.later_at, saved_at=excluded.saved_at,
       read_at=excluded.read_at, last_action=excluded.last_action`,
    )
    .run(
      actor,
      projectId,
      taskId,
      kind,
      objectId,
      version,
      revision,
      action === 'defer' ? now : null,
      action === 'save' ? now : null,
      action === 'mark_read' ? now : null,
      action,
    );
  return { applied: true, duplicate: false, revision };
}

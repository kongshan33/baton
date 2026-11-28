import { randomUUID } from 'node:crypto';
import { Conflict, type SameSourceSettingRef, type Task } from '../domain/types.js';
import type { Store } from '../store/store.js';

export type ReviewSettingScope = 'project' | 'task';
export type LocalReviewVia = 'command_center' | 'cli';

export interface ReviewSettingRow {
  scope: ReviewSettingScope;
  scopeId: string;
  sameSourceAllowed: boolean;
  updatedBy: string;
  via: LocalReviewVia;
  updatedAt: number;
}

export interface EffectiveSameSourceSetting {
  allowed: boolean;
  project: ReviewSettingRow | null;
  task: ReviewSettingRow | null;
  ref: SameSourceSettingRef | null;
}

function hasReviewSettingsTable(store: Store): boolean {
  return !!store.db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='review_settings'")
    .get();
}

export function getReviewSetting(
  store: Store,
  scope: ReviewSettingScope,
  scopeId: string,
): ReviewSettingRow | null {
  if (!hasReviewSettingsTable(store)) return null;
  const row = store.db
    .prepare(
      'SELECT scope, scope_id, same_source_allowed, updated_by, via, updated_at FROM review_settings WHERE scope=? AND scope_id=?',
    )
    .get(scope, scopeId) as
    | {
        scope: ReviewSettingScope;
        scope_id: string;
        same_source_allowed: number;
        updated_by: string;
        via: LocalReviewVia;
        updated_at: number;
      }
    | undefined;
  if (!row) return null;
  return {
    scope: row.scope,
    scopeId: row.scope_id,
    sameSourceAllowed: row.same_source_allowed === 1,
    updatedBy: row.updated_by,
    via: row.via,
    updatedAt: Number(row.updated_at),
  };
}

function latestAuditSource(
  store: Store,
  scope: ReviewSettingScope,
  scopeId: string,
): string | null {
  const row = store.db
    .prepare(
      "SELECT source FROM feed WHERE kind='review_setting.changed' AND json_extract(doc,'$.scope')=? AND json_extract(doc,'$.scopeId')=? ORDER BY cursor DESC LIMIT 1",
    )
    .get(scope, scopeId) as { source: string } | undefined;
  return row?.source ?? null;
}

/**
 * Effective same-source setting for a task: `project.allowed || task.allowed` (R2.15, design 3.4).
 * Task-level settings can grant permission for one task or revoke that task grant, never override a
 * project-level enablement.
 */
export function effectiveSameSourceSetting(
  store: Store,
  projectId: string,
  taskId?: string | null,
): EffectiveSameSourceSetting {
  const project = getReviewSetting(store, 'project', projectId);
  const task = taskId ? getReviewSetting(store, 'task', taskId) : null;
  const active = project?.sameSourceAllowed ? project : task?.sameSourceAllowed ? task : null;
  return {
    allowed: Boolean(active),
    project,
    task,
    ref: active
      ? {
          scope: active.scope,
          scopeId: active.scopeId,
          updatedBy: active.updatedBy,
          via: active.via,
          updatedAt: active.updatedAt,
          eventSource: latestAuditSource(store, active.scope, active.scopeId),
        }
      : null,
  };
}

export interface SetReviewSettingInput {
  scope: ReviewSettingScope;
  scopeId: string;
  projectId: string;
  allowed: boolean;
  updatedBy: string;
  via: LocalReviewVia;
  now?: number;
}

export function setReviewSetting(store: Store, input: SetReviewSettingInput) {
  if (input.scope !== 'project' && input.scope !== 'task')
    throw new Conflict('scope must be project or task');
  if (input.via !== 'command_center' && input.via !== 'cli')
    throw new Conflict('local channel required');
  if (!input.scopeId.trim() || !input.projectId.trim() || !input.updatedBy.trim())
    throw new Conflict('scopeId, projectId and updatedBy are required');
  if (input.scope === 'task') {
    const task = store.get<Task>('tasks', input.scopeId);
    if (!task || task.projectId !== input.projectId)
      throw new Conflict('task missing or belongs to another project');
  }
  const at = input.now ?? Date.now();
  return store.tx(() => {
    const prev = getReviewSetting(store, input.scope, input.scopeId);
    const from = prev?.sameSourceAllowed ?? false;
    const to = input.allowed === true;
    store.sql(
      `INSERT INTO review_settings(scope, scope_id, same_source_allowed, updated_by, via, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(scope, scope_id) DO UPDATE SET
         same_source_allowed = excluded.same_source_allowed,
         updated_by = excluded.updated_by,
         via = excluded.via,
         updated_at = excluded.updated_at`,
      input.scope,
      input.scopeId,
      to ? 1 : 0,
      input.updatedBy,
      input.via,
      at,
    );
    const eventSource = `review_setting.changed:${randomUUID()}`;
    store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      eventSource,
      input.projectId,
      input.scope === 'task' ? input.scopeId : null,
      'review_setting.changed',
      JSON.stringify({
        scope: input.scope,
        scopeId: input.scopeId,
        from,
        to,
        by: input.updatedBy,
        via: input.via,
        at,
      }),
    );
    const effective = effectiveSameSourceSetting(
      store,
      input.projectId,
      input.scope === 'task' ? input.scopeId : null,
    );
    return {
      scope: input.scope,
      scopeId: input.scopeId,
      from,
      allowed: to,
      effectiveAllowed: effective.allowed,
      updatedBy: input.updatedBy,
      via: input.via,
      updatedAt: at,
      eventSource,
    };
  });
}

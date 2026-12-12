import {
  terminal,
  type Attempt,
  type Effect,
  type ExecutionView,
  type Task,
} from '../domain/types.js';
import type { Store } from '../store/store.js';

interface LastOperation {
  id: string;
  state: string;
  created_at: number;
  cancel_by: string | null;
  doc: string;
}
function last(store: Store, owner: string) {
  if (!store.hasOperations) return;
  return store.db
    .prepare(
      'SELECT id,state,created_at,cancel_by,doc FROM operations WHERE owner=? ORDER BY rowid DESC LIMIT 1',
    )
    .get(owner) as unknown as LastOperation | undefined;
}
function projection(
  row: LastOperation,
  cancel: ExecutionView['allowedActions'][number] | null,
): ExecutionView {
  const { attempt, action } = JSON.parse(row.doc);
  const stopRequested = !!row.cancel_by;
  const stopConfirmed = !['pending', 'running', 'unknown'].includes(row.state);
  return {
    operationId: row.id,
    attemptId: attempt,
    executor: action === 'check' ? 'check' : 'git',
    action,
    state: stopConfirmed
      ? 'stopped'
      : row.state === 'unknown'
        ? 'unknown'
        : stopRequested
          ? 'stopping'
          : row.state === 'pending'
            ? 'pending'
            : 'running',
    stopConfirmed,
    stopRequested,
    allowedActions: cancel && !stopRequested && !stopConfirmed ? [cancel] : [],
  };
}

export function mergeExecution(store: Store, entryId: string, cancellable: boolean) {
  const row = last(store, 'merge:' + entryId);
  return row ? projection(row, cancellable ? 'merge_cancel' : null) : null;
}

export function taskExecution(store: Store, t: Task, manage: boolean): ExecutionView | null {
  const canCancel =
    manage &&
    !terminal.has(t.status) &&
    t.stopRequested !== 'cancel' &&
    t.stopRequested !== 'budget';
  const row = last(store, 'task:' + t.id);
  const attempt = t.activeRun
    ? store.get<Attempt>('attempts', t.activeRun)
    : store.all<Attempt>('attempts').findLast((a) => a.taskId === t.id);
  if (
    row &&
    !t.activeRun &&
    (!attempt ||
      attempt.startedAt <= row.created_at ||
      ['pending', 'running', 'unknown'].includes(row.state))
  )
    return projection(row, canCancel ? 'tasks_cancel' : null);
  if (!attempt) return null;
  const effect = store.get<Effect>('effects', 'launch:' + attempt.runId);
  const stopConfirmed = attempt.status === 'stopped' && !t.activeRun;
  const stopRequested = !!t.stopRequested || (stopConfirmed && attempt.outcome === 'cancel');
  return {
    operationId: 'launch:' + attempt.runId,
    attemptId: attempt.runId,
    executor: 'agent',
    action: 'launch',
    state: stopConfirmed
      ? 'stopped'
      : t.status === 'RECOVERING' || effect?.status === 'unknown'
        ? 'unknown'
        : stopRequested
          ? 'stopping'
          : effect?.status === 'pending'
            ? 'pending'
            : 'running',
    stopRequested,
    stopConfirmed,
    allowedActions: canCancel && !stopConfirmed && !stopRequested ? ['tasks_cancel'] : [],
  };
}

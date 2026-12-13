import { taskExecution } from '../core/execution-view.js';
import { activeOperation } from '../core/operations.js';
import { hash } from '../domain/hash.js';
import { terminal, type Task } from '../domain/types.js';
import type { Store } from '../store/store.js';
import { ApiError, type TaskStopReceipt } from './types.js';

export function taskStopReceipt(store: Store, task: Task, manage: boolean): TaskStopReceipt {
  const execution = taskExecution(store, task, manage);
  const active = activeOperation(store, 'task:' + task.id);
  const owner = store.db.prepare('SELECT run_id FROM ownership WHERE task_id=?').get(task.id);
  const executionHeld = !!(
    task.activeRun ||
    owner ||
    active ||
    (execution && !execution.stopConfirmed)
  );
  const accepted = task.stopRequested === 'cancel' || task.status === 'CANCELLED';
  const requested = !!(
    task.stopRequested ||
    active?.cancel_by ||
    (execution?.stopRequested && !execution.stopConfirmed)
  );
  const unknown =
    execution?.state === 'unknown' ||
    (!!owner && task.activeRun !== owner.run_id) ||
    (!!task.activeRun && !execution) ||
    (!!active && active.id !== execution?.operationId);
  const stopConfirmed =
    !executionHeld &&
    !task.stopRequested &&
    (task.status === 'CANCELLED' || !!execution?.stopConfirmed);
  const operationId = active?.id ?? execution?.operationId ?? null;
  const attemptId = execution?.attemptId ?? null;
  const version = hash(
    JSON.stringify([
      task.projectId,
      task.id,
      task.version,
      task.specVersion,
      task.status,
      task.activeRun,
      task.stopRequested,
      owner?.run_id,
      operationId,
      attemptId,
      execution?.state,
      active?.cancel_by,
    ]),
  );
  return {
    projectId: task.projectId,
    taskId: task.id,
    version,
    operationId,
    attemptId,
    status: task.status,
    accepted,
    stopConfirmed,
    executionHeld,
    state: unknown
      ? 'unknown'
      : requested
        ? 'requested'
        : executionHeld
          ? 'active'
          : stopConfirmed
            ? 'stopped'
            : 'inactive',
    canCancel:
      manage && !terminal.has(task.status) && task.status !== 'DRAFT' && !requested && !unknown,
    duplicate: false,
  };
}

interface StopWrite {
  taskId: string;
  priorVersion: string;
  operationId: string | null;
  attemptId: string | null;
}

/** A timeout may only read back the original operation. No implicit retry or core.step(). */
export function boundStop(
  store: Store,
  task: Task,
  manage: boolean,
  ticket: string,
  expectedVersion?: string,
  cancel?: () => Task,
) {
  return store.tx(() => {
    const key = 'stop:' + ticket;
    const prior = store.get<StopWrite>('submissions', key);
    const current = taskStopReceipt(store, task, manage);
    if (prior) {
      if (
        prior.taskId !== task.id ||
        prior.operationId !== current.operationId ||
        prior.attemptId !== current.attemptId ||
        (cancel && prior.priorVersion !== expectedVersion)
      )
        throw new ApiError(409, 'stop target changed', 'stale_stop');
      return { ...current, duplicate: !!cancel };
    }
    if (!cancel) throw new ApiError(404, 'stop receipt missing', 'receipt_missing');
    if (!current.canCancel || current.version !== expectedVersion)
      throw new ApiError(409, 'stop target changed', 'stale_stop');
    const next = taskStopReceipt(store, cancel(), manage);
    if (!next.accepted) throw new ApiError(409, 'cancel not accepted', 'stale_stop');
    store.put('submissions', key, {
      taskId: task.id,
      priorVersion: current.version,
      operationId: current.operationId,
      attemptId: current.attemptId,
    } satisfies StopWrite);
    return next;
  });
}

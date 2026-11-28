import { randomUUID } from 'node:crypto';
import type { Store } from './store.js';
import type { Attempt, FailureKind, Task } from '../domain/types.js';

/** R11.1: the five P5 kinds of human intervention (contract_revision is used from P6). */
export type InterventionKind =
  | 'answer'
  | 'acceptance'
  | 'start_defaults'
  | 'unblock'
  | 'contract_revision';
export interface InterventionInput {
  taskId: string;
  projectId: string;
  kind: InterventionKind;
  phase: string | null;
  /** The request, decision, gate result or blocking event this operation answered. */
  causeRef: string;
  /** The same user operation submitted twice records once. */
  idempotencyKey: string;
  at: number;
}
/** Must run inside the transaction that records the operation's result. Returns false on a repeat. */
export function recordIntervention(store: Store, i: InterventionInput) {
  if (!store.inTransaction)
    throw new Error('interventions are recorded inside the operation transaction');
  const r = store.db
    .prepare(
      'INSERT OR IGNORE INTO interventions(id,task_id,project_id,kind,phase,cause_ref,idempotency_key,at) VALUES (?,?,?,?,?,?,?,?)',
    )
    .run(randomUUID(), i.taskId, i.projectId, i.kind, i.phase, i.causeRef, i.idempotencyKey, i.at);
  return Number(r.changes) === 1;
}
export function interventionCount(store: Store, taskId: string) {
  return Number(
    (
      store.db.prepare('SELECT count(*) AS n FROM interventions WHERE task_id=?').get(taskId) as {
        n: number;
      }
    ).n,
  );
}
/** R11.2: persisted when a task reaches DONE or FAILED. null means unknown, never 0. */
export interface TaskMetrics {
  id: string;
  projectId: string;
  status: 'DONE' | 'FAILED';
  finishedAt: number;
  interventions: number;
  totalSeconds: number | null;
  repairRounds: number;
  reassignments: number;
  failureKind: FailureKind | null;
}
export function computeTaskMetrics(store: Store, t: Task, status: 'DONE' | 'FAILED', now: number) {
  const failed = store
    .all<Attempt>('attempts')
    .filter((a) => a.taskId === t.id && a.failureKind)
    .at(-1)?.failureKind;
  return {
    id: t.id,
    projectId: t.projectId,
    status,
    finishedAt: now,
    interventions: interventionCount(store, t.id),
    // Tasks created before v5 have no creation time: their duration is unknown, not zero.
    totalSeconds: t.createdAt ? Math.max(0, Math.round((now - t.createdAt) / 1000)) : null,
    repairRounds: t.repairRounds,
    reassignments: t.reassignments ?? 0,
    failureKind: status === 'FAILED' ? (failed ?? 'unknown') : null,
  } satisfies TaskMetrics;
}
export function writeTaskMetrics(store: Store, m: TaskMetrics) {
  store.put('task_metrics', m.id, m);
}

import { hash } from '../domain/hash.js';
import {
  Conflict,
  type RecoveryIntent,
  type ResolveReceipt,
  type Task,
  type Pipeline,
} from '../domain/types.js';
import type { Store } from './store.js';

/** One submission per actor and client key. Raw keys and authentication material stay out of receipts. */
export interface RecoveryRecord {
  taskId: string;
  digest: string;
  receipt: ResolveReceipt;
  intent?: RecoveryIntent;
}
export function recoveryTicket(actor: RecoveryIntent['actor'], key: string) {
  return hash(JSON.stringify([actor.id, actor.generation, key]));
}
export function readRecovery(store: Store, ticket: string) {
  return store.get<RecoveryRecord>('submissions', 'resolve:' + ticket);
}
export function recordRecovery(store: Store, record: RecoveryRecord) {
  const { ticket } = record.receipt;
  if (!store.inTransaction || readRecovery(store, ticket))
    throw new Conflict('recovery submission conflict');
  store.put('submissions', 'resolve:' + ticket, record);
}
/** Only call from the workflow transaction that invalidates the intent or requeues the task. */
export function settleContinuation(
  store: Store,
  ticket: string,
  attemptId: string,
  outcome: 'invalidated' | 'requeued',
) {
  const row = readRecovery(store, ticket);
  if (
    !store.inTransaction ||
    !row?.intent?.continueAfterPass ||
    row.intent.attemptId !== attemptId ||
    row.receipt.continuation !== 'pending'
  )
    throw new Conflict('recovery already settled or replaced');
  row.receipt.continuation = outcome;
  store.put('submissions', 'resolve:' + ticket, row);
}
export function pendingContinuations(store: Store): RecoveryRecord[] {
  return store.db
    .prepare(
      "SELECT doc FROM submissions WHERE id GLOB 'resolve:*' AND json_extract(doc,'$.receipt.continuation')='pending' ORDER BY rowid",
    )
    .all()
    .map((row) => JSON.parse(String(row.doc)));
}

/** Block a second probe for this request even when it targets a different integration. */
export function recoveryInFlight(store: Store, taskId: string, requestId: string) {
  return !!store.db
    .prepare(
      `SELECT 1 FROM submissions s
     LEFT JOIN service_meta a ON a.id='certify-attempt:' || json_extract(s.doc,'$.intent.attemptId')
     WHERE s.id GLOB 'resolve:*' AND json_extract(s.doc,'$.taskId')=?
     AND json_extract(s.doc,'$.intent.binding.requestId')=?
     AND (json_extract(s.doc,'$.receipt.continuation')='pending' OR
          a.id IS NULL OR json_extract(a.doc,'$.status')='certifying') LIMIT 1`,
    )
    .get(taskId, requestId);
}

export function recordDependencyBuild(store: Store, ticket: string, jobId: string) {
  const row = readRecovery(store, ticket);
  if (
    !store.inTransaction ||
    !jobId ||
    row?.receipt.dependency !== 'approved' ||
    (row.receipt.buildJobId && row.receipt.buildJobId !== jobId)
  )
    throw new Conflict('unapproved or replaced dependency build');
  row.receipt.buildJobId = jobId;
  store.put('submissions', 'resolve:' + ticket, row);
}

/** Exclude mutable fleet observations. A successful probe must change these independently. */
export function recoveryEvidence(store: Store, task: Task, pipeline: Pipeline | undefined) {
  const candidate = pipeline?.candidateId ?? null;
  const records = ['checks', 'reviews'].map((table) =>
    store.db
      .prepare(
        'SELECT doc FROM ' +
          table +
          " WHERE json_extract(doc,'$.taskId')=? AND json_extract(doc,'$.candidateId')=? ORDER BY rowid",
      )
      .all(task.id, candidate)
      .map((row) => hash(String(row.doc))),
  );
  return hash(
    JSON.stringify([
      task.authorization,
      store.db
        .prepare('SELECT doc FROM authorizations WHERE task_id=? AND spec_version=?')
        .get(task.id, task.specVersion),
      store.get('policies', task.projectId),
      pipeline,
      candidate && store.get('candidates', candidate),
      records,
    ]),
  );
}

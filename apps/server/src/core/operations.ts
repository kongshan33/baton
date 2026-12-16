import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash } from '../domain/hash.js';
import {
  Conflict,
  type Candidate,
  type CheckRun,
  type Pipeline,
  type Policy,
  type Task,
} from '../domain/types.js';
import type { Store } from '../store/store.js';

export interface Owner {
  taskId: string;
  entryId?: string;
  resource: string;
}
type Action = 'check' | 'fetch' | 'hooks' | 'commit' | 'replay' | 'sign' | 'push' | 'sync';
const digest = (x: unknown) => hash(JSON.stringify(x));
const ownerKey = (o: Owner) => (o.entryId ? 'merge:' + o.entryId : 'task:' + o.taskId);
export const operationDir = (store: Store, id: string) => join(store.path + '.operations', id);

export function taskBinding(store: Store, t: Task, candidateId?: string | null) {
  const p = store.get<Pipeline>('pipelines', t.id);
  const c = store.get<Candidate>('candidates', candidateId ?? p?.candidateId ?? '');
  return {
    phase: t.phase,
    specVersion: t.specVersion,
    inputSeq: t.inputSeq,
    policyVersion: store.get<Policy>('policies', t.projectId)?.version,
    candidateId: c?.id ?? null,
    tree: c?.tree ?? null,
    archive: c?.sha256,
    pipelineCandidate: p?.candidateId,
    stage: p?.stage,
    checkSetVersion: p?.checkSetVersion ?? null,
  };
}
function binding(store: Store, owner: Owner, candidateId?: string | null) {
  const task = store.get<Task>('tasks', owner.taskId)!;
  const p = store.get<Pipeline>('pipelines', task.id);
  const target = owner.entryId
    ? store.db
        .prepare(
          `SELECT target_branch, candidate_id, resulting_candidate_id,
    target_revision_at_start,local_revision_at_start,remote_revision_at_start,remote_name,
    check_set_version,squash_revision,(SELECT max(version) FROM check_sets WHERE project_id=merge_entries.project_id) AS current_version
    FROM merge_entries WHERE id=?`,
        )
        .get(owner.entryId)
    : undefined;
  return {
    ...taskBinding(
      store,
      task,
      candidateId ??
        (target?.resulting_candidate_id as string | null) ??
        (target?.candidate_id as string | null),
    ),
    taskVersion: task.version,
    workspace: task.workspace,
    target,
    pipeline: p && {
      baseline: p.baselineCandidateId,
      qa: p.qaCheck?.candidateId,
      spec: p.specVersion,
      policy: p.policyVersion,
      input: p.inputSeq,
    },
    bound: store.db.prepare('SELECT check_set_version FROM tasks WHERE id=?').get(task.id)
      ?.check_set_version,
  };
}
interface Intent extends Owner {
  // The CAS base belongs to this specific checkout, not the original merge plan.
  syncBase?: string | null;
  id: string;
  attempt: string;
  action: Action;
  inputHash: string;
  binding: ReturnType<typeof binding>;
  projectId: string;
  deadline: number;
  recordCheck: boolean;
}
export interface Ticket {
  id: string;
  attempt: string;
  action: Action;
  bindingHash: string;
  inputHash: string;
}
export interface Result extends Ticket {
  quiescent: boolean;
  output: unknown;
  elapsedMs: number;
}
export interface Operation {
  inspection_id?: string | null;
  id: string;
  owner: string;
  step: string;
  state: 'pending' | 'running' | 'unknown' | 'ready';
  doc: string;
  cancel_by: string | null;
  result_hash: string | null;
}
export const intentOf = (row: Operation): Intent => JSON.parse(row.doc);
const ticket = (intent: Intent): Ticket => ({
  id: intent.id,
  attempt: intent.attempt,
  action: intent.action,
  bindingHash: digest(intent.binding),
  inputHash: intent.inputHash,
});
const active = "state IN ('pending','running','unknown')";
export function outstanding(store: Store) {
  if (!store.hasOperations) return [];
  return store.db
    .prepare('SELECT * FROM operations WHERE ' + active)
    .all() as unknown as Operation[];
}
export function activeOperation(store: Store, owner: string) {
  if (!store.hasOperations) return;
  return store.db
    .prepare('SELECT * FROM operations WHERE owner=? AND ' + active)
    .get(owner) as unknown as Operation | undefined;
}
export function resourceHeldByAnother(store: Store, owner: Owner) {
  return (
    store.hasOperations &&
    !!store.db
      .prepare('SELECT 1 FROM operations WHERE resource=? AND owner<>? AND ' + active)
      .get(owner.resource, ownerKey(owner))
  );
}
export function stopOperation(store: Store, owner: string, actor: string) {
  const row = activeOperation(store, owner);
  if (!row) return false;
  store.sql('UPDATE operations SET cancel_by=coalesce(cancel_by,?) WHERE id=?', actor, row.id);
  return true;
}

type CheckStartup = (ticket: Ticket) => string | undefined;
const workers = new WeakMap<Store, { worker: URL; checkStartup?: CheckStartup }>();
const children = new Set<string>();
export function enableOperations(store: Store, worker: URL, checkStartup?: CheckStartup) {
  workers.set(store, { worker, checkStartup });
}
interface Turn {
  owner: Owner;
  elapsed: number;
  reads: Map<string, number>;
  dispatch?: { intent: Intent; input: unknown; step: string };
}
const turns = new WeakMap<Store, Turn>();
export class AwaitingOperation extends Error {}
export function pendingDuration(store: Store) {
  return turns.get(store)?.elapsed ?? 0;
}
export function operationDuration(store: Store, inlineMs: number) {
  const turn = turns.get(store);
  if (!turn) return inlineMs;
  const elapsed = turn.elapsed;
  turn.elapsed = 0;
  return elapsed;
}

function readResult(store: Store, row: Operation): Result | undefined {
  try {
    const raw = readFileSync(join(operationDir(store, row.id), 'result.json'), 'utf8');
    if (row.result_hash && row.result_hash !== hash(raw)) return;
    const r: Result = JSON.parse(raw);
    const intent = intentOf(row);
    const expected = ticket(intent);
    if (intent.action === 'check') {
      const run = (r.output as { run: CheckRun }).run;
      if (
        run.id !== intent.attempt ||
        run.taskId !== intent.taskId ||
        run.candidateId !== intent.binding.candidateId ||
        (run.cleanup as { quiescent?: boolean })?.quiescent !== true
      )
        return;
    }
    if (
      !Object.entries(expected).every(([k, v]) => r[k as keyof Ticket] === v) ||
      r.quiescent !== true ||
      !Number.isSafeInteger(r.elapsedMs) ||
      r.elapsedMs < 0
    )
      return;
    return r;
  } catch {
    return;
  }
}
function isCurrent(store: Store, i: Intent) {
  return digest(i.binding) === digest(binding(store, i, i.binding.candidateId));
}

/** A completed push must be reconciled even when replanning would give perform a
 * different step key. Only the original ticket can supply a rejection. */
export function completedPush(store: Store, entryId: string, revision: string) {
  if (!store.hasOperations) return;
  const row = store.db
    .prepare(
      "SELECT * FROM operations WHERE owner=? AND state='ready' AND json_extract(doc,'$.action')='push' ORDER BY rowid DESC LIMIT 1",
    )
    .get('merge:' + entryId) as unknown as Operation | undefined;
  if (!row) return;
  const intent = intentOf(row);
  const result = readResult(store, row);
  if (
    !result ||
    intent.entryId !== entryId ||
    intent.binding.target?.squash_revision !== revision ||
    !isCurrent(store, intent)
  )
    return 'unknown';
  store.sql(
    'UPDATE operations SET consumed_at=coalesce(consumed_at,?) WHERE id=?',
    Date.now(),
    row.id,
  );
  return String((result.output as { kind?: string })?.kind ?? 'unknown');
}

export function lastSync(store: Store, entryId: string, revision: string) {
  if (!store.hasOperations) return;
  const row = store.db
    .prepare(
      "SELECT * FROM operations WHERE owner=? AND json_extract(doc,'$.action')='sync' ORDER BY rowid DESC LIMIT 1",
    )
    .get('merge:' + entryId) as unknown as Operation | undefined;
  if (!row) return;
  const intent = intentOf(row);
  if (intent.entryId !== entryId || intent.binding.target?.squash_revision !== revision) return;
  return { base: intent.syncBase, resume: row.state === 'pending' || row.state === 'ready' };
}

// A worker receives neither a database handle nor authority to schedule further work.
function claim(store: Store, job: NonNullable<Turn['dispatch']>) {
  const { intent: i, input } = job;
  const dir = operationDir(store, i.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const claimed = store.tx(
    () =>
      isCurrent(store, i) &&
      digest(input) === i.inputHash &&
      !!store.sql(
        "UPDATE operations SET state='running',claimed_at=? WHERE id=? AND state='pending' AND cancel_by IS NULL",
        Date.now(),
        i.id,
      ).changes,
  );
  if (!claimed) return;
  store.fault?.('after_claim');
  const { worker, checkStartup } = workers.get(store)!;
  const issued = ticket(i);
  // Only ordinary checks are recorded. Keep startup evidence out of the
  // operation input, durable intent, claim and result, including on recovery.
  const startup = i.action === 'check' && i.recordCheck ? checkStartup?.(issued) : undefined;
  const child = spawn(process.execPath, [fileURLToPath(worker), dir], {
    detached: true,
    stdio: ['pipe', 'ignore', 'ignore', startup ? 'pipe' : 'ignore'],
  });
  children.add(i.id);
  child.once('error', () => children.delete(i.id));
  child.once('exit', () => children.delete(i.id));
  child.stdin!.on('error', () => {
    /* An incomplete handoff has no stop receipt. */
  });
  const pipe = child.stdio[3];
  if (pipe && 'end' in pipe) {
    pipe.on('error', () => {
      /* A missing handoff makes the worker probe for itself. */
    });
    pipe.end(startup);
  }
  child.stdin!.end(JSON.stringify({ ticket: issued, input, hasStartup: !!startup }));
  child.unref();
}

/** Commit the decision and the next intent together, then claim outside the controller transaction. */
export function operationTurn<T>(
  store: Store,
  owner: Owner,
  advance: () => T,
  waiting: () => T,
  speculative = false,
): T {
  if (!workers.has(store)) return advance();
  if (store.inTransaction || turns.has(store)) throw new Conflict('nested execution turn');
  const key = ownerKey(owner);
  const held = activeOperation(store, key);
  if (held && (held.state !== 'pending' || held.cancel_by)) return waiting();
  const turn: Turn = { owner, elapsed: 0, reads: new Map() };
  let consumed: string[] = [];
  turns.set(store, turn);
  try {
    const value = store.tx(() => {
      try {
        // Gate calculation can encounter a later blind or mutation probe. Roll back
        // speculative findings, gate rows and charges, retaining just the next intent.
        const result = speculative ? store.tx(advance) : advance();
        consumed = store.db
          .prepare(
            "UPDATE operations SET state=CASE WHEN consumed_at IS NULL THEN 'stale' ELSE 'applied' END,consumed_at=? WHERE owner=? AND state='ready' RETURNING id",
          )
          .all(Date.now(), key)
          .map((r) => String(r.id));
        store.sql(
          "UPDATE operations SET state='stale',consumed_at=? WHERE owner=? AND state='pending'",
          Date.now(),
          key,
        );
        return result;
      } catch (error) {
        if (!(error instanceof AwaitingOperation)) throw error;
        if (turn.dispatch) {
          const { intent, step } = turn.dispatch;
          const prior = activeOperation(store, key);
          if (prior?.id !== intent.id) {
            if (prior)
              store.sql(
                "UPDATE operations SET state='stale',consumed_at=? WHERE id=? AND state='pending'",
                Date.now(),
                prior.id,
              );
            store.sql(
              "INSERT INTO operations(id,task_id,owner,resource,step,doc,state,created_at) VALUES(?,?,?,?,?,?,'pending',?)",
              intent.id,
              intent.taskId,
              key,
              intent.resource,
              step,
              JSON.stringify(intent),
              Date.now(),
            );
          }
        }
        return waiting();
      }
    });
    if (turn.dispatch) claim(store, turn.dispatch);
    for (const id of consumed) removeResult(store, id);
    return value;
  } finally {
    turns.delete(store);
  }
}

/** A suspended multi-step turn can read earlier receipts, but cannot repeat their side effects. */
export function perform<T>(
  store: Store,
  action: Action,
  input: unknown,
  inline: () => T,
  options: {
    candidateId?: string;
    recordCheck?: boolean;
    timeoutMs?: number;
    key?: unknown;
    syncBase?: string | null;
  } = {},
): T {
  const turn = turns.get(store);
  if (!turn) return inline();
  const owner = turn.owner,
    key = ownerKey(owner);
  const versions = binding(store, owner, options.candidateId);
  const inputHash = digest(input);
  const identity = digest([action, options.key ?? inputHash, versions]);
  // Blind checks can deliberately run the same command twice in a turn.
  const occurrence = turn.reads.get(identity) ?? 0;
  turn.reads.set(identity, occurrence + 1);
  const step = digest([identity, occurrence]);
  const ready = store.db
    .prepare("SELECT * FROM operations WHERE owner=? AND step=? AND state='ready'")
    .get(key, step) as unknown as Operation | undefined;
  if (ready) {
    const r = readResult(store, ready);
    if (!r) throw new Conflict('execution receipt unavailable');
    store.sql(
      'UPDATE operations SET consumed_at=coalesce(consumed_at,?) WHERE id=?',
      Date.now(),
      ready.id,
    );
    turn.elapsed += r.elapsedMs;
    return r.output as T;
  }
  const existing = activeOperation(store, key);
  if (
    existing?.state === 'pending' &&
    existing.step === step &&
    intentOf(existing).inputHash === inputHash
  ) {
    turn.dispatch = { intent: intentOf(existing), input, step };
    throw new AwaitingOperation();
  }
  if (resourceHeldByAnother(store, owner)) throw new AwaitingOperation();
  const intent: Intent = {
    ...owner,
    ...(action === 'sync' ? { syncBase: options.syncBase } : {}),
    id: randomUUID(),
    attempt: randomUUID(),
    action,
    inputHash,
    binding: versions,
    projectId: store.get<Task>('tasks', owner.taskId)!.projectId,
    deadline: Date.now() + (options.timeoutMs ?? 900000) + 30000,
    recordCheck: !!options.recordCheck,
  };
  turn.dispatch = { intent, input, step };
  throw new AwaitingOperation();
}

/** Only a matched, quiescent receipt can close a claimed operation. PID and TTL are not proof. */
export function reconcileOperations(
  store: Store,
  stopped: (intent: Intent, actor: string) => void,
  onlyTask?: string,
) {
  for (const row of outstanding(store)) {
    // Inspection receipts have no Task or Candidate and use their own snapshot binding.
    if (row.inspection_id || (onlyTask && row.owner !== 'task:' + onlyTask)) continue;
    const i = intentOf(row);
    const dir = operationDir(store, row.id);
    const current = isCurrent(store, i);
    if (row.state === 'pending' && current && !row.cancel_by) continue;
    const r = row.state === 'pending' ? undefined : readResult(store, row);
    if (row.state !== 'pending' && !r) {
      // Never infer a failed start from a missing PID. Acquire the exact same exclusive
      // ticket as the child. A late starter then cannot win, even across a second crash.
      if (!children.has(i.id) && revokeUnclaimed(dir, i.attempt)) {
        store.sql(
          "UPDATE operations SET state='pending',claimed_at=NULL,doc=? WHERE id=?",
          JSON.stringify({ ...i, attempt: randomUUID() }),
          i.id,
        );
        continue;
      }
      if (row.cancel_by || !current) {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        for (const path of [dir, join(dir, 'pre-commit'), join(dir, 'commit-msg')])
          if (existsSync(path)) writeFileSync(join(path, 'cancel'), '1', { mode: 0o600 });
      }
      if (
        row.state !== 'unknown' &&
        (!children.has(i.id) || Date.now() > i.deadline || existsSync(join(dir, 'result.json')))
      )
        store.sql("UPDATE operations SET state='unknown' WHERE id=?", i.id);
      continue;
    }
    if (r) store.fault?.('after_external');
    store.tx(() => {
      const state = row.cancel_by ? 'cancelled' : current ? 'ready' : 'stale';
      const now = Date.now();
      const changed = store.sql(
        'UPDATE operations SET state=?,finished_at=?,result_hash=? WHERE id=? AND ' + active,
        state,
        now,
        r ? digest(r) : null,
        row.id,
      );
      if (!changed.changes) return;
      if (state !== 'ready') {
        // Losing eligibility does not undo an external write. Keep the original
        // destination in proof-only mode, even if the stale step was its final fetch.
        if (
          i.entryId &&
          ((r && i.action === 'push') ||
            store.db
              .prepare(
                "SELECT 1 FROM operations WHERE owner=? AND state='ready' AND json_extract(doc,'$.action')='push'",
              )
              .get(row.owner))
        ) {
          store.sql(
            "UPDATE merge_entries SET push_error='awaiting_remote_proof' WHERE id=? AND push_status='pushing' AND squash_revision=?",
            i.entryId,
            i.binding.target?.squash_revision ?? null,
          );
        }
        store.sql(
          "UPDATE operations SET state='stale',consumed_at=? WHERE owner=? AND state='ready'",
          now,
          row.owner,
        );
        if (r && i.recordCheck) {
          const { run } = r.output as { run: CheckRun };
          store.put('checks', run.id, { ...run, ineligibleAt: now, passed: false });
        }
        if (row.cancel_by) stopped(i, row.cancel_by);
      }
    });
    if (row.cancel_by || !current) removeResult(store, i.id);
  }
}

// Removing transient output is never part of the proof. The ledger keeps its digest.
function removeResult(store: Store, id: string) {
  try {
    rmSync(join(operationDir(store, id), 'result.json'), { force: true });
  } catch {
    /* private spool */
  }
}
function revokeUnclaimed(dir: string, attempt: string) {
  const path = join(dir, 'claim-' + attempt);
  try {
    writeFileSync(path, 'revoked', { flag: 'wx', mode: 0o600, flush: true });
    return true;
  } catch {
    try {
      return readFileSync(path, 'utf8') === 'revoked';
    } catch {
      return false;
    }
  }
}

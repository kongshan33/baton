import { randomUUID } from 'node:crypto';
import { taskStem } from '../domain/task-names.js';
import { availableName, occupiedBranches } from '../workspace/task-workspace.js';
import { spawnSync } from 'node:child_process';
import { Conflict, type InputRequest, type Task } from '../domain/types.js';
import type { Store } from '../store/store.js';
import { recordIntervention } from '../store/interventions.js';

export interface CircuitBreakExtendResult {
  taskId: string;
  extended: true;
  newMaxRepairs: number;
  newMaxAttempts: number;
  newMaxMs: number;
  status: Task['status'];
}

export interface CircuitBreakHandoffResult {
  taskId: string;
  branch: string;
  status: Task['status'];
}

export interface CircuitBreakAbandonResult {
  taskId: string;
  status: 'FAILED';
}

/**
 * Transitions a task into `WAITING_INPUT (circuit_broken)` after 2 repair rounds fail to resolve
 * blocking issues, opening a blocker request with the 3 explicit Command Center exits (R34.6).
 */
export function enterCircuitBreak(
  store: Store,
  taskId: string,
  summary: string,
  now = Date.now(),
): InputRequest {
  const task = store.get<Task>('tasks', taskId);
  if (!task) throw new Conflict(`task not found: ${taskId}`);
  const req: InputRequest = {
    id: randomUUID(),
    taskId,
    question: `Repair circuit breaker triggered after ${task.repairRounds} rounds: ${summary}`,
    answer: null,
    status: 'open',
    specVersion: task.specVersion,
    kind: 'circuit_broken',
    options: ['extend_one_round', 'manual_handoff', 'abandon'],
    meta: { reason: 'circuit_broken', repairRounds: task.repairRounds },
  };
  store.tx(() => {
    const t = store.get<Task>('tasks', taskId)!;
    t.status = 'WAITING_INPUT';
    t.statusChangedAt = now;
    t.version++;
    store.put('tasks', t.id, t);
    store.put('requests', req.id, req);
    store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      `circuit_break.triggered:${req.id}`,
      t.projectId,
      t.id,
      'circuit_break.triggered',
      JSON.stringify({ taskId: t.id, repairRounds: t.repairRounds, summary }),
    );
  });
  return req;
}

/**
 * Exit 1 (R34.6, Property 121): Command_Center-only one-time extra repair round.
 * - Counts 1 human intervention.
 * - Allowed at most once per task (`task.circuitBreakExtended`).
 * - Extends repair budget by 1 round (`maxRepairs + 1`, `maxAttempts + 1`, and extends `maxMs`
 *   by `phaseMs` if spent time already reached `maxMs`) so the task does not immediately fail on
 *   original budget cap.
 */
export function circuitBreakExtend(
  store: Store,
  taskId: string,
  actor: string,
  idempotencyKey?: string,
  now = Date.now(),
): CircuitBreakExtendResult {
  const task = store.get<Task>('tasks', taskId);
  if (!task) throw new Conflict(`task not found: ${taskId}`);
  if (task.circuitBreakExtended) {
    throw new Conflict('circuit break extension already used once for this task');
  }
  if (task.status !== 'WAITING_INPUT') {
    throw new Conflict(`task must be WAITING_INPUT to extend circuit break (is ${task.status})`);
  }

  let result!: CircuitBreakExtendResult;
  store.tx(() => {
    const t = store.get<Task>('tasks', taskId)!;
    t.circuitBreakExtended = true;
    t.maxRepairs = Math.max(t.maxRepairs, t.repairRounds) + 1;
    t.maxAttempts = t.maxAttempts + 1;
    if (t.spentMs >= t.maxMs) {
      t.maxMs = t.spentMs + Math.max(t.phaseMs, 60_000);
    }
    t.status = 'QUEUED';
    t.phase = 'REPAIR';
    t.statusChangedAt = now;
    t.version++;
    store.put('tasks', t.id, t);

    for (const r of store
      .all<InputRequest>('requests')
      .filter((r) => r.taskId === taskId && r.status === 'open' && r.kind === 'circuit_broken')) {
      r.status = 'answered';
      r.answer = 'extend_one_round';
      store.put('requests', r.id, r);
    }

    recordIntervention(store, {
      taskId: t.id,
      projectId: t.projectId,
      kind: 'unblock',
      phase: 'REPAIR',
      causeRef: `circuit_break_extend:${t.id}`,
      idempotencyKey: idempotencyKey ?? `circuit_break_extend:${t.id}`,
      at: now,
    });

    store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      `circuit_break.extended:${t.id}:${now}`,
      t.projectId,
      t.id,
      'circuit_break.extended',
      JSON.stringify({
        taskId: t.id,
        actor,
        newMaxRepairs: t.maxRepairs,
        newMaxAttempts: t.maxAttempts,
        newMaxMs: t.maxMs,
      }),
    );

    result = {
      taskId: t.id,
      extended: true,
      newMaxRepairs: t.maxRepairs,
      newMaxAttempts: t.maxAttempts,
      newMaxMs: t.maxMs,
      status: t.status,
    };
  });

  return result;
}

/**
 * Exit 2 (R34.6): Export the task worktree to an independent handoff branch and mark task paused/handed off.
 */
export function circuitBreakHandoff(
  store: Store,
  taskId: string,
  branchName: string,
  actor: string,
  now = Date.now(),
): CircuitBreakHandoffResult {
  const task = store.get<Task>('tasks', taskId);
  if (!task) throw new Conflict(`task not found: ${taskId}`);
  const requested = branchName.trim();
  const safeBranch =
    requested ||
    'baton/' +
      availableName(
        'handoff-' + taskStem(task),
        task.workspace ? occupiedBranches(task.workspace) : new Set<string>(),
      );
  if (task.workspace) {
    // Neither an automatic suggestion nor a user-entered name may replace an existing branch.
    const res = spawnSync('git', ['-C', task.workspace, 'branch', '--', safeBranch, 'HEAD'], {
      encoding: 'utf8',
      timeout: 5000,
    });
    if (res.status !== 0) {
      throw new Conflict(`failed to export handoff branch ${safeBranch}: ${res.stderr.trim()}`);
    }
  }
  store.tx(() => {
    const t = store.get<Task>('tasks', taskId)!;
    t.handedOffBranch = safeBranch;
    t.status = 'PAUSED';
    t.statusChangedAt = now;
    t.version++;
    store.put('tasks', t.id, t);
    for (const r of store
      .all<InputRequest>('requests')
      .filter((r) => r.taskId === taskId && r.status === 'open' && r.kind === 'circuit_broken')) {
      r.status = 'answered';
      r.answer = `manual_handoff:${safeBranch}`;
      store.put('requests', r.id, r);
    }
    store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      `circuit_break.handed_off:${t.id}:${now}`,
      t.projectId,
      t.id,
      'circuit_break.handed_off',
      JSON.stringify({ taskId: t.id, actor, branch: safeBranch }),
    );
  });
  return { taskId, branch: safeBranch, status: 'PAUSED' };
}

/** Exit 3 (R34.6): Abandon the task and transition to FAILED while preserving candidate and evidence. */
export function circuitBreakAbandon(
  store: Store,
  taskId: string,
  actor: string,
  now = Date.now(),
): CircuitBreakAbandonResult {
  const task = store.get<Task>('tasks', taskId);
  if (!task) throw new Conflict(`task not found: ${taskId}`);
  store.tx(() => {
    const t = store.get<Task>('tasks', taskId)!;
    t.status = 'FAILED';
    t.error = 'abandoned at repair circuit breaker';
    t.statusChangedAt = now;
    t.version++;
    store.put('tasks', t.id, t);
    for (const r of store
      .all<InputRequest>('requests')
      .filter((r) => r.taskId === taskId && r.status === 'open' && r.kind === 'circuit_broken')) {
      r.status = 'superseded';
      store.put('requests', r.id, r);
    }
    store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      `circuit_break.abandoned:${t.id}:${now}`,
      t.projectId,
      t.id,
      'circuit_break.abandoned',
      JSON.stringify({ taskId: t.id, actor }),
    );
  });
  return { taskId, status: 'FAILED' };
}

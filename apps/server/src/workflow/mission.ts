import { randomUUID } from 'node:crypto';
import { hash } from '../domain/hash.js';
import { Conflict, type InputRequest, type Task } from '../domain/types.js';
import type { Store } from '../store/store.js';

export const MIN_MISSION_TASKS = 2;
export const MAX_MISSION_TASKS = 20;

export interface SequentialMission {
  id: string;
  projectId: string;
  groupMode: 'sequential';
  promptEnqueue: boolean;
  taskIds: string[];
  createdBy: string;
  createdAt: number;
}

/**
 * R17.5: deterministic idempotency key for "Merge A to start B" so Command_Center and CLI
 * confirmations deduplicate to the same MergeEntry.
 */
export function missionMergeIdempotencyKey(taskId: string, candidateId: string): string {
  return hash(`mission-merge:${taskId}:${candidateId}`);
}

/**
 * R17.1, Property 35: creates a sequential Mission of 2..20 tasks in one transaction.
 * Writes `missions`, `mission_tasks(position = 0..n-1)`, and for every task at index i >= 1
 * writes a `blocked_by(reason_type='waiting_merge', ref_task_id = taskIds[i - 1])`.
 * The first task (i = 0) gets NO `waiting_merge` record.
 */
export function createSequentialMission(
  store: Store,
  input: {
    projectId: string;
    taskIds: readonly string[];
    promptEnqueue?: boolean;
    createdBy: string;
    now?: number;
  },
): SequentialMission {
  if (input.taskIds.length < MIN_MISSION_TASKS || input.taskIds.length > MAX_MISSION_TASKS) {
    throw new Conflict(
      `sequential mission requires between ${MIN_MISSION_TASKS} and ${MAX_MISSION_TASKS} tasks`,
    );
  }
  const unique = new Set(input.taskIds);
  if (unique.size !== input.taskIds.length) {
    throw new Conflict('mission taskIds must not contain duplicates');
  }

  const createdAt = input.now ?? Date.now();
  const mission: SequentialMission = {
    id: randomUUID(),
    projectId: input.projectId,
    groupMode: 'sequential',
    promptEnqueue: Boolean(input.promptEnqueue),
    taskIds: [...input.taskIds],
    createdBy: input.createdBy,
    createdAt,
  };

  store.tx(() => {
    for (const taskId of input.taskIds) {
      const task = store.get<Task>('tasks', taskId);
      if (!task) throw new Conflict(`task not found: ${taskId}`);
      if (task.projectId !== input.projectId) {
        throw new Conflict(`task ${taskId} does not belong to project ${input.projectId}`);
      }
      const existing = store.db
        .prepare('SELECT mission_id FROM mission_tasks WHERE task_id=?')
        .get(taskId) as { mission_id: string } | undefined;
      if (existing) {
        throw new Conflict(`task ${taskId} already belongs to mission ${existing.mission_id}`);
      }
    }

    store.sql(
      'INSERT INTO missions(id,project_id,group_mode,prompt_enqueue,doc) VALUES (?,?,?,?,?)',
      mission.id,
      mission.projectId,
      mission.groupMode,
      mission.promptEnqueue ? 1 : 0,
      JSON.stringify(mission),
    );

    input.taskIds.forEach((taskId, position) => {
      store.sql(
        'INSERT INTO mission_tasks(mission_id,task_id,position) VALUES (?,?,?)',
        mission.id,
        taskId,
        position,
      );
      if (position >= 1) {
        store.sql(
          `INSERT INTO blocked_by(id,task_id,reason_type,ref_task_id,paths,ref_terminal_status,created_at,cleared_at)
           VALUES (?,?,?,?,?,?,?,NULL)`,
          randomUUID(),
          taskId,
          'waiting_merge',
          input.taskIds[position - 1],
          '[]',
          null,
          createdAt,
        );
      }
    });

    store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      `mission.created:${mission.id}`,
      mission.projectId,
      null,
      'mission.created',
      JSON.stringify({
        missionId: mission.id,
        taskIds: mission.taskIds,
        promptEnqueue: mission.promptEnqueue,
      }),
    );
  });

  return mission;
}

/**
 * R17.8: when a predecessor task terminates (FAILED or CANCELLED), replaces active `waiting_merge`
 * records referencing it with `predecessor_terminated` and creates a "cancel dependents / replan"
 * Needs-You request on each dependent task.
 */
export function onMissionPredecessorTerminated(
  store: Store,
  predecessorTaskId: string,
  terminalStatus: 'FAILED' | 'CANCELLED',
  now = Date.now(),
): string[] {
  const affected: string[] = [];
  store.tx(() => {
    const waiting = store.db
      .prepare(
        "SELECT id, task_id FROM blocked_by WHERE reason_type='waiting_merge' AND ref_task_id=? AND cleared_at IS NULL",
      )
      .all(predecessorTaskId) as Array<{ id: string; task_id: string }>;

    for (const row of waiting) {
      store.sql('UPDATE blocked_by SET cleared_at=? WHERE id=?', now, row.id);
      store.sql(
        `INSERT INTO blocked_by(id,task_id,reason_type,ref_task_id,paths,ref_terminal_status,created_at,cleared_at)
         VALUES (?,?,?,?,?,?,?,NULL)`,
        randomUUID(),
        row.task_id,
        'predecessor_terminated',
        predecessorTaskId,
        '[]',
        terminalStatus,
        now,
      );
      const dependent = store.get<Task>('tasks', row.task_id);
      if (dependent) {
        const req: InputRequest = {
          id: randomUUID(),
          taskId: dependent.id,
          question: `Predecessor task ${predecessorTaskId} ended with ${terminalStatus}. Cancel dependent task(s) or replan?`,
          answer: null,
          status: 'open',
          specVersion: dependent.specVersion,
          kind: 'blocker',
          options: ['cancel_dependents', 'replan'],
          meta: { predecessorTaskId, terminalStatus },
        };
        store.put('requests', req.id, req);
      }
      affected.push(row.task_id);
    }
  });
  return affected;
}

/**
 * R17.3: called inside the MergeEntry-merged transaction to unblock direct successor task(s)
 * and record their updated `baseRevision`.
 */
export function onMissionPredecessorMerged(
  store: Store,
  predecessorTaskId: string,
  mergedRevision: string,
  now = Date.now(),
): string[] {
  const unblocked: string[] = [];
  const waiting = store.db
    .prepare(
      "SELECT id, task_id FROM blocked_by WHERE reason_type='waiting_merge' AND ref_task_id=? AND cleared_at IS NULL",
    )
    .all(predecessorTaskId) as Array<{ id: string; task_id: string }>;

  for (const row of waiting) {
    store.sql('UPDATE blocked_by SET cleared_at=? WHERE id=?', now, row.id);
    const successor = store.get<Task & { baseRevision?: string }>('tasks', row.task_id);
    if (successor) {
      successor.baseRevision = mergedRevision;
      store.put('tasks', successor.id, successor);
    }
    unblocked.push(row.task_id);
  }
  return unblocked;
}

/** Reads all active (uncleared) `blocked_by` rows for a task. */
export function listActiveBlocks(
  store: Store,
  taskId: string,
): Array<{
  id: string;
  taskId: string;
  reasonType: 'scope_overlap' | 'waiting_merge' | 'predecessor_terminated';
  refTaskId: string;
  paths: string[];
  refTerminalStatus: string | null;
}> {
  return (
    store.db
      .prepare(
        'SELECT id, task_id, reason_type, ref_task_id, paths, ref_terminal_status FROM blocked_by WHERE task_id=? AND cleared_at IS NULL ORDER BY created_at, id',
      )
      .all(taskId) as Array<{
      id: string;
      task_id: string;
      reason_type: 'scope_overlap' | 'waiting_merge' | 'predecessor_terminated';
      ref_task_id: string;
      paths: string;
      ref_terminal_status: string | null;
    }>
  ).map((r) => ({
    id: r.id,
    taskId: r.task_id,
    reasonType: r.reason_type,
    refTaskId: r.ref_task_id,
    paths: JSON.parse(r.paths) as string[],
    refTerminalStatus: r.ref_terminal_status,
  }));
}

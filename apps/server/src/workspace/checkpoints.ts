import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Conflict, type Candidate, type Task } from '../domain/types.js';
import type { Store } from '../store/store.js';
import { recordIntervention } from '../store/interventions.js';
import { pathCollisions } from './collisions.js';

export interface CheckpointRecord {
  taskId: string;
  n: number;
  kind: 'turn' | 'attempt' | 'pre_rollback';
  attemptId: string | null;
  runId: string | null;
  tree: string | null;
  commit: string | null;
  status: 'pending' | 'ok' | 'missing' | 'deleted';
  reason: string | null;
  createdAt: number;
}

export function checkpointRef(taskId: string, n: number): string {
  return `refs/baton/checkpoints/${taskId}/${n}`;
}

function runGit(
  cwd: string,
  args: string[],
  envExtra?: Record<string, string>,
  timeoutMs = 20_000,
) {
  return spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
    env: {
      ...(process.env as Record<string, string>),
      GIT_TERMINAL_PROMPT: '0',
      ...(envExtra ?? {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * Captures a worktree snapshot into `refs/baton/checkpoints/<taskId>/<n>` using a temporary
 * `GIT_INDEX_FILE` without touching `HEAD`, any branch under `refs/heads/`, or the worktree's
 * own git index (R28.1～28.3, Property 99).
 * On failure, marks the checkpoint row `missing` and lets the task continue.
 */
export function checkpointCapture(
  store: Store,
  input: {
    taskId: string;
    worktree: string;
    kind: 'turn' | 'attempt' | 'pre_rollback';
    attemptId?: string | null;
    runId?: string | null;
    now?: number;
  },
): CheckpointRecord {
  const now = input.now ?? Date.now();
  let n = 1;
  store.tx(() => {
    const row = store.db
      .prepare('SELECT COALESCE(MAX(n), 0) AS m FROM checkpoints WHERE task_id=?')
      .get(input.taskId) as { m: number };
    n = row.m + 1;
    store.sql(
      `INSERT INTO checkpoints(task_id,n,kind,attempt_id,run_id,tree,"commit",status,reason,created_at)
       VALUES (?,?,?,?,?,NULL,NULL,'pending',NULL,?)`,
      input.taskId,
      n,
      input.kind,
      input.attemptId ?? null,
      input.runId ?? null,
      now,
    );
  });

  const tmpDir = mkdtempSync(join(tmpdir(), 'baton-ckpt-'));
  const tmpIndex = join(tmpDir, 'index');
  const envExtra = {
    GIT_INDEX_FILE: tmpIndex,
    GIT_AUTHOR_NAME: 'Baton Checkpoint',
    GIT_AUTHOR_EMAIL: 'checkpoint@baton.local',
    GIT_COMMITTER_NAME: 'Baton Checkpoint',
    GIT_COMMITTER_EMAIL: 'checkpoint@baton.local',
  };

  try {
    const rt = runGit(input.worktree, ['read-tree', 'HEAD'], envExtra);
    if (rt.status !== 0) throw new Error(`read-tree HEAD failed: ${rt.stderr}`);

    const add = runGit(input.worktree, ['add', '-A', '--', '.'], envExtra);
    if (add.status !== 0) throw new Error(`add -A failed: ${add.stderr}`);

    const wt = runGit(input.worktree, ['write-tree'], envExtra);
    if (wt.status !== 0) throw new Error(`write-tree failed: ${wt.stderr}`);
    const tree = wt.stdout.trim();

    const headSha = runGit(input.worktree, ['rev-parse', 'HEAD']).stdout.trim();
    const ct = runGit(
      input.worktree,
      [
        '-c',
        'commit.gpgsign=false',
        'commit-tree',
        tree,
        '-p',
        headSha,
        '-m',
        `checkpoint ${input.taskId}#${n}`,
      ],
      envExtra,
    );
    if (ct.status !== 0) throw new Error(`commit-tree failed: ${ct.stderr}`);
    const commit = ct.stdout.trim();

    const ref = checkpointRef(input.taskId, n);
    const upd = runGit(input.worktree, ['update-ref', ref, commit, '']);
    if (upd.status !== 0) throw new Error(`update-ref failed: ${upd.stderr}`);

    store.tx(() => {
      store.sql(
        'UPDATE checkpoints SET tree=?, "commit"=?, status=\'ok\', reason=NULL WHERE task_id=? AND n=?',
        tree,
        commit,
        input.taskId,
        n,
      );
    });
    return {
      taskId: input.taskId,
      n,
      kind: input.kind,
      attemptId: input.attemptId ?? null,
      runId: input.runId ?? null,
      tree,
      commit,
      status: 'ok',
      reason: null,
      createdAt: now,
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'checkpoint capture failed';
    store.tx(() => {
      store.sql(
        "UPDATE checkpoints SET status='missing', reason=? WHERE task_id=? AND n=?",
        reason,
        input.taskId,
        n,
      );
      const t = store.get<Task>('tasks', input.taskId);
      store.sql(
        'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
        `checkpoint.capture_failed:${input.taskId}:${n}:${now}`,
        t?.projectId ?? '',
        input.taskId,
        'checkpoint.capture_failed',
        JSON.stringify({ taskId: input.taskId, n, reason }),
      );
    });
    return {
      taskId: input.taskId,
      n,
      kind: input.kind,
      attemptId: input.attemptId ?? null,
      runId: input.runId ?? null,
      tree: null,
      commit: null,
      status: 'missing',
      reason,
      createdAt: now,
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

/** Lists all checkpoints for a task ordered by `n`. */
export function listCheckpoints(store: Store, taskId: string): CheckpointRecord[] {
  return (
    store.db.prepare('SELECT * FROM checkpoints WHERE task_id=? ORDER BY n').all(taskId) as Array<
      Record<string, unknown>
    >
  ).map((r) => ({
    taskId: String(r.task_id),
    n: Number(r.n),
    kind: String(r.kind) as CheckpointRecord['kind'],
    attemptId: r.attempt_id == null ? null : String(r.attempt_id),
    runId: r.run_id == null ? null : String(r.run_id),
    tree: r.tree == null ? null : String(r.tree),
    commit: r.commit == null ? null : String(r.commit),
    status: String(r.status) as CheckpointRecord['status'],
    reason: r.reason == null ? null : String(r.reason),
    createdAt: Number(r.created_at),
  }));
}

/** Computes unified diff between any two checkpoint commits (or HEAD and a checkpoint, R28.4). */
export function diffCheckpoints(worktree: string, fromCommit: string, toCommit: string): string {
  const res = runGit(worktree, [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    fromCommit,
    toCommit,
    '--',
  ]);
  return res.status === 0 ? res.stdout : '';
}

/**
 * Rolls back a task's worktree to target checkpoint `n` (R28.6～28.11, Property 100):
 * - Rejects terminal tasks or tasks with active writer (`rollback_stop_required`).
 * - Always captures a `pre_rollback` checkpoint first so rollback itself is reversible.
 * - Restores working tree via temporary index `read-tree <pre>` -> `read-tree -u --reset <target>`
 *   followed by refreshing worktree index to `HEAD`.
 * - Clears current candidate reference, records 1 intervention and `checkpoint.rolled_back`.
 */
export function checkpointRollback(
  store: Store,
  input: {
    taskId: string;
    targetN: number;
    actor: string;
    idempotencyKey?: string;
    now?: number;
  },
): { preRollbackN: number; rolledBackToN: number } {
  const now = input.now ?? Date.now();
  const task = store.get<Task>('tasks', input.taskId);
  if (!task) throw new Conflict(`task not found: ${input.taskId}`);
  if (['DONE', 'FAILED', 'CANCELLED'].includes(task.status)) {
    throw new Conflict('cannot rollback terminal task');
  }
  const hasOwner = Boolean(
    store.db.prepare('SELECT 1 FROM ownership WHERE task_id=?').get(task.id),
  );
  if (task.activeRun || hasOwner) {
    throw new Conflict('rollback_stop_required');
  }

  const targetRow = store.db
    .prepare('SELECT * FROM checkpoints WHERE task_id=? AND n=?')
    .get(task.id, input.targetN) as Record<string, unknown> | undefined;
  if (!targetRow || targetRow.status !== 'ok' || !targetRow.tree) {
    throw new Conflict(`checkpoint #${input.targetN} is not available`);
  }
  const targetTree = String(targetRow.tree);

  // 1. Capture pre_rollback checkpoint so this rollback can always be undone (Property 100).
  const pre = checkpointCapture(store, {
    taskId: task.id,
    worktree: task.workspace,
    kind: 'pre_rollback',
    now,
  });
  if (pre.status !== 'ok' || !pre.tree) {
    throw new Conflict('failed to capture pre_rollback checkpoint; aborting rollback');
  }

  // 2. Apply target tree via temporary index without modifying HEAD or branches.
  const tmpDir = mkdtempSync(join(tmpdir(), 'baton-rb-'));
  const tmpIndex = join(tmpDir, 'index');
  const envExtra = { GIT_INDEX_FILE: tmpIndex };
  try {
    const r1 = runGit(task.workspace, ['read-tree', pre.tree], envExtra);
    if (r1.status !== 0) throw new Error(r1.stderr);
    const ignored = runGit(
      task.workspace,
      ['ls-files', '--others', '--ignored', '--exclude-standard', '-z'],
      envExtra,
    );
    const incoming = runGit(task.workspace, [
      'diff',
      '--name-only',
      '--no-renames',
      '-z',
      pre.tree,
      targetTree,
      '--',
    ]);
    const caseFlag = runGit(task.workspace, ['config', '--bool', 'core.ignorecase']);
    if (
      ignored.status !== 0 ||
      incoming.status !== 0 ||
      (caseFlag.status !== 0 && caseFlag.status !== 1)
    )
      throw new Conflict('rollback_paths_unavailable');
    const collisions = pathCollisions(
      ignored.stdout.split('\0').filter(Boolean),
      incoming.stdout.split('\0').filter(Boolean),
      caseFlag.stdout.trim() === 'true',
    );
    if (collisions.length)
      throw new Conflict('rollback_ignored_path_conflict: ' + collisions.join(', '));
    const r2 = runGit(task.workspace, ['read-tree', '-u', '--reset', targetTree], envExtra);
    if (r2.status !== 0) {
      // Restore pre_rollback on failure
      runGit(task.workspace, ['read-tree', '-u', '--reset', pre.tree], envExtra);
      throw new Error(r2.stderr);
    }
    // Refresh worktree's own index to HEAD so `git status` accurately reflects changes vs HEAD
    runGit(task.workspace, ['read-tree', 'HEAD']);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }

  store.tx(() => {
    const p = store.get<{ id: string; candidateId: string | null }>('pipelines', task.id);
    if (p) {
      p.candidateId = null;
      store.put('pipelines', p.id, p);
    }
    // Clear latest candidate marker on task if any
    const cands = store.all<Candidate>('candidates').filter((c) => c.taskId === task.id);
    void cands;
    recordIntervention(store, {
      taskId: task.id,
      projectId: task.projectId,
      kind: 'unblock',
      phase: task.phase,
      causeRef: `checkpoint_rollback:${task.id}:${input.targetN}`,
      idempotencyKey:
        input.idempotencyKey ?? `checkpoint_rollback:${task.id}:${input.targetN}:${now}`,
      at: now,
    });
    store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      `checkpoint.rolled_back:${task.id}:${input.targetN}:${now}`,
      task.projectId,
      task.id,
      'checkpoint.rolled_back',
      JSON.stringify({
        taskId: task.id,
        actor: input.actor,
        preRollbackN: pre.n,
        rolledBackToN: input.targetN,
      }),
    );
  });

  return { preRollbackN: pre.n, rolledBackToN: input.targetN };
}

/** Marks any `pending` checkpoints as `missing` after an unclean restart (R28.2). */
export function recoverPendingCheckpoints(store: Store) {
  store.sql(
    "UPDATE checkpoints SET status='missing', reason='service_restarted' WHERE status='pending'",
  );
}

/** Batch deletes all `refs/baton/checkpoints/<taskId>/*` refs and marks rows deleted (R28.13). */
export function deleteTaskCheckpointRefs(store: Store, repoPath: string, taskId: string) {
  const rows = listCheckpoints(store, taskId).filter((c) => c.status === 'ok');
  if (rows.length > 0) {
    const stdin = rows.map((r) => `delete ${checkpointRef(taskId, r.n)}\n`).join('');
    spawnSync('git', ['-C', repoPath, 'update-ref', '--stdin'], {
      input: stdin,
      encoding: 'utf8',
      timeout: 15_000,
    });
  }
  store.sql(
    "UPDATE checkpoints SET status='deleted' WHERE task_id=? AND status<>'deleted'",
    taskId,
  );
}

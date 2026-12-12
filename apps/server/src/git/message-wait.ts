import { scan } from '../domain/secrets.js';
import { randomUUID } from 'node:crypto';
import { Conflict, type Task } from '../domain/types.js';
import type { Store } from '../store/store.js';
import { recordIntervention } from '../store/interventions.js';
import { perform } from '../core/operations.js';
import {
  computeHookFingerprint,
  resolveHooksPath,
  runCommitHooks,
  type HookFingerprintEntry,
} from './hooks.js';

export interface MessageWaitRecord {
  stage: 'freeze' | 'replay' | 'squash';
  parent: string;
  tree: string;
  hookModifiedFiles: string[];
  preCommitKey: string | null;
  hookFingerprint: HookFingerprintEntry[];
  text: string;
  output: string;
  since: number;
}

const MAX_HOOK_OUTPUT_BYTES = 64 * 1024;

function redactHookOutput(raw: string): string {
  const cleaned = raw
    .replace(/([a-z]+:\/\/)([^/\s:@]+):([^/\s@]+)@/gi, '$1[REDACTED]@')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]')
    .replace(/\b(sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,})\b/g, '[REDACTED]');
  return Buffer.byteLength(cleaned, 'utf8') > MAX_HOOK_OUTPUT_BYTES
    ? cleaned.slice(0, MAX_HOOK_OUTPUT_BYTES)
    : cleaned;
}

/**
 * Pure classifier for commit-hook failures (R25.3, R25.5, R25.34, Property 83):
 * - `commit-msg` failure NEVER goes to an Agent and NEVER consumes a repair round; it always
 *   creates a `MessageWait` for the human to edit the commit message.
 * - `pre-commit` failure goes to Agent repair (freeze) or MergeEntry `failed` (squash).
 */
export function classifyHookFailureDestination(
  stage: 'freeze' | 'replay' | 'squash',
  failedHook: 'pre-commit' | 'commit-msg',
): {
  destination: 'user_message_wait' | 'agent_repair' | 'merge_failed';
  consumesRepairRound: boolean;
} {
  if (failedHook === 'commit-msg') {
    return { destination: 'user_message_wait', consumesRepairRound: false };
  }
  if (stage === 'squash') {
    return { destination: 'merge_failed', consumesRepairRound: false };
  }
  return { destination: 'agent_repair', consumesRepairRound: true };
}

/** Records a `commit-msg` failure on a Task (`freeze` stage) without creating a Candidate or consuming repair rounds (R25.34). */
export function enterTaskMessageWait(
  store: Store,
  taskId: string,
  wait: Omit<MessageWaitRecord, 'output'> & { rawOutput: string },
  now = Date.now(),
): MessageWaitRecord {
  const record: MessageWaitRecord = {
    stage: wait.stage,
    parent: wait.parent,
    tree: wait.tree,
    hookModifiedFiles: wait.hookModifiedFiles,
    preCommitKey: wait.preCommitKey,
    hookFingerprint: wait.hookFingerprint,
    text: scan(wait.text).length ? '' : wait.text,
    output: redactHookOutput(wait.rawOutput),
    since: wait.since,
  };
  store.tx(() => {
    const t = store.get<Task & { commitMessageWait?: MessageWaitRecord | null }>('tasks', taskId);
    if (!t) throw new Conflict(`task not found: ${taskId}`);
    t.commitMessageWait = record;
    t.status = 'WAITING_INPUT';
    t.statusChangedAt = now;
    t.version++;
    store.put('tasks', t.id, t);
    store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      `commit_message.wait:${t.id}:${now}:${randomUUID()}`,
      t.projectId,
      t.id,
      'commit_message.wait',
      JSON.stringify({
        stage: record.stage,
        taskId: t.id,
        hookFingerprint: record.hookFingerprint,
      }),
    );
  });
  return record;
}

/**
 * Resolves a `commit-msg` wait on either a Task (`freeze`) or a MergeEntry (`replay` / `squash`)
 * by re-running ONLY `commit-msg` (reusing `preCommitKey`, R25.35～25.36, Property 83).
 */
export function resolveCommitMessageWait(
  store: Store,
  input: {
    ref: { taskId: string } | { entryId: string };
    repoPath: string;
    text: string;
    idempotencyKey: string;
    now?: number;
  },
):
  | { ok: true; stage: 'freeze' | 'replay' | 'squash'; nextState: string }
  | { ok: false; status: 400 | 409; output?: string; error: string } {
  const detected = scan(input.text);
  if (detected.length)
    return { ok: false, status: 400, error: 'commit_message_secret: ' + detected.join(', ') };
  const now = input.now ?? Date.now();

  if ('taskId' in input.ref) {
    const t = store.get<
      Task & {
        commitMessageWait?: MessageWaitRecord | null;
        commitMessageEdit?: { text: string; updatedAt: number } | null;
      }
    >('tasks', input.ref.taskId);
    if (!t || !t.commitMessageWait) {
      return { ok: false, status: 409, error: 'task is not waiting for commit message edit' };
    }
    const wait = t.commitMessageWait;
    const hookRes = checkMessage(store, {
      repoPath: input.repoPath,
      parent: wait.parent,
      tree: wait.tree,
      message: input.text,
      reusePreCommitKey: wait.preCommitKey,
    });
    if (!hookRes.ok) {
      const redacted = redactHookOutput(`${hookRes.stdout}\n${hookRes.stderr}`.trim());
      store.tx(() => {
        const cur = store.get<Task & { commitMessageWait?: MessageWaitRecord | null }>(
          'tasks',
          t.id,
        )!;
        if (cur.commitMessageWait) {
          cur.commitMessageWait = { ...cur.commitMessageWait, output: redacted };
          store.put('tasks', cur.id, cur);
        }
        store.sql(
          'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
          `commit_message.rejected:${t.id}:${now}:${randomUUID()}`,
          t.projectId,
          t.id,
          'commit_message.rejected',
          JSON.stringify({ stage: wait.stage, taskId: t.id }),
        );
      });
      return {
        ok: false,
        status: 400,
        output: redacted,
        error: 'commit-msg hook rejected message',
      };
    }
    store.tx(() => {
      const cur = store.get<
        Task & {
          commitMessageWait?: MessageWaitRecord | null;
          commitMessageEdit?: { text: string; updatedAt: number } | null;
        }
      >('tasks', t.id)!;
      cur.commitMessageEdit = { text: input.text, updatedAt: now };
      cur.commitMessageWait = null;
      cur.status = 'QUEUED';
      cur.statusChangedAt = now;
      cur.version++;
      store.put('tasks', cur.id, cur);
      recordIntervention(store, {
        taskId: cur.id,
        projectId: cur.projectId,
        kind: 'unblock',
        phase: cur.phase,
        causeRef: `commit_message:${cur.id}`,
        idempotencyKey: input.idempotencyKey,
        at: now,
      });
      store.sql(
        'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
        `commit_message.resolved:${cur.id}:${now}:${randomUUID()}`,
        cur.projectId,
        cur.id,
        'commit_message.resolved',
        JSON.stringify({ stage: wait.stage, taskId: cur.id }),
      );
    });
    return { ok: true, stage: 'freeze', nextState: 'QUEUED' };
  }

  // MergeEntry message_wait (replay or squash)
  const row = store.db
    .prepare(
      'SELECT id, project_id, task_id, state, message_wait_stage, message_wait FROM merge_entries WHERE id=?',
    )
    .get(input.ref.entryId) as
    | {
        id: string;
        project_id: string;
        task_id: string;
        state: string;
        message_wait_stage: 'replay' | 'squash' | null;
        message_wait: string | null;
      }
    | undefined;
  if (!row || row.state !== 'message_wait' || !row.message_wait || !row.message_wait_stage) {
    return { ok: false, status: 409, error: 'merge entry is not in message_wait' };
  }
  const wait = JSON.parse(row.message_wait) as MessageWaitRecord;
  const hookRes = checkMessage(store, {
    repoPath: input.repoPath,
    parent: wait.parent,
    tree: wait.tree,
    message: input.text,
    reusePreCommitKey: wait.preCommitKey,
  });
  if (!hookRes.ok) {
    const redacted = redactHookOutput(`${hookRes.stdout}\n${hookRes.stderr}`.trim());
    store.tx(() => {
      store.sql(
        'UPDATE merge_entries SET message_wait=?, updated_at=? WHERE id=?',
        JSON.stringify({ ...wait, output: redacted }),
        now,
        row.id,
      );
      store.sql(
        'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
        `commit_message.rejected:${row.id}:${now}:${randomUUID()}`,
        row.project_id,
        row.task_id,
        'commit_message.rejected',
        JSON.stringify({ stage: row.message_wait_stage, entryId: row.id }),
      );
    });
    return { ok: false, status: 400, output: redacted, error: 'commit-msg hook rejected message' };
  }

  const nextState = row.message_wait_stage === 'replay' ? 'verifying' : 'merging';
  store.tx(() => {
    store.sql(
      `UPDATE merge_entries
       SET state=?, message_override=?, message_final=?, message_wait_stage=NULL, message_wait=NULL, updated_at=?
       WHERE id=?`,
      nextState,
      input.text,
      row.message_wait_stage === 'squash' ? input.text : null,
      now,
      row.id,
    );
    recordIntervention(store, {
      taskId: row.task_id,
      projectId: row.project_id,
      kind: 'unblock',
      phase: 'FINALIZE',
      causeRef: `commit_message:${row.id}`,
      idempotencyKey: input.idempotencyKey,
      at: now,
    });
    store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      `commit_message.resolved:${row.id}:${now}:${randomUUID()}`,
      row.project_id,
      row.task_id,
      'commit_message.resolved',
      JSON.stringify({ stage: row.message_wait_stage, entryId: row.id }),
    );
  });
  return { ok: true, stage: row.message_wait_stage, nextState };
}

function checkMessage(store: Store, job: Parameters<typeof runCommitHooks>[0]) {
  const fingerprint = computeHookFingerprint(resolveHooksPath(job.repoPath));
  return perform(store, 'hooks', { ...job, fingerprint }, () => runCommitHooks(job));
}

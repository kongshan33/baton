import {
  Conflict,
  type AcceptanceItem,
  type Invariant,
  type ReviewerIndependence,
  type RiskLevel,
  type Task,
} from '../domain/types.js';
import type { Store } from '../store/store.js';
import { activeOperation } from '../core/operations.js';
import { tr } from '../domain/i18n.js';
import { cancelMergeEntry } from './merge.js';

const BLOCKING_MERGE_STATES = new Set(['signing', 'merging', 'pushing', 'merged', 'reverted']);
const CANCELLABLE_MERGE_STATES = new Set([
  'queued',
  'rebasing',
  'verifying',
  'waiting_clean_worktree',
  'message_wait',
  'signing_wait',
  'conflict',
]);

export function reworkState(store: Store, taskId: string) {
  const entries = store.db
    .prepare(
      'SELECT id,state,updated_at,candidate_id FROM merge_entries WHERE task_id=? ORDER BY position,id',
    )
    .all(taskId) as { id: string; state: string; updated_at: number; candidate_id: string }[];
  const active = entries.some((e) => activeOperation(store, 'merge:' + e.id));
  const blocker = entries.some((e) => BLOCKING_MERGE_STATES.has(e.state))
    ? tr(
        '已签入、正在签名、合并或推送，无法返工。',
        'Cannot rework during signing, merge, push or after merge.',
      )
    : active
      ? tr('等待合并执行停止后再返工。', 'Wait for merge execution to stop before rework.')
      : null;
  return { entries, blocker };
}

export interface ReworkDraftContract {
  parentTaskId: string;
  projectId: string;
  title: string;
  goal: string;
  scope: string;
  scopePaths?: string[];
  acceptance: string[];
  acceptanceItems?: AcceptanceItem[];
  riskLevel?: RiskLevel;
  invariants?: Invariant[];
  interfaceSignatures?: string[];
  minReviewerIndependence?: ReviewerIndependence;
  developerPreference?: { integrationId: string; model?: string | null } | null;
  reworkNote: string;
  cancelledMergeEntryIds: string[];
}

/**
 * Validates that a DONE task can be reworked without violating terminal-status immutability
 * or active/completed merge guarantees, cancels any pending pre-commit merge entries,
 * and returns the prepared follow-up draft contract fields.
 */
export function prepareTaskRework(
  store: Store,
  input: { taskId: string; reason: string; actor: string; now?: number },
): ReworkDraftContract {
  const reason = input.reason.trim();
  if (!reason) {
    throw new Conflict('rework reason is required');
  }

  const task = store.get<Task>('tasks', input.taskId);
  if (!task) {
    throw new Conflict('task not found');
  }
  if (task.status !== 'DONE') {
    throw new Conflict(`task must be DONE before rework (is ${task.status})`);
  }

  const { entries, blocker } = reworkState(store, task.id);
  if (blocker)
    throw new Conflict(
      entries.some((e) => BLOCKING_MERGE_STATES.has(e.state))
        ? 'cannot rework a task that is signing, pushing, or already merged'
        : blocker,
    );

  const now = input.now ?? Date.now();
  const cancelledMergeEntryIds: string[] = [];
  store.tx(() => {
    for (const entry of entries) {
      if (CANCELLABLE_MERGE_STATES.has(entry.state)) {
        if (!cancelMergeEntry(store, { entryId: entry.id, actor: input.actor, now }).cancelled)
          throw new Conflict('merge execution has not stopped');
        cancelledMergeEntryIds.push(entry.id);
      }
    }
  });

  const baseTitle = task.title || task.goal;
  return {
    parentTaskId: task.id,
    projectId: task.projectId,
    title: `返工：${baseTitle}`,
    goal: `${task.goal}\n\n返工说明：${reason}`,
    scope: task.scope,
    scopePaths: task.scopePaths ? [...task.scopePaths] : undefined,
    acceptance: [...task.acceptance],
    acceptanceItems: task.acceptanceItems ? task.acceptanceItems.map((a) => ({ ...a })) : undefined,
    riskLevel: task.riskLevel,
    invariants: task.invariants ? task.invariants.map((inv) => ({ ...inv })) : undefined,
    interfaceSignatures: task.interfaceSignatures ? [...task.interfaceSignatures] : undefined,
    minReviewerIndependence: task.minReviewerIndependence,
    developerPreference: task.developerPreference
      ? { ...task.developerPreference }
      : task.developerPreference,
    reworkNote: reason,
    cancelledMergeEntryIds,
  };
}

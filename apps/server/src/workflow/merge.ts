import { mergeExecution } from '../core/execution-view.js';
import {
  activeOperation,
  completedPush,
  intentOf,
  lastSync,
  operationTurn,
  perform,
  resourceHeldByAnother,
  stopOperation,
} from '../core/operations.js';
import { pathCollisions } from '../workspace/collisions.js';
import { scan } from '../domain/secrets.js';
import { taskStem } from '../domain/task-names.js';
import { hash } from '../domain/hash.js';
import { tr } from '../domain/i18n.js';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  Conflict,
  isInspectionId,
  terminal,
  type Candidate,
  type ExecutionView,
  type InputRequest,
  type MergeBlock,
  type MergeCancellationView,
  type MergeRecoveryReply,
  type MergeRecoveryRequest,
  type MergeRecoveryView,
  type Pipeline,
  type Policy,
  type Review,
  type Task,
} from '../domain/types.js';
import { verifyEvidenceChain } from '../domain/evidence-chain.js';
import type { Store } from '../store/store.js';
import {
  clearMergeBlock,
  readMergeBlock,
  readMergeRecoveryBinding,
  recordMergeBlock,
} from '../store/merge-blocks.js';
import { latestPolicySnapshot, listGateCheckResults } from '../store/v08.js';
import { checkSetState } from '../checks/sets.js';
import { changedTreePaths, git } from '../workspace/workspace.js';
import {
  enqueueDigest,
  matchesEnqueue,
  mergeFollowup,
  recordMergeEvent,
  replayProblems,
  runReplayChecks,
  saveReplay,
  repairSourceCurrent,
  sourceProblems,
} from './merge-replay.js';
import { readConfigGroup } from '../git/config.js';
import { createCommitTree } from '../git/commit.js';
import { computeHookFingerprint, resolveHooksPath, runCommitHooks } from '../git/hooks.js';
import { finalMessage, type CommitMessageFacts } from '../git/message.js';
import { executePush, pushPlan, inspectPushRange } from '../git/push.js';
import {
  commitHasSignatureHeader,
  createSignedSquashCommit,
  readSigningConfig,
  redactGitOutput,
} from '../git/sign.js';
import { parseBatonTrailers, type BatonCommitTrailers } from '../git/trailers.js';
import { onMissionPredecessorMerged } from './mission.js';

export type CheckedOutBlockReason =
  | { kind: 'dirty_tracked'; paths: string[] }
  | { kind: 'path_collision'; paths: string[] }
  | {
      kind: 'in_progress_operation';
      operations: Array<'merge' | 'rebase' | 'cherry-pick' | 'revert'>;
    };

export interface WorktreeStatusSnapshot {
  worktreePath: string;
  checkedOutBranch: string | null;
  headRevision: string | null;
  /** Modified, staged, or deleted tracked files. */
  trackedChanges: string[];
  ignoreCase?: boolean;
  /** Untracked OR git-ignored files that exist on disk. */
  untrackedAndIgnored: string[];
  /** Ongoing git operations detected in `.git` (`MERGE_HEAD`, `rebase-*`, `CHERRY_PICK_HEAD`, `sequencer/`, `REVERT_HEAD`). */
  inProgressOperations: Array<'merge' | 'rebase' | 'cherry-pick' | 'revert'>;
}

export type CheckedOutGateDecision =
  | { action: 'write' }
  | { action: 'rebase'; reason: string }
  | { action: 'wait'; reasons: CheckedOutBlockReason[] };

/**
 * Pure checked-out branch write gate (DD-11, R10.12, R10.14～10.16, Property 46).
 * Collects EVERY blocking condition in one pass (dirty tracked files, path collisions with
 * untracked or ignored files, and in-progress merge/rebase/cherry-pick/revert operations).
 * Never runs stash, reset, checkout, or clean.
 */
export function checkedOutGate(
  status: WorktreeStatusSnapshot,
  incomingFiles: readonly string[],
  targetBranch: string,
  targetRevisionAtStart: string,
): CheckedOutGateDecision {
  const reasons: CheckedOutBlockReason[] = [];
  if (status.trackedChanges.length > 0) {
    reasons.push({ kind: 'dirty_tracked', paths: [...status.trackedChanges].sort() });
  }
  const collisions = pathCollisions(status.untrackedAndIgnored, incomingFiles, status.ignoreCase);
  if (collisions.length > 0) {
    reasons.push({ kind: 'path_collision', paths: collisions });
  }
  if (status.inProgressOperations.length > 0) {
    reasons.push({
      kind: 'in_progress_operation',
      operations: Array.from(new Set(status.inProgressOperations)),
    });
  }
  if (reasons.length > 0) {
    return { action: 'wait', reasons };
  }
  if (status.checkedOutBranch !== targetBranch || status.headRevision !== targetRevisionAtStart) {
    return {
      action: 'rebase',
      reason:
        status.checkedOutBranch !== targetBranch
          ? `HEAD is on ${status.checkedOutBranch ?? 'detached'}, expected ${targetBranch}`
          : `HEAD revision moved from ${targetRevisionAtStart} to ${status.headRevision}`,
    };
  }
  return { action: 'write' };
}

function runGit(cwd: string, args: string[], timeoutMs = 20_000) {
  return spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    timeout: timeoutMs,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** Inspects a checked-out worktree read-only to build a `WorktreeStatusSnapshot` (DD-11). */
export function inspectWorktreeStatus(worktreePath: string): WorktreeStatusSnapshot {
  const branchRes = runGit(worktreePath, ['symbolic-ref', '--short', '-q', 'HEAD']);
  const checkedOutBranch = branchRes.status === 0 ? branchRes.stdout.trim() : null;
  const headRes = runGit(worktreePath, ['rev-parse', '--verify', '-q', 'HEAD']);
  const headRevision = headRes.status === 0 ? headRes.stdout.trim() : null;

  const statusRes = runGit(worktreePath, [
    '--no-optional-locks',
    'status',
    '--porcelain=v1',
    '--no-renames',
    '-z',
    '--untracked-files=no',
  ]);
  const others = runGit(worktreePath, ['ls-files', '--others', '-z']);
  if (statusRes.status !== 0 || others.status !== 0) throw new Conflict('cannot inspect worktree');
  const trackedChanges = statusRes.stdout
    .split('\0')
    .filter(Boolean)
    .map((s) => s.slice(3));
  const untrackedAndIgnored = others.stdout.split('\0').filter(Boolean);

  const gitDirRes = runGit(worktreePath, ['rev-parse', '--path-format=absolute', '--git-dir']);
  const gitDir = gitDirRes.status === 0 ? gitDirRes.stdout.trim() : join(worktreePath, '.git');
  const ops: Array<'merge' | 'rebase' | 'cherry-pick' | 'revert'> = [];
  if (existsSync(join(gitDir, 'MERGE_HEAD'))) ops.push('merge');
  if (existsSync(join(gitDir, 'rebase-merge')) || existsSync(join(gitDir, 'rebase-apply'))) {
    ops.push('rebase');
  }
  if (existsSync(join(gitDir, 'CHERRY_PICK_HEAD')) || existsSync(join(gitDir, 'sequencer'))) {
    ops.push('cherry-pick');
  }
  if (existsSync(join(gitDir, 'REVERT_HEAD'))) ops.push('revert');

  return {
    worktreePath,
    ignoreCase:
      runGit(worktreePath, ['config', '--bool', 'core.ignorecase']).stdout.trim() === 'true',
    checkedOutBranch,
    headRevision,
    trackedChanges,
    untrackedAndIgnored,
    inProgressOperations: ops,
  };
}

/** Finds all worktrees currently having `branch` checked out via `git worktree list --porcelain`. */
export function worktreesForBranch(repoPath: string, branch: string): string[] {
  const res = runGit(repoPath, ['worktree', 'list', '--porcelain', '-z']);
  if (res.status !== 0) throw new Conflict('cannot inspect worktrees');
  const targetRef = 'refs/heads/' + branch;
  const out: string[] = [];
  for (const record of res.stdout.split('\0\0')) {
    const fields = record.split('\0');
    const wt = fields[0]?.slice('worktree '.length);
    if (!wt) continue;
    if (fields.includes('branch ' + targetRef)) out.push(wt);
    else if (fields.includes('detached')) {
      const dir = git(wt, ['rev-parse', '--absolute-git-dir']);
      for (const rebase of ['rebase-merge', 'rebase-apply']) {
        const head = join(dir, rebase, 'head-name');
        if (existsSync(head) && readFileSync(head, 'utf8').trim() === targetRef) out.push(wt);
      }
    }
  }
  return out;
}

export interface MergePreviewResult {
  id: string;
  candidateId: string;
  againstRevision: string;
  result: 'clean' | 'conflict' | 'error';
  conflictFiles: string[];
  tree: string | null;
}

/**
 * Read-only merge preview using `git merge-tree --write-tree` (R10.1～10.2).
 * Never mutates refs or any working tree.
 */
export function previewMerge(
  store: Store,
  input: {
    repoPath: string;
    candidateId: string;
    targetRef: string;
    candidateCommitOrTree: string;
    againstCandidateIds?: string[];
    now?: number;
  },
): MergePreviewResult {
  const rev = runGit(input.repoPath, ['rev-parse', '--verify', input.targetRef]);
  if (rev.status !== 0) {
    const id = randomUUID();
    store.sql(
      'INSERT INTO merge_previews(id,candidate_id,against_revision,against_candidate_ids,result,conflict_files,created_at) VALUES (?,?,?,?,?,?,?)',
      id,
      input.candidateId,
      input.targetRef,
      JSON.stringify(input.againstCandidateIds ?? []),
      'error',
      '[]',
      input.now ?? Date.now(),
    );
    return {
      id,
      candidateId: input.candidateId,
      againstRevision: input.targetRef,
      result: 'error',
      conflictFiles: [],
      tree: null,
    };
  }
  const againstRevision = rev.stdout.trim();
  const mt = runGit(
    input.repoPath,
    ['merge-tree', '--write-tree', '--name-only', againstRevision, input.candidateCommitOrTree],
    60_000,
  );
  const id = randomUUID();
  let result: 'clean' | 'conflict' | 'error';
  let conflictFiles: string[] = [];
  let tree: string | null = null;

  if (mt.status === 0) {
    result = 'clean';
    tree = mt.stdout.split(/\r?\n/)[0]?.trim() || null;
  } else if (mt.status === 1) {
    result = 'conflict';
    const lines = mt.stdout.split(/\r?\n/).filter(Boolean);
    tree = lines[0]?.trim() || null;
    conflictFiles = lines
      .slice(1)
      .filter((l) => !l.startsWith('CONFLICT') && !l.startsWith('Auto-merging'));
  } else {
    result = 'error';
  }

  store.sql(
    'INSERT INTO merge_previews(id,candidate_id,against_revision,against_candidate_ids,result,conflict_files,created_at) VALUES (?,?,?,?,?,?,?)',
    id,
    input.candidateId,
    againstRevision,
    JSON.stringify(input.againstCandidateIds ?? []),
    result,
    JSON.stringify(conflictFiles),
    input.now ?? Date.now(),
  );
  return { id, candidateId: input.candidateId, againstRevision, result, conflictFiles, tree };
}

export interface MergeEntryRow {
  id: string;
  projectId: string;
  taskId: string;
  candidateId: string;
  position: number;
  state: string;
  idempotencyKey: string;
  targetBranch: string;
  redirectedFrom: string | null;
  waitDetail: string | null;
  resultingCandidateId: string | null;
  requiresReview: boolean;
  localRevisionAtStart: string | null;
  remoteRevisionAtStart: string | null;
  remoteName: string | null;
  targetRevisionAtStart: string | null;
  mergedRevision: string | null;
  preMergeBase: string | null;
  revertedByTaskId: string | null;
  checkSetVersion: number | null;
  squashRevision: string | null;
  signatureStatus: 'signed' | 'unsigned' | null;
  signWaitReason: string | null;
  pushStatus: 'pushing' | 'pushed' | 'failed' | 'not_pushed' | null;
  pushError: string | null;
  localSync: 'synced' | 'pending' | null;
  messageOverride: string | null;
  messageFinal: string | null;
}

function rowToEntry(r: Record<string, unknown>): MergeEntryRow {
  return {
    id: String(r.id),
    projectId: String(r.project_id),
    taskId: String(r.task_id),
    candidateId: String(r.candidate_id),
    position: Number(r.position),
    state: String(r.state),
    idempotencyKey: String(r.idempotency_key),
    targetBranch: String(r.target_branch),
    redirectedFrom: r.redirected_from == null ? null : String(r.redirected_from),
    waitDetail: r.wait_detail == null ? null : String(r.wait_detail),
    resultingCandidateId:
      r.resulting_candidate_id == null ? null : String(r.resulting_candidate_id),
    requiresReview: Boolean(r.requires_review),
    localRevisionAtStart:
      r.local_revision_at_start == null ? null : String(r.local_revision_at_start),
    remoteRevisionAtStart:
      r.remote_revision_at_start == null ? null : String(r.remote_revision_at_start),
    remoteName: r.remote_name == null ? null : String(r.remote_name),
    targetRevisionAtStart:
      r.target_revision_at_start == null ? null : String(r.target_revision_at_start),
    mergedRevision: r.merged_revision == null ? null : String(r.merged_revision),
    preMergeBase: r.pre_merge_base == null ? null : String(r.pre_merge_base),
    revertedByTaskId: r.reverted_by_task_id == null ? null : String(r.reverted_by_task_id),
    checkSetVersion: r.check_set_version == null ? null : Number(r.check_set_version),
    squashRevision: r.squash_revision == null ? null : String(r.squash_revision),
    signatureStatus:
      r.signature_status == null ? null : (String(r.signature_status) as 'signed' | 'unsigned'),
    signWaitReason: r.sign_wait_reason == null ? null : String(r.sign_wait_reason),
    pushStatus:
      r.push_status == null
        ? null
        : (String(r.push_status) as 'pushing' | 'pushed' | 'failed' | 'not_pushed'),
    pushError: r.push_error == null ? null : String(r.push_error),
    localSync: r.local_sync == null ? null : (String(r.local_sync) as 'synced' | 'pending'),
    messageOverride: r.message_override == null ? null : String(r.message_override),
    messageFinal: r.message_final == null ? null : String(r.message_final),
  };
}

export function currentMergeCandidate(store: Store, taskId: string, pipeline?: Pipeline) {
  if (pipeline) return pipeline.candidateId;
  return store
    .all<Candidate>('candidates')
    .filter((c) => c.taskId === taskId && c.purpose !== 'baseline' && c.kind !== 'replay')
    .at(-1)?.id;
}

/**
 * Idempotent merge enqueue (R10.3, R10.9, R17.5, R20.20, Property 34).
 * Validates task is DONE, candidate is current, and project has a configured `target_branch`.
 * Uses `INSERT ... ON CONFLICT(idempotency_key) DO NOTHING` and returns the canonical entry.
 */
export function enqueueMerge(
  store: Store,
  input: {
    projectId: string;
    taskId: string;
    candidateId: string;
    commitMessage?: string;
    idempotencyKey: string;
    now?: number;
  },
): MergeEntryRow {
  if (isInspectionId(input.taskId) || isInspectionId(input.candidateId))
    throw new Conflict('inspection is read-only');
  if (input.commitMessage && scan(input.commitMessage).length)
    throw new Conflict('commit_message_secret: 提交说明包含凭据，请删除后重试');
  const existing = store.db
    .prepare('SELECT * FROM merge_entries WHERE idempotency_key=?')
    .get(input.idempotencyKey) as Record<string, unknown> | undefined;
  if (existing) {
    if (existing.task_id !== input.taskId || existing.project_id !== input.projectId)
      throw new Conflict('merge idempotency key reused for another candidate');
    return rowToEntry(existing);
  }

  const task = store.get<Task & { commitMessageEdit?: { text: string } | null }>(
    'tasks',
    input.taskId,
  );
  if (!task || task.projectId !== input.projectId) {
    throw new Conflict('task not found in project');
  }
  if (task.status !== 'DONE') {
    throw new Conflict(`task must be DONE before merge_enqueue (is ${task.status})`);
  }
  if (!repairSourceCurrent(store, task)) throw new Conflict('repair_reselection_required');
  const override = input.commitMessage ?? task.commitMessageEdit?.text ?? null;
  if (override && scan(override).length)
    throw new Conflict('commit_message_secret: 提交说明包含凭据，请删除后重试');
  const pipeline = store.get<Pipeline>('pipelines', task.id);
  const currentCandId = currentMergeCandidate(store, task.id, pipeline);
  if (!currentCandId || currentCandId !== input.candidateId) {
    throw new Conflict('candidate is stale or does not match current candidate');
  }

  const projRow = store.db
    .prepare('SELECT target_branch FROM projects WHERE id=?')
    .get(input.projectId) as { target_branch: string | null } | undefined;
  const targetBranch = projRow?.target_branch?.trim() || null;
  if (!targetBranch) {
    throw new Conflict('target_branch_unset');
  }

  const now = input.now ?? Date.now();
  const id = randomUUID();
  let entry!: MergeEntryRow;
  store.tx(() => {
    if (task.mergeFollowup?.kind === 'conflict') {
      const conflict = store.db
        .prepare("SELECT * FROM merge_entries WHERE id=? AND project_id=? AND state='conflict'")
        .get(task.mergeFollowup.entryId, task.projectId);
      if (conflict && JSON.parse(String(conflict.wait_detail)).followupTaskId === task.id) {
        store.sql(
          "UPDATE merge_entries SET state='cancelled',updated_at=? WHERE id=?",
          now,
          conflict.id,
        );
      }
    }
    const posRow = store.db
      .prepare('SELECT COALESCE(MAX(position), 0) AS m FROM merge_entries WHERE project_id=?')
      .get(input.projectId) as { m: number };
    const position = posRow.m + 1;
    store.sql(
      `INSERT INTO merge_entries(
        id, project_id, task_id, candidate_id, position, state, idempotency_key,
        target_branch, message_override, check_set_version, created_at, updated_at
      ) VALUES (?,?,?,?,?,'queued',?,?,?,?,?,?)
      ON CONFLICT(idempotency_key) DO NOTHING`,
      id,
      input.projectId,
      input.taskId,
      input.candidateId,
      position,
      input.idempotencyKey,
      targetBranch,
      override,
      pipeline?.checkSetVersion ?? 0,
      now,
      now,
    );
    if (task.mergeFollowup?.kind === 'conflict')
      store.sql('UPDATE merge_entries SET requires_review=1 WHERE id=?', id);
    const row = store.db
      .prepare('SELECT * FROM merge_entries WHERE idempotency_key=?')
      .get(input.idempotencyKey) as Record<string, unknown>;
    entry = rowToEntry(row);
    if (entry.id === id && store.hasMergeBlocks)
      recordMergeEvent(store, entry, task, 'merge.enqueued', {
        digest: enqueueDigest(store, entry, task),
      });
  });
  return entry;
}

/**
 * Redirects a `waiting_clean_worktree` merge entry to a separate branch (R10.13, R10.16).
 * Validates `git check-ref-format`, rejects original target branch, and preserves clean-worktree gate.
 */
export function redirectMergeBranch(
  store: Store,
  input: { entryId: string; repoPath: string; newBranch: string; now?: number },
): MergeEntryRow {
  const row = store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(input.entryId) as
    | Record<string, unknown>
    | undefined;
  if (!row) throw new Conflict('merge entry not found');
  const entry = rowToEntry(row);
  requireUnblocked(store, entry);
  if (!['queued', 'waiting_clean_worktree'].includes(entry.state))
    throw new Conflict('merge redirect requires a pending entry');
  if (activeOperation(store, 'merge:' + input.entryId))
    throw new Conflict('merge operation in progress');
  const clean = input.newBranch.trim();
  if (!clean || clean === entry.targetBranch || clean === entry.redirectedFrom) {
    throw new Conflict('redirect branch must differ from original target branch');
  }
  const refCheck = runGit(input.repoPath, ['check-ref-format', '--branch', clean]);
  if (refCheck.status !== 0) {
    throw new Conflict(`invalid branch name: ${clean}`);
  }
  const now = input.now ?? Date.now();
  store.tx(() => {
    store.sql(
      `UPDATE merge_entries
       SET redirected_from=COALESCE(redirected_from, target_branch),
           target_branch=?, state='queued', wait_detail=NULL, target_revision_at_start=NULL,
           local_revision_at_start=NULL,remote_revision_at_start=NULL,resulting_candidate_id=NULL,
           squash_revision=NULL,signature_status=NULL,push_result=NULL,push_status=NULL,push_error=NULL,updated_at=?
       WHERE id=?`,
      clean,
      now,
      entry.id,
    );
  });
  return rowToEntry(
    store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(entry.id) as Record<
      string,
      unknown
    >,
  );
}

/**
 * Computes later merged entries whose changed files overlap with `entry` (R18.3, R18.8, Property 36).
 */
export function laterOverlaps(
  entry: { position: number; changedFiles: readonly string[] },
  allMerged: ReadonlyArray<{
    id: string;
    position: number;
    state: string;
    changedFiles: readonly string[];
  }>,
): Array<{ entryId: string; overlappingFiles: string[] }> {
  const orig = new Set(entry.changedFiles);
  const out: Array<{ entryId: string; overlappingFiles: string[] }> = [];
  for (const later of allMerged) {
    if (later.state !== 'merged' || later.position <= entry.position) continue;
    const files = later.changedFiles.filter((f) => orig.has(f)).sort();
    if (files.length > 0) {
      out.push({ entryId: later.id, overlappingFiles: files });
    }
  }
  return out;
}

/** Checks revert eligibility for a MergeEntry (R18.3, Property 36). */
export function checkRevertEligibility(entry: {
  state: string;
  mergedRevision: string | null;
  revertedByTaskId: string | null;
}): { ok: true } | { ok: false; reason: string } {
  if (entry.state === 'reverted' || entry.revertedByTaskId) {
    return { ok: false, reason: 'already_reverted' };
  }
  if (entry.state !== 'merged' || !entry.mergedRevision) {
    return { ok: false, reason: 'not_merged' };
  }
  return { ok: true };
}

interface MergeInput {
  entryId: string;
  repoPath: string;
  remoteName?: string | null;
  autoPush?: boolean;
  requireSigning?: boolean;
  now?: number;
  injectReadTreeFail?: boolean;
  signRetrySeconds?: number;
}

function getEntry(store: Store, id: string) {
  if (isInspectionId(id)) throw new Conflict('inspection is read-only');
  const row = store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(id);
  if (!row) throw new Conflict('merge entry not found');
  return rowToEntry(row);
}

function readLocal(repo: string, branch: string) {
  const result = runGit(repo, ['rev-parse', '--verify', '-q', 'refs/heads/' + branch]);
  if (result.status === 1 && !result.stderr.trim()) return null;
  if (result.status !== 0) throw new Conflict('local target unavailable');
  return result.stdout.trim();
}

function resetPlan(store: Store, entry: MergeEntryRow, reason: string) {
  store.sql(
    `UPDATE merge_entries SET state='rebasing',wait_detail=?,resulting_candidate_id=NULL,
    target_revision_at_start=NULL,local_revision_at_start=NULL,remote_revision_at_start=NULL,
    squash_revision=NULL,message_final=NULL,signature_status=NULL,sign_wait_reason=NULL,
    push_status=NULL,push_result=NULL,push_error=NULL,updated_at=? WHERE id=?`,
    reason,
    Date.now(),
    entry.id,
  );
  return getEntry(store, entry.id);
}

function ownedRevisions(store: Store, entry: MergeEntryRow) {
  return store.db
    .prepare(
      `SELECT id,merged_revision,push_status,push_error FROM merge_entries WHERE project_id=? AND target_branch=?
    AND state IN ('merged','reverted') AND merged_revision IS NOT NULL AND squash_revision=merged_revision ORDER BY position`,
    )
    .all(entry.projectId, entry.targetBranch)
    .filter(
      (r) =>
        r.id === entry.id || (r.push_status !== 'pushing' && !isPushUnknown(String(r.push_error))),
    )
    .map((r) => String(r.merged_revision));
}

function destination(
  store: Store,
  repo: string,
  entry: MergeEntryRow,
  remote: string,
  local: string,
  verify = false,
) {
  return gitStep(store, 'fetch', {
    repo,
    remote,
    branch: entry.targetBranch,
    local,
    owned: ownedRevisions(store, entry),
    verify,
  });
}

function messageFor(
  store: Store,
  entry: MergeEntryRow,
  task: Task,
  candidate: Candidate,
  changedFiles: string[],
) {
  const all = listGateCheckResults(store, task.id);
  const chain = verifyEvidenceChain(all);
  if (!chain.ok) throw new Conflict('broken evidence chain');
  const gateResults = all.filter(
    (r) =>
      r.candidateId === candidate.id &&
      r.candidateTreeHash === candidate.tree &&
      r.specVersion === task.specVersion &&
      r.checkSetVersion === entry.checkSetVersion &&
      !r.invalidatedAt,
  );
  const reviewId = store.get<Pipeline>('pipelines', task.id)?.reviewId;
  const review = reviewId ? store.get<Review>('reviews', reviewId) : undefined;
  const reviewer =
    review?.valid && review.candidateId === candidate.id && review.output?.verdict === 'pass'
      ? review.integrationId + ' (' + (review.independenceLevel ?? 'L2') + ')'
      : null;
  const passed = gateResults.filter((r) => r.status === 'PASS');
  const facts: CommitMessageFacts = {
    taskId: task.id,
    specVersion: task.specVersion,
    title: task.title || task.goal,
    changedFiles,
    scopePaths: task.scopePaths,
    checksPassed: passed.length,
    checksTotal: gateResults.length,
    checkSetVersion: entry.checkSetVersion ?? 0,
    agentLabel: 'baton',
    reviewerLabel: reviewer,
    v08Trailers: {
      taskId: task.id,
      policyHash:
        gateResults[0]?.policyHash ??
        latestPolicySnapshot(store, entry.projectId)?.policyHash ??
        'default',
      gatesPassed: [...new Set(passed.map((r) => r.gateLevel))],
      reviewedBy: reviewer ?? 'none',
      treeHash: candidate.tree,
      evidenceDigest: chain.digest,
    },
  };
  return finalMessage(entry.messageOverride, facts);
}

function hooksPassed(
  store: Store,
  entry: MergeEntryRow,
  task: Task,
  repoPath: string,
  stage: 'squash' | 'replay',
  parent: string,
  tree: string,
  message: string,
) {
  const hook = gitStep(store, 'hooks', {
    repoPath,
    parent,
    tree,
    message,
    fingerprint: computeHookFingerprint(resolveHooksPath(repoPath)),
  });
  if (hook.ok && !hook.hookModifiedFiles.length) return true;
  const output = redactGitOutput((hook.stdout + '\n' + hook.stderr).trim()).slice(0, 4096);
  if (hook.failedStage === 'commit-msg' && !hook.hookModifiedFiles.length) {
    const payload = {
      stage,
      parent,
      tree,
      hookModifiedFiles: [],
      preCommitKey: hook.preCommitKey,
      hookFingerprint: hook.hookFingerprint,
      text: scan(message).length ? '' : message,
      output,
      since: Date.now(),
    };
    store.sql(
      `UPDATE merge_entries SET state='message_wait',message_wait_stage=?,message_wait=?,updated_at=? WHERE id=?`,
      stage,
      JSON.stringify(payload),
      Date.now(),
      entry.id,
    );
  } else {
    mergeFollowup(
      store,
      entry,
      task,
      entry.targetRevisionAtStart ?? parent,
      hook.hookModifiedFiles.length
        ? 'hook_modified_files: ' + hook.hookModifiedFiles.join(', ')
        : 'pre_commit_failed: ' + output,
      [],
      stage === 'replay' && hook.hookModifiedFiles.length ? hook.hookModifiedFiles : undefined,
    );
  }
  return false;
}

// Resolve both immutable facts in one invocation. Re-read on each decision,
// including after a restart. Target refs are still checked independently.
function commitMatches(repo: string, sha: string, tree: string, parent: string) {
  return git(repo, ['rev-parse', sha + '^{tree}', sha + '^']) === tree + '\n' + parent;
}

function matchesReplay(
  repo: string,
  entry: MergeEntryRow,
  task: Task,
  original: Candidate,
  replay: Candidate,
) {
  return (
    replay.id === entry.resultingCandidateId &&
    replay.kind === 'replay' &&
    replay.replayOf === original.id &&
    replay.taskId === task.id &&
    replay.projectId === entry.projectId &&
    replay.mergeEntryId === entry.id &&
    replay.base === entry.targetRevisionAtStart &&
    replay.replayCheckSetVersion === entry.checkSetVersion &&
    replay.specVersion === task.specVersion &&
    replay.inputSeq === task.inputSeq &&
    !!replay.commit &&
    commitMatches(repo, replay.commit, replay.tree, replay.base) &&
    existsSync(replay.archive) &&
    hash(readFileSync(replay.archive)) === replay.sha256
  );
}

/** Only a verified candidate can be used to prepare a durable write intent. */
export function mergeOwner(
  entry: Pick<MergeEntryRow, 'taskId' | 'id' | 'targetBranch'>,
  repo: string,
  expectedCommon?: string,
) {
  const common = git(repo, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (expectedCommon && realpathSync(common) !== expectedCommon)
    throw new Conflict('merge repository changed');
  return {
    taskId: entry.taskId,
    entryId: entry.id,
    resource: 'git:' + common + ':refs/heads/' + entry.targetBranch,
  };
}
function registeredCommon(store: Store, projectId: string) {
  const dir = store.db
    .prepare('SELECT git_common_dir FROM projects WHERE id=?')
    .get(projectId)?.git_common_dir;
  return typeof dir === 'string' ? dir : undefined;
}

function requireUnblocked(store: Store, entry: MergeEntryRow) {
  if (readMergeBlock(store, entry.projectId, entry.id))
    throw new Conflict('merge blocked: refresh and use merge_recover');
}

function requireHead(store: Store, entry: MergeEntryRow) {
  const head = store.db
    .prepare(
      "SELECT id FROM merge_entries WHERE project_id=? AND state NOT IN ('merged','reverted','cancelled','failed') ORDER BY position,id LIMIT 1",
    )
    .get(entry.projectId);
  if (head?.id !== entry.id) throw new Conflict('only the FIFO head may advance');
}

function blockHead(
  store: Store,
  entry: MergeEntryRow,
  reason: MergeBlock['reason'],
  expectedHead: string | null,
  now: number,
) {
  requireHead(store, entry);
  const binding = readMergeRecoveryBinding(store, entry.projectId, entry.id);
  if (!binding) throw new Conflict(reason);
  const { changed, block } = recordMergeBlock(store, {
    projectId: entry.projectId,
    entryId: entry.id,
    reason,
    expectedHead,
    now,
    operationId: binding.operationId,
  });
  if (changed) {
    const task = store.get<Task>('tasks', entry.taskId);
    if (!task || task.projectId !== entry.projectId) throw new Conflict('merge task changed');
    // App.syncEvents mirrors this committed event to the feed and both notice channels.
    recordMergeEvent(store, entry, task, 'merge_blocked', {
      todoId: 'merge:' + entry.id + ':' + block.generation,
      generation: block.generation,
      reason: block.reason,
    });
  }
  return entry;
}

// Unlike a display-only identity probe, distinguish an empty value from an unreadable config.
function inspectQueueHead(repo: string, entry: MergeEntryRow) {
  let local: string | null = null;
  try {
    local = readLocal(repo, entry.targetBranch);
    if (!local && !entry.redirectedFrom) return { reason: 'target_missing', local } as const;
    if (
      local &&
      runGit(repo, ['symbolic-ref', '-q', 'refs/heads/' + entry.targetBranch]).status !== 1
    )
      return { reason: 'verification_unavailable', local } as const;
    const identity = readConfigGroup(repo, 'identity');
    if (!identity) return { reason: 'verification_unavailable', local } as const;
    const name = identity.get('user.name'),
      email = identity.get('user.email');
    if (!name || !email) return { reason: 'identity_missing', local } as const;
    return { reason: null, local, identity: { name, email } } as const;
  } catch {
    return { reason: 'verification_unavailable', local } as const;
  }
}

export function processMergeEntry(store: Store, input: MergeInput): MergeEntryRow {
  const entry = getEntry(store, input.entryId);
  requireUnblocked(store, entry);
  if (
    isPushUnknown(entry.pushError) ||
    entry.localSync === 'pending' ||
    entry.revertedByTaskId ||
    entry.state === 'reverted'
  )
    throw new Conflict('merge recovery requires a current binding');
  if (entry.state === 'merged' && reconciling(store, entry.id)) return entry;
  return runMergeTurn(store, input);
}

function runMergeTurn(store: Store, input: MergeInput, validate?: () => void, syncOnly = false) {
  const reload = () => getEntry(store, input.entryId);
  const entry = reload();
  let owner;
  try {
    owner = mergeOwner(entry, input.repoPath, registeredCommon(store, entry.projectId));
  } catch (error) {
    // If even git-common-dir is unavailable, never manufacture a new resource or
    // replace an outstanding writer with a withdrawable preflight failure.
    if (
      entry.squashRevision ||
      activeOperation(store, 'merge:' + entry.id) ||
      !['queued', 'rebasing', 'verifying', 'signing_wait'].includes(entry.state)
    )
      throw error;
    return store.tx(() => {
      validate?.();
      return blockHead(store, reload(), 'verification_unavailable', null, input.now ?? Date.now());
    });
  }
  // Returning normally *inside* operationTurn would discard unconsumed ready receipts.
  if (resourceHeldByAnother(store, owner)) {
    if (validate) throw new Conflict('merge resource busy');
    return entry;
  }
  const advance = () => {
    validate?.();
    if (syncOnly) {
      syncDelivered(store, input.repoPath, reload());
      return reload();
    }
    return advanceMerge(store, input);
  };
  // operationTurn owns the worker transaction. Inline Git callers need the same
  // atomic boundary, without a nested savepoint that would roll back a new intent.
  return operationTurn(
    store,
    owner,
    () => (store.inTransaction ? advance() : store.tx(advance)),
    reload,
  );
}

function advanceMerge(store: Store, input: MergeInput): MergeEntryRow {
  const reload = () => getEntry(store, input.entryId);
  let entry = reload();
  const repo = input.repoPath;
  const now = input.now ?? Date.now();
  if (entry.state === 'merged' || entry.state === 'reverted') {
    if (
      input.autoPush &&
      input.remoteName &&
      input.remoteName === entry.remoteName &&
      canRetryPush(store, entry)
    ) {
      store.sql(
        "UPDATE merge_entries SET push_status='pushing',remote_name=? WHERE id=?",
        input.remoteName,
        entry.id,
      );
      retryPush(store, reload(), repo, input.remoteName);
    }
    return reload();
  }
  if (['conflict', 'failed', 'cancelled', 'message_wait'].includes(entry.state)) return entry;
  requireHead(store, entry);
  const task = store.get<Task>('tasks', entry.taskId);
  const original = store.get<Candidate>('candidates', entry.candidateId);
  if (!task || !original) throw new Conflict('task or candidate missing for merge entry');
  if (entry.squashRevision && (entry.state === 'pushing' || entry.state === 'merging')) {
    return finishDelivery(store, input, entry, task, true);
  }
  // A legacy row may lack the original squash. Without it even a negative
  // observation cannot authorize rebuilding the plan and pushing again.
  if (isPushUnknown(entry.pushError)) return entry;
  const probe = inspectQueueHead(repo, entry);
  if (probe.reason) return blockHead(store, entry, probe.reason, probe.local, now);
  const { local, identity } = probe;
  const recovering =
    store.hasMergeBlocks &&
    store.db.prepare('SELECT 1 FROM merge_entry_blocks WHERE entry_id=?').get(entry.id);
  if (recovering) {
    const block = readMergeBlock(store, entry.projectId, entry.id);
    if (
      !matchesEnqueue(store, entry, task) ||
      task.stopRequested ||
      currentMergeCandidate(store, task.id, store.get<Pipeline>('pipelines', task.id)) !==
        original.id
    )
      return blockHead(store, entry, 'verification_unavailable', local, now);
    if (block) {
      recordMergeEvent(store, entry, task, 'merge.unblocked', { generation: block.generation });
      clearMergeBlock(store, {
        projectId: entry.projectId,
        entryId: entry.id,
        generation: block.generation,
        now,
      });
    }
    const problems = sourceProblems(store, entry, task, original, now);
    if (problems.length) {
      mergeFollowup(
        store,
        entry,
        task,
        local ?? original.base,
        'source_evidence_rejected',
        problems,
      );
      return reload();
    }
  }
  const localRev = local ?? original.base;
  const remote = input.remoteName;
  const range =
    input.autoPush && remote && !entry.redirectedFrom
      ? destination(store, repo, entry, remote, localRev)
      : null;
  const plan = pushPlan({
    autoPushEnabled: !!input.autoPush,
    hasUpstream: !!remote,
    isRedirectedBranch: !!entry.redirectedFrom,
    localRevision: localRev,
    remoteRevision: range?.remoteRevision ?? null,
    relation: range?.relation ?? 'equal',
    fetchErrorKind: range?.fetchErrorKind,
  });
  const target = plan.targetRevisionAtStart;
  const moved = target !== original.base;
  const version = moved
    ? checkSetState(store, entry.projectId).currentVersion
    : (store.get<Pipeline>('pipelines', task.id)?.checkSetVersion ?? 0);
  if (
    entry.targetRevisionAtStart &&
    (entry.targetRevisionAtStart !== target ||
      entry.localRevisionAtStart !== local ||
      entry.checkSetVersion !== version)
  )
    return resetPlan(store, entry, 'target_or_checks_changed');
  const reject = (why: string, ids: string[] = []) => {
    mergeFollowup(store, entry, task, target, why, ids);
    return reload();
  };
  if (task.linkedRepair && (moved || entry.targetBranch !== task.linkedRepair.base.branch))
    return reject('repair_reselection_required', [original.id]);
  if (!recovering) {
    const problems = sourceProblems(store, entry, task, original, now);
    if (problems.length) return reject('source_evidence_rejected', problems);
  }
  if (version === null) return reject('check_set_missing');
  store.sql(
    `UPDATE merge_entries SET target_revision_at_start=?,local_revision_at_start=?,remote_revision_at_start=?,
    remote_name=?,check_set_version=?,updated_at=? WHERE id=?`,
    target,
    local,
    range?.remoteRevision ?? null,
    remote ?? null,
    version,
    now,
    entry.id,
  );
  entry = reload();
  let candidate = original;
  if (moved) {
    if (!entry.resultingCandidateId) {
      const message = messageFor(
        store,
        entry,
        task,
        original,
        changedTreePaths(repo, original.base, original.tree),
      );
      // Older frozen candidates store only a tree. Materialize a one-parent input to merge-tree.
      let originalCommit = original.commit;
      if (!originalCommit) {
        if (!hooksPassed(store, entry, task, repo, 'replay', original.base, original.tree, message))
          return reload();
        const temp = gitStep(store, 'commit', {
          repoPath: repo,
          parent: original.base,
          tree: original.tree,
          message,
          identity,
        });
        if (!temp.ok) return reject('replay_source_failed');
        originalCommit = temp.commit;
      }
      const mt = gitStep(store, 'replay', { repo, target, originalCommit });
      if (mt.status === 1) {
        const files = mt.stdout.split('\0\0')[0].split('\0').slice(1).filter(Boolean);
        mergeFollowup(store, entry, task, target, 'merge_conflict', [], files);
        return reload();
      }
      if (mt.status !== 0) return reject('merge_tree_failed');
      const tree = mt.stdout.split('\0')[0].trim();
      if (!hooksPassed(store, entry, task, repo, 'replay', target, tree, message)) return reload();
      const replayCommit = gitStep(store, 'commit', {
        repoPath: repo,
        tree,
        parent: target,
        message,
        identity,
      });
      if (!replayCommit.ok) return reject('replay_commit_failed');
      saveReplay(store, repo, entry, task, original, target, tree, replayCommit.commit, version);
      return reload();
    }
    const replay = store.get<Candidate>('candidates', entry.resultingCandidateId);
    if (!replay || !matchesReplay(repo, entry, task, original, replay))
      return reject('replay_binding_rejected', [entry.resultingCandidateId]);
    candidate = replay;
    if (entry.state === 'verifying') {
      runReplayChecks(store, repo, entry, task, original, candidate);
      return reload();
    }
    const invalid = replayProblems(store, repo, entry, task, candidate);
    if (invalid.length) return reject('replay_evidence_rejected', invalid);
  }
  const message = messageFor(
    store,
    entry,
    task,
    candidate,
    changedTreePaths(repo, target, candidate.tree),
  );
  if (!hooksPassed(store, entry, task, repo, 'squash', target, candidate.tree, message))
    return reload();
  const signing = readSigningConfig(repo, !!input.requireSigning);
  const commit = gitStep(store, 'sign', {
    repoPath: repo,
    tree: candidate.tree,
    parent: target,
    message,
    identity,
    signing,
  });
  if (!commit.ok) {
    store.sql(
      `UPDATE merge_entries SET state='signing_wait',sign_wait_reason=?,wait_detail=?,next_sign_retry_at=?,updated_at=? WHERE id=?`,
      commit.reason,
      commit.detail,
      now + (input.signRetrySeconds ?? 60) * 1000,
      now,
      entry.id,
    );
    return reload();
  }
  if (readLocal(repo, entry.targetBranch) !== local)
    return resetPlan(store, entry, 'local_target_changed');
  if (!commitMatches(repo, commit.commit, candidate.tree, target))
    return reject('squash_binding_rejected', [candidate.id]);
  store.tx(() => {
    store.sql(
      `UPDATE merge_entries SET state=?,squash_revision=?,signature_status=?,sign_wait_reason=NULL,next_sign_retry_at=NULL,
      message_final=?,push_status=?,push_error=?,push_result=NULL,wait_detail=NULL,updated_at=? WHERE id=?`,
      plan.shouldPush ? 'pushing' : 'merging',
      commit.commit,
      commit.signatureStatus,
      message,
      plan.pushStatus,
      plan.reason,
      now,
      entry.id,
    );
  });
  return finishDelivery(store, input, reload(), task, false);
}
function markPushed(store: Store, entry: MergeEntryRow, remote: string, commits: string[]) {
  const at = Date.now();
  for (const sha of new Set(commits)) {
    store.sql(
      `UPDATE merge_entries SET push_status='pushed',push_error=NULL,remote_name=?,push_result=?,updated_at=?
      WHERE project_id=? AND target_branch=? AND merged_revision=? AND state IN ('merged','reverted')
      AND remote_name=? AND push_status<>'pushed'`,
      remote,
      JSON.stringify({ remote, branch: entry.targetBranch, revision: sha, at }),
      at,
      entry.projectId,
      entry.targetBranch,
      sha,
      remote,
    );
  }
}

function send(
  store: Store,
  repoPath: string,
  entry: MergeEntryRow,
  remote: string,
  expected: string | null,
) {
  return gitStep(store, 'push', {
    repoPath,
    remote,
    branch: entry.targetBranch,
    squashCommit: entry.squashRevision!,
    expected,
    local: entry.localRevisionAtStart,
    retry: !!entry.mergedRevision,
    owned: ownedRevisions(store, entry),
  });
}

export function isPushUnknown(error: string | null | undefined): boolean {
  return (
    !!error &&
    ['awaiting_remote_proof', 'unconfirmed', 'unknown', 'timeout', 'network'].includes(error)
  );
}

function refused(kind: string | null) {
  return !!kind && ['protected', 'auth', 'hook_failed'].includes(kind);
}

function matchesPushReceipt(store: Store, entry: MergeEntryRow) {
  if (
    !entry.remoteName ||
    !entry.squashRevision ||
    (entry.mergedRevision && entry.mergedRevision !== entry.squashRevision)
  )
    return false;
  const row = store.db
    .prepare('SELECT push_result FROM merge_entries WHERE id=? AND project_id=?')
    .get(entry.id, entry.projectId);
  try {
    const receipt = JSON.parse(String(row?.push_result));
    return (
      receipt?.remote === entry.remoteName &&
      receipt.branch === entry.targetBranch &&
      receipt.revision === entry.squashRevision &&
      (receipt.error ?? null) === entry.pushError
    );
  } catch {
    return false;
  }
}

function retryAuthorized(store: Store, entry: MergeEntryRow, now: number) {
  const project = store.db
    .prepare(
      "SELECT push_remote,push_after_merge FROM projects WHERE id=? AND lifecycle='active' AND repo_status='ok'",
    )
    .get(entry.projectId);
  const task = store.get<Task>('tasks', entry.taskId);
  const source = store.get<Candidate>('candidates', entry.candidateId);
  return (
    !!task &&
    !!source &&
    !!project?.push_after_merge &&
    entry.remoteName === project.push_remote &&
    matchesEnqueue(store, entry, task) &&
    !sourceProblems(store, entry, task, source, now).length
  );
}

function canRetryPush(store: Store, entry: MergeEntryRow) {
  return (
    entry.pushStatus === 'failed' &&
    refused(entry.pushError) &&
    !entry.redirectedFrom &&
    !!entry.mergedRevision &&
    matchesPushReceipt(store, entry)
  );
}

function containsCommit(repo: string, revision: string, head: string | null) {
  return (
    !!head &&
    runGit(repo, ['--no-replace-objects', 'merge-base', '--is-ancestor', revision, head]).status ===
      0
  );
}

function awaitProof(store: Store, entry: MergeEntryRow) {
  if (!isPushUnknown(entry.pushError))
    store.sql("UPDATE merge_entries SET push_error='awaiting_remote_proof' WHERE id=?", entry.id);
}

/** An explicit retry must never create another squash or move the local ref. */
function retryPush(store: Store, entry: MergeEntryRow, repo: string, remote: string) {
  const sha = entry.mergedRevision!;
  if (!sha || sha !== entry.squashRevision || remote !== entry.remoteName) return;
  const prior = completedPush(store, entry.id, sha);
  const proofOnly = isPushUnknown(entry.pushError);
  if (proofOnly) {
    const proof = destination(store, repo, entry, remote, sha, true);
    if (containsCommit(repo, sha, proof.remoteRevision)) markPushed(store, entry, remote, [sha]);
    return;
  }
  const range = destination(store, repo, entry, remote, sha);
  const plan = pushPlan({
    ...range,
    autoPushEnabled: true,
    hasUpstream: true,
    isRedirectedBranch: false,
    localRevision: sha,
  });
  let error = plan.reason;
  if (prior || range.relation === 'local_ahead_mq_only') {
    if (!prior && (!refused(entry.pushError) || !matchesPushReceipt(store, entry))) {
      awaitProof(store, entry);
      return;
    }
    if (!prior && !retryAuthorized(store, entry, Date.now())) {
      store.sql(
        "UPDATE merge_entries SET push_status='failed',push_error='authorization_changed' WHERE id=?",
        entry.id,
      );
      return;
    }
    const kind = prior ?? send(store, repo, entry, remote, range.remoteRevision).kind;
    const fresh = destination(store, repo, entry, remote, sha, true);
    if (containsCommit(repo, sha, fresh.remoteRevision)) error = null;
    else if (kind === 'non_fast_forward') error = 'remote_diverged';
    else if (refused(kind)) error = kind;
    else return awaitProof(store, entry);
  }
  if (error) {
    const at = Date.now();
    store.sql(
      "UPDATE merge_entries SET push_status='failed',push_error=?,push_result=?,updated_at=? WHERE id=?",
      error,
      JSON.stringify({ remote, branch: entry.targetBranch, revision: sha, at, error }),
      at,
      entry.id,
    );
  } else markPushed(store, entry, remote, [sha, ...range.ahead]);
}

type LocalWrite = { ok: true } | { ok: false; reason: string; rebase?: boolean };

/** Recheck all attached worktrees, including paths introduced by a remote fast-forward. */
function writeLocal(
  repo: string,
  entry: MergeEntryRow,
  old: string | null,
  injectFail = false,
): LocalWrite {
  const sha = entry.squashRevision!,
    branch = entry.targetBranch,
    ref = 'refs/heads/' + branch;
  const current = readLocal(repo, branch);
  if (
    (entry.pushStatus === 'pushed' && (!old || !current)) ||
    (current && runGit(repo, ['symbolic-ref', '-q', ref]).status !== 1)
  )
    return { ok: false, reason: 'local_ref_unverified' };
  if (current === sha) {
    // A crash can leave the ref advanced and the index at the previous tree. Only resume
    // read-tree with that exact index and unchanged files. Never reset a user's edits.
    const before = old;
    for (const wt of worktreesForBranch(repo, branch)) {
      const snapshot = inspectWorktreeStatus(wt);
      if (
        snapshot.checkedOutBranch !== branch ||
        snapshot.headRevision !== sha ||
        snapshot.inProgressOperations.length
      )
        return { ok: false, reason: 'local_checkout_pending' };
      if (runGit(wt, ['diff-index', '--quiet', '--cached', sha, '--']).status === 0) continue;
      if (
        !before ||
        runGit(wt, ['diff-index', '--quiet', '--cached', before, '--']).status !== 0 ||
        runGit(wt, ['update-index', '--refresh']).status !== 0 ||
        runGit(wt, ['diff-files', '--quiet', '--']).status !== 0
      )
        return { ok: false, reason: 'local_index_changed' };
      const gate = checkedOutGate(
        { ...snapshot, trackedChanges: [] },
        changedTreePaths(repo, before, sha),
        branch,
        sha,
      );
      if (
        gate.action !== 'write' ||
        readLocal(repo, branch) !== sha ||
        runGit(wt, ['read-tree', '-m', '-u', before, sha]).status !== 0
      )
        return { ok: false, reason: 'local_checkout_pending' };
    }
    return { ok: true };
  }
  if (current !== old || (old && !containsCommit(repo, old, sha)))
    return { ok: false, reason: 'local_target_changed', rebase: true };
  const wts = worktreesForBranch(repo, branch);
  const files = changedTreePaths(repo, old ?? entry.targetRevisionAtStart!, sha);
  for (const worktree of wts) {
    const gate = checkedOutGate(inspectWorktreeStatus(worktree), files, branch, old ?? '');
    if (gate.action === 'wait')
      return { ok: false, reason: JSON.stringify({ worktree, branch, reasons: gate.reasons }) };
    if (gate.action === 'rebase') return { ok: false, reason: gate.reason, rebase: true };
    // read-tree -m requires fresh stat data even when a user restored identical bytes.
    if (runGit(worktree, ['update-index', '--refresh']).status !== 0)
      return { ok: false, reason: 'worktree_index_changed' };
  }
  if (JSON.stringify(worktreesForBranch(repo, branch)) !== JSON.stringify(wts))
    return { ok: false, reason: 'checkout_owner_changed' };
  if (
    runGit(repo, ['update-ref', '--no-deref', ref, sha, old ?? '0'.repeat(sha.length)]).status !== 0
  )
    return { ok: false, reason: 'cas_update_ref_failed', rebase: true };
  const updated: string[] = [];
  for (const wt of wts) {
    const currentStatus = inspectWorktreeStatus(wt);
    if (
      checkedOutGate({ ...currentStatus, trackedChanges: [] }, files, branch, sha).action !==
        'write' ||
      runGit(wt, ['diff-index', '--quiet', '--cached', old!, '--']).status !== 0 ||
      runGit(wt, ['diff-files', '--quiet', '--']).status !== 0
    )
      return { ok: false, reason: 'local_checkout_pending' };
    if (injectFail || runGit(wt, ['read-tree', '-m', '-u', old!, sha]).status !== 0) {
      const rolledBack = runGit(repo, ['update-ref', '--no-deref', ref, old!, sha]).status === 0;
      if (rolledBack)
        for (const prev of updated) runGit(prev, ['read-tree', '-m', '-u', sha, old!]);
      return {
        ok: false,
        reason: rolledBack ? 'read_tree_failed_rolled_back' : 'read_tree_failed_ref_moved',
      };
    }
    updated.push(wt);
  }
  return readLocal(repo, branch) === sha
    ? { ok: true }
    : { ok: false, reason: 'target_postcondition_failed' };
}

function finishDelivery(
  store: Store,
  input: MergeInput,
  entry: MergeEntryRow,
  task: Task,
  recovering: boolean,
) {
  const repo = input.repoPath;
  const sha = entry.squashRevision!;
  const remote = entry.remoteName;
  const target = entry.targetRevisionAtStart!;
  const reload = () => getEntry(store, entry.id);
  const candidate = store.get<Candidate>(
    'candidates',
    entry.resultingCandidateId ?? entry.candidateId,
  );
  if (!candidate || !target || !commitMatches(repo, sha, candidate.tree, target))
    throw new Conflict('pending squash binding mismatch');
  const proofOnly = isPushUnknown(entry.pushError);
  if (proofOnly && !remote) return entry;
  const range =
    (entry.state === 'pushing' || proofOnly) && remote
      ? destination(store, repo, entry, remote, target)
      : null;
  const prior = range ? completedPush(store, entry.id, sha) : undefined;
  const proof = prior && remote ? destination(store, repo, entry, remote, target, true) : range;
  const alreadyPushed = recovering && proof && containsCommit(repo, sha, proof.remoteRevision);
  if (range && proofOnly && !alreadyPushed) return entry;
  if (prior && !alreadyPushed) {
    if (prior === 'non_fast_forward') return resetPlan(store, entry, 'non_fast_forward');
    if (!refused(prior)) {
      awaitProof(store, entry);
      return reload();
    }
  }
  // A committed intent is not proof that a still-pending delivery is authorized after restart.
  // If a write already happened, reconcile its receipt before considering any new operation.
  if (
    recovering &&
    !alreadyPushed &&
    entry.pushStatus !== 'pushed' &&
    readLocal(repo, entry.targetBranch) !== sha
  ) {
    if (!prior && range && !range.remoteRevision) return entry;
    const original = store.get<Candidate>('candidates', entry.candidateId);
    if (!original) throw new Conflict('merge source missing');
    const ids = sourceProblems(store, entry, task, original, input.now ?? Date.now());
    if (original.base !== target) {
      if (checkSetState(store, entry.projectId).currentVersion !== entry.checkSetVersion)
        return resetPlan(store, entry, 'check_set_changed');
      if (!matchesReplay(repo, entry, task, original, candidate)) ids.push(candidate.id);
      else ids.push(...replayProblems(store, repo, entry, task, candidate));
    } else if (candidate.id !== original.id) ids.push(candidate.id);
    if (ids.length) {
      mergeFollowup(store, entry, task, target, 'recovered_evidence_rejected', ids);
      return reload();
    }
    if (
      readSigningConfig(repo, !!input.requireSigning).required &&
      !commitHasSignatureHeader(repo, sha)
    )
      return resetPlan(store, entry, 'signature_required');
  }
  if (range && remote) {
    let error: string | null = null;
    let published = false;
    if (alreadyPushed) {
      published = true;
    } else if (prior) {
      error = prior;
    } else if (!range.remoteRevision) {
      error = 'fetch_failed:' + range.fetchErrorKind;
    } else if (
      range.remoteRevision !== entry.remoteRevisionAtStart ||
      readLocal(repo, entry.targetBranch) !== entry.localRevisionAtStart ||
      !['equal', 'local_ahead_mq_only'].includes(range.relation) ||
      remote !== input.remoteName ||
      !input.autoPush
    ) {
      return resetPlan(store, entry, 'destination_changed');
    } else {
      const kind = send(store, repo, entry, remote, range.remoteRevision).kind;
      const fresh = destination(store, repo, entry, remote, target, true);
      if (containsCommit(repo, sha, fresh.remoteRevision)) published = true;
      else if (kind === 'non_fast_forward') return resetPlan(store, entry, 'non_fast_forward');
      else if (refused(kind)) error = kind;
      else {
        awaitProof(store, entry);
        return reload();
      }
    }
    store.tx(() => {
      const at = Date.now();
      const receipt = { remote, branch: entry.targetBranch, revision: sha, at, error };
      store.sql(
        `UPDATE merge_entries SET state='merging',push_status=?,push_error=?,push_result=?,updated_at=? WHERE id=?`,
        published ? 'pushed' : 'failed',
        error,
        JSON.stringify(receipt),
        at,
        entry.id,
      );
      if (published) markPushed(store, entry, remote, range.ahead);
      recordMergeEvent(
        store,
        entry,
        task,
        published ? 'merge.pushed' : 'merge.push_failed',
        receipt,
      );
    });
    entry = reload();
  }
  const local = syncLocal(store, repo, entry, input.injectReadTreeFail);
  if (!local.ok && entry.pushStatus !== 'pushed' && readLocal(repo, entry.targetBranch) !== sha) {
    if (local.rebase) return resetPlan(store, entry, local.reason);
    store.sql(
      "UPDATE merge_entries SET state='waiting_clean_worktree',squash_revision=NULL,signature_status=NULL,wait_detail=?,updated_at=? WHERE id=?",
      local.reason,
      Date.now(),
      entry.id,
    );
    return reload();
  }
  const now = input.now ?? Date.now();
  store.tx(() => {
    store.sql(
      `UPDATE merge_entries SET state='merged',merged_revision=squash_revision,pre_merge_base=target_revision_at_start,
      local_sync=?,wait_detail=?,updated_at=? WHERE id=?`,
      local.ok ? 'synced' : 'pending',
      local.ok ? null : local.reason,
      now,
      entry.id,
    );
    const reverts = (task as RevertCapableTask).revertsMergeEntryId;
    if (reverts)
      store.sql(
        "UPDATE merge_entries SET state='reverted',reverted_by_task_id=?,updated_at=? WHERE id=? AND state='merged'",
        entry.taskId,
        now,
        reverts,
      );
    onMissionPredecessorMerged(store, entry.taskId, sha, now);
  });
  return reload();
}

function syncLocal(
  store: Store,
  repo: string,
  entry: MergeEntryRow,
  injectFail = false,
): LocalWrite {
  const sha = entry.squashRevision!;
  let old = entry.localRevisionAtStart;
  const previous = lastSync(store, entry.id, sha);
  if (entry.pushStatus === 'pushed') {
    if (!matchesPushReceipt(store, entry)) return { ok: false, reason: 'push_receipt_mismatch' };
    // A completed worker may itself have changed L to S. Consume its exact input
    // before considering a new CAS. v10 sync intents always used the initial L.
    if (previous?.resume) old = previous.base ?? old;
    else {
      const current = readLocal(repo, entry.targetBranch);
      if (!current) return { ok: false, reason: 'local_ref_unverified' };
      old = current;
      if (
        current === sha &&
        previous?.base &&
        [
          'local_checkout_pending',
          'local_index_changed',
          'local_verification_unavailable',
        ].includes(entry.waitDetail ?? '')
      )
        old = previous.base;
    }
  }
  const input = {
    repo,
    entry,
    old,
    injectFail,
    expectedCommon:
      previous?.resume && previous.base === undefined
        ? undefined
        : registeredCommon(store, entry.projectId),
  };
  const result = perform(store, 'sync', input, () => gitActions.sync(input), { syncBase: old });
  if (result.ok && readLocal(repo, entry.targetBranch) !== sha)
    return { ok: false, reason: 'target_postcondition_failed', rebase: true };
  return result;
}

function syncDelivered(store: Store, repo: string, entry: MergeEntryRow) {
  if (
    entry.localSync !== 'pending' ||
    !entry.mergedRevision ||
    entry.squashRevision !== entry.mergedRevision
  )
    return;
  const result = syncLocal(store, repo, entry);
  const detail = result.ok ? null : result.reason;
  if (result.ok || detail !== entry.waitDetail)
    store.sql(
      "UPDATE merge_entries SET local_sync=?,wait_detail=?,updated_at=? WHERE id=? AND local_sync='pending'",
      result.ok ? 'synced' : 'pending',
      detail,
      Date.now(),
      entry.id,
    );
}

function reconciling(store: Store, entryId: string) {
  return (
    store.hasOperations &&
    !!store.db
      .prepare(
        "SELECT 1 FROM operations WHERE owner=? AND state IN ('pending','running','ready','unknown')",
      )
      .get('merge:' + entryId)
  );
}

function reconcileDelivered(store: Store, projectId: string, repo: string, recheck: boolean) {
  const rows = store.db
    .prepare(
      `SELECT * FROM merge_entries WHERE project_id=? AND state IN ('merged','reverted')
    AND (local_sync='pending' OR push_status IN ('pushing','failed')) ORDER BY position`,
    )
    .all(projectId);
  for (const row of rows) {
    const entry = rowToEntry(row);
    const proof = isPushUnknown(entry.pushError);
    if (!proof && entry.pushStatus !== 'pushing' && entry.localSync !== 'pending') continue;
    if (!recheck && !reconciling(store, entry.id)) continue;
    operationTurn(
      store,
      mergeOwner(entry, repo, registeredCommon(store, projectId)),
      () => {
        if (entry.pushStatus === 'pushing' || proof) {
          if (entry.remoteName) retryPush(store, entry, repo, entry.remoteName);
          return;
        }
        syncDelivered(store, repo, entry);
      },
      () => {},
    );
  }
}
/**
 * Generates a mechanical revert tree via `git revert --no-commit` in an isolated temporary worktree
 * without starting any Agent session (R18.4).
 */
export function createMechanicalRevertTree(input: {
  repoPath: string;
  targetRevision: string;
  mergedRevision: string;
}): { ok: true; tree: string } | { ok: false; conflict: boolean; detail: string } {
  const stageDir = mkdtempSync(join(tmpdir(), 'baton-revert-'));
  const wt = join(stageDir, 'wt');
  try {
    const addWt = runGit(input.repoPath, ['worktree', 'add', '--detach', wt, input.targetRevision]);
    if (addWt.status !== 0) {
      return { ok: false, conflict: false, detail: addWt.stderr };
    }
    const rev = runGit(wt, ['revert', '--no-commit', input.mergedRevision]);
    if (rev.status !== 0) {
      return { ok: false, conflict: true, detail: rev.stderr || rev.stdout };
    }
    runGit(wt, ['add', '-A']);
    const treeRes = runGit(wt, ['write-tree']);
    if (treeRes.status !== 0) {
      return { ok: false, conflict: false, detail: treeRes.stderr };
    }
    return { ok: true, tree: treeRes.stdout.trim() };
  } finally {
    runGit(input.repoPath, ['worktree', 'remove', '--force', wt]);
    rmSync(stageDir, { recursive: true, force: true });
  }
}

export interface MergePolicyRecheckView {
  status: 'passed' | 'mismatch' | 'pending' | 'failed';
  policyHash?: string;
  expectedPolicyHash?: string;
  reason?: string;
}

export interface OverlappingLaterMergeView {
  entryId: string;
  taskId: string;
  title: string;
  files: string[];
}

export interface MergeQueueEntryView extends MergeCancellationView {
  recovery?: MergeRecoveryView;
  execution: ExecutionView | null;
  id: string;
  taskId: string;
  title: string;
  specVersion?: number;
  candidateId: string;
  state: string;
  position: number;
  targetBranch: string;
  suggestedBranch?: string;
  files: string[];
  previewStatus?: 'clean' | 'conflict_risk';
  previewNote?: string;
  worktreePath?: string;
  blockingReasons?: CheckedOutBlockReason[];
  waitReasons?: CheckedOutBlockReason[];
  blockingReasonText?: string;
  signingReason?: string;
  signingWaitReason?: string;
  commitMessage?: string;
  commitMessageDraft?: string;
  messageHookError?: string;
  hookOutput?: string;
  conflictFiles?: string[];
  conflictTaskId?: string;
  nextMissionTaskTitle?: string;
  mergedAt?: string;
  commitHash?: string;
  signingStatus?: 'signed' | 'unsigned' | 'failed';
  pushStatus?: 'pushed' | 'unpushed' | 'pushing' | 'failed';
  pushError?: string;
  remoteName?: string;
  redirectedBranch: string | null;
  revertedByTaskId?: string | null;
  revertOfTaskIds?: string[];
  overlappingLaterMerges?: OverlappingLaterMergeView[];
  policyRecheck?: MergePolicyRecheckView;
  trailers?: BatonCommitTrailers | null;
}

export interface MergeQueueListResult {
  targetBranch: string;
  queue: MergeQueueEntryView[];
  merged: MergeQueueEntryView[];
  missionPrompt: { currentTitle: string; nextTitle: string } | null;
}

type RevertCapableTask = Task & {
  revertsMergeEntryId?: string;
  revertOfTaskId?: string;
};

function changedFilesForEntry(
  repoPath: string | null,
  row: Record<string, unknown>,
  cand: Candidate | undefined,
  task: Task | undefined,
): string[] {
  const canGit = Boolean(repoPath && existsSync(repoPath));
  const state = String(row.state);
  const preMergeBase = row.pre_merge_base == null ? null : String(row.pre_merge_base);
  const mergedRev = row.merged_revision == null ? null : String(row.merged_revision);
  if (canGit && (state === 'merged' || state === 'reverted') && preMergeBase && mergedRev) {
    const diff = runGit(repoPath!, ['diff', '--name-only', preMergeBase, mergedRev]);
    if (diff.status === 0) {
      const files = diff.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (files.length > 0) return files;
    }
  }
  if (canGit && cand?.base && cand?.tree) {
    const diff = runGit(repoPath!, ['diff', '--name-only', cand.base, cand.tree]);
    if (diff.status === 0) {
      const files = diff.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (files.length > 0) return files;
    }
  }
  return task?.scopePaths ? [...task.scopePaths] : [];
}

function parseConflictFilesFromDetail(detail: string | null): string[] {
  if (!detail) return [];
  const files = new Set<string>();
  for (const line of detail.split(/\r?\n/)) {
    const m = line.match(/Merge conflict in (.+?)\s*$/);
    if (m?.[1]) {
      files.add(m[1].trim());
    }
  }
  return Array.from(files).sort();
}

function mapPushStatus(
  raw: string | null,
  hasRemote: boolean,
): 'pushed' | 'unpushed' | 'pushing' | 'failed' | undefined {
  if (raw === 'pushed' || raw === 'pushing' || raw === 'failed') return raw;
  if (raw === 'not_pushed') return hasRemote ? 'unpushed' : undefined;
  return undefined;
}

function recoveryView(
  store: Store,
  entry: MergeEntryRow,
  authorized: boolean,
): MergeRecoveryView | undefined {
  const binding = readMergeRecoveryBinding(store, entry.projectId, entry.id);
  if (!binding) return;
  const block =
    binding.generation === null ? null : readMergeBlock(store, entry.projectId, entry.id);
  const execution = mergeExecution(store, entry.id, false);
  const unknown =
    isPushUnknown(entry.pushError) ||
    (execution?.action === 'push' && execution.state === 'unknown') ||
    (entry.pushStatus === 'pushed' && !matchesPushReceipt(store, entry));
  const receipt: MergeRecoveryView['receipt'] = {
    targetRef: entry.targetBranch,
    remoteName: entry.remoteName,
    revision: entry.squashRevision,
    push: unknown ? 'unknown' : entry.pushStatus,
    localSync: entry.localSync,
  };
  const allowedActions: MergeRecoveryView['allowedActions'] = [];
  if (authorized && !unknown && !reconciling(store, entry.id)) {
    if (block && !entry.squashRevision && block.targetRef === entry.targetBranch) {
      allowedActions.push('recheck');
      if (!NON_CANCELLABLE_MERGE_STATES.has(entry.state)) allowedActions.push('withdraw');
    } else if (
      !block &&
      entry.state === 'queued' &&
      !entry.squashRevision &&
      !entry.localSync &&
      (!entry.pushStatus || entry.pushStatus === 'not_pushed')
    ) {
      allowedActions.push('withdraw');
    } else if (entry.state === 'merged' && !entry.revertedByTaskId) {
      if (receipt.push === 'pushed' && receipt.localSync === 'pending')
        allowedActions.push('sync_local');
      else if (receipt.localSync !== 'pending' && canRetryPush(store, entry))
        allowedActions.push('retry_push');
    }
  }
  return { binding, block, receipt, allowedActions };
}

/** I1 supplies a throwing Web authorization check for this project and task.
 * Call outside any transaction: the operation turn commits before it starts a worker. */
export function recoverMergeEntry(
  store: Store,
  request: MergeRecoveryRequest,
  authorize: (projectId: string, taskId: string) => string,
  now = Date.now(),
): MergeRecoveryReply {
  const { entryId, projectId, action } = request;
  const validate = () => {
    const entry = getEntry(store, entryId);
    if (entry.projectId !== projectId) throw new Conflict('stale merge recovery');
    const actor = authorize(projectId, entry.taskId);
    if (!actor) throw new Conflict('command center user required');
    const view = recoveryView(store, entry, true);
    if (
      !view ||
      view.binding.entryVersion !== request.entryVersion ||
      view.binding.generation !== request.generation ||
      view.binding.operationId !== request.operationId ||
      !view.allowedActions.includes(action)
    )
      throw new Conflict('stale or unavailable merge recovery');
    if (view.block) requireHead(store, entry);
    const project = store.db
      .prepare("SELECT * FROM projects WHERE id=? AND lifecycle='active'")
      .get(projectId);
    if (!project) throw new Conflict('project not active');
    const task = store.get<Task>('tasks', entry.taskId);
    if (!task || task.projectId !== projectId) throw new Conflict('merge task changed');
    if (action !== 'withdraw' && project.repo_status !== 'ok')
      throw new Conflict('project unavailable');
    if (action === 'retry_push' && !retryAuthorized(store, entry, now))
      throw new Conflict('push authorization changed');
    return { actor, project };
  };
  if (action === 'withdraw') {
    store.tx(() => {
      const { actor } = validate();
      if (request.generation !== null)
        clearMergeBlock(store, { projectId, entryId, generation: request.generation, now });
      if (!cancelMergeEntry(store, { entryId, actor, now }).cancelled)
        throw new Conflict('merge execution has not stopped');
    });
  } else {
    // Reject stale commands even if operationTurn would return early for a held resource.
    const { project } = validate();
    const repoPath = project.repo_path ?? store.get<{ repo: string }>('projects', projectId)?.repo;
    if (typeof repoPath !== 'string' || !repoPath) throw new Conflict('project unavailable');
    runMergeTurn(
      store,
      {
        entryId,
        repoPath,
        now,
        remoteName: project.push_remote == null ? null : String(project.push_remote),
        autoPush: !!project.push_after_merge,
        requireSigning: !!project.require_signing,
        signRetrySeconds: Number(project.sign_retry_seconds ?? 60),
      },
      validate,
      action === 'sync_local',
    );
  }
  return { entryId, accepted: true };
}

/**
 * Lists the active merge queue and merged entries for a project in the exact shape expected
 * by `MergeQueueView.tsx` (`MergeQueueData`).
 */
export function listMergeQueue(
  store: Store,
  input: {
    projectId: string;
    repoPath?: string | null;
    now?: number;
    canCancel?: boolean;
    taskIds?: readonly string[];
  },
): MergeQueueListResult {
  const projRow = store.db
    .prepare(
      'SELECT target_branch, repo_path, push_remote, push_after_merge FROM projects WHERE id=?',
    )
    .get(input.projectId) as
    | {
        target_branch: string | null;
        repo_path: string | null;
        push_remote: string | null;
        push_after_merge: number | null;
      }
    | undefined;
  const projDoc = store.get<{ repo?: string }>('projects', input.projectId);
  const repoPath = input.repoPath ?? projRow?.repo_path ?? projDoc?.repo ?? null;
  const targetBranch = projRow?.target_branch?.trim() || 'main';
  const projectHasRemote = Boolean(projRow?.push_remote?.trim());
  const projectAutoPush = Boolean(projRow?.push_after_merge);
  const now = input.now ?? Date.now();
  const startOfDay = new Date(now).setUTCHours(0, 0, 0, 0);

  const policySnap = latestPolicySnapshot(store, input.projectId);

  const visible = (row: Record<string, unknown>) =>
    !input.taskIds || input.taskIds.includes(String(row.task_id));
  const activeRows = store.db
    .prepare(
      `SELECT * FROM merge_entries
       WHERE project_id=? AND state NOT IN ('merged','reverted','cancelled','failed')
       ORDER BY position ASC, id ASC`,
    )
    .all(input.projectId)
    .filter(visible) as Array<Record<string, unknown>>;

  const allMergedRows = store.db
    .prepare(
      `SELECT * FROM merge_entries
       WHERE project_id=? AND state IN ('merged','reverted')
       ORDER BY updated_at DESC, position DESC`,
    )
    .all(input.projectId)
    .filter(visible) as Array<Record<string, unknown>>;

  const taskCache = new Map<string, RevertCapableTask | undefined>();
  const getTask = (taskId: string) => {
    if (!taskCache.has(taskId)) {
      taskCache.set(taskId, store.get<RevertCapableTask>('tasks', taskId));
    }
    return taskCache.get(taskId);
  };

  const candCache = new Map<string, Candidate | undefined>();
  const getCand = (candId: string) => {
    if (!candCache.has(candId)) {
      candCache.set(candId, store.get<Candidate>('candidates', candId));
    }
    return candCache.get(candId);
  };

  // Precompute changed files for all merged entries (needed for accurate laterOverlaps).
  const mergedMeta = allMergedRows.map((r) => {
    const taskId = String(r.task_id);
    const candId = String(r.candidate_id);
    const task = getTask(taskId);
    const cand = getCand(candId);
    const files = changedFilesForEntry(repoPath, r, cand, task);
    return {
      row: r,
      id: String(r.id),
      taskId,
      title: task?.title || task?.goal || taskId,
      position: Number(r.position),
      state: String(r.state),
      changedFiles: files,
    };
  });
  const mergedMetaById = new Map(mergedMeta.map((m) => [m.id, m]));

  // Select merged entries to display: today's merges + any failed push + recent 20.
  const displayMergedRows: Array<Record<string, unknown>> = [];
  const seenMerged = new Set<string>();
  for (const r of allMergedRows) {
    const id = String(r.id);
    const updatedAt = Number(r.updated_at);
    const isFailedPush = r.push_status === 'failed';
    if (
      updatedAt >= startOfDay ||
      isFailedPush ||
      r.push_status === 'pushing' ||
      r.local_sync === 'pending' ||
      displayMergedRows.length < 20
    ) {
      if (!seenMerged.has(id)) {
        seenMerged.add(id);
        displayMergedRows.push(r);
      }
    }
  }

  const buildEntryView = (
    r: Record<string, unknown>,
    files: string[],
    isMergedList: boolean,
  ): MergeQueueEntryView => {
    const id = String(r.id);
    const taskId = String(r.task_id);
    const candidateId = String(r.candidate_id);
    const state = String(r.state);
    const position = Number(r.position);
    const entryTargetBranch = String(r.target_branch);
    const redirectedFrom = r.redirected_from == null ? null : String(r.redirected_from);
    const redirectedBranch = redirectedFrom ? entryTargetBranch : null;
    const task = getTask(taskId);
    const title = task?.title || task?.goal || taskId;

    const cancellation = mergeCancellation(store, id, state, input.canCancel === true);
    const entry: MergeQueueEntryView = {
      ...cancellation,
      execution: mergeExecution(store, id, cancellation.canCancel),
      id,
      taskId,
      title,
      specVersion: task?.specVersion,
      candidateId,
      state,
      position,
      targetBranch: entryTargetBranch,
      suggestedBranch: task ? `baton/deliver-${taskStem(task)}` : undefined,
      files,
      redirectedBranch,
      remoteName: r.remote_name == null ? undefined : String(r.remote_name),
      revertedByTaskId: r.reverted_by_task_id == null ? null : String(r.reverted_by_task_id),
    };

    const msgFinal = r.message_final == null ? null : String(r.message_final);
    const msgOverride = r.message_override == null ? null : String(r.message_override);
    const draftMsg = msgOverride ?? msgFinal;
    if (draftMsg) {
      entry.commitMessage = draftMsg;
      entry.commitMessageDraft = draftMsg;
    }

    // Parse v0.8 trailers & policy recheck when available.
    if (msgFinal) {
      const parsedTrailers = parseBatonTrailers(msgFinal);
      if (parsedTrailers.ok && parsedTrailers.trailers) {
        entry.trailers = parsedTrailers.trailers;
      }
    }
    const gateResults = listGateCheckResults(store, taskId);
    const entryPolicyHash = entry.trailers?.policyHash ?? gateResults[0]?.policyHash;
    if (entryPolicyHash && policySnap?.policyHash) {
      entry.policyRecheck =
        entryPolicyHash === policySnap.policyHash
          ? { status: 'passed', policyHash: entryPolicyHash }
          : {
              status: 'mismatch',
              policyHash: entryPolicyHash,
              expectedPolicyHash: policySnap.policyHash,
              reason: 'base 策略已更新，需要重新信任',
            };
    }

    const recovery = recoveryView(store, rowToEntry(r), input.canCancel === true);
    if (recovery) entry.recovery = recovery;
    if (recovery?.block) {
      entry.blockingReasonText =
        recovery.block.reason === 'target_missing'
          ? tr(
              '原目标分支缺失，请恢复原分支后重新检查。',
              'Restore the original target branch and recheck.',
            )
          : recovery.block.reason === 'identity_missing'
            ? tr(
                'Git 提交身份缺失，请补齐本库姓名和邮箱后重新检查。',
                'Set the Git name and email for this repository and recheck.',
              )
            : tr(
                '无法核实原交付条件，请检查仓库和授权，必要时移出后重新入队。',
                'Check the repository and authorization. Withdraw and enqueue again if needed.',
              );
      entry.canCancel = false;
      entry.cancelDisabledReason = 'protected_state';
    }

    // Preview status for queued entries.
    if (state === 'queued' && !recovery?.block) {
      const prev = store.db
        .prepare(
          'SELECT result, conflict_files FROM merge_previews WHERE candidate_id=? ORDER BY created_at DESC LIMIT 1',
        )
        .get(candidateId) as { result: string; conflict_files: string } | undefined;
      if (prev) {
        if (prev.result === 'clean') {
          entry.previewStatus = 'clean';
        } else if (prev.result === 'conflict') {
          entry.previewStatus = 'conflict_risk';
          try {
            const cFiles = JSON.parse(prev.conflict_files) as string[];
            if (cFiles.length > 0) {
              entry.previewNote = `可能冲突：${cFiles.join('、')}`;
            }
          } catch {
            // ignore malformed preview JSON
          }
        }
      }
    }

    // Sequential mission link: merging this entry unblocks successor task.
    if (!isMergedList) {
      const blockedSucc = store.db
        .prepare(
          "SELECT task_id FROM blocked_by WHERE reason_type='waiting_merge' AND ref_task_id=? AND cleared_at IS NULL LIMIT 1",
        )
        .get(taskId) as { task_id: string } | undefined;
      if (blockedSucc && visible(blockedSucc)) {
        const succTask = getTask(blockedSucc.task_id);
        entry.nextMissionTaskTitle = succTask?.title || succTask?.goal || blockedSucc.task_id;
      }
    }

    // State-specific wait / error details.
    const waitDetail = r.wait_detail == null ? null : String(r.wait_detail);
    if (state === 'waiting_clean_worktree' && waitDetail) {
      try {
        const parsed = JSON.parse(waitDetail) as {
          worktree?: string;
          worktreePath?: string;
          reasons?: CheckedOutBlockReason[];
        };
        if (parsed.worktree || parsed.worktreePath) {
          entry.worktreePath = parsed.worktree ?? parsed.worktreePath;
        }
        if (Array.isArray(parsed.reasons)) {
          entry.blockingReasons = parsed.reasons;
          entry.waitReasons = parsed.reasons;
        }
      } catch {
        entry.blockingReasonText = waitDetail;
      }
    } else if (state === 'signing_wait') {
      const signReason = r.sign_wait_reason == null ? undefined : String(r.sign_wait_reason);
      entry.signingWaitReason = signReason;
      entry.signingReason = waitDetail || signReason;
    } else if (state === 'message_wait') {
      const msgWaitRaw = r.message_wait == null ? null : String(r.message_wait);
      if (msgWaitRaw) {
        try {
          const parsed = JSON.parse(msgWaitRaw) as { text?: string; output?: string };
          if (parsed.text !== undefined) {
            entry.commitMessage = parsed.text;
            entry.commitMessageDraft = parsed.text;
          }
          if (parsed.output) {
            entry.messageHookError = parsed.output;
            entry.hookOutput = parsed.output;
          }
        } catch {
          entry.messageHookError = msgWaitRaw;
          entry.hookOutput = msgWaitRaw;
        }
      }
    } else if (state === 'conflict') {
      if (waitDetail?.startsWith('{')) {
        const detail = JSON.parse(waitDetail);
        if (!input.taskIds || input.taskIds.includes(detail.followupTaskId))
          entry.conflictTaskId = detail.followupTaskId;
        entry.conflictFiles = detail.conflictFiles;
      }
      const parsedConflicts = entry.conflictFiles ?? parseConflictFilesFromDetail(waitDetail);
      if (parsedConflicts.length > 0) {
        entry.conflictFiles = parsedConflicts;
      } else {
        const prev = store.db
          .prepare(
            "SELECT conflict_files FROM merge_previews WHERE candidate_id=? AND result='conflict' ORDER BY created_at DESC LIMIT 1",
          )
          .get(candidateId) as { conflict_files: string } | undefined;
        if (prev) {
          try {
            const cFiles = JSON.parse(prev.conflict_files) as string[];
            if (cFiles.length > 0) entry.conflictFiles = cFiles;
          } catch {
            // ignore
          }
        }
      }
    }

    // Signing & push status.
    if (r.signature_status === 'signed' || r.signature_status === 'unsigned') {
      entry.signingStatus = r.signature_status;
    }
    const rawPush = r.push_status == null ? null : String(r.push_status);
    const mappedPush = mapPushStatus(
      rawPush,
      projectHasRemote || projectAutoPush || Boolean(r.remote_name),
    );
    if (mappedPush) entry.pushStatus = mappedPush;
    if (r.push_error != null) entry.pushError = String(r.push_error);

    if (isMergedList) {
      const updatedAt = Number(r.updated_at);
      if (Number.isFinite(updatedAt)) {
        entry.mergedAt = new Date(updatedAt).toISOString();
      }
      const commitHash =
        r.merged_revision != null
          ? String(r.merged_revision)
          : r.squash_revision != null
            ? String(r.squash_revision)
            : undefined;
      if (commitHash) entry.commitHash = commitHash;

      if (task?.revertOfTaskId) {
        if (!input.taskIds || input.taskIds.includes(task.revertOfTaskId))
          entry.revertOfTaskIds = [task.revertOfTaskId];
      }

      if (state === 'merged') {
        const overlaps = laterOverlaps({ position, changedFiles: files }, mergedMeta);
        if (overlaps.length > 0) {
          entry.overlappingLaterMerges = overlaps.map((o) => {
            const m = mergedMetaById.get(o.entryId)!;
            return {
              entryId: o.entryId,
              taskId: m.taskId,
              title: m.title,
              files: o.overlappingFiles,
            };
          });
        }
      }
    }

    return entry;
  };

  const queue = activeRows.map((r) => {
    const task = getTask(String(r.task_id));
    const cand = getCand(String(r.candidate_id));
    const files = changedFilesForEntry(repoPath, r, cand, task);
    return buildEntryView(r, files, false);
  });

  const merged = displayMergedRows.map((r) => {
    const meta = mergedMetaById.get(String(r.id));
    return buildEntryView(r, meta?.changedFiles ?? [], true);
  });

  const seqEntry = queue.find((e) => Boolean(e.nextMissionTaskTitle));
  const missionPrompt = seqEntry?.nextMissionTaskTitle
    ? { currentTitle: seqEntry.title, nextTitle: seqEntry.nextMissionTaskTitle }
    : null;

  return { targetBranch, queue, merged, missionPrompt };
}

const NON_CANCELLABLE_MERGE_STATES = new Set([
  'signing',
  'merging',
  'pushing',
  'merged',
  'reverted',
]);

// The entry can still be queued while the signing worker owns the operation.
function mergeCancellation(
  store: Store,
  id: string,
  state: string,
  authorized: boolean,
): MergeCancellationView {
  if (!authorized) return { canCancel: false, cancelDisabledReason: 'command_center_required' };
  if (NON_CANCELLABLE_MERGE_STATES.has(state))
    return { canCancel: false, cancelDisabledReason: 'protected_state' };
  const op = activeOperation(store, 'merge:' + id);
  if (op && ['sign', 'push', 'sync'].includes(intentOf(op).action))
    return { canCancel: false, cancelDisabledReason: 'protected_state' };
  if (op?.cancel_by) return { canCancel: false, cancelDisabledReason: 'stop_requested' };
  return { canCancel: true, cancelDisabledReason: null };
}

/**
 * Cancels a queued or waiting merge entry (idempotent if already `cancelled`).
 * Refuses entries currently signing/merging, pushing, merged, or reverted.
 */
export function cancelMergeEntry(
  store: Store,
  input: { entryId: string; actor: string; now?: number },
): { cancelled: boolean; entry: MergeEntryRow; stopRequested?: true } {
  const rawRow = store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(input.entryId) as
    | Record<string, unknown>
    | undefined;
  if (!rawRow) throw new Conflict('merge entry not found');
  const existing = rowToEntry(rawRow);
  if (existing.state === 'cancelled') {
    return { cancelled: true, entry: existing };
  }
  requireUnblocked(store, existing);
  if (isPushUnknown(existing.pushError)) throw new Conflict('remote result unconfirmed');
  const decision = mergeCancellation(store, existing.id, existing.state, true);
  if (decision.cancelDisabledReason === 'stop_requested')
    return { cancelled: false, stopRequested: true, entry: existing };
  if (!decision.canCancel) {
    throw new Conflict(`cannot cancel merge entry in state ${existing.state}`);
  }
  if (stopOperation(store, 'merge:' + existing.id, input.actor))
    return { cancelled: false, stopRequested: true, entry: existing };
  const now = input.now ?? Date.now();
  store.tx(() => {
    store.sql(
      `UPDATE merge_entries
       SET state='cancelled', message_wait_stage=NULL, message_wait=NULL, updated_at=?
       WHERE id=?`,
      now,
      existing.id,
    );
    store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      `merge.cancelled:${existing.id}:${now}:${randomUUID()}`,
      existing.projectId,
      existing.taskId,
      'merge.cancelled',
      JSON.stringify({
        entryId: existing.id,
        taskId: existing.taskId,
        actor: input.actor,
        previousState: existing.state,
      }),
    );
  });
  const updated = rowToEntry(
    store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(existing.id) as Record<
      string,
      unknown
    >,
  );
  return { cancelled: true, entry: updated };
}

export interface RevertMergeEntryResult {
  revertTaskId: string;
  entryId: string;
  hasConflict: boolean;
  overlappingLaterMerges: OverlappingLaterMergeView[];
  candidateId?: string;
}

/**
 * Creates a revert task for a merged entry (R18.2～18.8, Property 36).
 * Idempotent on `idempotencyKey`; rejects non-merged entries or entries with an active revert task.
 */
export function revertMergeEntry(
  store: Store,
  input: {
    entryId: string;
    repoPath: string;
    actor: string;
    idempotencyKey: string;
    now?: number;
  },
): RevertMergeEntryResult {
  const idemStoreKey = `merge_revert:${input.idempotencyKey}`;
  const prevSubmission = store.get<RevertMergeEntryResult>('submissions', idemStoreKey);
  if (prevSubmission && prevSubmission.entryId === input.entryId) {
    return prevSubmission;
  }

  const rawRow = store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(input.entryId) as
    | Record<string, unknown>
    | undefined;
  if (!rawRow) throw new Conflict('merge entry not found');
  const entry = rowToEntry(rawRow);

  if (entry.revertedByTaskId) {
    const existingRevert = store.get<Task>('tasks', entry.revertedByTaskId);
    if (existingRevert && !terminal.has(existingRevert.status)) {
      throw new Conflict('revert_already_in_progress');
    }
    if (entry.state === 'reverted' || existingRevert?.status === 'DONE') {
      throw new Conflict('already_reverted');
    }
  }
  const elig = checkRevertEligibility({
    state: entry.state,
    mergedRevision: entry.mergedRevision,
    revertedByTaskId: null,
  });
  if (!elig.ok) {
    throw new Conflict(elig.reason);
  }

  const origTask = store.get<Task>('tasks', entry.taskId);
  if (!origTask) throw new Conflict('original task not found');

  const headRes = runGit(input.repoPath, [
    'rev-parse',
    '--verify',
    '-q',
    `refs/heads/${entry.targetBranch}`,
  ]);
  if (headRes.status !== 0) {
    throw new Conflict(`target branch head not found: ${entry.targetBranch}`);
  }
  const currentTargetHead = headRes.stdout.trim();
  const mergedRev = entry.mergedRevision!;

  const origCand = store.get<Candidate>('candidates', entry.candidateId);
  const changedFiles = changedFilesForEntry(input.repoPath, rawRow, origCand, origTask);

  // Detect overlapping later merges.
  const laterRows = store.db
    .prepare(
      `SELECT * FROM merge_entries
       WHERE project_id=? AND state='merged' AND position>?
       ORDER BY position ASC, id ASC`,
    )
    .all(entry.projectId, entry.position) as Array<Record<string, unknown>>;
  const laterMeta = laterRows.map((r) => {
    const t = store.get<Task>('tasks', String(r.task_id));
    const c = store.get<Candidate>('candidates', String(r.candidate_id));
    return {
      id: String(r.id),
      taskId: String(r.task_id),
      title: t?.title || t?.goal || String(r.task_id),
      position: Number(r.position),
      state: String(r.state),
      changedFiles: changedFilesForEntry(input.repoPath, r, c, t),
    };
  });
  const laterById = new Map(laterMeta.map((m) => [m.id, m]));
  const rawOverlaps = laterOverlaps({ position: entry.position, changedFiles }, laterMeta);
  const overlaps: OverlappingLaterMergeView[] = rawOverlaps.map((o) => {
    const m = laterById.get(o.entryId)!;
    return {
      entryId: o.entryId,
      taskId: m.taskId,
      title: m.title,
      files: o.overlappingFiles,
    };
  });

  const mech = createMechanicalRevertTree({
    repoPath: input.repoPath,
    targetRevision: currentTargetHead,
    mergedRevision: mergedRev,
  });

  const now = input.now ?? Date.now();
  const revertTaskId = randomUUID();
  const title = `撤销合并：${origTask.title || origTask.goal} (${mergedRev.slice(0, 8)})`;
  const scope = changedFiles.length > 0 ? changedFiles.join(', ') : origTask.scope;
  const scopePaths = changedFiles.length > 0 ? changedFiles : origTask.scopePaths;
  const acceptance = ['必需检查全部通过，且被撤销文件恢复至合并前状态'];
  const policy = store.get<Policy>('policies', entry.projectId) ?? origTask.authorization;
  const needsDecision = overlaps.length > 0 || !mech.ok;
  let candidateId: string | undefined;

  store.tx(() => {
    const revertTask: RevertCapableTask = {
      id: revertTaskId,
      projectId: entry.projectId,
      title,
      goal: title,
      scope,
      scopePaths,
      acceptance,
      acceptanceIds: ['AC-1'],
      // This is a new task. Never reuse the original delivery's checkout or its branch.
      workspace: '',
      status: needsDecision ? 'WAITING_INPUT' : 'QUEUED',
      phase: needsDecision ? 'PLAN' : 'VERIFY',
      version: 1,
      specVersion: 1,
      authorization: policy,
      activeRun: null,
      stopRequested: null,
      inputSeq: 0,
      spentMs: 0,
      accountedAt: now,
      maxMs: origTask.maxMs,
      phaseMs: origTask.phaseMs,
      maxAttempts: origTask.maxAttempts,
      repairRounds: 0,
      maxRepairs: origTask.maxRepairs,
      maxUnits: origTask.maxUnits,
      units: 0,
      error: null,
      createdAt: now,
      statusChangedAt: now,
      fieldSources: { goal: 'user', scope: 'user', acceptance: 'user' },
      revertsMergeEntryId: entry.id,
      revertOfTaskId: origTask.id,
    };
    store.put('tasks', revertTaskId, revertTask);
    store.put('relations', revertTaskId, {
      id: revertTaskId,
      parentId: entry.taskId,
      needsDefinition: false,
    });

    if (!needsDecision && mech.ok) {
      candidateId = randomUUID();
      const cand: Candidate = {
        id: candidateId,
        taskId: revertTaskId,
        projectId: entry.projectId,
        specVersion: 1,
        tree: mech.tree,
        base: currentTargetHead,
        archive: '',
        sha256: hash(mech.tree),
        createdAt: now,
        purpose: 'implementation',
      };
      store.put('candidates', candidateId, cand);
    } else {
      const reasons: string[] = [];
      if (!mech.ok) {
        reasons.push(`机械撤销产生冲突：${mech.detail.trim() || 'git revert 冲突'}`);
      }
      if (overlaps.length > 0) {
        const desc = overlaps.map((o) => `「${o.title}」(${o.files.join(', ')})`).join('、');
        reasons.push(`后续已合并任务修改了重叠文件：${desc}`);
      }
      const req: InputRequest = {
        id: randomUUID(),
        taskId: revertTaskId,
        question: `${reasons.join('；')}。请选择连带撤销或手工处理。`,
        answer: null,
        status: 'open',
        specVersion: 1,
        kind: 'blocker',
        options: ['cascade_revert', 'manual'],
        meta: {
          entryId: entry.id,
          mergedRevision: mergedRev,
          hasConflict: !mech.ok,
          overlappingLaterMerges: overlaps,
        },
      };
      store.put('requests', req.id, req);
    }

    store.sql(
      'UPDATE merge_entries SET reverted_by_task_id=?, updated_at=? WHERE id=?',
      revertTaskId,
      now,
      entry.id,
    );

    const result: RevertMergeEntryResult = {
      revertTaskId,
      entryId: entry.id,
      hasConflict: !mech.ok,
      overlappingLaterMerges: overlaps,
      ...(candidateId ? { candidateId } : {}),
    };
    store.put('submissions', idemStoreKey, result);
    store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      `merge.revert_created:${entry.id}:${revertTaskId}`,
      entry.projectId,
      revertTaskId,
      'merge.revert_created',
      JSON.stringify({
        entryId: entry.id,
        originalTaskId: entry.taskId,
        revertTaskId,
        actor: input.actor,
        hasConflict: !mech.ok,
        overlappingCount: overlaps.length,
      }),
    );
  });

  return {
    revertTaskId,
    entryId: entry.id,
    hasConflict: !mech.ok,
    overlappingLaterMerges: overlaps,
    ...(candidateId ? { candidateId } : {}),
  };
}

/**
 * Auto-advances the FIFO head of a project's merge queue (R10.3, R10.12, R25).
 * Only the head active entry may advance; never touches entries behind it.
 */
export function tickProjectMergeQueue(
  store: Store,
  input: {
    projectId: string;
    repoPath: string;
    remoteName: string | null;
    autoPush: boolean;
    requireSigning: boolean;
    now?: number;
    recheckDue?: boolean;
    signRetrySeconds?: number;
  },
): { progressed: boolean; entry: MergeEntryRow | null } {
  reconcileDelivered(store, input.projectId, input.repoPath, !!input.recheckDue);
  const headRow = store.db
    .prepare(
      `SELECT * FROM merge_entries
       WHERE project_id=? AND state NOT IN ('merged','reverted','cancelled','failed')
       ORDER BY position ASC, id ASC
       LIMIT 1`,
    )
    .get(input.projectId) as Record<string, unknown> | undefined;
  if (!headRow) {
    return { progressed: false, entry: null };
  }
  const head = rowToEntry(headRow);
  const now = input.now ?? Date.now();

  const resuming = !!store.db
    .prepare("SELECT 1 FROM operations WHERE owner=? AND state IN ('pending','ready')")
    .get('merge:' + head.id);
  if (isPushUnknown(head.pushError) && !input.recheckDue && !resuming)
    return { progressed: false, entry: head };
  if (head.state === 'verifying' && head.waitDetail && !input.recheckDue && !resuming)
    return { progressed: false, entry: head };
  if (['queued', 'merging', 'rebasing', 'verifying', 'pushing'].includes(head.state)) {
    const updated = runMergeTurn(store, {
      entryId: head.id,
      repoPath: input.repoPath,
      remoteName: input.remoteName,
      autoPush: input.autoPush,
      requireSigning: input.requireSigning,
      signRetrySeconds: input.signRetrySeconds,
      now,
    });
    return { progressed: true, entry: updated };
  }

  if (input.recheckDue && head.state === 'waiting_clean_worktree') {
    const task = store.get<Task>('tasks', head.taskId);
    const cand = store.get<Candidate>('candidates', head.candidateId);
    const incomingFiles = changedFilesForEntry(input.repoPath, headRow, cand, task);
    const localRevRes = runGit(input.repoPath, [
      'rev-parse',
      '--verify',
      '-q',
      `refs/heads/${head.targetBranch}`,
    ]);
    const localRev =
      localRevRes.status === 0
        ? localRevRes.stdout.trim()
        : (head.targetRevisionAtStart ?? cand?.base ?? '');

    const wts = worktreesForBranch(input.repoPath, head.targetBranch);
    for (const wtPath of wts) {
      const wtStatus = inspectWorktreeStatus(wtPath);
      const decision = checkedOutGate(wtStatus, incomingFiles, head.targetBranch, localRev);
      if (decision.action === 'wait') {
        return { progressed: false, entry: head };
      }
    }

    store.sql(
      "UPDATE merge_entries SET state='queued', wait_detail=NULL, updated_at=? WHERE id=?",
      now,
      head.id,
    );
    const updated = runMergeTurn(store, {
      entryId: head.id,
      repoPath: input.repoPath,
      remoteName: input.remoteName,
      autoPush: input.autoPush,
      requireSigning: input.requireSigning,
      signRetrySeconds: input.signRetrySeconds,
      now,
    });
    return { progressed: true, entry: updated };
  }

  if (
    head.state === 'signing_wait' &&
    (resuming || (input.recheckDue && Number(headRow.next_sign_retry_at ?? 0) <= now))
  ) {
    const updated = runMergeTurn(store, {
      entryId: head.id,
      repoPath: input.repoPath,
      remoteName: input.remoteName,
      autoPush: input.autoPush,
      requireSigning: input.requireSigning,
      signRetrySeconds: input.signRetrySeconds,
      now,
    });
    return { progressed: updated.state !== 'signing_wait', entry: updated };
  }

  return { progressed: false, entry: head };
}

// This table is also the worker's allowlist. Its functions have no Store or task mutation capability.
export const gitActions = {
  fetch: ({
    repo,
    remote,
    branch,
    local,
    owned,
  }: {
    repo: string;
    remote: string;
    branch: string;
    local: string;
    owned: string[];
    verify: boolean;
  }) => inspectPushRange(repo, remote, branch, local, (sha) => owned.includes(sha)),
  hooks: (
    input: Parameters<typeof runCommitHooks>[0] & {
      fingerprint: ReturnType<typeof computeHookFingerprint>;
    },
  ) => {
    const r = runCommitHooks(input);
    return { ...r, stdout: redactGitOutput(r.stdout), stderr: redactGitOutput(r.stderr) };
  },
  commit: createCommitTree,
  sign: createSignedSquashCommit,
  replay: ({
    repo,
    target,
    originalCommit,
  }: {
    repo: string;
    target: string;
    originalCommit: string;
  }) => {
    const { status, stdout } = runGit(repo, [
      'merge-tree',
      '--write-tree',
      '--name-only',
      '-z',
      target,
      originalCommit,
    ]);
    return { status, stdout };
  },
  push: ({
    repoPath,
    remote,
    branch,
    squashCommit,
    expected,
    local,
    retry,
    owned,
  }: {
    repoPath: string;
    remote: string;
    branch: string;
    squashCommit: string;
    expected: string | null;
    local: string | null;
    retry: boolean;
    owned: string[];
  }) => {
    // Re-establish the destination and complete publication range immediately before the write.
    const current = inspectPushRange(
      repoPath,
      remote,
      branch,
      squashCommit,
      (sha) => sha === squashCommit || owned.includes(sha),
    );
    if (
      current.remoteRevision !== expected ||
      current.relation !== 'local_ahead_mq_only' ||
      (!retry && readLocal(repoPath, branch) !== local)
    )
      return { ok: false, kind: 'non_fast_forward' as const };
    const { ok, kind, stdout } = executePush({
      repoPath,
      hooksPath: resolveHooksPath(repoPath),
      remote,
      branch,
      squashCommit,
    });
    // A receiver can also lose its ref comparison after pre-push has run.
    if (!ok && /^!\s+.*\[remote rejected\] \(failed to update ref\)/m.test(stdout))
      return { ok, kind: 'non_fast_forward' as const };
    return { ok, kind };
  },
  sync: ({
    repo,
    entry,
    old,
    injectFail,
    expectedCommon,
  }: {
    repo: string;
    entry: MergeEntryRow;
    old: string | null;
    injectFail: boolean;
    expectedCommon?: string;
  }): LocalWrite => {
    try {
      if (expectedCommon) mergeOwner(entry, repo, expectedCommon);
      return writeLocal(repo, entry, old, injectFail);
    } catch {
      return { ok: false, reason: 'local_verification_unavailable' };
    }
  },
};
function gitStep<K extends keyof typeof gitActions>(
  store: Store,
  action: K,
  input: Parameters<(typeof gitActions)[K]>[0],
): ReturnType<(typeof gitActions)[K]> {
  const local = () => gitActions[action](input as never) as ReturnType<(typeof gitActions)[K]>;
  return perform(store, action, input, local);
}

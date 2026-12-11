import { scan } from '../domain/secrets.js';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  Conflict,
  type Candidate,
  type Pipeline,
  type Review,
  type Task,
} from '../domain/types.js';
import { verifyEvidenceChain } from '../domain/evidence-chain.js';
import type { Store } from '../store/store.js';
import { latestPolicySnapshot, listGateCheckResults } from '../store/v08.js';
import { readGitIdentity } from '../git/commit.js';
import { resolveHooksPath, runCommitHooks } from '../git/hooks.js';
import { finalMessage, type CommitMessageFacts } from '../git/message.js';
import { executePush, pushPlan, type PushPlanRelation } from '../git/push.js';
import { createSignedSquashCommit, readSigningConfig } from '../git/sign.js';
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
  const incomingSet = new Set(incomingFiles);
  const collisions = status.untrackedAndIgnored.filter((p) => incomingSet.has(p)).sort();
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
    'status',
    '--porcelain=v1',
    '--ignored=matching',
    '-uall',
  ]);
  const trackedChanges: string[] = [];
  const untrackedAndIgnored: string[] = [];
  if (statusRes.status === 0) {
    for (const line of statusRes.stdout.split(/\r?\n/)) {
      if (line.length < 4) continue;
      const xy = line.slice(0, 2);
      const path = line.slice(3).replace(/^.* -> /, '');
      if (xy === '??' || xy === '!!') {
        untrackedAndIgnored.push(path);
      } else {
        trackedChanges.push(path);
      }
    }
  }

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
    checkedOutBranch,
    headRevision,
    trackedChanges,
    untrackedAndIgnored,
    inProgressOperations: ops,
  };
}

/** Finds all worktrees currently having `branch` checked out via `git worktree list --porcelain`. */
export function worktreesForBranch(repoPath: string, branch: string): string[] {
  const res = runGit(repoPath, ['worktree', 'list', '--porcelain']);
  if (res.status !== 0) return [];
  const targetRef = `refs/heads/${branch}`;
  const out: string[] = [];
  let curWt: string | null = null;
  for (const line of res.stdout.split(/\r?\n/)) {
    if (line.startsWith('worktree ')) {
      curWt = line.slice('worktree '.length).trim();
    } else if (line.startsWith('branch ')) {
      const b = line.slice('branch '.length).trim();
      if (b === targetRef && curWt) out.push(curWt);
    } else if (line.trim() === '') {
      curWt = null;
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
  if (input.commitMessage && scan(input.commitMessage).length)
    throw new Conflict('commit_message_secret: 提交说明包含凭据，请删除后重试');
  const existing = store.db
    .prepare('SELECT * FROM merge_entries WHERE idempotency_key=?')
    .get(input.idempotencyKey) as Record<string, unknown> | undefined;
  if (existing) return rowToEntry(existing);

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
  const override = input.commitMessage ?? task.commitMessageEdit?.text ?? null;
  if (override && scan(override).length)
    throw new Conflict('commit_message_secret: 提交说明包含凭据，请删除后重试');
  const pipeline = store.get<Pipeline>('pipelines', task.id);
  const latestCand = store
    .all<Candidate>('candidates')
    .filter((c) => c.taskId === task.id && c.purpose !== 'baseline')
    .at(-1);
  const currentCandId = pipeline?.candidateId ?? latestCand?.id;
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
    const row = store.db
      .prepare('SELECT * FROM merge_entries WHERE idempotency_key=?')
      .get(input.idempotencyKey) as Record<string, unknown>;
    entry = rowToEntry(row);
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
  const clean = input.newBranch.trim();
  if (!clean || clean === entry.targetBranch) {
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
           target_branch=?, state='queued', wait_detail=NULL, updated_at=?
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

/**
 * Executes a single queued/waiting MergeEntry through design §20.4:
 * 1. Resolve target branch (and optional remote fetch + `pushPlan`)
 * 2. Replay candidate tree onto target (using `merge-tree` / candidate tree)
 * 3. Build squash commit message with v0.8 6 Baton Trailers (Task 36.3, R33.4) & run commit hooks
 * 4. Create squash commit (signed if required)
 * 5. Optional fast-forward push before local write
 * 6. Checked-out worktree gate (DD-11) + CAS `update-ref` + `read-tree -m -u` (rollback ref on failure)
 * 7. Mark `merged` (`merged_revision = squash_revision`, `pre_merge_base`) and unlock Mission successor (R17.3)
 */
export function processMergeEntry(
  store: Store,
  input: {
    entryId: string;
    repoPath: string;
    remoteName?: string | null;
    autoPush?: boolean;
    requireSigning?: boolean;
    now?: number;
    /** Test hook to simulate `read-tree -m -u` failure after CAS `update-ref`. */
    injectReadTreeFail?: boolean;
  },
): MergeEntryRow {
  const rawRow = store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(input.entryId) as
    | Record<string, unknown>
    | undefined;
  if (!rawRow) throw new Conflict('merge entry not found');
  const entry = rowToEntry(rawRow);
  const now = input.now ?? Date.now();

  const task = store.get<Task>('tasks', entry.taskId);
  const cand = store.get<Candidate>('candidates', entry.candidateId);
  if (!task || !cand) throw new Conflict('task or candidate missing for merge entry');

  const idGate = readGitIdentity(input.repoPath);
  if (!idGate.ok || !idGate.identity) {
    throw new Conflict(`git identity missing: ${idGate.missing.join(', ')}`);
  }

  // Step 1: resolve local target branch (create from base if redirected to new branch)
  const localRef = `refs/heads/${entry.targetBranch}`;
  const localRevRes = runGit(input.repoPath, ['rev-parse', '--verify', '-q', localRef]);
  const isNewBranch = localRevRes.status !== 0;
  const localRev = isNewBranch ? cand.base : localRevRes.stdout.trim();

  // Optional remote fetch + pushPlan
  let remoteRev: string | null = null;
  let relation: PushPlanRelation = 'equal';
  const hasRemote = Boolean(input.remoteName);
  if (input.autoPush && hasRemote && !entry.redirectedFrom) {
    const fetchRes = runGit(
      input.repoPath,
      [
        'fetch',
        '--no-tags',
        '--no-recurse-submodules',
        input.remoteName!,
        `+refs/heads/${entry.targetBranch}:refs/remotes/${input.remoteName}/${entry.targetBranch}`,
      ],
      120_000,
    );
    if (fetchRes.status !== 0) {
      relation = 'fetch_failed';
    } else {
      const rRev = runGit(input.repoPath, [
        'rev-parse',
        '--verify',
        '-q',
        `refs/remotes/${input.remoteName}/${entry.targetBranch}`,
      ]);
      remoteRev = rRev.status === 0 ? rRev.stdout.trim() : null;
      if (remoteRev === localRev) relation = 'equal';
      else if (remoteRev) {
        const isLocalAnc =
          runGit(input.repoPath, ['merge-base', '--is-ancestor', localRev, remoteRev]).status === 0;
        const isRemoteAnc =
          runGit(input.repoPath, ['merge-base', '--is-ancestor', remoteRev, localRev]).status === 0;
        if (isLocalAnc) relation = 'local_behind_remote';
        else if (isRemoteAnc) relation = 'local_ahead_mq_only';
        else relation = 'diverged_mq_only';
      }
    }
  }

  const plan = pushPlan({
    autoPushEnabled: Boolean(input.autoPush),
    hasUpstream: hasRemote,
    isRedirectedBranch: Boolean(entry.redirectedFrom),
    localRevision: localRev,
    remoteRevision: remoteRev,
    relation,
  });

  const targetRevisionAtStart = plan.targetRevisionAtStart;

  // Step 2: compute replayed tree (if target moved since cand.base, use merge-tree; else cand.tree)
  let squashTree = cand.tree;
  if (targetRevisionAtStart !== cand.base) {
    // Create temporary commit for candidate tree so merge-tree can 3-way merge
    const tempCandCommit = runGit(input.repoPath, [
      'commit-tree',
      cand.tree,
      '-p',
      cand.base,
      '-m',
      'baton replay temp',
    ]);
    if (tempCandCommit.status !== 0) {
      throw new Conflict(`failed to prepare replay commit: ${tempCandCommit.stderr}`);
    }
    const mt = runGit(input.repoPath, [
      'merge-tree',
      '--write-tree',
      targetRevisionAtStart,
      tempCandCommit.stdout.trim(),
    ]);
    if (mt.status === 1) {
      store.sql(
        "UPDATE merge_entries SET state='conflict', wait_detail=?, updated_at=? WHERE id=?",
        mt.stdout.slice(0, 4096),
        now,
        entry.id,
      );
      return rowToEntry(
        store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(entry.id) as Record<
          string,
          unknown
        >,
      );
    }
    if (mt.status !== 0) {
      store.sql(
        "UPDATE merge_entries SET state='failed', wait_detail=?, updated_at=? WHERE id=?",
        mt.stderr.slice(0, 4096),
        now,
        entry.id,
      );
      return rowToEntry(
        store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(entry.id) as Record<
          string,
          unknown
        >,
      );
    }
    squashTree = mt.stdout.split(/\r?\n/)[0].trim();
  }

  // Step 3: Build final commit message with v0.8 6 Baton Trailers (Task 36.3, R33.4)
  const changedFiles = runGit(input.repoPath, [
    'diff',
    '--name-only',
    targetRevisionAtStart,
    squashTree,
  ])
    .stdout.split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const gateResults = listGateCheckResults(store, task.id);
  const chain = verifyEvidenceChain(gateResults);
  const policySnap = latestPolicySnapshot(store, entry.projectId);
  const review = store
    .all<Review>('reviews')
    .filter((r) => r.taskId === task.id && r.candidateId === cand.id)
    .at(-1);
  const passedLevels = Array.from(
    new Set(gateResults.filter((r) => r.status === 'PASS').map((r) => r.gateLevel)),
  );

  const msgFacts: CommitMessageFacts = {
    taskId: task.id,
    specVersion: task.specVersion,
    title: task.title || task.goal,
    changedFiles,
    scopePaths: task.scopePaths,
    checksPassed: gateResults.filter((r) => r.status === 'PASS').length,
    checksTotal: Math.max(1, gateResults.length),
    checkSetVersion: entry.checkSetVersion ?? 0,
    agentLabel: 'baton',
    reviewerLabel: review ? `${review.integrationId} (${review.independenceLevel ?? 'L2'})` : null,
    v08Trailers: {
      taskId: task.id,
      policyHash: policySnap?.policyHash ?? gateResults[0]?.policyHash ?? 'default',
      gatesPassed: passedLevels.length ? passedLevels : ['GATE_1_BOUNDARY'],
      reviewedBy: review ? `${review.integrationId} (${review.independenceLevel ?? 'L2'})` : 'none',
      treeHash: squashTree,
      evidenceDigest: chain.digest,
    },
  };
  const messageFinal = finalMessage(entry.messageOverride, msgFacts);

  // Run commit hooks (pre-commit & commit-msg, never skipped)
  const hookRes = runCommitHooks({
    repoPath: input.repoPath,
    parent: targetRevisionAtStart,
    tree: squashTree,
    message: messageFinal,
  });
  if (!hookRes.ok) {
    if (hookRes.failedStage === 'commit-msg') {
      const waitPayload = {
        stage: 'squash',
        parent: targetRevisionAtStart,
        tree: squashTree,
        hookModifiedFiles: hookRes.hookModifiedFiles,
        preCommitKey: hookRes.preCommitKey,
        hookFingerprint: hookRes.hookFingerprint,
        text: scan(messageFinal).length ? '' : messageFinal,
        output: `${hookRes.stdout}\n${hookRes.stderr}`.trim(),
        since: now,
      };
      store.sql(
        "UPDATE merge_entries SET state='message_wait', message_wait_stage='squash', message_wait=?, updated_at=? WHERE id=?",
        JSON.stringify(waitPayload),
        now,
        entry.id,
      );
    } else {
      store.sql(
        "UPDATE merge_entries SET state='failed', wait_detail=?, updated_at=? WHERE id=?",
        `pre-commit hook failed: ${hookRes.stderr || hookRes.stdout}`.slice(0, 4096),
        now,
        entry.id,
      );
    }
    return rowToEntry(
      store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(entry.id) as Record<
        string,
        unknown
      >,
    );
  }
  if (hookRes.hookModifiedFiles.length > 0) {
    // R25.5: squash pre-commit modifying files fails the squash and asks for repair
    store.sql(
      "UPDATE merge_entries SET state='failed', wait_detail=?, updated_at=? WHERE id=?",
      `pre-commit hook modified files during squash: ${hookRes.hookModifiedFiles.join(', ')}`,
      now,
      entry.id,
    );
    return rowToEntry(
      store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(entry.id) as Record<
        string,
        unknown
      >,
    );
  }

  // Step 4: Create squash commit (signed if required)
  const signingCfg = readSigningConfig(input.repoPath, Boolean(input.requireSigning));
  const commitRes = createSignedSquashCommit({
    repoPath: input.repoPath,
    tree: squashTree,
    parent: targetRevisionAtStart,
    message: messageFinal,
    identity: idGate.identity,
    signing: signingCfg,
  });
  if (!commitRes.ok) {
    store.sql(
      "UPDATE merge_entries SET state='signing_wait', sign_wait_reason=?, wait_detail=?, updated_at=? WHERE id=?",
      commitRes.reason,
      commitRes.detail,
      now,
      entry.id,
    );
    return rowToEntry(
      store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(entry.id) as Record<
        string,
        unknown
      >,
    );
  }
  const squashSha = commitRes.commit;

  // Step 5: Push before local write if planned
  let pushStatus: 'pushed' | 'failed' | 'not_pushed' =
    plan.pushStatus === 'pushing' ? 'pushed' : plan.pushStatus;
  let pushError: string | null = plan.reason;

  if (plan.shouldPush && input.remoteName) {
    store.sql(
      `UPDATE merge_entries
       SET state='pushing', push_status='pushing', squash_revision=?, signature_status=?,
           message_final=?, target_revision_at_start=?, local_revision_at_start=?,
           remote_name=?, remote_revision_at_start=?, check_set_version=COALESCE(check_set_version, 0), updated_at=?
       WHERE id=?`,
      squashSha,
      commitRes.signatureStatus,
      messageFinal,
      targetRevisionAtStart,
      localRev,
      input.remoteName,
      remoteRev,
      now,
      entry.id,
    );
    const pushRes = executePush({
      repoPath: input.repoPath,
      hooksPath: resolveHooksPath(input.repoPath),
      remote: input.remoteName,
      squashCommit: squashSha,
      branch: entry.targetBranch,
    });
    if (pushRes.kind === 'non_fast_forward') {
      // R25.25: remote moved ahead -> drop squash commit and return to rebasing without touching local ref
      store.sql(
        "UPDATE merge_entries SET state='rebasing', push_status='failed', push_error='non_fast_forward', updated_at=? WHERE id=?",
        now,
        entry.id,
      );
      return rowToEntry(
        store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(entry.id) as Record<
          string,
          unknown
        >,
      );
    }
    if (!pushRes.ok) {
      pushStatus = 'failed';
      pushError = `${pushRes.kind}: ${pushRes.stderr}`.slice(0, 1024);
    } else {
      pushStatus = 'pushed';
      pushError = null;
    }
  }

  // Step 6: Checked-out worktree gate (DD-11) + CAS update-ref + read-tree -m -u
  const checkedOutWts = worktreesForBranch(input.repoPath, entry.targetBranch);
  for (const wtPath of checkedOutWts) {
    const wtStatus = inspectWorktreeStatus(wtPath);
    const gate = checkedOutGate(wtStatus, changedFiles, entry.targetBranch, localRev);
    if (gate.action === 'wait') {
      if (pushStatus === 'pushed') {
        // R25.24: already pushed -> mark merged with local_sync='pending'
        store.tx(() => {
          store.sql(
            `UPDATE merge_entries
             SET state='merged', squash_revision=?, merged_revision=?, pre_merge_base=?,
                 signature_status=?, message_final=?, push_status='pushed', push_error=NULL,
                 local_sync='pending', wait_detail=?, check_set_version=COALESCE(check_set_version, 0), updated_at=?
             WHERE id=?`,
            squashSha,
            squashSha,
            targetRevisionAtStart,
            commitRes.signatureStatus,
            messageFinal,
            JSON.stringify({ worktree: wtPath, reasons: gate.reasons }),
            now,
            entry.id,
          );
          onMissionPredecessorMerged(store, entry.taskId, squashSha, now);
        });
        return rowToEntry(
          store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(entry.id) as Record<
            string,
            unknown
          >,
        );
      }
      store.sql(
        "UPDATE merge_entries SET state='waiting_clean_worktree', wait_detail=?, updated_at=? WHERE id=?",
        JSON.stringify({ worktree: wtPath, branch: entry.targetBranch, reasons: gate.reasons }),
        now,
        entry.id,
      );
      return rowToEntry(
        store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(entry.id) as Record<
          string,
          unknown
        >,
      );
    }
    if (gate.action === 'rebase') {
      store.sql(
        "UPDATE merge_entries SET state='rebasing', wait_detail=?, updated_at=? WHERE id=?",
        gate.reason,
        now,
        entry.id,
      );
      return rowToEntry(
        store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(entry.id) as Record<
          string,
          unknown
        >,
      );
    }
  }

  // CAS update-ref on target branch
  const expectedOld = isNewBranch ? '0'.repeat(40) : localRev;
  const casRes = runGit(input.repoPath, ['update-ref', localRef, squashSha, expectedOld]);
  if (casRes.status !== 0) {
    store.sql(
      "UPDATE merge_entries SET state='rebasing', wait_detail='cas_update_ref_failed', updated_at=? WHERE id=?",
      now,
      entry.id,
    );
    return rowToEntry(
      store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(entry.id) as Record<
        string,
        unknown
      >,
    );
  }

  // Update each checked-out worktree via `read-tree -m -u`; rollback ref on failure (DD-11)
  for (const wtPath of checkedOutWts) {
    const rtOk = input.injectReadTreeFail
      ? false
      : runGit(wtPath, ['read-tree', '-m', '-u', localRev, squashSha]).status === 0;
    if (!rtOk) {
      // Rollback ref via CAS
      runGit(input.repoPath, ['update-ref', localRef, expectedOld, squashSha]);
      store.sql(
        "UPDATE merge_entries SET state='waiting_clean_worktree', wait_detail='read_tree_failed_rolled_back', updated_at=? WHERE id=?",
        now,
        entry.id,
      );
      return rowToEntry(
        store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(entry.id) as Record<
          string,
          unknown
        >,
      );
    }
  }

  // Step 7: Mark merged & unlock Mission successor in same transaction (R17.3, R18.1)
  store.tx(() => {
    store.sql(
      `UPDATE merge_entries
       SET state='merged', squash_revision=?, merged_revision=?, pre_merge_base=?,
           signature_status=?, message_final=?, push_status=?, push_error=?,
           local_sync='synced', wait_detail=NULL,
           check_set_version=COALESCE(check_set_version, 0), updated_at=?
       WHERE id=?`,
      squashSha,
      squashSha,
      targetRevisionAtStart,
      commitRes.signatureStatus,
      messageFinal,
      pushStatus,
      pushError,
      now,
      entry.id,
    );
    onMissionPredecessorMerged(store, entry.taskId, squashSha, now);
  });

  return rowToEntry(
    store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(entry.id) as Record<
      string,
      unknown
    >,
  );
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

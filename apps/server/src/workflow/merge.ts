import { scan } from '../domain/secrets.js';
import { hash } from '../domain/hash.js';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  Conflict,
  terminal,
  type Candidate,
  type InputRequest,
  type Pipeline,
  type Policy,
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

  // Step 7: Mark merged & unlock Mission successor in same transaction (R17.3, R18.1, R18.10)
  const revertsEntryId = (task as Task & { revertsMergeEntryId?: string }).revertsMergeEntryId;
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
    if (revertsEntryId) {
      store.sql(
        "UPDATE merge_entries SET state='reverted', reverted_by_task_id=?, updated_at=? WHERE id=? AND state='merged'",
        entry.taskId,
        now,
        revertsEntryId,
      );
    }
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

export interface MergeQueueEntryView {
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

/**
 * Lists the active merge queue and merged entries for a project in the exact shape expected
 * by `MergeQueueView.tsx` (`MergeQueueData`).
 */
export function listMergeQueue(
  store: Store,
  input: { projectId: string; repoPath?: string | null; now?: number },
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

  const activeRows = store.db
    .prepare(
      `SELECT * FROM merge_entries
       WHERE project_id=? AND state NOT IN ('merged','reverted','cancelled','failed')
       ORDER BY position ASC, id ASC`,
    )
    .all(input.projectId) as Array<Record<string, unknown>>;

  const allMergedRows = store.db
    .prepare(
      `SELECT * FROM merge_entries
       WHERE project_id=? AND state IN ('merged','reverted')
       ORDER BY updated_at DESC, position DESC`,
    )
    .all(input.projectId) as Array<Record<string, unknown>>;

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
    if (updatedAt >= startOfDay || isFailedPush || displayMergedRows.length < 20) {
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

    const entry: MergeQueueEntryView = {
      id,
      taskId,
      title,
      specVersion: task?.specVersion,
      candidateId,
      state,
      position,
      targetBranch: entryTargetBranch,
      suggestedBranch: `baton/${taskId}`,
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

    // Preview status for queued entries.
    if (state === 'queued') {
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
      if (blockedSucc) {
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
      const parsedConflicts = parseConflictFilesFromDetail(waitDetail);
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

/**
 * Cancels a queued or waiting merge entry (idempotent if already `cancelled`).
 * Refuses entries currently signing/merging, pushing, merged, or reverted.
 */
export function cancelMergeEntry(
  store: Store,
  input: { entryId: string; actor: string; now?: number },
): { cancelled: true; entry: MergeEntryRow } {
  const rawRow = store.db.prepare('SELECT * FROM merge_entries WHERE id=?').get(input.entryId) as
    | Record<string, unknown>
    | undefined;
  if (!rawRow) throw new Conflict('merge entry not found');
  const existing = rowToEntry(rawRow);
  if (existing.state === 'cancelled') {
    return { cancelled: true, entry: existing };
  }
  if (NON_CANCELLABLE_MERGE_STATES.has(existing.state)) {
    throw new Conflict(`cannot cancel merge entry in state ${existing.state}`);
  }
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
      workspace: origTask.workspace,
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
  },
): { progressed: boolean; entry: MergeEntryRow | null } {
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

  if (head.state === 'queued' || head.state === 'merging' || head.state === 'rebasing') {
    const updated = processMergeEntry(store, {
      entryId: head.id,
      repoPath: input.repoPath,
      remoteName: input.remoteName,
      autoPush: input.autoPush,
      requireSigning: input.requireSigning,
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
    const updated = processMergeEntry(store, {
      entryId: head.id,
      repoPath: input.repoPath,
      remoteName: input.remoteName,
      autoPush: input.autoPush,
      requireSigning: input.requireSigning,
      now,
    });
    return { progressed: true, entry: updated };
  }

  if (input.recheckDue && head.state === 'signing_wait') {
    const updated = processMergeEntry(store, {
      entryId: head.id,
      repoPath: input.repoPath,
      remoteName: input.remoteName,
      autoPush: input.autoPush,
      requireSigning: input.requireSigning,
      now,
    });
    return { progressed: updated.state !== 'signing_wait', entry: updated };
  }

  return { progressed: false, entry: head };
}

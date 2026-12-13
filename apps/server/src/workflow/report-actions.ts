import { dirname } from 'node:path';
import { checkSetState } from '../checks/sets.js';
import { mergeExecution } from '../core/execution-view.js';
import { hash } from '../domain/hash.js';
import { tr } from '../domain/i18n.js';
import { candidateViewKey, resultVersion, sameReport } from '../domain/report-version.js';
import {
  Conflict,
  type Candidate,
  type Gate,
  type MergeDeliveryReceipt,
  type Pipeline,
  type Policy,
  type ReportActions,
  type ReportDecisionView,
  type ReportDisposition,
  type Task,
} from '../domain/types.js';
import { listTaskWaivers } from '../gate/triage.js';
import { SAMPLE_PERCENT } from '../store/delivery-audits.js';
import { readMergeRecoveryBinding } from '../store/merge-blocks.js';
import type { Store } from '../store/store.js';
import { todayControl } from '../store/today-views.js';
import { git } from '../workspace/workspace.js';
import { boundVersion } from './bound-checks.js';
import { currentMergeCandidate, isPushUnknown } from './merge.js';
import { sourceProblems } from './merge-replay.js';
import { reportApproval, reportEvidence } from './report.js';
import { reworkState } from './rework.js';

const branchRef = (branch: string) =>
  branch.startsWith('refs/heads/') ? branch : 'refs/heads/' + branch;

/** One local target read per project snapshot. Never fall back to the checkout's HEAD. */
export function reportProject(store: Store, projectId: string) {
  const project = store.db
    .prepare(
      `SELECT lifecycle,repo_status,target_branch,push_remote,push_after_merge,require_signing,
    coalesce(repo_path,json_extract(doc,'$.repo')) AS repo FROM projects WHERE id=?`,
    )
    .get(projectId);
  const branch = String(project?.target_branch ?? '').trim();
  const targetRef = branch ? branchRef(branch) : null;
  const remote = String(project?.push_remote ?? '').trim() || null;
  const pushAfterMerge = project?.push_after_merge == null ? null : !!project.push_after_merge;
  const repo = project?.repo_status === 'ok' && project.lifecycle === 'active' && project.repo;
  function read(args: string[]) {
    if (!repo) return null;
    try {
      return (
        git(String(repo), args, {
          GIT_CEILING_DIRECTORIES: dirname(String(repo)),
          GIT_DIR: undefined,
          GIT_WORK_TREE: undefined,
          GIT_COMMON_DIR: undefined,
          GIT_NAMESPACE: undefined,
          GIT_OBJECT_DIRECTORY: undefined,
          GIT_ALTERNATE_OBJECT_DIRECTORIES: undefined,
        }) || null
      );
    } catch {
      return null;
    }
  }
  const targetHead = targetRef ? read(['rev-parse', '--verify', targetRef + '^{commit}']) : null;
  // A remote can be retargeted without changing its name. Keep URLs out of the response.
  const pushUrl =
    remote && pushAfterMerge ? read(['remote', 'get-url', '--push', '--all', '--', remote]) : null;
  return {
    lifecycle: project?.lifecycle,
    repoStatus: project?.repo_status,
    signing: project?.require_signing,
    targetRef,
    targetHead,
    remote,
    pushAfterMerge,
    remoteDigest: pushUrl ? hash(pushUrl) : null,
    policyVersion: store.get<Policy>('policies', projectId)?.version,
    checks: checkSetState(store, projectId),
  };
}
type Project = ReturnType<typeof reportProject>;

function destination({
  targetRef,
  targetHead,
  remote,
  pushAfterMerge,
}: Project): ReportDecisionView['destination'] {
  const target = !targetRef
    ? tr('尚未设置目标分支。', 'No target branch configured. ')
    : !targetHead
      ? tr(
          `无法确认 ${targetRef} 的当前提交。`,
          `Cannot verify the current commit of ${targetRef}. `,
        )
      : tr(`将合并到 ${targetRef}。`, `Merge into ${targetRef}. `);
  const push =
    pushAfterMerge === null
      ? tr('推送设置未知。', 'Push setting unknown.')
      : !pushAfterMerge
        ? tr('合并后不自动推送。', 'No automatic push after merge.')
        : remote
          ? tr(`成功后将尝试推送到 ${remote}。`, `On success, attempt to push to ${remote}.`)
          : tr('未设置推送远端。', 'No push remote configured.');
  return { targetRef, targetHead, remote, pushAfterMerge, text: target + push };
}

interface DeliveryRow {
  id: string;
  target_branch: string;
  remote_name: string | null;
  merged_revision: string | null;
  squash_revision: string | null;
  push_status: MergeDeliveryReceipt['push'];
  push_result: string | null;
  push_error: string | null;
  local_sync: MergeDeliveryReceipt['localSync'];
  created_at: number;
}

function delivery(store: Store, entry: DeliveryRow): MergeDeliveryReceipt | null {
  const { squash_revision: revision, remote_name: remoteName, local_sync: localSync } = entry;
  const execution = mergeExecution(store, entry.id, false);
  let push = entry.push_status;
  if (
    isPushUnknown(entry.push_error) ||
    (execution?.action === 'push' && execution.state === 'unknown')
  )
    push = 'unknown';
  if (push === 'pushed') {
    // Match the queue's receipt checks. Local sync alone says nothing about the remote.
    let receipt;
    try {
      receipt = JSON.parse(entry.push_result ?? 'null');
    } catch {
      receipt = null;
    }
    if (
      !remoteName ||
      !revision ||
      (entry.merged_revision !== null && entry.merged_revision !== revision) ||
      entry.push_error ||
      receipt?.remote !== remoteName ||
      receipt.branch !== entry.target_branch ||
      receipt.revision !== revision ||
      receipt.error != null
    )
      push = 'unknown';
  }
  if (!revision && !push && !localSync) return null;
  return { targetRef: branchRef(entry.target_branch), remoteName, revision, push, localSync };
}

function dispositionOf(
  store: Store,
  task: Task,
  candidateId: string | null,
  policyVersion: number | undefined,
  entry: ReturnType<typeof reworkState>['entries'][number] | undefined,
) {
  const approval = candidateId
    ? reportApproval(store, task, candidateId, policyVersion).at(-1)
    : null;
  const row =
    entry &&
    (store.db
      .prepare(
        `SELECT id,target_branch,remote_name,merged_revision,squash_revision,
    push_status,push_result,push_error,local_sync,created_at FROM merge_entries
    WHERE id=? AND project_id=? AND task_id=? AND candidate_id=?`,
      )
      .get(entry.id, task.projectId, task.id, candidateId) as unknown as DeliveryRow | undefined);
  // The relation survives feed retention. Older links need the original
  // rework event as well, since a generic child can also be a split task.
  const returned = store.db
    .prepare(
      `SELECT r.id AS task_id, json_extract(r.doc,'$.rework.at') AS at,
       json_extract(r.doc,'$.rework.resultVersion') AS version
     FROM relations r JOIN tasks t ON t.id=r.id AND t.project_id=?
     WHERE json_extract(r.doc,'$.parentId')=? AND (
       (json_extract(r.doc,'$.rework.candidateId')=? AND json_extract(r.doc,'$.rework.specVersion')=?)
       OR (json_extract(r.doc,'$.rework') IS NULL AND EXISTS (
         SELECT 1 FROM feed f WHERE f.kind='task.reworked' AND f.task_id=r.id AND f.project_id=t.project_id
         AND json_extract(f.doc,'$.parentTaskId')=? AND json_extract(f.doc,'$.taskId')=r.id
       ))
     ) ORDER BY r.rowid DESC LIMIT 1`,
    )
    .get(task.projectId, task.id, candidateId, task.specVersion, task.id);
  const disposition: ReportDisposition = {
    accepted: approval ? { eventId: approval.id, at: approval.createdAt ?? null } : null,
    enqueued: entry && row ? { entryId: entry.id, state: entry.state, at: row.created_at } : null,
    returned: returned
      ? { taskId: String(returned.task_id), at: returned.at == null ? null : Number(returned.at) }
      : null,
    delivery: row ? delivery(store, row) : null,
  };
  return {
    disposition,
    returnedVersion: typeof returned?.version === 'string' ? returned.version : null,
  };
}

/** Persisted facts for lists, notifications and reports. No external gate evaluations here. */
export function reportSnapshot(
  store: Store,
  task: Task,
  project: Project,
  now: number,
  actorId?: string,
  canWrite = false,
) {
  const pipeline = store.get<Pipeline>('pipelines', task.id);
  const completion = store.db
    .prepare(
      "SELECT cursor,body FROM events WHERE task_id=? AND kind='task.completed' ORDER BY cursor DESC LIMIT 1",
    )
    .get(task.id);
  const gate: (Gate & { tree?: string; base?: string; reviewIds?: string[] }) | undefined =
    completion && JSON.parse(String(completion.body)).gate;
  const done = task.status === 'DONE';
  const candidateId = done ? (gate?.candidateId ?? null) : (pipeline?.candidateId ?? null);
  const candidate = candidateId
    ? store.get<Candidate & { purgedAt?: number }>('candidates', candidateId)
    : undefined;
  const checks = boundVersion(store, task.id);
  const { entries, blocker } = reworkState(store, task.id);
  const matching = entries.filter((e) => e.candidate_id === candidateId);
  const entry = matching.at(-1);
  const withdrawn = matching.findLast((e) => e.state === 'cancelled')?.id ?? null;
  const { disposition, returnedVersion } = dispositionOf(
    store,
    task,
    candidateId,
    pipeline?.policyVersion ?? candidate?.policyVersion,
    entry,
  );
  const { review, digest } = reportEvidence(store, task, candidateId);
  const waiverIds = gate?.waiverDecisionIds ?? [];
  const validWaivers = waiverIds.length
    ? listTaskWaivers(store, task.id).filter(
        (w) =>
          w.taskId === task.id &&
          w.candidateId === candidateId &&
          w.specVersion === task.specVersion &&
          w.issuedAt <= now &&
          now < w.expiresAt,
      )
    : [];
  const expired = waiverIds.filter((id) => !validWaivers.some((w) => w.id === id));
  let common: string | null = null;
  if (project.lifecycle !== 'active') common = tr('项目当前不可操作。', 'Project is not active.');
  else if (!done || task.activeRun || task.stopRequested)
    common = tr('任务尚未完成。', 'Task must be DONE.');
  else if (
    !gate ||
    !candidate ||
    candidate.id !== candidateId ||
    candidate.id !== currentMergeCandidate(store, task.id, pipeline) ||
    candidate.projectId !== task.projectId ||
    candidate.taskId !== task.id ||
    candidate.kind === 'replay' ||
    candidate.purpose === 'baseline' ||
    candidate.specVersion !== task.specVersion ||
    gate.specVersion !== task.specVersion ||
    gate.inputSeq !== task.inputSeq ||
    (gate.tree != null && gate.tree !== candidate.tree) ||
    (gate.base != null && gate.base !== candidate.base) ||
    (candidate.inputSeq != null && candidate.inputSeq !== task.inputSeq) ||
    (pipeline &&
      (pipeline.specVersion !== task.specVersion || pipeline.inputSeq !== task.inputSeq)) ||
    (pipeline?.checkSetVersion ?? null) !== checks
  )
    common = tr(
      '候选或验收版本不匹配，请刷新。',
      'Candidate or acceptance version changed. Refresh.',
    );
  const completionCursor = common || candidate?.purgedAt != null ? null : completion?.cursor;
  if (disposition.returned)
    common = tr('已退回，请查看关联任务。', 'Already returned. See the linked task.');
  const stale = tr(
    '候选验收证据已失效，请核对后再入队。',
    'Candidate evidence is stale. Review before enqueueing.',
  );
  let enqueueReason = common;
  if (!enqueueReason) {
    if (!project.targetRef)
      enqueueReason = tr('未设置目标分支，无法入队。', 'Set a target branch before enqueueing.');
    else if (!project.targetHead)
      enqueueReason = tr(
        '无法确认目标提交，请检查目标分支。',
        'Cannot verify the target commit. Check the target branch.',
      );
    else if (entries.some((e) => !['cancelled', 'failed'].includes(e.state)))
      enqueueReason = tr('已有合并记录，请查看合并队列。', 'See the existing merge entry.');
    else if (review.required && review.actual?.some((level) => level < review.required!))
      enqueueReason = tr(
        `本次审查未达到 ${review.required}。`,
        `Review independence below ${review.required}.`,
      );
    else if (
      candidate?.purgedAt != null ||
      gate?.checksPassed === false ||
      gate?.reviewPassed === false ||
      (gate?.unresolvedFindings ?? 0) > 0 ||
      expired.length ||
      (pipeline &&
        (pipeline.policyVersion !== project.policyVersion ||
          (gate?.reviewIds &&
            JSON.stringify(gate.reviewIds) !==
              JSON.stringify([pipeline.firstReviewId, pipeline.reviewId].filter(Boolean))) ||
          (review.required === 'L3' && !review.actual?.length) ||
          !Array.isArray(pipeline.checks) ||
          !Array.isArray(pipeline.checkIds) ||
          !Array.isArray(pipeline.baselineIds)))
    )
      enqueueReason = stale;
  }
  const result = {
    projectId: task.projectId,
    taskId: task.id,
    candidateId,
    specVersion: task.specVersion,
  };
  // Cancelling an entry as part of a return is not a separate user withdrawal.
  const version = returnedVersion ?? resultVersion(result, withdrawn);
  const reportVersion = hash(
    JSON.stringify([
      'report-v2',
      version,
      task.status,
      task.version,
      task.inputSeq,
      completion?.cursor,
      digest,
      checks,
      project,
      entries,
      entry && readMergeRecoveryBinding(store, task.projectId, entry.id),
      disposition,
      expired,
      !!common,
      !!blocker,
      !!enqueueReason,
    ]),
  );
  const locator = { ...result, resultVersion: version, reportVersion };
  const key = candidateViewKey(locator);
  const view =
    key &&
    actorId &&
    done &&
    !disposition.returned &&
    (!entry || entry.state === 'cancelled' || entry.state === 'failed')
      ? todayControl(store, actorId, key, canWrite && project.lifecycle === 'active')
      : null;
  const decision: ReportDecisionView = {
    locator,
    review,
    disposition,
    destination: destination(project),
    view,
  };
  const moved = project.targetHead && candidate && candidate.base !== project.targetHead;
  const invalidReason =
    enqueueReason ??
    (moved
      ? tr('目标提交已变化，请核对新基线。', 'Target moved. Review the new base.')
      : (review.missingEvidence[0] ?? null));
  return {
    decision,
    candidate,
    completionCursor,
    invalidReason,
    enqueueReason,
    reworkReason: common ?? blocker,
    stale,
  };
}

// A DONE task with an open request or audit has request controls only. The queue
// states that supersede the candidate are already handled in reportSnapshot.
function pendingDecision(store: Store, task: Task) {
  return store.db
    .prepare(
      `SELECT 1 FROM requests WHERE json_extract(doc,'$.taskId')=?
      AND json_extract(doc,'$.status')='open'
    UNION ALL SELECT 1 FROM open_questions WHERE task_id=? AND state='open'
    UNION ALL SELECT 1 FROM green_samples WHERE task_id=? AND draw<?
      AND NOT EXISTS (SELECT 1 FROM delivery_audits WHERE kind='sample' AND ref=?)
    LIMIT 1`,
    )
    .get(task.id, task.id, task.id, SAMPLE_PERCENT, task.id);
}

/** Full report and command preflight retain the live merge gate. */
export function reportActions(
  store: Store,
  task: Task,
  authorized: boolean,
  now: number,
  actorId?: string,
): ReportActions {
  const { decision, candidate, enqueueReason, reworkReason, stale } = reportSnapshot(
    store,
    task,
    reportProject(store, task.projectId),
    now,
    actorId && task.status === 'DONE' && !pendingDecision(store, task) ? actorId : undefined,
    authorized,
  );
  const denied = authorized ? null : tr('仅指挥台用户可操作。', 'Command Center user required.');
  let enqueueDisabledReason = denied ?? enqueueReason;
  if (
    !enqueueDisabledReason &&
    candidate &&
    sourceProblems(
      store,
      {
        projectId: task.projectId,
        candidateId: candidate.id,
        requiresReview: task.mergeFollowup?.kind === 'conflict',
      },
      task,
      candidate,
      now,
    ).length
  )
    enqueueDisabledReason = stale;
  const reworkDisabledReason = denied ?? reworkReason;
  const { reportVersion, candidateId, specVersion } = decision.locator;
  return {
    decision,
    reportVersion,
    candidateId,
    specVersion,
    canEnqueue: enqueueDisabledReason === null,
    enqueueDisabledReason,
    canRework: reworkDisabledReason === null,
    reworkDisabledReason,
  };
}

export function requireReportAction(
  store: Store,
  task: Task,
  authorized: boolean,
  input: Record<string, unknown>,
  action: 'enqueue' | 'rework',
  now: number,
) {
  const current = reportActions(store, task, authorized, now);
  if (task.status !== 'DONE') throw new Conflict('task must be DONE');
  if (
    !sameReport(input as unknown as ReportDecisionView['locator'], current.decision!.locator) ||
    typeof input.idempotencyKey !== 'string' ||
    !input.idempotencyKey.trim()
  )
    throw new Conflict(
      tr('完成卡已变化，请刷新后重试。', 'Report changed. Refresh before retrying.'),
    );
  const reason =
    action === 'enqueue' ? current.enqueueDisabledReason : current.reworkDisabledReason;
  if (reason) throw new Conflict(reason);
}

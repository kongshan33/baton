import { checkSetState } from '../checks/sets.js';
import { hash } from '../domain/hash.js';
import { tr } from '../domain/i18n.js';
import {
  Conflict,
  type Candidate,
  type Gate,
  type Pipeline,
  type Policy,
  type ReportActions,
  type Task,
} from '../domain/types.js';
import type { Store } from '../store/store.js';
import { boundVersion } from './bound-checks.js';
import { currentMergeCandidate } from './merge.js';
import { sourceProblems } from './merge-replay.js';
import { reworkState } from './rework.js';

/** Read-only. Re-evaluate under the command transaction, including the original gate. */
export function reportActions(
  store: Store,
  task: Task,
  authorized: boolean,
  now: number,
): ReportActions {
  const project = store.db
    .prepare('SELECT lifecycle,target_branch FROM projects WHERE id=?')
    .get(task.projectId);
  const pipeline = store.get<Pipeline>('pipelines', task.id);
  const completion = store.db
    .prepare(
      "SELECT body FROM events WHERE task_id=? AND kind='task.completed' ORDER BY cursor DESC LIMIT 1",
    )
    .get(task.id);
  const gate: Gate | undefined = completion && JSON.parse(String(completion.body)).gate;
  const done = task.status === 'DONE';
  const candidateId = done ? (gate?.candidateId ?? null) : (pipeline?.candidateId ?? null);
  const candidate = candidateId ? store.get<Candidate>('candidates', candidateId) : undefined;
  const checks = boundVersion(store, task.id);
  const { entries, blocker } = reworkState(store, task.id);
  const followups = store.db
    .prepare("SELECT id FROM relations WHERE json_extract(doc,'$.parentId')=? ORDER BY id")
    .all(task.id);
  let common: string | null = null;
  if (!authorized) common = tr('仅指挥台用户可操作。', 'Command Center user required.');
  else if (!project || (project.lifecycle ?? 'active') !== 'active')
    common = tr('项目当前不可操作。', 'Project is not active.');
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
    (candidate.inputSeq != null && candidate.inputSeq !== task.inputSeq) ||
    (pipeline &&
      (pipeline.specVersion !== task.specVersion || pipeline.inputSeq !== task.inputSeq)) ||
    (pipeline?.checkSetVersion ?? null) !== checks
  )
    common = tr(
      '候选或验收版本不匹配，请刷新。',
      'Candidate or acceptance version changed. Refresh.',
    );
  let enqueueDisabledReason = common;
  if (!common && candidate) {
    if (!String(project?.target_branch ?? '').trim())
      enqueueDisabledReason = tr(
        '未设置目标分支，无法入队。',
        'Set a target branch before enqueueing.',
      );
    else if (entries.some((e) => !['cancelled', 'failed'].includes(e.state)))
      enqueueDisabledReason = tr('已有合并记录，请查看合并队列。', 'See the existing merge entry.');
    else if (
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
      enqueueDisabledReason = tr(
        '候选验收证据已失效，请核对后再入队。',
        'Candidate evidence is stale. Review before enqueueing.',
      );
  }
  const reworkDisabledReason = common ?? blocker;
  const reportVersion = hash(
    JSON.stringify([
      task.projectId,
      task.id,
      task.status,
      task.version,
      task.specVersion,
      task.inputSeq,
      candidateId,
      candidate?.tree,
      candidate?.sha256,
      pipeline?.reviewId,
      checks,
      checkSetState(store, task.projectId).currentVersion,
      store.get<Policy>('policies', task.projectId)?.version,
      project?.target_branch,
      entries,
      followups,
      enqueueDisabledReason === null,
      reworkDisabledReason === null,
    ]),
  );
  return {
    reportVersion,
    candidateId,
    specVersion: task.specVersion,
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
    input.projectId !== task.projectId ||
    input.taskId !== task.id ||
    input.candidateId !== current.candidateId ||
    input.specVersion !== current.specVersion ||
    input.reportVersion !== current.reportVersion
  )
    throw new Conflict(
      tr('完成卡已变化，请刷新后重试。', 'Report changed. Refresh before retrying.'),
    );
  const reason =
    action === 'enqueue' ? current.enqueueDisabledReason : current.reworkDisabledReason;
  if (reason) throw new Conflict(reason);
}

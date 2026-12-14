import { randomUUID } from 'node:crypto';
import type { Core } from '../core/core.js';
import { activeOperation } from '../core/operations.js';
import type { Pipeline, Task } from '../domain/types.js';
import { tr } from '../domain/i18n.js';
import { finishRecoveryDispatch, recoveryDispatchCurrent } from './recovery.js';
import { Scheduler, type PlannedDispatch } from './scheduler.js';
import { routeBlock, type FullRoutingDecision, type FullRejectionReason } from './router.js';

const labels: Record<FullRejectionReason, string> = {
  no_independent_reviewer: '无法配齐独立审查者',
  no_qa_author: '缺少合格的 QA 撰写者',
  no_developer: '缺少合格的开发者',
  role_unverified: '角色未通过认证',
  quota_limited: '额度受限',
  no_slot: '槽位已满',
  author_session: '作者会话',
  failed_this_attempt: '本轮执行失败',
  same_harness: '与写入者或首审使用相同工具',
  below_min_independence: '不满足独立性下限',
  model_family: '模型族不符合要求',
  pinned_role: '本轮需由原执行者继续',
  identity_changed: '执行环境指纹已变化',
  offline: '离线',
  auth_failed: '登录失效',
  cleanup_unconfirmed: '尚未确认停写',
};

function question(t: Task, decision: FullRoutingDecision, p?: Pipeline) {
  const team = decision.inputSnapshot.task.combinationExclusions;
  const reasons = Object.values(team ?? {});
  const review =
    reasons.includes('no_independent_reviewer') ||
    (t.phase === 'REVIEW' && !reasons.includes('no_qa_author'));
  const title = review
    ? p?.firstReviewId
      ? '高危候选缺少第二份独立审查，须使用不同模型族。'
      : '没有合格的独立审查者。'
    : reasons.includes('no_qa_author') ||
        (t.phase === 'AUTHOR_TESTS' && !reasons.includes('no_developer'))
      ? '没有合格的 QA 撰写者。'
      : '没有可派工的开发者。';
  const lines = decision.candidates.map((c) => {
    const why = c.rejected.map((r) => tr(labels[r], r)).join('、');
    const missing = c.missing.length ? ' (missing: ' + c.missing.join(', ') + ')' : '';
    const reset = c.quotaResetsAt ? ' · ' + new Date(c.quotaResetsAt).toISOString() : '';
    const same =
      !t.minReviewerIndependence && c.rejected.includes('same_harness')
        ? ' uses the same harness as the author'
        : '';
    return '- ' + c.id + same + ' · ' + why + missing + reset;
  });
  const action =
    routeBlock(decision) === 'quota_limited'
      ? tr(
          '恢复额度或添加合格的 Agent 后重试。',
          'Restore quota or add a qualified agent, then retry.',
        )
      : review
        ? tr(
            '请在 Agent 舰队添加或认证满足独立性要求的审查者后重试。',
            'Add or certify an independent reviewer in Agent Fleet, then retry.',
          )
        : tr(
            '请在 Agent 舰队补齐认证后重试。',
            'Certify the required role in Agent Fleet, then retry.',
          );
  return [
    tr(title, review ? 'No qualified independent reviewer.' : 'No qualified agent.'),
    ...lines,
    action,
    ...(review &&
    !team &&
    !t.minReviewerIndependence &&
    !p?.firstReviewId &&
    p?.riskFloor !== 'high' &&
    !p?.reviewerFloor &&
    !t.mergeFollowup
      ? ['Only an explicit local decision can enable same-source review.']
      : []),
  ].join('\n');
}

function record(
  core: Core,
  task: Task,
  decision: FullRoutingDecision,
  runId: string | null,
  id: string,
) {
  const createdAt = core.now();
  const doc = { ...decision, id, taskId: task.id, phase: task.phase, createdAt, runId };
  core.store.sql(
    'INSERT INTO routing_decisions(id,task_id,phase,rule_version,chosen_integration_id,input_digest,doc,created_at) VALUES (?,?,?,?,?,?,?,?)',
    id,
    task.id,
    task.phase,
    decision.ruleVersion,
    decision.chosen,
    decision.inputDigest,
    JSON.stringify(doc),
    createdAt,
  );
}

/** One durable negative decision and one request. Replanning a blocked task is a no-op. */
export function blockRouting(core: Core, expected: Task, scheduler: Scheduler) {
  return core.store.tx(() => {
    const t = core.task(expected.id);
    if (t.status !== 'QUEUED' || t.activeRun || t.version !== expected.version || t.stopRequested)
      return;
    const skip = scheduler.plan(t).skipped.find((s) => s.taskId === t.id);
    if (!skip || (skip.reason !== 'quota_limited' && skip.reason !== 'no_eligible')) return;
    if (!skip.decision) {
      // The fleet may still be eligible even though the user's one-time grant has expired.
      // Never invent a negative fleet decision or silently leave this task in the queue.
      if (recoveryDispatchCurrent(core.store, t)) return;
      core.ask(
        t.id,
        tr(
          '自动接续已失效，尚未派工。请核对当前权限、任务和认证证据，再手动恢复。',
          'Automatic continuation expired before dispatch. Review access, task and certification evidence before resuming manually.',
        ),
        'blocker',
      );
      finishRecoveryDispatch(core.store, t);
      return;
    }
    askRouting(core, t, skip.decision, skip.reason);
  });
}

export function askRouting(
  core: Core,
  t: Task,
  decision: FullRoutingDecision,
  reason: 'no_eligible' | 'quota_limited',
  message?: string,
) {
  const p = core.store.get<Pipeline>('pipelines', t.id);
  const id = randomUUID();
  record(core, t, decision, null, id);
  core.ask(t.id, message ?? question(t, decision, p), 'blocker', {
    meta: {
      action: 'retry_routing',
      reason,
      phase: t.phase,
      decisionId: id,
      candidateId: p?.candidateId ?? null,
      inputSeq: t.inputSeq,
      policyVersion: p?.policyVersion,
    },
  });
  finishRecoveryDispatch(core.store, t);
}

export class DispatchCommitError extends Error {}

/** A stale plan is discarded. Never use a different driver for prepared context or a review snapshot. */
export function launchPlanned(
  core: Core,
  expected: Task,
  p: Pipeline,
  planned: PlannedDispatch | undefined,
  update: (runId: string, decision: FullRoutingDecision) => void,
) {
  if (!planned) return false;
  try {
    return core.store.tx(() => {
      const t = core.task(expected.id);
      const current = core.store.get<Pipeline>('pipelines', t.id);
      if (
        planned.taskId !== t.id ||
        planned.projectId !== t.projectId ||
        planned.integrationId !== planned.decision.chosen ||
        p.id !== t.id ||
        t.status !== 'QUEUED' ||
        t.activeRun ||
        t.stopRequested ||
        activeOperation(core.store, 'task:' + t.id) ||
        t.version !== expected.version ||
        t.phase !== expected.phase ||
        t.specVersion !== p.specVersion ||
        t.inputSeq !== p.inputSeq ||
        !current ||
        current.stage !== p.stage ||
        current.candidateId !== p.candidateId ||
        current.runId ||
        current.specVersion !== p.specVersion ||
        current.inputSeq !== p.inputSeq ||
        current.policyVersion !== p.policyVersion ||
        core.facts(t.id).currentPolicy?.version !== p.policyVersion
      )
        return false;
      const fresh = new Scheduler(core.store, core.now).allocation(t);
      if (
        !fresh ||
        fresh.integrationId !== planned.integrationId ||
        fresh.decision.inputDigest !== planned.decision.inputDigest ||
        fresh.integrationId !== core.driver.identity.name
      )
        return false;
      const { decision, integrationId } = fresh;
      const selected = decision.inputSnapshot.integrations.find((i) => i.id === integrationId)!;
      if (
        selected.version !== core.driver.identity.version ||
        (core.driver.launchConfig && core.driver.launchConfig.fingerprint !== selected.fingerprint)
      )
        return false;
      const decisionId = randomUUID();
      if (
        t.pendingReassign &&
        (!p.handoff || t.pendingReassign.failedIntegrationId === integrationId)
      )
        return false;
      core.launch(t.id, { decisionId, integrationId, effectiveModel: decision.effectiveModel });
      const runId = core.task(t.id).activeRun;
      if (!runId) return false;
      record(core, t, decision, runId, decisionId);
      update(runId, decision);
      finishRecoveryDispatch(core.store, t);
      return true;
    });
  } catch (cause) {
    // The service loop will report the failure. Do not turn a rolled-back allocation into a user request.
    throw new DispatchCommitError('dispatch transaction failed', { cause });
  }
}

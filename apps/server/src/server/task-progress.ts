import { attemptBudget } from '../domain/attempt-budget.js';
import { activeOperation, intentOf } from '../core/operations.js';
import { tr } from '../domain/i18n.js';
import type { Attempt, GateCheckResult, Phase, Pipeline, Review, Task } from '../domain/types.js';
import type { Store } from '../store/store.js';
import type { TaskStageProgress } from './types.js';

export function phaseName(phase: Phase) {
  return {
    PLAN: tr('计划', 'planning'),
    AUTHOR_TESTS: tr('编写验收测试', 'test authoring'),
    IMPLEMENT: tr('开发', 'development'),
    VERIFY: tr('检查', 'checks'),
    REVIEW: tr('审查', 'review'),
    REPAIR: tr('修复', 'repair'),
    FINALIZE: tr('最终核对', 'final checks'),
  }[phase];
}

export function mergeStep(state: string) {
  const known = new Map([
    ['queued', tr('等待合并', 'Waiting to merge')],
    ['rebasing', tr('正在把改动应用到最新版本', 'Replaying changes on the latest version')],
    ['verifying', tr('正在复核合并结果', 'Verifying the merge')],
    ['conflict', tr('合并冲突，等待处理', 'Merge conflict needs attention')],
    ['waiting_clean_worktree', tr('等待工作区清理完成', 'Waiting for a clean working tree')],
    ['message_wait', tr('等待确认提交说明', 'Waiting for a commit message')],
    ['signing_wait', tr('等待签名', 'Waiting for a signature')],
    ['signing', tr('正在签名', 'Signing the commit')],
    ['merging', tr('正在合并到目标分支', 'Merging into the target branch')],
    ['pushing', tr('正在推送合并结果', 'Pushing the merge')],
  ]);
  return known.get(state) ?? tr('合并队列处理中', 'Processing the merge');
}

// Only label well-known checks. Arbitrary command text, paths and tool output stay private.
export function checkLabel(id?: string) {
  return new Map([
    ['npm:build', tr('构建', 'Build')],
    ['npm:build:test', tr('编译测试', 'Compile tests')],
    ['npm:check', tr('代码检查', 'Code checks')],
    ['npm:test', tr('测试', 'Tests')],
    ['npm:test:harness', tr('执行器测试', 'Harness tests')],
    ['npm:lint', tr('代码规范', 'Lint')],
    ['npm:typecheck', tr('类型检查', 'Type check')],
  ]).get(id ?? '');
}

function checks(p: Pipeline, baseline: boolean, active: boolean) {
  const total = p.checks.length;
  const done = baseline ? p.baselineIds.length : p.checkIds.length;
  const label = baseline ? tr('基线检查', 'Baseline checks') : tr('改动检查', 'Change checks');
  if (!total || done > total) return label;
  if (done === total) {
    if (!baseline && p.acceptanceReplay?.candidateId === p.candidateId && active)
      return tr('正在复核改动前的验收测试', 'Replaying acceptance tests on the base');
    return tr(
      `${label}已完成 ${done}/${total}，正在核对结果`,
      `${label} · ${done}/${total} complete, verifying results`,
    );
  }
  const next = p.checks[done];
  const name = checkLabel(next.itemKey ?? next.id);
  const step = active ? tr('正在执行', 'Running') : tr('准备执行', 'Preparing');
  return tr(
    `${label}已完成 ${done}/${total} · ${step}${name ?? '第 ' + (done + 1) + ' 项'}`,
    `${label} · ${done}/${total} complete · ${step} ${name ?? 'check ' + (done + 1)}`,
  );
}

function reviewStep(p: Pipeline | undefined, a: Attempt | undefined, queued: boolean) {
  const s = p?.series?.candidateId === p?.candidateId ? p?.series : null;
  if (s?.final) return tr('正在核对审查报告', 'Validating the review report');
  if (s && s.corrections > 0) {
    const redlines = s.lastErrors.some((e) => e.field === 'redlines' && e.kind === 'missing');
    const reason = redlines
      ? tr('缺少红线检查项', 'Missing redline checks')
      : tr('报告未通过格式校验', 'Report validation failed');
    const waiting = queued || s.outbox || s.relaunch || !a || a.status === 'starting';
    return tr(
      `${reason}，${waiting ? '等待补充' : '正在补充'}审查报告（第 ${s.corrections} 次）`,
      `${reason} · ${waiting ? 'Awaiting' : 'Preparing'} report correction ${s.corrections}`,
    );
  }
  const manual = p?.manualReviewRetry;
  if (
    manual &&
    manual.candidateId === p?.candidateId &&
    (!manual.runId || manual.runId === p.runId)
  )
    return a?.status === 'running'
      ? tr('正在重新审查原改动', 'Reviewing the original changes again')
      : tr('等待重新审查原改动', 'Waiting to review the original changes again');
  if (p?.firstReviewId)
    return a?.status === 'running'
      ? tr('第二位审查者正在独立核对', 'Second independent review in progress')
      : tr('等待第二位独立审查者', 'Waiting for a second independent reviewer');
  if (p?.runId && !a) return tr('正在核对审查结果', 'Checking the review result');
  const independent = s?.reviewKind === 'independent';
  if (!a || queued) return tr('等待分配审查者', 'Waiting for a reviewer');
  if (a.status === 'starting') return tr('正在启动审查者', 'Starting the reviewer');
  if (a.launchReason === 'retry') return tr('正在重试审查', 'Retrying review');
  return independent
    ? tr('正在独立审查改动', 'Independent review in progress')
    : tr('正在审查改动', 'Reviewing changes');
}

function budgetFailure(store: Store, t: Task, attempts?: Attempt[]) {
  if (t.error !== 'attempt or time budget exhausted' && t.error !== 'execution budget exhausted')
    return;
  const phase = phaseName(t.phase);
  if (t.spentMs >= t.maxMs)
    return tr(`任务总时限已用完，${phase}未完成`, `Task time exhausted during ${phase}`);
  if (t.maxUnits !== null && t.units >= t.maxUnits)
    return tr(`任务用量已达上限，${phase}未完成`, `Usage limit reached during ${phase}`);
  if (t.error !== 'attempt or time budget exhausted') return;
  const records =
    attempts ??
    store.db
      .prepare("SELECT doc FROM attempts WHERE json_extract(doc,'$.taskId')=?")
      .all(t.id)
      .map((row) => JSON.parse(String(row.doc)) as Attempt);
  if (attemptBudget(t, records, store.get<Pipeline>('pipelines', t.id)).exhausted) {
    const next =
      t.phase === 'REVIEW' && t.repairRounds > 0 ? tr('修复后复审', 'post-repair review') : phase;
    if (t.separateAttemptBudget)
      return tr(
        `常规执行次数已用完，未能启动${next}`,
        `Regular attempt limit reached. Could not start ${next}.`,
      );
    return tr(
      `已用完 ${t.maxAttempts} 次执行额度，未能启动${next}`,
      `All ${t.maxAttempts} attempts used. Could not start ${next}.`,
    );
  }
}

// Snapshot only. Never inspect an external driver or advance the workflow during a read.
export function taskProgress(
  store: Store,
  t: Task,
  mergeState?: string,
  attempts?: Attempt[],
): TaskStageProgress | undefined {
  if (t.stopRequested)
    return {
      summary:
        t.stopRequested === 'review_timeout'
          ? tr('审查超时，等待确认停写', 'Review timed out. Waiting for stop confirmation')
          : tr('等待确认停写', 'Waiting for stop confirmation'),
    };
  if (mergeState) return { phase: 'DELIVERY', summary: mergeStep(mergeState) };
  if (t.status === 'FAILED') {
    const reason = budgetFailure(store, t, attempts);
    return reason ? { summary: reason, failure: true } : undefined;
  }
  if (t.status === 'CANCELLED' || t.status === 'DONE' || t.status === 'DRAFT') return;
  if (t.status === 'PAUSED')
    return {
      summary:
        t.workflowFault === 'review_dispatch'
          ? tr(
              '审查派工异常，原改动已保留，可重试审查。',
              'Review dispatch paused. Changes preserved. Retry review.',
            )
          : t.workflowFault
            ? tr(
                '系统异常，任务已暂停。可查看详情并重试。',
                'System error. Check task details to retry.',
              )
            : tr('任务已暂停，等待继续', 'Paused. Waiting to resume'),
    };
  if (t.status === 'WAITING_INPUT') {
    const accepting = store.db
      .prepare(
        "SELECT 1 FROM requests WHERE json_extract(doc,'$.taskId')=? AND json_extract(doc,'$.specVersion')=? AND json_extract(doc,'$.status')='open' AND json_extract(doc,'$.kind')='acceptance'",
      )
      .get(t.id, t.specVersion);
    return accepting
      ? { phase: 'ACCEPTANCE', summary: tr('等待你验收本次改动', 'Waiting for your acceptance') }
      : {
          summary: tr(
            `${phaseName(t.phase)}阶段，等待你处理待办`,
            `Waiting for input during ${phaseName(t.phase)}`,
          ),
        };
  }
  if (t.status === 'RECOVERING' || t.pendingReassign)
    return {
      summary: t.pendingReassign
        ? tr('正在准备移交给其他执行者', 'Preparing to reassign the task')
        : tr('正在核对上次执行状态', 'Reconciling the previous execution'),
    };
  const pipe = store.get<Pipeline>('pipelines', t.id);
  const p =
    pipe && pipe.specVersion === t.specVersion && pipe.inputSeq === t.inputSeq ? pipe : undefined;
  const op = activeOperation(store, 'task:' + t.id);
  if (op?.cancel_by || op?.state === 'unknown')
    return {
      summary: op.cancel_by
        ? tr('等待确认停写', 'Waiting for stop confirmation')
        : tr('正在核对执行状态', 'Reconciling execution status'),
    };
  const run = t.activeRun ? store.get<Attempt>('attempts', t.activeRun) : undefined;
  const a =
    run &&
    run.taskId === t.id &&
    run.specVersion === t.specVersion &&
    run.phase === t.phase &&
    run.status !== 'stopped'
      ? run
      : undefined;
  const timing = a ? { startedAt: a.startedAt, deadline: a.deadline } : {};
  const queued = t.status === 'QUEUED';
  const intent = op?.state === 'running' ? intentOf(op) : undefined;
  const check = !!(
    p &&
    intent?.action === 'check' &&
    intent.recordCheck &&
    intent.binding?.specVersion === t.specVersion &&
    intent.binding.inputSeq === t.inputSeq &&
    intent.binding.policyVersion === p.policyVersion &&
    intent.binding.checkSetVersion === (p.checkSetVersion ?? null) &&
    intent.binding.candidateId ===
      (p.stage === 'develop' || p.acceptanceReplay?.candidateId === p.candidateId
        ? p.baselineCandidateId
        : p.candidateId)
  );
  if (t.phase === 'REVIEW') {
    const current =
      p?.stage === 'review' &&
      (!a || (a.runId === p.runId && (!a.candidateId || a.candidateId === p.candidateId)))
        ? p
        : undefined;
    return { summary: reviewStep(current, a, queued), ...timing };
  }
  if (t.phase === 'AUTHOR_TESTS' && p?.qaCheck?.runId && p.qaCheck.runId === p.qaRunId)
    return {
      summary: tr(
        '正在验证新测试能否发现原有问题',
        'Checking whether the new tests catch the original issue',
      ),
    };
  if (
    (t.phase === 'IMPLEMENT' || t.phase === 'REPAIR') &&
    p?.stage === 'develop' &&
    p.baselineIds.length < p.checks.length &&
    !a &&
    (!queued || !!op || !!p.baselineCandidateId)
  )
    return { phase: 'BASELINE', summary: checks(p, true, check) };
  if (t.phase === 'VERIFY' && p?.stage === 'check' && (!queued || !!op))
    return { summary: checks(p, false, check) };
  if (queued)
    return {
      phase: 'QUEUE',
      summary:
        t.phase === 'PLAN'
          ? tr('已排队，等待分配执行者', 'Queued for assignment')
          : tr(`已排队，等待${phaseName(t.phase)}`, `Queued for ${phaseName(t.phase)}`),
    };
  if (a?.status === 'starting')
    return {
      summary: tr(`正在启动${phaseName(t.phase)}`, `Starting ${phaseName(t.phase)}`),
      ...timing,
    };
  if (p?.pendingGateCandidateId)
    return { summary: tr('正在核对改动范围和风险', 'Checking change scope and risk') };
  if ((t.phase === 'IMPLEMENT' || t.phase === 'REPAIR') && p?.stage === 'develop' && p.runId && !a)
    return { summary: tr('正在核对并保存本轮改动', 'Checking and saving the changes') };
  const repair = t.repairRounds || 1;
  const summary = {
    PLAN: tr('正在准备任务与工作区', 'Preparing the task and workspace'),
    AUTHOR_TESTS: a
      ? tr('正在编写验收测试', 'Writing acceptance tests')
      : tr('正在准备验收测试', 'Preparing acceptance tests'),
    IMPLEMENT:
      a?.launchReason === 'reassign'
        ? tr('已更换执行者，正在继续开发', 'Development resumed with a new agent')
        : a?.launchReason === 'retry'
          ? tr('正在重试开发', 'Retrying development')
          : a
            ? tr('正在实现任务要求', 'Implementing the requested changes')
            : tr('正在准备开发环境', 'Preparing for development'),
    VERIFY: tr('正在核对检查结果', 'Verifying checks'),
    REPAIR: tr(
      `第 ${repair} 轮修复${a ? '进行中' : '准备中'}`,
      `${a ? 'Working on' : 'Preparing'} repair round ${repair}`,
    ),
    FINALIZE: tr('正在核对审查结论与交付条件', 'Verifying the review and delivery requirements'),
  }[t.phase];
  return { summary, ...timing };
}

export function reviewProblems(store: Store, seriesId: string) {
  return store.db
    .prepare(
      `SELECT at,round,EXISTS(SELECT 1 FROM json_each(errors) WHERE json_extract(value,'$.field')='redlines' AND json_extract(value,'$.kind')='missing') AS missing_redlines FROM review_rounds WHERE review_id=? AND ok=0 ORDER BY round`,
    )
    .all(seriesId);
}

// History is limited to this contract. An ended process alone never means a passed review.
export function taskActivity(
  store: Store,
  t: Task,
  p: Pipeline | undefined,
  attempts: Attempt[],
  reviews: Review[],
  gates: GateCheckResult[],
) {
  const items: { at: number; label: string }[] = [];
  const add = (at: number, label: string) => items.push({ at, label });
  for (const a of attempts) {
    if (
      a.taskId !== t.id ||
      a.specVersion !== t.specVersion ||
      a.status !== 'stopped' ||
      !a.endedAt
    )
      continue;
    if (a.failureKind === 'timeout')
      add(a.endedAt, tr(phaseName(a.phase) + '超时', phaseName(a.phase) + ' timed out'));
    else if (
      a.outcome === 'completed' &&
      (a.phase === 'IMPLEMENT' || a.phase === 'REPAIR' || a.phase === 'AUTHOR_TESTS')
    )
      add(a.endedAt, tr(phaseName(a.phase) + '已结束', phaseName(a.phase) + ' finished'));
  }
  const series = new Set<string>();
  if (p?.specVersion === t.specVersion && p.inputSeq === t.inputSeq) {
    if (p.series?.candidateId === p.candidateId && p.series?.corrections) series.add(p.series.id);
    const checks = gates.filter(
      (g) =>
        g.candidateId === p.candidateId &&
        g.specVersion === t.specVersion &&
        !g.invalidatedAt &&
        g.ruleId.startsWith('gate3.check:') &&
        g.checkSetVersion === (p.checkSetVersion ?? 0),
    );
    const bound = p.checkIds.map((id) => checks.findLast((g) => g.evidenceRef === 'check:' + id));
    if (
      bound.length &&
      bound.length === p.checks.length &&
      bound.every((g) => g?.status === 'PASS')
    ) {
      const end = Math.max(...bound.map((g) => Date.parse(g!.startedAt) + g!.durationMs));
      if (Number.isFinite(end))
        add(
          end,
          tr(
            `改动检查全部通过（${bound.length}/${bound.length}）`,
            `All change checks passed (${bound.length}/${bound.length})`,
          ),
        );
    }
  }
  for (const r of reviews) {
    if (
      r.taskId !== t.id ||
      r.specVersion !== t.specVersion ||
      r.inputSeq !== t.inputSeq ||
      r.ineligibleAt ||
      r.purgedAt ||
      r.placeholder
    )
      continue;
    if (r.seriesId && r.corrections) series.add(r.seriesId);
    if (!r.valid || !r.output) continue;
    const verdict =
      r.output.verdict === 'changes_requested'
        ? tr('审查要求修改', 'Changes requested')
        : r.output.verdict === 'pass'
          ? tr('审查通过', 'Review passed')
          : tr('审查未能得出结论', 'Review inconclusive');
    add(
      r.createdAt,
      r.corrections ? tr(`已补充审查报告，${verdict}`, `Report corrected · ${verdict}`) : verdict,
    );
  }
  for (const id of series) {
    for (const row of reviewProblems(store, id))
      if (Number(row.round) < 2)
        add(
          Number(row.at),
          row.missing_redlines
            ? tr('审查报告缺少红线检查项', 'Review omitted redline checks')
            : tr('审查报告未通过校验', 'Review report validation failed'),
        );
  }
  return items.sort((a, b) => b.at - a.at).slice(0, 6);
}

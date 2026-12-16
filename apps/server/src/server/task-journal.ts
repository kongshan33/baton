import { hash } from '../domain/hash.js';
import { tr } from '../domain/i18n.js';
import type { Attempt, Effect, InputRequest, Integration, Task } from '../domain/types.js';
import type { Store } from '../store/store.js';
import { matchesReportReview } from '../workflow/report.js';
import { mergeStep, phaseName, reviewProblems, taskProgress } from './task-progress.js';
import type { taskEvidence } from './task-verification.js';
import type { TaskJournalEntry } from './types.js';

type Evidence = ReturnType<typeof taskEvidence>;
type Entry = TaskJournalEntry;
type Metadata = Pick<Entry, 'details' | 'candidateId' | 'target'> & { actor?: string };
interface RoutingDecision {
  id: string;
  runId?: string;
  phase: string;
  chosen: string | null;
  deviatedFromUserChoice: boolean;
}
type Add = (
  key: string,
  at: number | null | undefined,
  phase: Entry['phase'],
  source: Entry['source'],
  tone: Entry['tone'],
  label: string,
  metadata?: Metadata,
) => void;

// The launch captures the actual driver. Never show a user-provided registration name.
function actor(a: Attempt, launch: Effect | undefined) {
  const config = launch?.payload.driverConfig as Integration | undefined;
  if (config && config.id === a.driver?.name && config.version === a.driver.version) {
    if (config.kind === 'codex') return 'Codex';
    if (config.kind === 'claude') return 'Claude';
    if (config.kind === 'acp' && /(^|\/)agy$/.test(config.command?.[0])) return 'Antigravity';
  }
  return a.phase === 'REVIEW'
    ? tr('审查者', 'Reviewer')
    : a.phase === 'AUTHOR_TESTS'
      ? 'QA'
      : tr('开发者', 'Developer');
}

function attemptsJournal(
  store: Store,
  task: Task,
  attempts: Attempt[],
  effects: Effect[],
  routing: RoutingDecision[],
  add: Add,
) {
  const byRun = new Map(attempts.map((a) => [a.runId, a]));
  const reviewers = new Map<string, string>();
  for (const a of attempts) {
    const launch = effects.find(
      (e) =>
        e.kind === 'launch' &&
        e.taskId === task.id &&
        e.runId === a.runId &&
        e.specVersion === task.specVersion &&
        e.policyVersion === a.policyVersion,
    );
    const who = actor(a, launch);
    const choice = routing.find(
      (r) =>
        r.id === a.routingDecisionId &&
        r.runId === a.runId &&
        r.phase === a.phase &&
        r.chosen === a.driver?.name,
    );
    if (a.phase === 'REVIEW') reviewers.set(a.runId, who);
    const name = phaseName(a.phase);
    const label =
      a.launchReason === 'reassign'
        ? tr('已改派执行者，继续' + name, 'Reassigned for ' + name)
        : a.launchReason === 'retry'
          ? tr('已安排重试' + name, 'Scheduled another attempt at ' + name)
          : tr('已分配' + name + '任务', 'Assigned ' + name);
    add('assign:' + a.runId, a.startedAt, a.phase, 'execution', 'info', label, {
      actor: who,
      candidateId: a.candidateId,
      target: 'routing',
      details: [
        ...(choice?.deviatedFromUserChoice
          ? [
              tr(
                '本次派工与原偏好不同，可在派工记录中核对原因。',
                'Assignment differed from your preference. See routing for details.',
              ),
            ]
          : []),
        ...(launch?.status === 'done' ? [tr('已收到启动回执。', 'Launch acknowledged.')] : []),
        a.phase === 'REVIEW'
          ? tr('审查结论以通过校验的报告为准。', 'Only a validated report establishes a verdict.')
          : tr('正式检查与本次执行分别记录。', 'Formal checks are recorded separately.'),
      ],
    });
    if (a.status !== 'stopped' || !a.endedAt) continue;
    const failure = a.failureKind ?? (a.outcome === 'review_timeout' ? 'timeout' : undefined);
    const outcome =
      failure &&
      {
        timeout: tr(name + '超时', name + ' timed out'),
        quota: tr('执行额度不足', 'Agent quota exhausted'),
        auth: tr('执行者认证未通过', 'Agent authentication failed'),
        invalid_model: tr('所选模型不可用', 'Selected model unavailable'),
        infra: tr('执行环境异常', 'Execution environment error'),
        conflict: tr('执行冲突', 'Execution conflict'),
        contract_invalid: tr('执行结果未通过校验', 'Invalid execution result'),
        unknown: tr('执行失败，原因未确认', 'Execution failed for an unknown reason'),
      }[failure];
    add(
      'stop:' + a.runId,
      a.endedAt,
      a.phase,
      'execution',
      outcome ? 'warn' : 'neutral',
      outcome ?? tr(name + '执行已结束', name + ' ended'),
      {
        actor: who,
        candidateId: a.candidateId,
        target: 'routing',
        details:
          a.endedAt >= a.startedAt
            ? [
                tr('本次执行耗时 ', 'Attempt duration ') +
                  Math.ceil((a.endedAt - a.startedAt) / 1000) +
                  tr(' 秒', 's'),
              ]
            : undefined,
      },
    );
  }
  const points = store.db
    .prepare(
      "SELECT n, run_id, attempt_id, created_at, status FROM checkpoints WHERE task_id=? AND status IN ('ok','missing') ORDER BY n",
    )
    .all(task.id);
  for (const point of points) {
    const a = byRun.get(String(point.run_id ?? point.attempt_id));
    if (!a) continue;
    const n = Number(point.n);
    const ok = point.status === 'ok';
    add(
      'checkpoint:' + n,
      Number(point.created_at),
      a.phase,
      'checkpoint',
      ok ? 'neutral' : 'warn',
      ok
        ? tr('已保存第 ' + n + ' 个检查点', 'Saved checkpoint ' + n)
        : tr('第 ' + n + ' 个检查点未保存', 'Could not save checkpoint ' + n),
      { target: 'checkpoints' },
    );
  }
  return reviewers;
}

function checkJournal(store: Store, task: Task, data: Evidence, add: Add) {
  const { p, candidate, base, gates } = data;
  if (!p) return;
  const red = p.redTestEvidence ?? task.redTestEvidence;
  if (red && red.taskId === p.id && red.specVersion === p.specVersion && !red.invalidatedAt) {
    add(
      'qa:' + red.id,
      red.verifiedAt,
      'AUTHOR_TESTS',
      'check',
      red.assertionRedVerified ? 'ok' : 'warn',
      red.assertionRedVerified
        ? tr(
            '新测试在改动前触发了断言失败',
            'New tests caught an assertion failure before the change',
          )
        : tr('尚未证实新测试能复现问题', 'New tests have not reproduced the issue'),
      { target: 'acceptance' },
    );
  }
  const lock = p.authorTestsLock ?? task.authorTestsLock;
  if (lock?.specVersion === p.specVersion && !lock.invalidatedAt && lock.quiescentConfirmed)
    add(
      'qa-lock',
      lock.lockedAt,
      'AUTHOR_TESTS',
      'checkpoint',
      'ok',
      tr(
        '已锁定 ' + lock.lockedFiles.length + ' 个验收测试文件',
        'Locked ' + lock.lockedFiles.length + ' acceptance test files',
      ),
      { target: 'acceptance' },
    );

  if (base)
    add(
      'base:' + base.id,
      base.createdAt,
      'BASELINE',
      'system',
      'neutral',
      tr('已保存改动前的基线', 'Saved the pre-change baseline'),
      { target: 'checks' },
    );

  // A stored CheckRun has a start time only. Prefer its supervisor receipt, then the
  // gate receipt. For older inline checks label the timestamp as a start, not a finish.
  const completed = new Map<string, { at: number; candidate: string }>();
  if (store.hasOperations)
    for (const row of store.db
      .prepare(
        `SELECT json_extract(doc,'$.attempt') AS attempt, json_extract(doc,'$.binding.candidateId') AS candidate,
       state,claimed_at,finished_at FROM operations
       WHERE task_id=? AND owner=? AND state IN ('applied','running') AND cancel_by IS NULL
       AND json_extract(doc,'$.action')='check' AND json_extract(doc,'$.recordCheck')=1
       AND json_extract(doc,'$.binding.policyVersion')=? AND json_extract(doc,'$.binding.checkSetVersion') IS ?
       AND json_extract(doc,'$.binding.specVersion')=? AND json_extract(doc,'$.binding.inputSeq')=?`,
      )
      .all(
        p.id,
        'task:' + p.id,
        p.policyVersion,
        p.checkSetVersion ?? null,
        p.specVersion,
        p.inputSeq,
      )) {
      if (row.state === 'applied' && row.finished_at != null) {
        completed.set(String(row.attempt), {
          at: Number(row.finished_at),
          candidate: String(row.candidate),
        });
        continue;
      }
      if (task.stopRequested || row.claimed_at == null || row.state !== 'running') continue;
      const baseline = p.stage === 'develop' && base && row.candidate === base.id;
      const change = p.stage === 'check' && candidate && row.candidate === candidate.id;
      if (!baseline && !change) continue;
      const entry = baseline ? data.baseline[p.baselineIds.length] : data.checks[p.checkIds.length];
      if (!entry) continue;
      add(
        'running:' + row.attempt,
        Number(row.claimed_at),
        baseline ? 'BASELINE' : 'VERIFY',
        'check',
        'info',
        tr('已启动', 'Started ') + entry.label,
        {
          target: 'checks',
          candidateId: baseline ? undefined : candidate?.id,
          details: [
            tr('等待检查回执，验收结论尚未更新。', 'Awaiting results. Acceptance has not changed.'),
          ],
        },
      );
    }

  for (const baseline of [true, false]) {
    const phase = baseline ? 'BASELINE' : 'VERIFY';
    const rows = baseline ? data.baseline : data.checks;
    for (const { label, run, status } of rows) {
      if (!run) continue;
      const gate = gates.findLast(
        (g) => g.evidenceRef === 'check:' + run.id && g.ruleId.startsWith('gate3.check:'),
      );
      const receipt = completed.get(run.id);
      const end =
        receipt?.candidate === run.candidateId
          ? receipt.at
          : gate && Date.parse(gate.startedAt) + gate.durationMs;
      const ended = end != null && Number.isFinite(end) && end >= run.startedAt;
      const result = {
        pass: tr('已通过', 'passed'),
        fail: tr('未通过', 'failed'),
        baseline: tr('仅有已知失败', 'known failures only'),
        unknown: tr('暂无结论', 'result unknown'),
      }[status];
      const prefix = baseline ? tr('基线', 'Baseline ') : '';
      add(
        'check:' + run.id,
        ended ? end : run.startedAt,
        phase,
        'check',
        status === 'pass' ? 'ok' : 'warn',
        prefix + label + tr('', ' ') + result,
        {
          candidateId: baseline ? undefined : candidate?.id,
          target: 'checks',
          details: [
            ...(ended ? [] : [tr('时间为检查启动时间。', 'Time shown is the check start.')]),
            baseline
              ? tr('仅用于对照改动前后的表现。', 'For comparison with the candidate only.')
              : tr('正式检查在已保存的候选上运行。', 'Formal checks ran on the frozen candidate.'),
          ],
        },
      );
    }
  }
  if (!candidate) return;
  const end = (g: Evidence['gates'][number]) => Date.parse(g.startedAt) + g.durationMs;
  const inventory = gates.findLast((g) => g.ruleId === 'gate1.change_inventory');
  if (inventory?.changeHunks?.length) {
    const files = new Set(inventory.changeHunks.map((h) => h.file)).size;
    const hunks = inventory.changeHunks.length;
    add(
      'inventory:' + inventory.id,
      end(inventory),
      'VERIFY',
      'tool',
      'neutral',
      tr(
        '核对了 ' + files + ' 个文件的 ' + hunks + ' 处改动',
        'Compared ' + hunks + ' changes across ' + files + ' files',
      ),
      { candidateId: candidate.id, target: 'diff' },
    );
  }
  for (const level of ['GATE_1_BOUNDARY', 'GATE_2_SEMANTIC'] as const) {
    const latest = [
      ...new Map(gates.filter((g) => g.gateLevel === level).map((g) => [g.ruleId, g])).values(),
    ];
    if (!latest.length) continue;
    const issues = latest.filter((g) => g.status !== 'PASS');
    const name =
      level === 'GATE_1_BOUNDARY'
        ? tr('范围与边界', 'Scope and boundaries')
        : tr('语义检查', 'Semantic checks');
    const count = latest.length - issues.length;
    add(
      'rules:' + level + candidate.id,
      Math.max(...latest.map(end)),
      'VERIFY',
      'check',
      issues.length ? 'warn' : 'ok',
      name +
        tr(
          '通过 ' + count + '/' + latest.length + ' 项',
          ' · ' + count + '/' + latest.length + ' passed',
        ),
      { candidateId: candidate.id, target: 'checks' },
    );
  }
}

function reviewJournal(
  store: Store,
  task: Task,
  data: Evidence,
  reviewers: Map<string, string>,
  add: Add,
) {
  const { p, candidate, reviews } = data;
  const series = new Map<string, string>();
  if (candidate && p?.series?.candidateId === candidate.id) series.set(p.series.id, candidate.id);
  for (const r of reviews) {
    if (r.seriesId) series.set(r.seriesId, r.candidateId);
    const out = r.output;
    if (!p || !out || !matchesReportReview(r, r.id, task, p.policyVersion, r.candidateId)) continue;
    const pass = out.verdict === 'pass';
    const verdict = pass
      ? tr('审查通过', 'Review passed')
      : out.verdict === 'changes_requested'
        ? tr('审查要求修改', 'Changes requested')
        : tr('审查未能得出结论', 'Review inconclusive');
    const total = out.acceptance_results?.length;
    const passed = out.acceptance_results?.filter((x) => x.status === 'pass').length;
    add(
      'review:' + r.id,
      r.createdAt,
      'REVIEW',
      'review',
      pass ? 'ok' : 'warn',
      r.corrections ? tr('已补充审查报告，', 'Report corrected · ') + verdict : verdict,
      {
        actor: reviewers.get(r.runId) ?? tr('审查者', 'Reviewer'),
        candidateId: r.candidateId,
        target: r.candidateId === candidate?.id ? 'review' : undefined,
        details: [
          r.independent
            ? tr('独立审查', 'Independent review')
            : tr('同源审查', 'Same-source review'),
          ...(total
            ? [
                tr(
                  '审查者确认 ' + passed + '/' + total + ' 条验收条件',
                  'Reviewer confirmed ' + passed + '/' + total + ' criteria',
                ),
              ]
            : []),
          ...(out.findings?.length
            ? [tr('发现 ' + out.findings.length + ' 个问题', out.findings.length + ' findings')]
            : []),
        ],
      },
    );
  }
  for (const [id, candidateId] of series)
    for (const row of reviewProblems(store, id))
      add(
        'correction:' + id + ':' + row.round,
        Number(row.at),
        'REVIEW',
        'review',
        'warn',
        row.missing_redlines
          ? tr('审查报告缺少红线检查项', 'Review omitted redline checks')
          : tr('审查报告未通过格式校验', 'Review report validation failed'),
        {
          candidateId,
          target: candidateId === candidate?.id ? 'review' : undefined,
          details: [tr('本轮报告不能作为通过依据。', 'This report cannot establish a pass.')],
        },
      );
}

function deliveryJournal(store: Store, task: Task, candidateId: string, add: Add) {
  const rows = store.db
    .prepare(
      `SELECT m.id,m.created_at,m.updated_at,m.state,m.push_status,m.local_sync,
      m.push_error='awaiting_remote_proof' AS unconfirmed,b.reason,b.first_seen
     FROM merge_entries m LEFT JOIN merge_entry_blocks b ON b.entry_id=m.id AND b.cleared_at IS NULL
     WHERE m.project_id=? AND m.task_id=? AND m.candidate_id=? ORDER BY m.created_at,m.rowid`,
    )
    .all(task.projectId, task.id, candidateId);
  const meta: Metadata = { candidateId, target: 'delivery' };
  let active: string | undefined;
  for (const row of rows) {
    const key = 'merge:' + row.id;
    const state = String(row.state);
    add(
      key,
      Number(row.created_at),
      'DELIVERY',
      'delivery',
      'neutral',
      tr('已进入合并队列', 'Added to the merge queue'),
      meta,
    );
    const terminal = ['merged', 'reverted', 'cancelled', 'failed'].includes(state);
    const blocked =
      row.reason === 'target_missing'
        ? tr('未找到原目标分支', 'Original target branch missing')
        : row.reason === 'identity_missing'
          ? tr('缺少提交身份', 'Commit identity missing')
          : row.reason === 'verification_unavailable'
            ? tr('暂时无法复核合并结果', 'Cannot verify merge result')
            : undefined;
    const label =
      blocked ??
      (row.unconfirmed
        ? tr('推送结果尚未确认', 'Push result unconfirmed')
        : state === 'merged'
          ? row.local_sync === 'pending'
            ? tr('已合并，等待同步本地分支', 'Merged, local sync pending')
            : row.push_status === 'pushed'
              ? tr('已合并并推送', 'Merged and pushed')
              : tr('已合并', 'Merged')
          : state === 'reverted'
            ? tr('合并已撤销', 'Merge reverted')
            : state === 'cancelled'
              ? tr('已移出合并队列', 'Removed from the merge queue')
              : state === 'failed'
                ? tr('合并失败', 'Merge failed')
                : mergeStep(state));
    const warn =
      blocked ||
      row.unconfirmed ||
      row.local_sync === 'pending' ||
      ['conflict', 'failed', 'message_wait', 'waiting_clean_worktree', 'signing_wait'].includes(
        state,
      );
    if (state !== 'queued' || blocked)
      add(
        key + ':' + state,
        Number(blocked ? row.first_seen : row.updated_at),
        'DELIVERY',
        'delivery',
        warn ? 'warn' : state === 'merged' ? 'ok' : terminal ? 'neutral' : 'info',
        label,
        meta,
      );
    if (!terminal || row.local_sync === 'pending') active = label;
  }
  return active;
}

/** Only controller facts already persisted for this task. No driver, repository or session reads. */
export function taskJournal(
  store: Store,
  task: Task,
  data: Evidence,
  allAttempts: Attempt[],
  requests: InputRequest[],
  effects: Effect[] = [],
  routing: RoutingDecision[] = [],
) {
  const { p, candidate, candidates } = data;
  const attempts = allAttempts.filter(
    (a) =>
      a.taskId === task.id &&
      a.specVersion === task.specVersion &&
      (!p || a.policyVersion === p.policyVersion) &&
      (!a.candidateId || candidates.some((c) => c.id === a.candidateId)),
  );
  const journal: Entry[] = [];
  const add: Add = (key, at, phase, source, tone, label, metadata) => {
    if (at == null || !Number.isSafeInteger(at) || at < 0) return;
    journal.push({
      id: hash(JSON.stringify([task.id, task.specVersion, key])).slice(0, 20),
      specVersion: task.specVersion,
      at,
      phase,
      source,
      tone,
      label,
      actor: 'Baton',
      ...metadata,
    });
  };

  const authorization = store.db
    .prepare('SELECT created_at FROM authorizations WHERE task_id=? AND spec_version=?')
    .get(task.id, task.specVersion);
  const authorizedAt = Number(authorization?.created_at);
  if (task.specVersion === 1)
    add('draft', task.createdAt, 'DRAFT', 'system', 'neutral', tr('已创建任务', 'Task created'), {
      target: 'contract',
    });
  if (authorization)
    add(
      'authorize',
      authorizedAt,
      'DRAFT',
      'decision',
      'neutral',
      tr('已确认本版任务契约', 'Contract confirmed'),
      { actor: tr('用户', 'User'), target: 'contract' },
    );
  if (
    task.queueKey &&
    (task.queueKey >= authorizedAt || (!authorization && task.specVersion === 1))
  )
    add(
      'queued',
      task.queueKey,
      'QUEUE',
      'system',
      'neutral',
      tr('已进入执行队列', 'Task queued'),
      { target: 'routing' },
    );
  if (p && (p.createdAt >= authorizedAt || (!authorization && task.specVersion === 1)))
    add(
      'pipeline',
      p.createdAt,
      'PLAN',
      'system',
      'neutral',
      tr('已准备 ' + p.checks.length + ' 项执行检查', 'Prepared ' + p.checks.length + ' checks'),
      { target: 'checks' },
    );

  const reviewers = attemptsJournal(store, task, attempts, effects, routing, add);
  for (const c of candidates) {
    if (c.purpose === 'baseline') continue;
    const writer = attempts.find((a) => a.runId === c.writerRunId);
    const n = c.scopeViolations?.length ?? 0;
    add(
      'candidate:' + c.id,
      c.createdAt,
      writer?.phase === 'REPAIR' ? 'REPAIR' : 'IMPLEMENT',
      'checkpoint',
      n ? 'warn' : 'neutral',
      n
        ? tr('候选含 ' + n + ' 个范围外文件', 'Candidate contains ' + n + ' out-of-scope files')
        : tr('已保存本轮候选改动', 'Saved the candidate changes'),
      { candidateId: c.id, target: c.id === candidate?.id ? 'diff' : undefined },
    );
  }
  checkJournal(store, task, data, add);
  reviewJournal(store, task, data, reviewers, add);

  const progress = taskProgress(store, task, undefined, allAttempts);
  const phase = progress?.phase ?? task.phase;
  if (task.stopRequested)
    add(
      'stopping',
      task.stopRequestedAt,
      phase,
      'system',
      'warn',
      tr('已请求停止，等待确认停写', 'Stop requested, awaiting confirmation'),
      { target: 'workspace' },
    );
  if (task.status === 'WAITING_INPUT') {
    const pending = requests.filter(
      (r) => r.taskId === task.id && r.specVersion === task.specVersion && r.status === 'open',
    );
    const routing = pending.find((r) => r.meta?.action === 'retry_routing');
    const acceptance = pending.some((r) => r.kind === 'acceptance');
    const label = acceptance
      ? tr('等待人工验收', 'Awaiting human acceptance')
      : routing
        ? routing.meta?.reason === 'quota_limited'
          ? tr('执行者额度不足，等待重新派工', 'Agent quota exhausted, waiting for reassignment')
          : tr('暂时没有合格的执行者', 'No eligible agent available')
        : pending.some((r) => r.kind === 'dependency_cache_missing')
          ? tr('检查缺少依赖缓存', 'Check dependency cache missing')
          : tr('等待处理任务请求', 'Waiting for input');
    add('waiting', task.statusChangedAt, phase, 'system', 'warn', label, {
      candidateId: acceptance ? candidate?.id : undefined,
      target: acceptance ? 'acceptance' : routing ? 'routing' : 'contract',
    });
  }
  if (candidate && p) {
    for (const approval of data.approvals)
      add(
        'approved:' + approval.id,
        approval.createdAt,
        'ACCEPTANCE',
        'decision',
        'ok',
        tr('已通过人工验收', 'Human acceptance recorded'),
        { actor: tr('用户', 'User'), candidateId: candidate.id, target: 'acceptance' },
      );
  }
  if (task.status === 'DONE')
    add(
      'done',
      task.statusChangedAt,
      'FINALIZE',
      'system',
      'ok',
      tr('已完成任务，合并状态单独记录', 'Task completed. Merge status is tracked separately.'),
      { candidateId: candidate?.id, target: 'delivery' },
    );
  if (
    task.status === 'FAILED' ||
    task.status === 'CANCELLED' ||
    task.status === 'PAUSED' ||
    task.status === 'RECOVERING'
  )
    add(
      'status:' + task.status,
      task.statusChangedAt,
      phase,
      'system',
      task.status === 'FAILED' ? 'danger' : 'warn',
      progress?.summary ??
        (task.status === 'CANCELLED'
          ? tr('任务已取消', 'Task cancelled')
          : tr('任务执行失败', 'Task failed')),
      { target: 'workspace' },
    );
  const delivery =
    task.status === 'DONE' && candidate
      ? deliveryJournal(store, task, candidate.id, add)
      : undefined;

  // Stable order for records written within the same transaction and millisecond.
  journal.reverse().sort((a, b) => b.at - a.at);
  return {
    progress: delivery ? { phase: 'DELIVERY' as const, summary: delivery } : progress,
    journal,
  };
}

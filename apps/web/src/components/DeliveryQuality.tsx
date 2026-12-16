import { gateLevels, ruleLabel } from './gateLabels';
import { DisclosureChevron } from './ReportFindings';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { useAction } from '../hooks/useAction';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import { useI18n } from '../i18n';

import type { AuditTarget as Target, DeliveryAssurance } from '../types';
import s from './ReportView.module.css';

type Ratio = { hits: number; total: number; rate: number | null };
interface Quality {
  targets: Target[];
  repairs?: { taskId: string; revision: string }[];
  waiverUsage: { used: number; assessedDone: number; unknownDone: number };
  falseBlockRate: Ratio;
  reviewMissRate: Ratio;
  interventions: { perDoneTask: number | 'unknown' };
  greenSampling: {
    percent: number;
    eligible: number;
    selected: number;
    completed: number;
    pending: number;
    findings: number;
  };
  stream: {
    status: 'gap' | 'stale' | 'healthy' | 'unmonitored';
    stale: boolean;
    highest: number;
    contiguous: number;
    pendingAttribution: number;
  };
}

const conclusions: Record<string, [string, string]> = {
  causal: ['已确认致因路径', 'Confirmed causal path'],
  unrelated: ['已排除该路径', 'Path ruled out'],
  clean: ['未发现缺陷', 'No defect found'],
  defect: ['发现缺陷', 'Defect found'],
  false_block: ['确认误拦', 'False block'],
  confirmed_block: ['拦截正确', 'Block upheld'],
  confirmed_pass: ['放行正确', 'Pass upheld'],
  false_pass: ['门禁漏过缺陷', 'Gate missed defect'],
  missed: ['确认漏检', 'Review missed defect'],
  caught: ['审查已指出缺陷', 'Review caught defect'],
};

function groupFor(target: Target, candidateId: string | null | undefined) {
  if (target.invalidated || (candidateId !== undefined && candidateId !== target.candidateId))
    return 'history';
  if (target.kind === 'review') return 'review';
  return target.gateLevel ?? 'other';
}

function ReceiptAudit({
  taskId,
  target,
  canWrite,
  onSampleResolved,
}: {
  taskId: string;
  target: Target;
  onSampleResolved?: () => void;
  canWrite: boolean;
}) {
  const { tr } = useI18n();
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const save = useAction(
    (defect: boolean, identified?: boolean) =>
      api('delivery_audit', {
        taskId,
        kind: target.kind,
        ref: target.ref,
        defect,
        identified,
        reason,
      }),
    {
      onSuccess: () => {
        if (target.kind === 'sample') onSampleResolved?.();
        void client.invalidateQueries({ queryKey: ['delivery-quality', taskId] });
        void client.invalidateQueries({ queryKey: ['projects'] });
        void client.invalidateQueries({ queryKey: ['needs-you'] });
      },
    },
  );
  const title =
    target.kind === 'escape_path'
      ? tr('复核逃逸缺陷致因路径', 'Review causal path for escaped defect') + ' · ' + target.label
      : target.kind === 'sample'
        ? tr('全绿抽检 · 人工深审', 'Random green audit')
        : target.kind === 'review'
          ? target.label === 'pass'
            ? tr('审查通过', 'Review passed')
            : tr('要求修改', 'Changes requested')
          : tr(...ruleLabel(target.label));
  const outcome =
    target.gateStatus === 'ESCALATE'
      ? tr('需升级处理', 'Escalated')
      : target.gateStatus === 'FAIL'
        ? tr('未通过', 'Failed')
        : target.gatePassed
          ? tr('通过', 'Passed')
          : null;
  const rejected = target.kind === 'review' && target.label === 'changes_requested';
  return (
    <details
      open={target.kind === 'sample' || (target.kind === 'escape_path' && !!target.decision)}
    >
      <summary>
        <span className={s.summaryTitle}>{title}</span>
        {outcome && <span className={s.summaryCount}>{outcome}</span>}
        {target.decision && <span className={s.summaryMeta}>{tr('已复核', 'Reviewed')}</span>}
        <DisclosureChevron />
      </summary>
      <p>
        {target.kind === 'gate' && (
          <>
            <code>{target.label}</code> ·{' '}
          </>
        )}
        {tr('候选', 'Candidate')} <code>{target.candidateId}</code> · {tr('回执', 'Receipt')}{' '}
        <code>{target.ref}</code>
      </p>
      {target.escapeEvidence && (
        <p>
          {tr('合并与故障信号', 'Merge and failure signal')} <code>{target.escapeEvidence}</code>
        </p>
      )}
      {target.decision ? (
        <p>
          {target.decision.actor} ·{' '}
          {tr(
            ...(conclusions[target.decision.outcome] ?? [
              target.decision.outcome,
              target.decision.outcome,
            ]),
          )}{' '}
          · {target.decision.reason}
        </p>
      ) : (
        canWrite && (
          <>
            <label className={f.field}>
              {tr('独立复核的证据和理由', 'Independent evidence and rationale')}
              <textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={2000}
              />
            </label>
            <div className={f.acts}>
              <button
                className={b.secondaryCompact}
                type="button"
                disabled={!reason.trim() || save.state === 'pending'}
                onClick={() => void save.run(true, rejected)}
              >
                {target.kind === 'escape_path'
                  ? tr(
                      '确认致因并将该路径升为高风险',
                      'Confirm cause and raise this path to high risk',
                    )
                  : rejected
                    ? tr('审查指出了该缺陷', 'Review identified the defect')
                    : tr('确认该范围存在缺陷', 'Confirm defect in scope')}
              </button>
              {rejected && (
                <button
                  className={b.secondaryCompact}
                  type="button"
                  disabled={!reason.trim() || save.state === 'pending'}
                  onClick={() => void save.run(true, false)}
                >
                  {tr('审查漏掉了该缺陷', 'Review missed this defect')}
                </button>
              )}
              <button
                className={b.secondaryCompact}
                type="button"
                disabled={!reason.trim() || save.state === 'pending'}
                onClick={() => void save.run(false)}
              >
                {target.kind === 'escape_path'
                  ? tr('排除该路径', 'Rule out this path')
                  : tr('确认该范围未发现缺陷', 'Found no defect in scope')}
              </button>
            </div>
            {save.error && <p role="alert">{save.error}</p>}
          </>
        )
      )}
    </details>
  );
}

export function useDeliveryQuality(taskId: string, enabled = true) {
  return useQuery({
    enabled,
    queryKey: ['delivery-quality', taskId],
    queryFn: () => api<Quality>('delivery_quality_get', { taskId }),
    refetchInterval: 60_000,
  });
}

function Metrics({ q }: { q: Quality }) {
  const { tr } = useI18n();
  const ratio = (hits: number, total: number) =>
    total ? `${hits}/${total} (${((100 * hits) / total).toFixed(1)}%)` : tr('无样本', 'No samples');
  const { greenSampling: g, stream } = q;
  return (
    <dl>
      <dt>{tr('每个 DONE 的人工介入', 'Interventions per DONE')}</dt>
      <dd>
        {q.interventions.perDoneTask === 'unknown'
          ? tr('无样本', 'No samples')
          : q.interventions.perDoneTask.toFixed(2)}
      </dd>
      <dt>{tr('Waiver 使用率（有回执的 DONE）', 'Waiver use among assessed completions')}</dt>
      <dd>
        {ratio(q.waiverUsage.used, q.waiverUsage.assessedDone)} ·{' '}
        {tr('历史未知', 'Unknown history')} {q.waiverUsage.unknownDone}
      </dd>
      <dt>
        {tr('误拦率（复核确认良性的门禁判定）', 'False blocks among adjudicated benign cases')}
      </dt>
      <dd>{ratio(q.falseBlockRate.hits, q.falseBlockRate.total)}</dd>
      <dt>
        {tr('审查漏检率（复核确认有缺陷的审查回执）', 'Misses among reviews adjudicated defective')}
      </dt>
      <dd>{ratio(q.reviewMissRate.hits, q.reviewMissRate.total)}</dd>
      <dt>
        {tr('全绿随机抽检（启用后）', 'Random green audits since activation')} ({g.percent}%)
      </dt>
      <dd>
        {tr(
          `全绿 ${g.eligible} · 抽中 ${g.selected} · 完成 ${g.completed} · 待审 ${g.pending} · 发现缺陷 ${g.findings}`,
          `${g.eligible} eligible · ${g.selected} selected · ${g.completed} completed · ${g.pending} pending · ${g.findings} defective`,
        )}
      </dd>
      <dt>{tr('交付后事件转发', 'Post-merge event stream')}</dt>
      <dd>
        {stream.status === 'unmonitored'
          ? tr('尚无转发器心跳', 'No forwarder heartbeat')
          : stream.status === 'gap'
            ? tr(
                `缺少第 ${stream.contiguous + 1} 号，源端已到 ${stream.highest}`,
                `Missing sequence ${stream.contiguous + 1}, source at ${stream.highest}`,
              )
            : stream.status === 'healthy'
              ? tr('心跳正常，序号连续', 'Heartbeat current, sequence contiguous')
              : ''}
        {stream.stale && tr(' 心跳超时', ' Heartbeat overdue')} · {tr('待归因', 'Unattributed')}{' '}
        {stream.pendingAttribution}
      </dd>
    </dl>
  );
}

export function ProjectHistory({ assurance, q }: { assurance: DeliveryAssurance; q?: Quality }) {
  const { tr } = useI18n();
  const { affected, merged, rate } = assurance.escapedDefects;
  return (
    <details className={s.more} data-testid="project-history">
      <summary>
        <span className={s.summaryTitle}>{tr('项目历史', 'Project history')}</span>
        <span className={s.summaryMeta}>
          {tr('累计数据，仅供参考', 'All-time metrics for reference')}
        </span>
        <DisclosureChevron />
      </summary>
      <div className={s.disclosureBody}>
        <div className={s.sectionInner}>
          <h3>{tr('项目质量指标（累计）', 'Project quality metrics (all time)')}</h3>
          <p>
            {tr('已观测的逃逸缺陷率', 'Observed escape rate')} ·{' '}
            {rate === null
              ? tr('尚无已合并交付', 'No merged deliveries yet')
              : tr(
                  `${affected}/${merged} 个已合并交付有 CI 失败、撤销或紧急修复记录（${(100 * rate).toFixed(1)}%）`,
                  `${affected}/${merged} merged deliveries have a recorded CI failure, revert or hotfix (${(100 * rate).toFixed(1)}%)`,
                )}
          </p>
          {q && <Metrics q={q} />}
        </div>
      </div>
    </details>
  );
}

interface AuditProps {
  onSampleResolved?: () => void;
  taskId: string;
  candidateId?: string | null;
  canWrite?: boolean;
  onOpenTask?: (id: string) => void;
}

export function DeliveryQuality(props: AuditProps) {
  const query = useDeliveryQuality(props.taskId);
  return <AuditReceipts {...props} query={query} />;
}

export function AuditReceipts({
  taskId,
  candidateId,
  canWrite = false,
  onOpenTask,
  onSampleResolved,
  query,
}: AuditProps & { query: ReturnType<typeof useDeliveryQuality> }) {
  const { tr } = useI18n();
  const q = query.data;
  if (!q)
    return (
      <p className={s.loadingText}>
        {query.isError
          ? tr('质量数据读取失败', 'Quality data unavailable')
          : tr('正在读取质量数据', 'Loading quality data')}
      </p>
    );
  const groups = {
    GATE_1_BOUNDARY: tr(...gateLevels.GATE_1_BOUNDARY),
    GATE_2_SEMANTIC: tr(...gateLevels.GATE_2_SEMANTIC),
    GATE_3_SANDBOX_TEST: tr(...gateLevels.GATE_3_SANDBOX_TEST),
    review: tr('审查结论', 'Review verdicts'),
    other: tr('其他检查', 'Other checks'),
    history: tr('往期或已失效的记录', 'Earlier or invalidated records'),
  };
  const audit = (t: Target) => (
    <ReceiptAudit
      onSampleResolved={onSampleResolved}
      key={t.kind + t.ref}
      taskId={taskId}
      target={t}
      canWrite={canWrite}
    />
  );
  const receipts = q.targets.filter((t) => t.kind === 'gate' || t.kind === 'review');
  return (
    <section className={s.audits} aria-label={tr('交付质量与复核', 'Delivery quality and audits')}>
      {!!q.repairs?.length && (
        <>
          <h3>{tr('关联修复任务', 'Linked repair tasks')}</h3>
          <ul>
            {q.repairs.map((r) => (
              <li key={r.taskId}>
                <code>{r.revision}</code> ·{' '}
                {onOpenTask ? (
                  <button
                    className={b.secondaryCompact}
                    type="button"
                    onClick={() => onOpenTask(r.taskId)}
                  >
                    {tr('打开修复任务', 'Open repair task')} {r.taskId}
                  </button>
                ) : (
                  r.taskId
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {q.targets.filter((t) => t.kind === 'sample' || t.kind === 'escape_path').map(audit)}
      {receipts.length > 0 && (
        <details className={s.more} data-testid="receipt-audits">
          <summary>
            <span className={s.summaryTitle}>
              {tr('复核检查与审查结论', 'Audit checks and reviews')}
            </span>
            <span className={s.summaryMeta}>
              {tr('记录误拦或漏检', 'Investigate false blocks and misses')}
            </span>
            <DisclosureChevron />
          </summary>
          <div className={s.disclosureBody}>
            {Object.entries(groups).map(([key, name]) => {
              const rows = receipts.filter((t) => groupFor(t, candidateId) === key);
              if (!rows.length) return null;
              return (
                <details key={key} className={s.group}>
                  <summary>
                    {name} <span className={s.summaryCount}>{rows.length}</span>
                    <DisclosureChevron />
                  </summary>
                  {rows.map(audit)}
                </details>
              );
            })}
          </div>
        </details>
      )}
    </section>
  );
}

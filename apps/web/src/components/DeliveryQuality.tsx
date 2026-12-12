import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api';
import { useAction } from '../hooks/useAction';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import { useI18n } from '../i18n';

type Target = {
  kind: 'sample' | 'gate' | 'review' | 'escape_path';
  escapeEvidence?: string;
  ref: string;
  label: string;
  gatePassed?: boolean;
  candidateId: string;
  decision?: { outcome: string; reason: string; actor: string };
};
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

function ReceiptAudit({
  taskId,
  target,
  canWrite,
}: {
  taskId: string;
  target: Target;
  canWrite: boolean;
}) {
  const { tr } = useI18n();
  const client = useQueryClient();
  const [reason, setReason] = useState('');
  const save = useAction(async (defect: boolean, identified?: boolean) => {
    await api('delivery_audit', {
      taskId,
      kind: target.kind,
      ref: target.ref,
      defect,
      identified,
      reason,
    });
    await client.invalidateQueries({ queryKey: ['delivery-quality', taskId] });
    await Promise.all([
      client.invalidateQueries({ queryKey: ['projects'] }),
      client.invalidateQueries({ queryKey: ['needs-you'] }),
    ]);
  });
  const title =
    target.kind === 'escape_path'
      ? tr('复核逃逸缺陷致因路径', 'Review causal path for escaped defect')
      : target.kind === 'sample'
        ? tr('全绿抽检 · 人工深审', 'Random green audit')
        : target.kind === 'review'
          ? tr('复核审查回执', 'Audit review verdict')
          : tr('复核门禁判定', 'Audit gate decision');
  const rejected = target.kind === 'review' && target.label === 'changes_requested';
  return (
    <details
      open={target.kind === 'sample' || (target.kind === 'escape_path' && !!target.decision)}
    >
      <summary>
        {title} · {target.label || target.candidateId}
      </summary>
      <p>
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

export function DeliveryQuality({
  taskId,
  summary = true,
  canWrite = false,
  onOpenTask,
}: {
  taskId: string;
  summary?: boolean;
  canWrite?: boolean;
  onOpenTask?: (id: string) => void;
}) {
  const { tr } = useI18n();
  const query = useQuery({
    queryKey: ['delivery-quality', taskId],
    queryFn: () => api<Quality>('delivery_quality_get', { taskId }),
    refetchInterval: 60_000,
  });
  const q = query.data;
  if (!q)
    return (
      <p>
        {query.isError
          ? tr('质量数据读取失败', 'Quality data unavailable')
          : tr('正在读取质量数据', 'Loading quality data')}
      </p>
    );
  const ratio = (hits: number, total: number) =>
    total ? `${hits}/${total} (${((100 * hits) / total).toFixed(1)}%)` : tr('无样本', 'No samples');
  const { greenSampling: g, stream } = q;
  return (
    <section aria-label={tr('交付质量与复核', 'Delivery quality and audits')}>
      {summary && (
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
            {tr(
              '审查漏检率（复核确认有缺陷的审查回执）',
              'Misses among reviews adjudicated defective',
            )}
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
      )}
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
      {q.targets.some((t) => t.gatePassed) && (
        <details>
          <summary>{tr('复核已放行的门禁', 'Audit passing gate receipts')}</summary>
          {q.targets
            .filter((t) => t.gatePassed)
            .map((t) => (
              <ReceiptAudit key={t.ref} taskId={taskId} target={t} canWrite={canWrite} />
            ))}
        </details>
      )}
      {q.targets
        .filter((t) => !t.gatePassed)
        .map((t) => (
          <ReceiptAudit key={t.kind + t.ref} taskId={taskId} target={t} canWrite={canWrite} />
        ))}
    </section>
  );
}

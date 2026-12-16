import type { ReactNode } from 'react';
import { useI18n } from '../i18n';
import type { ReportGate, TaskVerification } from '../types';
import { DetailChevron, DetailCode, DetailIcon, DetailStatus, type DetailTone } from './TaskDetail';
import { gateStatuses, ruleLabel, INDEPENDENCE_LABELS } from './gateLabels';
import d from './TaskDetail.module.css';
import s from './VerificationRows.module.css';

type Rule = {
  ruleId: string;
  status: ReportGate['rules'][number]['status'];
  sourceRef: string;
  flaky?: boolean;
  summary?: string;
  error?: ReactNode;
  locations?: { file: string; line?: number; hunkHash?: string }[];
};
function priority(item: Rule) {
  if (['FAIL', 'ERROR', 'ESCALATE'].includes(item.status)) return 0;
  return item.status === 'PASS' && !item.flaky ? 2 : 1;
}

export function VerificationRules({
  rules,
  status,
  blocked,
}: {
  rules: Rule[];
  status: ReportGate['status'] | 'PENDING';
  blocked?: boolean;
}) {
  const { tr } = useI18n();
  if (!rules.length) return null;
  return (
    <ul className={s.rules}>
      {[...rules]
        .sort((a, b) => priority(a) - priority(b))
        .map((rule) => {
          const raw = rule.status;
          const reported = raw === 'PASS' && rule.flaky ? 'FLAKY' : raw;
          const partial =
            reported === 'PASS' && (blocked || status === 'MISSING' || status === 'BASELINE');
          const tone: DetailTone =
            partial || reported === 'SKIPPED'
              ? 'sub'
              : reported === 'PASS'
                ? 'ok'
                : reported === 'FAIL'
                  ? 'bad'
                  : 'warn';
          const label = partial ? tr('原记录通过', 'Recorded pass') : tr(...gateStatuses[reported]);
          const name = tr(...ruleLabel(rule.ruleId));
          const isIssue = priority(rule) < 2;
          return (
            <li key={rule.sourceRef}>
              <details className={s.rule}>
                <summary className={d.summary}>
                  <span className={s.ruleName}>
                    <span>{name}</span>
                    {isIssue && rule.summary && <span className={s.reason}>{rule.summary}</span>}
                    {rule.error && <span className={s.reason}>{rule.error}</span>}
                    {rule.locations?.map((loc, i) => (
                      <span key={i} className={s.file}>
                        <DetailIcon name="file" size={14} />
                        <code>
                          {loc.file}
                          {loc.line != null ? ':' + loc.line : ''}
                        </code>
                      </span>
                    ))}
                  </span>
                  <DetailStatus tone={tone}>{label}</DetailStatus>
                  <DetailChevron />
                </summary>
                <div className={s.technical}>
                  {!isIssue && rule.summary && <p>{rule.summary}</p>}
                  <div>
                    <span>{tr('规则', 'Rule')}</span>
                    <code>{rule.ruleId}</code>
                  </div>
                  <div>
                    <span>{tr('回执', 'Receipt')}</span>
                    <code>{rule.sourceRef}</code>
                  </div>
                  {!blocked && (
                    <div>
                      <span>{tr('原始结果', 'Recorded result')}</span>
                      <code>
                        {raw}
                        {raw === 'ERROR'
                          ? tr(' · 环境错误', ' · Environment error')
                          : raw === 'FAIL'
                            ? tr(' · 候选失败', ' · Candidate failed')
                            : ''}
                      </code>
                    </div>
                  )}
                  {rule.locations?.map(
                    (loc, i) =>
                      loc.hunkHash && (
                        <div key={i}>
                          <span>{tr('改动片段', 'Hunk')}</span>
                          <code>{loc.hunkHash}</code>
                        </div>
                      ),
                  )}
                </div>
              </details>
            </li>
          );
        })}
    </ul>
  );
}

export function ReviewRecords({ reports }: { reports: TaskVerification['review']['reports'] }) {
  const { tr } = useI18n();
  if (!reports.length) return null;
  return (
    <ul className={s.rules}>
      {reports.map((r, i) => (
        <li key={r.id}>
          <details className={s.rule}>
            <summary className={d.summary}>
              <span className={s.ruleName}>
                {tr('审查报告 ' + (i + 1), 'Review ' + (i + 1))}
                <span className={s.subtitle}>
                  {r.level
                    ? tr(...INDEPENDENCE_LABELS[r.level])
                    : tr('独立性待核实', 'Independence unconfirmed')}
                  {!r.independent && tr(' · 非独立', ' · Not independent')}
                </span>
              </span>
              <DetailStatus
                tone={
                  r.verdict === 'pass' ? 'ok' : r.verdict === 'changes_requested' ? 'bad' : 'warn'
                }
              >
                {r.verdict === 'pass'
                  ? tr('通过', 'Passed')
                  : r.verdict === 'changes_requested'
                    ? tr('需修改', 'Changes requested')
                    : tr('待补充', 'Inconclusive')}
              </DetailStatus>
              <DetailChevron />
            </summary>
            <div className={s.technical}>
              <div>
                <span>{tr('报告编号', 'Report ID')}</span>
                <DetailCode>{r.id}</DetailCode>
              </div>
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}

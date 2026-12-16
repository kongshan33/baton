import { VerificationRules } from './VerificationRows';
import { DetailCode, DetailRow, DetailStatus } from './TaskDetail';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import { gateLevels, gateStatuses, ruleLabel } from './gateLabels';
import type { DeliveryAssurance, ReportCheck, ReportGate } from '../types';
import type { ReportRedlineItem, TaskReportData } from './ReportView';
import s from './ReportView.module.css';

export function DisclosureChevron({ className }: { className?: string }) {
  return (
    <svg
      className={cx(s.chevronIcon, className)}
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M9 6l6 6-6 6" />
    </svg>
  );
}

export const REDLINE_LABELS: Record<ReportRedlineItem['id'], [string, string]> = {
  no_scope_creep: ['无越界修改', 'No scope creep'],
  no_hardcoding_or_fake: ['无硬编码 / 假实现', 'No hardcoding or fake implementation'],
  minimal_diff: ['最小必要变更', 'Minimal necessary diff'],
  resource_and_concurrency_safety: ['资源与并发安全', 'Resource & concurrency safety'],
};

type Translate = ReturnType<typeof useI18n>['tr'];
type Change = NonNullable<DeliveryAssurance['changeTrace']>[number];

function checkLabels(tr: Translate) {
  return {
    pass: tr('通过', 'Passed'),
    fail: tr('未通过', 'Failed'),
    baseline: tr('已接受的失败', 'Accepted failures'),
    unknown: tr('缺少回执', 'Missing receipt'),
  };
}

function locations(changes: Change[]) {
  return [...new Set(changes.map((h) => h.file + ':' + h.line))];
}

export function reviewPoints(report: TaskReportData, criteria: Map<string, string>, tr: Translate) {
  const a = report.assurance;
  const points: { reason: string; behavior: string; files: string[] }[] = [];
  for (const gate of report.gates ?? []) {
    for (const rule of gate.rules) {
      if (!['FAIL', 'ESCALATE', 'WARN', 'ERROR'].includes(rule.status)) continue;
      points.push({
        reason: tr(...gateStatuses[rule.status]),
        behavior: tr(...ruleLabel(rule.ruleId)),
        files: rule.locations.map(({ file, line }) => (line == null ? file : file + ':' + line)),
      });
    }
  }
  for (const r of report.redlines ?? []) {
    if (r.verdict === 'fail')
      points.push({
        reason: tr('红线未通过', 'Redline failed'),
        behavior: REDLINE_LABELS[r.id] ? tr(...REDLINE_LABELS[r.id]) : r.id,
        files: r.file ? [r.file + (r.line == null ? '' : ':' + r.line)] : [],
      });
  }
  for (const row of report.acceptanceTraceability?.items ?? []) {
    if (row.status === 'fail')
      points.push({
        reason: tr('验收未通过', 'Criterion failed'),
        behavior: criteria.get(row.id) ?? row.text,
        files: [],
      });
  }
  const changes = a?.changeTrace ?? [];
  function addCriteria(basis: DeliveryAssurance['acceptance'][number]['basis'], reason: string) {
    for (const ac of a?.acceptance ?? []) {
      if (ac.basis !== basis) continue;
      const files = locations(changes.filter((h) => h.target === ac.id));
      if (basis === 'execution' && !files.length) continue;
      points.push({ reason, behavior: ac.text || ac.id, files });
    }
  }
  addCriteria('unknown', tr('需补证据', 'Evidence needed'));
  for (const waiver of a?.waivers ?? report.waivers ?? []) {
    points.push({
      reason: tr('已豁免', 'Waived'),
      behavior: waiver.reason || waiver.ruleId,
      files: [waiver.file],
    });
  }
  for (const file of a?.sensitivePaths ?? []) {
    const linked = changes.filter((h) => h.file === file);
    const behaviors = a?.acceptance.filter((ac) => linked.some((h) => h.target === ac.id)) ?? [];
    points.push({
      reason: tr('敏感路径', 'Sensitive path'),
      behavior:
        behaviors.map((ac) => ac.text).join(' · ') ||
        tr('核对改动范围', 'Check the scope of changes'),
      files: linked.length ? locations(linked) : [file],
    });
  }
  addCriteria('review', tr('仅经审查', 'Review only'));
  addCriteria('manual', tr('仅人工确认', 'Manual only'));
  for (const h of changes.filter((h) => h.target.startsWith('M-'))) {
    points.push({
      reason: tr('维护改动', 'Maintenance'),
      behavior: h.reason,
      files: locations([h]),
    });
  }
  addCriteria('execution', tr('核对实现', 'Check implementation'));
  return points;
}

export function GateRows({ gates }: { gates: ReportGate[] }) {
  const { tr } = useI18n();
  return (
    <div role="group" aria-label={tr('三道门禁', 'Three gates')} data-testid="report-gates">
      {gates.map(({ gateLevel, status, rules }, index) => (
        <DetailRow
          key={gateLevel}
          gateLevel={gateLevel}
          mark={<DetailCode>G{index + 1}</DetailCode>}
          title={tr(...gateLevels[gateLevel])}
          value={
            <DetailStatus
              tone={
                status === 'PASS'
                  ? 'ok'
                  : status === 'FAIL' || status === 'ERROR'
                    ? 'bad'
                    : status === 'SKIPPED'
                      ? 'sub'
                      : 'warn'
              }
            >
              {tr(...gateStatuses[status])}
            </DetailStatus>
          }
        >
          {status === 'MISSING' && (
            <p>
              {tr(
                '缺少本次候选的有效回执，无法确认结果。',
                'Current receipts are insufficient to verify this gate.',
              )}
            </p>
          )}
          {status === 'SKIPPED' && !rules.length && (
            <p>
              {tr('纯文档改动，省略语义检查。', 'Semantic checks omitted for documentation only.')}
            </p>
          )}
          <VerificationRules rules={rules} status={status} />
        </DetailRow>
      ))}
    </div>
  );
}

export function CheckReceipts({ checks }: { checks: ReportCheck[] }) {
  const { tr } = useI18n();
  const labels = checkLabels(tr);
  if (!checks.length) return null;
  return (
    <details className={s.more} open={checks.some((c) => c.status !== 'pass')}>
      <summary>
        <span className={s.summaryTitle}>{tr('自动检查结果', 'Check results')}</span>
        <span className={s.summaryCount}>{checks.length}</span>
        <DisclosureChevron />
      </summary>
      <div className={s.disclosureBody}>
        <ul className={s.cleanList}>
          {checks.map(({ id, status, sourceRef }) => (
            <li key={id}>
              <span>
                {labels[status]} · {id}
              </span>
              {sourceRef && <code>{sourceRef}</code>}
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}

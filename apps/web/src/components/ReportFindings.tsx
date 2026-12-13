import { useI18n } from '../i18n';
import { gateLevels, gateStatuses, ruleLabel } from './gateLabels';
import type { DeliveryAssurance, ReportCheck, ReportGate } from '../types';
import type { ReportRedlineItem, TaskReportData } from './ReportView';
import s from './ReportView.module.css';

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
    <div
      className={s.gates}
      role="group"
      aria-label={tr('三道门禁', 'Three gates')}
      data-testid="report-gates"
    >
      {gates.map(({ gateLevel, status, rules }, index) => (
        <details key={gateLevel} data-gate-level={gateLevel} className={s.gate}>
          <summary>
            <span className={s.gateName}>{tr(`门禁 ${index + 1}`, `Gate ${index + 1}`)}</span>
            {tr(...gateLevels[gateLevel])}
            <span className={status === 'PASS' ? s.passed : s.exception}>
              {tr(...gateStatuses[status])}
            </span>
          </summary>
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
          {rules.length > 0 && (
            <ul>
              {rules.map((rule) => (
                <li key={rule.sourceRef}>
                  <span>{tr(...ruleLabel(rule.ruleId))}</span>
                  <span>
                    {rule.status === 'PASS' && (status === 'MISSING' || status === 'BASELINE')
                      ? tr('原记录通过', 'Recorded pass')
                      : tr(
                          ...gateStatuses[
                            rule.flaky && rule.status === 'PASS' ? 'FLAKY' : rule.status
                          ],
                        )}
                  </span>
                  {rule.locations.length > 0 && (
                    <code>
                      {rule.locations
                        .map(({ file, line }) => (line == null ? file : file + ':' + line))
                        .join(' · ')}
                    </code>
                  )}
                </li>
              ))}
            </ul>
          )}
        </details>
      ))}
    </div>
  );
}

export function ReportFindings({
  report,
  criteria,
}: {
  report: TaskReportData;
  criteria: Map<string, string>;
}) {
  const { tr } = useI18n();
  const a = report.assurance;
  const acs = a?.acceptance;
  const labels = checkLabels(tr);
  const checks = report.checkResults ?? [];
  const lines = report.redlines ?? [];
  const failed = lines.filter((line) => line.verdict === 'fail');
  const points = reviewPoints(report, criteria, tr);
  const legacy = report.acceptanceTraceability?.items ?? [];
  const executed = acs?.filter((ac) => ac.basis === 'execution') ?? [];
  const gates = report.gates ?? [];
  const unavailable: ReportGate[] = (Object.keys(gateLevels) as ReportGate['gateLevel'][]).map(
    (gateLevel) => ({ gateLevel, status: 'MISSING', rules: [] }),
  );

  const outcomes = acs
    ? [
        [
          tr('执行通过', 'Executed and passed'),
          acs.filter((ac) => ac.basis === 'execution').length,
        ],
        [tr('仅审查确认', 'Review only'), acs.filter((ac) => ac.basis === 'review').length],
        [tr('仅人工确认', 'Manual only'), acs.filter((ac) => ac.basis === 'manual').length],
        [tr('缺证', 'Unverified'), acs.filter((ac) => ac.basis === 'unknown').length],
      ]
    : [
        [tr('未通过', 'Failed'), legacy.filter((ac) => ac.status === 'fail').length],
        [
          tr('缺证', 'Unverified'),
          legacy.filter((ac) => ac.status === 'unknown' || ac.status === 'missing').length,
        ],
        [tr('通过', 'Passed'), legacy.filter((ac) => ac.status === 'pass').length],
      ];
  if (!a && !checks.length && !lines.length && !legacy.length && !gates.length) return null;
  return (
    <div className={s.findings}>
      <section aria-label={tr('本次结果', 'Results for this task')} data-testid="report-results">
        <h2>{tr('本次结果', 'This task')}</h2>
        {gates.length > 0 ? <GateRows gates={gates} /> : a && <GateRows gates={unavailable} />}
        <dl className={s.outcomes}>
          {(a || checks.length > 0) && !gates.length && (
            <>
              <dt>{tr('自动检查', 'Checks')}</dt>
              <dd>
                {checks.length
                  ? (['fail', 'unknown', 'baseline', 'pass'] as const).map((status) => {
                      const hits = checks.filter((c) => c.status === status);
                      if (!hits.length) return null;
                      return (
                        <span key={status} className={status !== 'pass' ? s.attention : undefined}>
                          {labels[status]} {hits.length}
                          {status !== 'pass' && (
                            <>
                              {' '}
                              · <code>{hits[0].id}</code>
                            </>
                          )}
                        </span>
                      );
                    })
                  : tr('无可核实记录', 'No verified results')}
              </dd>
            </>
          )}
          {executed.length > 0 && executed.length <= 2 && (
            <>
              <dt>{tr('执行通过', 'Passed tests')}</dt>
              <dd>
                {executed.map((ac) => (
                  <span key={ac.id}>
                    {ac.text.length > 58 ? ac.text.slice(0, 58) + '…' : ac.text}
                  </span>
                ))}
              </dd>
            </>
          )}
          {(!executed.length || executed.length > 2) && (
            <>
              <dt>{tr('验收条件', 'Acceptance')}</dt>
              <dd>
                {outcomes
                  .filter(([, n]) => n)
                  .map(([label, n]) => label + ' ' + n)
                  .join(' · ') || tr('无逐项记录', 'No itemized evidence')}
              </dd>
            </>
          )}
          {lines.length > 0 && (
            <>
              <dt>{tr('审查红线', 'Redlines')}</dt>
              <dd>
                {failed.length > 0 && (
                  <span className={s.attention}>
                    {tr('未通过', 'Failed')} {failed.length}
                  </span>
                )}
                {lines.length > failed.length && (
                  <span>
                    {tr('通过', 'Passed')} {lines.length - failed.length}
                  </span>
                )}
              </dd>
            </>
          )}
        </dl>
      </section>
      {(a || points.length > 0) && (
        <section data-testid="report-review-focus" className={s.focus}>
          <h2>{tr('人工审查重点', 'Where to review')}</h2>
          {report.reviewerIndependence && report.reviewerIndependence !== 'L3' && (
            <p className={s.attention}>
              {tr(
                '未证实模型族不同。若要求 L3，需补审。',
                'Different model families unconfirmed. If release requires L3, obtain a cross-family review first.',
              )}
            </p>
          )}
          {points.length ? (
            <ul>
              {points.slice(0, 3).map(({ reason, behavior, files }, i) => (
                <li key={i}>
                  <span className={s.reason}>{reason}</span>
                  <div>
                    <strong>
                      {Array.from(behavior).length > 72
                        ? Array.from(behavior).slice(0, 72).join('') + '…'
                        : behavior}
                    </strong>
                    {files.length ? (
                      <code>
                        {files[0]}
                        {files.length > 1 && ' +' + (files.length - 1)}
                      </code>
                    ) : (
                      <span>{tr('未定位到文件', 'No file mapping')}</span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p>
              {tr(
                '无逐项文件定位，请对照任务差异核查。',
                'No criterion-to-file mapping. Review the task diff.',
              )}
            </p>
          )}
          {points.length > 3 && (
            <p>
              {tr(
                `另有 ${points.length - 3} 项，详见下方记录`,
                `${points.length - 3} more in the records below`,
              )}
            </p>
          )}
        </section>
      )}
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
        {tr('自动检查结果', 'Check results')} <span className={s.summaryMeta}>{checks.length}</span>
      </summary>
      <ul>
        {checks.map(({ id, status, sourceRef }) => (
          <li key={id}>
            {labels[status]} · {id} <code>{sourceRef}</code>
          </li>
        ))}
      </ul>
    </details>
  );
}

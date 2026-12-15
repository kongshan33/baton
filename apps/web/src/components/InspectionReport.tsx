import type { ReactNode } from 'react';
import { useI18n } from '../i18n';
import type { InspectionPlan, InspectionReport as Report, InspectionView } from '../types';
import { InspectionFiles, useExclusionLabels } from './InspectionPlan';
import { SelectionDetails } from './WorkspaceSelection';
import { validSource } from './inspectionScope';
import { repairBlock } from './repairEligibility';
import { inspectionCheckLabel, inspectionExplanation } from './inspectionText';
import b from '../styles/button.module.css';
import s from './InspectionReport.module.css';

interface Props {
  view: InspectionView;
  onReselect: () => void;
  onRepair?: () => void;
  readControl?: ReactNode;
}

function Lock() {
  return (
    <svg
      aria-hidden="true"
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
    >
      <rect x="2.5" y="7" width="11" height="8" rx="1.5" />
      <path d="M5 7V4a3 3 0 0 1 6 0v3M8 10v2" />
    </svg>
  );
}

function Scope({ plan }: { plan: InspectionPlan }) {
  const { tr } = useI18n();
  const exclusions = useExclusionLabels();
  return (
    <aside className={s.scope}>
      <h2>{tr('这份报告的范围', 'Report scope')}</h2>
      <dl>
        {[plan.base, plan.source].map((ref, i) => (
          <div key={i}>
            <dt>{i === 0 ? tr('比较基线', 'Baseline') : tr('来源', 'Source')}</dt>
            <dd>
              {i === 1 && plan.kind === 'selection' ? (
                <>
                  {tr('选区合成树', 'Selection tree')} · <code>{ref.tree.slice(0, 8)}</code>
                </>
              ) : (
                <>
                  <bdi>{ref.branch}</bdi> · <code>{ref.commit.slice(0, 8)}</code>
                </>
              )}
            </dd>
          </div>
        ))}
        <div>
          <dt>{tr('纳入', 'Included')}</dt>
          <dd>
            {tr(
              `${plan.files.length} 个文件`,
              `${plan.files.length} file${plan.files.length === 1 ? '' : 's'}`,
            )}
          </dd>
        </div>
        <div>
          <dt>{tr('未纳入', 'Excluded')}</dt>
          <dd>
            {plan.excluded.length
              ? [...new Set(plan.excluded.map((e) => exclusions[e.kind]))].join(tr('、', ', '))
              : tr('无记录', 'None recorded')}
          </dd>
        </div>
        <div>
          <dt>{tr('检查集合', 'Check set')}</dt>
          <dd>v{plan.checkSetVersion}</dd>
        </div>
        <div>
          <dt>{tr('作者', 'Authorship')}</dt>
          <dd>
            {plan.authors.status === 'verified' && plan.authors.evidenceRef
              ? tr('已核实', 'Verified')
              : tr('未知', 'Unknown')}
          </dd>
        </div>
      </dl>
      <p className={s.boundary}>
        <Lock />
        {tr('只读报告没有合并权限', 'Read-only reports cannot authorize a merge.')}
      </p>
    </aside>
  );
}

function Evidence({ plan, report }: { plan: InspectionPlan; report: Report }) {
  const { tr } = useI18n();
  const exclusions = useExclusionLabels();
  return (
    <details className={s.box}>
      <summary>{tr('查看所选改动与证据', 'View changes and evidence')}</summary>
      <div className={s.details}>
        <InspectionFiles files={plan.files} />
        {plan.excluded.map((entry, i) => (
          <p key={i}>
            {exclusions[entry.kind]} · {inspectionExplanation(entry.reason)}
          </p>
        ))}
        <h3>{tr('固定版本', 'Fixed versions')}</h3>
        {plan.checks.map((check) =>
          check.label && check.label !== inspectionCheckLabel(check) ? (
            <p key={check.id}>
              <code>{check.label}</code>
            </p>
          ) : null,
        )}
        {plan.kind === 'selection' ? (
          <SelectionDetails plan={plan} />
        ) : (
          <>
            <p>
              {tr('比较基线', 'Baseline')} · <code>{plan.base.commit}</code>
            </p>
            <p>
              {tr('来源', 'Source')} · <code>{plan.source.commit}</code>
            </p>
          </>
        )}
        <p>
          {tr('快照摘要', 'Snapshot digest')} · <code>{report.snapshotDigest}</code>
        </p>
        <p>
          {tr('报告版本', 'Report version')} · <code>{report.reportVersion}</code>
        </p>
        <h3>{tr('证据引用', 'Evidence references')}</h3>
        {plan.authors.evidenceRef && (
          <p>
            {tr('作者', 'Authors')} · <code>{plan.authors.evidenceRef}</code>
          </p>
        )}
        {report.checks.map(
          (check) =>
            check.evidenceRef && (
              <p key={check.id}>
                {check.id} · <code>{check.evidenceRef}</code>
              </p>
            ),
        )}
        {report.review.evidenceRef && (
          <p>
            {tr('审查', 'Review')} · <code>{report.review.evidenceRef}</code>
          </p>
        )}
        {report.artifactRefs.map((ref, i) => (
          <p key={i}>
            <code>{ref}</code>
          </p>
        ))}
      </div>
    </details>
  );
}

function Result({
  tone,
  label,
  children,
}: {
  tone: 'pass' | 'fail' | 'limited';
  label: string;
  children: ReactNode;
}) {
  return (
    <li className={s.result}>
      <span className={s[tone]} aria-hidden="true">
        {tone === 'pass' ? '✓' : tone === 'fail' ? '×' : ''}
      </span>
      <div>
        <strong>{label}</strong>
        <p>{children}</p>
      </div>
    </li>
  );
}

function Check({ label, check }: { label: string; check?: Report['checks'][number] }) {
  const { tr } = useI18n();
  const passed = check?.outcome === 'passed' && !!check.evidenceRef;
  const failed = check?.outcome === 'failed';
  function outcome() {
    if (!check) return tr('缺少检查记录', 'Missing check record');
    if (failed) return tr('未通过', 'Failed');
    if (passed) return tr('离线执行 · 通过', 'Offline · Passed');
    if (check.outcome === 'not_run') return tr('未运行', 'Not run');
    return tr('缺少检查证据', 'Missing check evidence');
  }
  return (
    <Result label={label} tone={failed ? 'fail' : passed ? 'pass' : 'limited'}>
      {outcome()}
      {check?.reason && !(failed && check.reason === 'check_failed') && (
        <> · {inspectionExplanation(check.reason)}</>
      )}
    </Result>
  );
}

export function InspectionReport({ view, onReselect, readControl, onRepair }: Props) {
  const { tr } = useI18n();
  const { plan, report, freshness, inspectionId } = view;
  const cleared = view.clearedAt !== null;
  const badge = (
    <div className={s.meta}>
      <span>
        <Lock />
        {tr('只读检查', 'Read-only inspection')}
      </span>
      {inspectionId}
    </div>
  );
  const reselect = (
    <button className={onRepair ? b.secondary : b.primary} type="button" onClick={onReselect}>
      {tr('重新选择改动', 'Reselect changes')}
    </button>
  );
  if (
    cleared ||
    !report ||
    !plan ||
    view.readOnly !== true ||
    report.readOnly !== true ||
    view.state !== 'reported' ||
    !validSource(plan) ||
    plan.projectId !== view.projectId ||
    report.inspectionId !== inspectionId ||
    report.snapshotDigest !== view.snapshotDigest ||
    report.reportVersion !== view.reportVersion
  ) {
    return (
      <article className={s.report}>
        {badge}
        <h1>
          {cleared
            ? tr('证据已清理', 'Evidence cleared')
            : tr('无法核对原报告', 'Cannot verify the original report')}
        </h1>
        <p role="status">
          {tr(
            '无法复用这份报告。请重新选择改动并确认检查范围。',
            'This report cannot be reused. Reselect the changes and confirm the scope.',
          )}
        </p>
        {reselect}
      </article>
    );
  }

  const { review, findings, checks } = report;
  const { authors, review: reviewer } = plan;
  const verified = authors.status === 'verified' && !!authors.evidenceRef;
  const excluded =
    review.independence === 'same_family' ||
    (reviewer &&
      (authors.excludedFamilies.includes(reviewer.family) ||
        authors.excludedIntegrations.includes(reviewer.integrationId)));
  const independent =
    plan.kind === 'commit' &&
    verified &&
    !excluded &&
    reviewer?.fingerprint &&
    reviewer.family &&
    reviewer.family !== 'unknown' &&
    review.independence === 'independent' &&
    !!review.evidenceRef;
  const byId = new Map(checks.map((check) => [check.id, check]));
  const rows = plan.checks.map(({ id, label }) => ({ id, label, check: byId.get(id) }));
  const covered =
    rows.length > 0 &&
    rows.length === checks.length &&
    byId.size === checks.length &&
    rows.every(({ check }) => check?.outcome === 'passed' && check.evidenceRef);
  const limits = [...plan.limitations, ...report.limitations];
  if (plan.files.some((file) => file.binary))
    limits.push(tr('含二进制文件，检查覆盖受限。', 'Binary files limit inspection coverage.'));
  // These reasons already appear beside the affected check or review.
  const explained = new Set(
    rows.flatMap(({ id, check }) => (check?.reason ? [id + ' · ' + check.reason] : [])),
  );
  if (review.reason) explained.add(review.reason);
  const otherLimits = limits.filter((line) => !explained.has(line)).map(inspectionExplanation);
  const hasFindings =
    report.conclusion === 'findings' ||
    findings.length > 0 ||
    review.outcome === 'findings' ||
    checks.some((check) => check.outcome === 'failed');
  // Only the server can issue a clean conclusion. Never upgrade incomplete evidence.
  const clean =
    report.conclusion === 'no_findings' &&
    !hasFindings &&
    !limits.length &&
    covered &&
    independent &&
    review.outcome === 'passed';
  const title = hasFindings
    ? findings.length
      ? tr(
          `发现 ${findings.length} 个问题`,
          `${findings.length} finding${findings.length === 1 ? '' : 's'}`,
        )
      : tr('检查发现问题', 'Issues found')
    : clean
      ? tr('本次检查未发现问题', 'No issues found in this inspection')
      : tr('检查结果受限', 'Limited inspection results');
  const stale = freshness !== 'current';
  const blocked = repairBlock(view);
  const independence = excluded
    ? tr(
        '审查工具或模型族与作者同源，审查不独立。',
        'The reviewer matches the author or model family. Review is not independent.',
      )
    : !verified
      ? tr(
          '作者证据不足，无法证明审查独立性。',
          'Insufficient authorship evidence to establish independence.',
        )
      : !independent
        ? tr('无法证明审查独立性。', 'Review independence could not be verified.')
        : tr('已核实审查独立性。', 'Review independence verified.');
  return (
    <article className={s.report}>
      <header>
        <div className={s.byline}>
          {badge}
          <span>
            · <bdi>{plan.source.branch}</bdi>
          </span>
        </div>
        <h1>
          {stale
            ? freshness === 'changed'
              ? tr('来源已有新改动', 'Source has changed')
              : tr('来源状态未知', 'Source status unknown')
            : title}
        </h1>
        {stale && (
          <p role="status" className={s.warning}>
            {plan.kind === 'selection'
              ? tr(
                  '这份报告仅对应原工作区选区，供历史参考。请重新选择文件版本。',
                  'This historical report covers only the original selection. Reselect the file versions.',
                )
              : tr(
                  `这份报告对应原提交 ${plan.source.commit.slice(0, 8)}，仅供历史参考。请重新选择检查范围。`,
                  `This report only covers the original commit ${plan.source.commit.slice(0, 8)}. Reselect the scope for a new inspection.`,
                )}
          </p>
        )}
        {stale && (
          <h2>
            {tr('原报告', 'Original report')} · {title}
          </h2>
        )}
        <p className={s.lead}>
          {findings[0]?.summary ||
            (clean
              ? tr(
                  '所选检查和独立审查均通过，结果仅适用于这次快照。',
                  'The selected checks and independent review passed for this snapshot only.',
                )
              : hasFindings
                ? tr('请核对下方的检查与审查记录。', 'See the check and review records below.')
                : !independent
                  ? independence
                  : tr(
                      '检查覆盖或证据有限，请核对下方记录。',
                      'Coverage or evidence is limited. Review the details below.',
                    ))}
        </p>
      </header>
      <div className={s.columns}>
        <div className={s.main}>
          <section>
            <h2>{tr('检查结果', 'Check results')}</h2>
            <ul className={s.box}>
              {rows.map(({ id, label, check }) => (
                <Check key={id} label={inspectionCheckLabel({ id, label })} check={check} />
              ))}
              <Result
                label={tr('审查记录', 'Review record')}
                tone={review.outcome === 'findings' ? 'fail' : clean ? 'pass' : 'limited'}
              >
                {reviewer && <>{reviewer.integrationId} · </>}
                {review.outcome === 'not_run'
                  ? tr('未运行', 'Not run')
                  : review.outcome === 'findings'
                    ? tr('发现问题', 'Issues found')
                    : clean
                      ? tr('独立审查通过', 'Independent review passed')
                      : tr('仅供参考', 'For reference only')}
                {review.reason && <> · {inspectionExplanation(review.reason)}</>}
                <br />
                {independence}
              </Result>
            </ul>
          </section>
          {findings.length > 0 && (
            <section>
              <h2>{tr('问题位置', 'Issue locations')}</h2>
              {findings.map((f, i) => (
                <div className={s.finding} key={i}>
                  <strong>
                    {f.path}
                    {f.line != null && ` · ${f.line}`}
                  </strong>
                  <p>{f.summary}</p>
                  {f.reproduction && <p className={s.steps}>{f.reproduction}</p>}
                </div>
              ))}
            </section>
          )}
          {otherLimits.length > 0 && (
            <section>
              <h2>{tr('仍需留意', 'Limitations')}</h2>
              {[...new Set(otherLimits)].map((text, i) => (
                <p key={i} className={s.note}>
                  {text}
                </p>
              ))}
            </section>
          )}
          <Evidence plan={plan} report={report} />
        </div>
        <Scope plan={plan} />
      </div>
      {!stale &&
        !onRepair &&
        (plan.kind === 'selection' || (hasFindings && view.repairReason !== undefined)) && (
          <p className={s.note}>
            {blocked ??
              tr('本项目未开放关联修复。', 'Linked repair is unavailable for this project.')}
          </p>
        )}
      <footer className={s.actions}>
        {readControl}
        {reselect}
        {onRepair && !blocked && (
          <button type="button" className={b.primary} onClick={onRepair}>
            {tr('帮我修好', 'Help me fix it')}
          </button>
        )}
      </footer>
    </article>
  );
}

import { useState, type ReactNode } from 'react';
import {
  TaskDetail,
  TaskReadState,
  TaskFocus,
  DetailCode,
  DetailIcon,
  DetailStatus,
  DetailSection,
  DetailSplit,
  type DetailTab,
} from './TaskDetail';
import { TaskJournal, type JournalTarget, type InspectionJournalEntry } from './TaskJournal';
import d from './TaskDetail.module.css';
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
  onBack?: () => void;
  backText?: string;
  backLabel?: string;
  menu?: ReactNode;
  onReselect: () => void;
  onRepair?: () => void;
  readControl?: ReactNode;
}

function Scope({ plan }: { plan: InspectionPlan }) {
  const { tr } = useI18n();
  const exclusions = useExclusionLabels();
  return (
    <DetailSection title={tr('检查来源', 'Inspection source')}>
      <dl className={d.dataList}>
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
        <div>
          <dt>{tr('执行方式', 'Execution')}</dt>
          <dd>{tr('离线检查 · 只读副本', 'Offline checks · Read-only copy')}</dd>
        </div>
        <div>
          <dt>{tr('交付权限', 'Delivery access')}</dt>
          <dd>{tr('无', 'None')}</dd>
        </div>
      </dl>
    </DetailSection>
  );
}

function Evidence({ plan, report }: { plan: InspectionPlan; report: Report }) {
  const { tr } = useI18n();
  const exclusions = useExclusionLabels();
  return (
    <DetailSection
      title={
        plan.kind === 'selection'
          ? tr('选区快照 · 只读副本', 'Selection · Read-only copy')
          : tr('固定提交 · 只读副本', 'Fixed commits · Read-only copy')
      }
    >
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
    </DetailSection>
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
      <span>{label}</span>
      <DetailStatus tone={tone === 'pass' ? 'ok' : tone === 'fail' ? 'bad' : 'warn'}>
        <span>{children}</span>
      </DetailStatus>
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

export function InspectionReport({
  view,
  onReselect,
  readControl,
  onRepair,
  onBack,
  backText,
  backLabel,
  menu,
}: Props) {
  const [tab, setTab] = useState<DetailTab>('overview');
  const { tr } = useI18n();
  const { plan, report, freshness, inspectionId } = view;
  const cleared = view.clearedAt !== null;
  const reselect = (
    <button className={b.secondary} type="button" onClick={onReselect}>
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
      <TaskReadState
        mode="error"
        inspection
        onBack={onBack ?? onReselect}
        backText={backText}
        backLabel={backLabel}
        title={
          cleared
            ? tr('证据已清理', 'Evidence cleared')
            : tr('无法核对原报告', 'Cannot verify the original report')
        }
        message={tr(
          '无法复用这份报告。请重新选择改动并确认检查范围。',
          'This report cannot be reused. Reselect the changes and confirm the scope.',
        )}
        actions={
          <>
            {reselect}
            {menu}
          </>
        }
      />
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
  const source = plan.kind === 'selection' ? plan.source.tree : plan.source.commit;
  const checksList = (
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
  );
  const jump = (next: DetailTab) => {
    setTab(next);
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus(),
    );
  };
  // Inspections have no Task or phase timestamps. Only show the two persisted record times.
  const journal: InspectionJournalEntry[] = [
    {
      id: report.reportVersion,
      phase: 'INSPECTION',
      at: view.updatedAt,
      actor: 'Baton',
      source: 'system',
      tone: hasFindings ? 'danger' : clean ? 'ok' : 'warn',
      label: tr('检查报告已更新', 'Inspection report updated'),
      details: [
        title,
        ...rows.map(
          ({ id, label, check }) =>
            inspectionCheckLabel({ id, label }) +
            ' · ' +
            (check?.outcome === 'passed' && check.evidenceRef
              ? tr('通过', 'Passed')
              : check?.outcome === 'failed'
                ? tr('未通过', 'Failed')
                : check?.outcome === 'not_run'
                  ? tr('未运行', 'Not run')
                  : tr('缺少证据', 'Missing evidence')),
        ),
        report.reportVersion,
      ],
      target: 'checks',
    },
    {
      id: inspectionId,
      phase: 'INSPECTION',
      at: view.createdAt,
      actor: 'Baton',
      source: 'system',
      tone: 'neutral',
      label: tr(
        `已记录检查范围，共 ${plan.files.length} 个文件`,
        `Scope recorded for ${plan.files.length} files`,
      ),
      details: [
        plan.base.commit + ' → ' + source,
        tr('检查集合', 'Check set') + ' v' + plan.checkSetVersion,
      ],
      target: 'workspace',
    },
  ];
  const onTarget = (target: JournalTarget) => jump(target === 'workspace' ? 'info' : 'evidence');
  return (
    <TaskDetail
      inspection
      title={
        stale
          ? freshness === 'changed'
            ? tr('来源已有新改动', 'Source has changed')
            : tr('来源状态未知', 'Source status unknown')
          : title
      }
      taskId={inspectionId}
      updatedAt={view.updatedAt}
      backText={backText}
      backLabel={backLabel}
      onBack={onBack ?? onReselect}
      menu={menu}
      meta={
        <>
          <span className={s.meta}>
            <DetailIcon name="eye" size={15} />
            {tr('只读检查', 'Read-only inspection')}
          </span>
          <span>
            <DetailCode>{plan.base.commit.slice(0, 8)}</DetailCode> →{' '}
            <DetailCode>{source.slice(0, 8)}</DetailCode>
          </span>
        </>
      }
      tab={tab}
      onTab={setTab}
      badges={{
        journal: { count: journal.length },
        evidence: hasFindings ? { tone: 'bad' } : !clean ? { tone: 'warn' } : undefined,
      }}
      focus={
        <TaskFocus
          icon={stale ? 'warn' : 'eye'}
          title={
            hasFindings && findings.length > 0
              ? tr(
                  `只读检查发现 ${findings.length} 个问题`,
                  `Read-only inspection found ${findings.length} issues`,
                )
              : tr('只读报告没有合并权限', 'Read-only reports cannot authorize a merge.')
          }
          body={
            <>
              {' '}
              {hasFindings && findings.length > 0 && (
                <p>{tr('只读报告没有合并权限', 'Read-only reports cannot authorize a merge.')}</p>
              )}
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
            </>
          }
          actions={
            <>
              {onRepair && !blocked && (
                <button type="button" className={b.primary} onClick={onRepair}>
                  {tr('帮我修好', 'Help me fix it')}
                </button>
              )}
              <button className={b.secondary} type="button" onClick={() => jump('evidence')}>
                {tr('查看所选改动与证据', 'View changes and evidence')}
              </button>
              {reselect}
              {readControl}
            </>
          }
        >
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
            <strong>
              {tr('原报告', 'Original report')} · {title}
            </strong>
          )}
        </TaskFocus>
      }
      overview={
        <DetailSplit
          main={
            <div className={s.stack}>
              <DetailSection title={tr('离线检查与审查', 'Offline checks and review')}>
                {checksList}
              </DetailSection>
              {findings.length > 0 && (
                <DetailSection title={<>{tr('问题位置', 'Issue locations')}</>}>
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
                </DetailSection>
              )}
              {otherLimits.length > 0 && (
                <DetailSection title={<>{tr('仍需留意', 'Limitations')}</>}>
                  {[...new Set(otherLimits)].map((text, i) => (
                    <p key={i} className={s.note}>
                      {text}
                    </p>
                  ))}
                </DetailSection>
              )}
              {!stale &&
                !onRepair &&
                (plan.kind === 'selection' || (hasFindings && view.repairReason !== undefined)) && (
                  <p className={s.note}>
                    {blocked ??
                      tr(
                        '本项目未开放关联修复。',
                        'Linked repair is unavailable for this project.',
                      )}
                  </p>
                )}
            </div>
          }
          side={
            <TaskJournal
              detail={{ journal }}
              onTarget={onTarget}
              onOpenHistory={() => jump('journal')}
            />
          }
        />
      }
      journal={<TaskJournal detail={{ journal }} full onTarget={onTarget} />}
      evidence={<Evidence plan={plan} report={report} />}
      info={
        <>
          <Scope plan={plan} />
          {view.operationId && (
            <p className={d.muted}>
              {tr('原操作', 'Original operation')} <DetailCode>{view.operationId}</DetailCode>
            </p>
          )}
        </>
      }
    />
  );
}

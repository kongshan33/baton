import { ReviewRecords, VerificationRules } from './VerificationRows';
import { useI18n } from '../i18n';
import type { ReportGate, TaskVerification } from '../types';
import { gateStatuses, INDEPENDENCE_LABELS } from './gateLabels';
import type { RunningTaskDetail, RunningGateCheck } from './RunningView';
import {
  DetailAC,
  DetailCode,
  DetailIcon,
  DetailRow,
  DetailSection,
  DetailStatus,
  type DetailTone,
} from './TaskDetail';
import type { JournalTarget } from './TaskJournal';
import d from './TaskDetail.module.css';
import s from './RunningView.module.css';

type Props = { detail: RunningTaskDetail; onTarget: (target: JournalTarget) => void };
type Check = TaskVerification['checks'][number];
function currentVerification(detail: RunningTaskDetail) {
  const { verification: v, task } = detail;
  const current = detail.candidates.findLast(
    (c) => c.purpose !== 'baseline' && c.kind !== 'replay' && c.specVersion === task.specVersion,
  );
  return v && v.specVersion === task.specVersion && v.candidateId === (current?.id ?? null)
    ? v
    : undefined;
}

export function taskCriteria(detail: RunningTaskDetail) {
  const { task } = detail;
  const v = currentVerification(detail);
  return task.acceptance.map((text, i) => {
    const id = task.acceptanceIds?.[i] ?? task.acceptanceItems?.[i]?.id ?? 'AC-' + (i + 1);
    const item = task.acceptanceItems?.find((ac) => ac.id === id && ac.text === text);
    const result = v?.acceptance.find((ac) => ac.id === id);
    const kind = item?.verify.kind ?? result?.basis;
    return { id, text, verify: item?.verify, kind, status: result?.status ?? 'unknown' };
  });
}

export function RunningCriteria({
  detail,
  onTarget,
  all = false,
  sign = false,
  open = false,
}: Props & { all?: boolean; sign?: boolean; open?: boolean }) {
  const { tr } = useI18n();
  const { task } = detail;
  const v = currentVerification(detail);
  const items = taskCriteria(detail);
  const passed = items.filter((i) => i.status === 'pass').length;
  const candidate = detail.candidates.findLast(
    (c) => c.purpose !== 'baseline' && c.kind !== 'replay' && c.specVersion === task.specVersion,
  );
  const diff = !!(candidate?.base && candidate.tree);
  const priority = (item: (typeof items)[number]) =>
    item.status === 'fail' ? 0 : item.status !== 'pass' && item.kind === 'manual' ? 1 : 2;
  if (sign && !all) items.sort((a, b) => priority(a) - priority(b));
  return (
    <DetailSection
      title={
        all ? (
          tr('验收依据 · 契约 v', 'Acceptance evidence · Contract v') + task.specVersion
        ) : sign ? (
          <>
            {tr('逐项验收', 'Acceptance')}
            <small>
              {passed} / {items.length}
            </small>
          </>
        ) : task.status === 'DRAFT' || (!task.workspace && task.status === 'WAITING_INPUT') ? (
          tr('本次验收范围', 'Acceptance scope')
        ) : (
          tr('验收条件', 'Acceptance criteria')
        )
      }
      action={
        sign && diff && !all ? (
          <button type="button" className={d.link} onClick={() => onTarget('diff')}>
            {tr('查看改动', 'View changes')}
            <DetailIcon name="next" size={13} />
          </button>
        ) : null
      }
    >
      {items.length === 0 && (
        <p className={d.small}>{tr('尚未记录验收条件。', 'No acceptance criteria recorded.')}</p>
      )}
      {items.map(({ id, text, status, kind, verify }, index) => {
        const manual = kind === 'manual';
        const pending = manual && sign && status === 'unknown';
        const beforeChecks =
          !candidate &&
          !['VERIFY', 'REVIEW', 'FINALIZE', 'REPAIR'].includes(task.phase) &&
          !['FAILED', 'CANCELLED', 'DONE'].includes(task.status);
        const state =
          status === 'pass'
            ? tr('已通过', 'Passed')
            : status === 'fail'
              ? tr('未通过', 'Failed')
              : pending
                ? tr('待人工验收', 'Awaiting sign-off')
                : beforeChecks
                  ? task.phase === 'IMPLEMENT'
                    ? tr('待检查', 'Pending')
                    : tr('未开始', 'Not started')
                  : tr('缺少证据', 'Missing evidence');
        const tone =
          status === 'pass'
            ? 'ok'
            : status === 'fail'
              ? 'bad'
              : pending || !beforeChecks
                ? 'warn'
                : 'sub';
        const check =
          verify?.kind === 'acceptance_test'
            ? verify.testTag
            : verify?.kind === 'command'
              ? verify.checkId
              : null;
        return (
          <DetailAC
            key={id}
            id={id}
            text={text}
            kind={kind}
            tone={tone}
            state={state}
            open={open && index === 0}
            location={verify?.kind === 'acceptance_test' ? verify.oracleFiles?.[0] : undefined}
          >
            <p>
              {tr('契约 v', 'Contract v')}
              {task.specVersion}
              {candidate && (
                <>
                  {' '}
                  · {tr('候选 ', 'Candidate ')}
                  <DetailCode>{candidate.id}</DetailCode>
                </>
              )}
            </p>
            {check && (
              <p>
                {tr('检查绑定', 'Check binding')} <DetailCode>{check}</DetailCode>
              </p>
            )}
            {verify?.kind === 'acceptance_test' && verify.cases && (
              <dl className={d.dataList}>
                <div>
                  <dt>{tr('边界', 'Boundary')}</dt>
                  <dd>{verify.cases.boundary}</dd>
                </div>
                <div>
                  <dt>{tr('错误路径', 'Error path')}</dt>
                  <dd>{verify.cases.errorPath}</dd>
                </div>
                <div>
                  <dt>{tr('反例', 'Counterexample')}</dt>
                  <dd>{verify.cases.counterexample}</dd>
                </div>
              </dl>
            )}
            {status === 'unknown' && (
              <p>
                {pending
                  ? tr(
                      '请按本条条件核对当前版本，确认后再提交验收。',
                      'Check this criterion against the current version before signing off.',
                    )
                  : tr('尚未取得本版的核对结果。', 'No result yet for this version.')}
              </p>
            )}
            {kind === 'review' ? (
              <button className={d.link} onClick={() => onTarget('review')}>
                {tr('查看审查记录', 'View review')}
                <DetailIcon name="next" size={13} />
              </button>
            ) : (
              !manual &&
              !!v?.checks.length && (
                <button className={d.link} onClick={() => onTarget('checks')}>
                  {tr('查看检查记录', 'View checks')}
                  <DetailIcon name="next" size={13} />
                </button>
              )
            )}
            {diff && (
              <button className={d.link} onClick={() => onTarget('diff')}>
                {tr('查看相关改动', 'View related changes')}
                <DetailIcon name="next" size={13} />
              </button>
            )}
          </DetailAC>
        );
      })}
    </DetailSection>
  );
}

export function CheckList({ items }: { items: Check[] }) {
  const { tr } = useI18n();
  const states: Record<Check['status'], [DetailTone, string]> = {
    pass: ['ok', tr('已通过', 'Passed')],
    fail: ['bad', tr('失败', 'Failed')],
    baseline: ['warn', tr('基线已失败', 'Baseline failed')],
    unknown: ['sub', tr('暂无结论', 'No result')],
  };
  if (!items.length)
    return <p className={d.small}>{tr('尚未取得检查回执。', 'No check receipts yet.')}</p>;
  return (
    <>
      {items.map(({ label, status }, i) => (
        <DetailRow
          key={i}
          title={label}
          value={<DetailStatus tone={states[status][0]}>{states[status][1]}</DetailStatus>}
        />
      ))}
    </>
  );
}

export function RunningChecks({ detail, onTarget }: Props) {
  const { tr } = useI18n();
  const v = currentVerification(detail);
  const baseline = detail.progress?.phase === 'BASELINE';
  return (
    <DetailSection
      title={baseline ? tr('基线检查', 'Baseline checks') : tr('改动检查', 'Change checks')}
      action={
        <button type="button" className={d.link} onClick={() => onTarget('checks')}>
          {tr('检查依据', 'Evidence')}
          <DetailIcon name="next" size={13} />
        </button>
      }
    >
      <CheckList items={(baseline ? v?.baseline : v?.checks) ?? []} />
    </DetailSection>
  );
}

const ERROR_KIND_LABEL: Record<string, { zh: string; en: string }> = {
  env: { zh: '环境异常', en: 'Environment error' },
  cache_missing: { zh: '依赖缓存缺失', en: 'Dependency cache missing' },
  timeout: { zh: '执行超时', en: 'Execution timed out' },
  sandbox: { zh: '沙箱异常', en: 'Sandbox error' },
};

function summarizeGateLevel(
  checks: RunningGateCheck[],
  level: RunningGateCheck['gateLevel'],
): { status: RunningGateCheck['status'] | 'PENDING'; items: RunningGateCheck[] } {
  const items = checks.filter((c) => c.gateLevel === level);
  if (!items.length) return { status: 'PENDING', items };
  const order: RunningGateCheck['status'][] = [
    'ESCALATE',
    'FAIL',
    'ERROR',
    'WAIVED',
    'WARN',
    'SKIPPED',
    'PASS',
  ];
  for (const st of order) {
    if (items.some((i) => i.status === st)) return { status: st, items };
  }
  return { status: items[0].status, items };
}

export function RunningGates({
  detail,
  onTarget,
  open,
  repair = false,
}: Props & { open?: JournalTarget; repair?: boolean }) {
  const { tr } = useI18n();
  const { task } = detail;
  const v = currentVerification(detail);
  const gateChecks = detail.verification && !v ? [] : (detail.gateChecks ?? []);
  const envErrorChecks = gateChecks.filter((g) => g.status === 'ERROR');
  const codeFailChecks = gateChecks.filter((g) => g.status === 'FAIL');
  const gates: [RunningGateCheck['gateLevel'], string][] = [
    ['GATE_1_BOUNDARY', tr('边界与防作弊', 'Boundary and integrity')],
    ['GATE_2_SEMANTIC', tr('语义与契约', 'Semantics and contract')],
    ['GATE_3_SANDBOX_TEST', tr('沙箱测试', 'Sandbox tests')],
  ];
  const states: Record<ReportGate['status'] | 'PENDING', [DetailTone, string]> = {
    PASS: ['ok', tr('已通过', 'Passed')],
    FAIL: ['bad', tr('候选失败', 'Candidate failed')],
    ERROR: ['warn', tr('环境错误', 'Environment error')],
    SKIPPED: ['sub', tr('已跳过', 'Skipped')],
    ESCALATE: ['warn', tr('需裁决', 'Decision needed')],
    WAIVED: ['warn', tr('已豁免', 'Waived')],
    WARN: ['warn', tr('有警告', 'Warnings')],
    BASELINE: ['warn', tr(...gateStatuses.BASELINE)],
    FLAKY: ['warn', tr(...gateStatuses.FLAKY)],
    MISSING: ['warn', tr(...gateStatuses.MISSING)],
    PENDING: ['sub', tr('未执行', 'Not run')],
  };
  const review = v?.review;
  const reports = review?.reports ?? [];
  const changed = reports.some((r) => r.verdict === 'changes_requested');
  const required = review?.required;
  const displayLevel = required ?? task.minReviewerIndependence;
  const insufficient = !!required && reports.some((r) => !!r.level && r.level < required);
  const approved =
    !!v?.candidateId &&
    !!required &&
    !!review?.expected &&
    reports.length >= review.expected &&
    reports.every((r) => r.verdict === 'pass' && r.independent && !!r.level && r.level >= required);
  const reviewing =
    task.phase === 'REVIEW' &&
    task.status === 'RUNNING' &&
    !task.stopRequested &&
    !detail.execution?.stopRequested;
  const timedOut =
    task.status === 'FAILED' && task.phase === 'REVIEW' && detail.reviewTimeoutRetries != null;
  const unknown = tr('待核实', 'Unconfirmed');
  const result: [DetailTone, string] = changed
    ? ['bad', tr('需修改', 'Changes requested')]
    : insufficient
      ? ['warn', tr('独立性不足', 'Insufficient independence')]
      : approved
        ? ['ok', tr('已通过', 'Passed')]
        : timedOut
          ? ['bad', tr('超时', 'Timed out')]
          : reviewing
            ? ['run', tr('进行中', 'Running')]
            : reports.length
              ? ['warn', tr('待补充', 'Incomplete')]
              : ['sub', tr('暂无结论', 'No verdict')];
  return (
    <DetailSection
      title={repair ? tr('修复依据', 'Repair context') : tr('本次验证', 'Verification')}
    >
      <div data-testid="gate-status-strip" className={d.verification}>
        {gates.map(([level, title], i) => {
          const summary = summarizeGateLevel(gateChecks, level);
          const recorded = v?.gates?.find((g) => g.gateLevel === level)?.status;
          const status =
            recorded === 'MISSING' &&
            !summary.items.length &&
            ['IMPLEMENT', 'VERIFY', 'REPAIR'].includes(task.phase)
              ? 'PENDING'
              : (recorded ?? summary.status);
          const blocker = detail.requests.find(
            (r) =>
              r.taskId === task.id &&
              r.specVersion === task.specVersion &&
              r.status === 'open' &&
              r.meta?.gateLevel === level,
          );
          const [tone, state] = blocker
            ? ([
                'warn',
                i === 0 ? tr('已阻断', 'Blocked') : tr('缺少证据', 'Missing evidence'),
              ] as const)
            : states[status];
          return (
            <DetailRow
              key={level}
              gateLevel={level}
              mark={<DetailCode>G{i + 1}</DetailCode>}
              title={title}
              value={<DetailStatus tone={tone}>{state}</DetailStatus>}
              open={repair && ['FAIL', 'ERROR', 'ESCALATE'].includes(status)}
            >
              {blocker && <p>{blocker.question}</p>}
              {status === 'MISSING' && !blocker && (
                <p>
                  {tr(
                    '当前候选的有效回执不完整，无法确认通过。',
                    'Current receipts are incomplete.',
                  )}
                </p>
              )}
              {status === 'SKIPPED' && !summary.items.length && !blocker && (
                <p>
                  {tr(
                    '纯文档改动，省略语义检查。',
                    'Semantic checks omitted for documentation only.',
                  )}
                </p>
              )}
              {status === 'PENDING' && !blocker && (
                <p>{tr('还没有本次运行记录。', 'No record for this run.')}</p>
              )}
              <VerificationRules
                rules={summary.items.map((g) => ({
                  ruleId: g.ruleId,
                  status: g.status,
                  summary: g.summary,
                  sourceRef: g.id,
                  locations: g.offending,
                  error: g.status === 'ERROR' && (
                    <>
                      {tr(
                        '环境错误（非候选代码失败）',
                        'Environment error (not a candidate code failure)',
                      )}
                      {g.errorKind &&
                        tr(
                          '：' + ERROR_KIND_LABEL[g.errorKind].zh,
                          ': ' + ERROR_KIND_LABEL[g.errorKind].en,
                        )}
                    </>
                  ),
                }))}
                status={status}
                blocked={!!blocker}
              />
              {i === 2 && !!v?.checks.length && (
                <button type="button" className={d.link} onClick={() => onTarget('checks')}>
                  {tr('查看检查记录', 'View checks')}
                  <DetailIcon name="next" size={13} />
                </button>
              )}
            </DetailRow>
          );
        })}
        <DetailRow
          icon="eye"
          title={tr('独立审查', 'Independent review')}
          open={open === 'review' || repair}
          value={<DetailStatus tone={result[0]}>{result[1]}</DetailStatus>}
        >
          {!reports.length && (
            <p>{tr('尚无本版审查结论。', 'No review verdict for this version.')}</p>
          )}
          <dl className={d.dataList}>
            <div>
              <dt>{tr('独立性要求', 'Required')}</dt>
              <dd>{displayLevel ? tr(...INDEPENDENCE_LABELS[displayLevel]) : unknown}</dd>
            </div>
            <div>
              <dt>{tr('实际独立性', 'Actual')}</dt>
              <dd>
                {review?.actual?.map((level) => tr(...INDEPENDENCE_LABELS[level])).join(' / ') ||
                  unknown}
              </dd>
            </div>
          </dl>
          <ReviewRecords reports={reports} />
          <button type="button" className={d.link} onClick={() => onTarget('routing')}>
            {tr('为什么这样派工', 'Why these agents')}
            <DetailIcon name="next" size={13} />
          </button>
        </DetailRow>
      </div>
      {(envErrorChecks.length > 0 || codeFailChecks.length > 0) && (
        <div className={s.subNote} data-testid="error-fail-distinction">
          {envErrorChecks.length > 0 && (
            <span>
              {tr(
                `环境 ERROR（${envErrorChecks.length} 项，不归咎于候选代码）`,
                `Env ERROR (${envErrorChecks.length}, not blamed on candidate code)`,
              )}
            </span>
          )}
          {envErrorChecks.length > 0 && codeFailChecks.length > 0 && ' · '}
          {codeFailChecks.length > 0 && (
            <span>
              {tr(
                `候选 FAIL（${codeFailChecks.length} 项，需修复代码）`,
                `Candidate FAIL (${codeFailChecks.length}, requires code fix)`,
              )}
            </span>
          )}
        </div>
      )}
      {repair && (
        <dl className={d.dataList}>
          <div>
            <dt>{tr('修复轮次', 'Repair round')}</dt>
            <dd>
              {task.repairRounds} / {task.maxRepairs}
            </dd>
          </div>
        </dl>
      )}
    </DetailSection>
  );
}
export { currentVerification };

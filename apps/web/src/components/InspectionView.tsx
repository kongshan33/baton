import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n';
import type { ConsolePage } from '../navigate';
import type { InspectionView as RecordView } from '../types';
import b from '../styles/button.module.css';
import { InspectionPicker, InspectionPlanDetails } from './InspectionPlan';
import { InspectionReport } from './InspectionReport';
import { RepairEditor } from './LinkedRepair';
import { ReturnBanner } from './ReturnBanner';
import { SubpageTopline } from './TaskDetail';
import { repairBlock } from './repairEligibility';
import { inspectionCheckLabel, inspectionExplanation } from './inspectionText';
import { canCancel, inFlight, useInspection, type InspectionPage } from './inspectionSession';
import s from './InspectionView.module.css';

interface Props {
  page: InspectionPage;
  actor: string;
  projectName: string;
  navigate: (page: ConsolePage, replace?: boolean) => void;
  onBack?: () => void;
  backText?: string;
  backLabel?: string;
  readControl?: ReactNode;
}

function Progress({ view }: { view: RecordView }) {
  const { tr } = useI18n();
  const plan = view.plan!;
  const unknown = view.execution === 'unknown';
  const waiting = view.execution === 'pending';
  // A5 exposes the overall operation, not individual running check results.
  const stages = [
    tr('确定来源', 'Source'),
    tr('固定快照', 'Snapshot'),
    tr('执行检查', 'Checks'),
    tr('报告', 'Report'),
  ];
  return (
    <>
      <ol className={s.steps} aria-label={tr('检查进度', 'Inspection progress')}>
        {stages.map((label, index) => (
          <li key={label} aria-current={index === 2 ? 'step' : undefined}>
            <span aria-hidden="true">{index < 2 ? '✓' : index + 1}</span>
            {label}
          </li>
        ))}
      </ol>
      <ul className={s.list}>
        <li>
          <strong>{tr('已固定比较范围', 'Comparison locked')}</strong>
          <p>
            <bdi>{plan.base.branch}</bdi> · <code>{plan.base.commit.slice(0, 8)}</code>
            {' → '}
            {plan.kind === 'selection' ? (
              <>
                {tr('选区合成树', 'Selection tree')} · <code>{plan.source.tree.slice(0, 8)}</code>
              </>
            ) : (
              <>
                <bdi>{plan.source.branch}</bdi> · <code>{plan.source.commit.slice(0, 8)}</code>
              </>
            )}
          </p>
        </li>
        <li>
          <strong>
            {tr('已授权的离线检查', 'Authorized offline checks')} · v{plan.checkSetVersion}
          </strong>
          <p>{plan.checks.map(inspectionCheckLabel).join(tr('、', ', '))}</p>
        </li>
        <li>
          <strong>{tr('只读审查', 'Read-only review')}</strong>
          <p>
            {plan.review?.integrationId ??
              tr(
                '未安排审查，报告将标明限制。',
                'No reviewer assigned. The report will note this limitation.',
              )}
          </p>
        </li>
        <li>
          <strong>{tr('执行状态', 'Execution status')}</strong>
          <p role="status">
            {unknown
              ? tr(
                  '执行状态未知，仍保留占用。正在核对原操作是否已停写。',
                  'Execution is unknown. Resources remain reserved until the original operation stops.',
                )
              : view.stopRequested
                ? tr(
                    '取消已受理，等待停写确认。资源仍被占用。',
                    'Cancellation accepted. Resources remain reserved until the executor stops.',
                  )
                : waiting
                  ? tr(
                      '等待可用的执行位置，尚未开始运行。',
                      'Waiting for capacity. Execution has not started.',
                    )
                  : view.execution === 'running'
                    ? tr(
                        '正在执行。逐项结果以最终报告为准。',
                        'Running. See the final report for individual outcomes.',
                      )
                    : tr('正在核对执行状态。', 'Checking execution status.')}
          </p>
        </li>
      </ul>
    </>
  );
}

export function InspectionView({
  page,
  actor,
  projectName,
  navigate,
  onBack,
  backText,
  backLabel,
  readControl,
}: Props) {
  const { tr } = useI18n();
  const {
    first,
    ready,
    sources,
    menu,
    chooseWorkspace,
    repairEnabled,
    view,
    problem,
    busy,
    submitting,
    recovering,
    cancelConflict,
    refresh,
    afterMissingReceipt,
    prepare,
    decide,
  } = useInspection(page, actor, navigate);
  const home = () => navigate({ kind: 'home' });
  const reselect = () => navigate({ kind: 'inspect', projectId: page.projectId });
  const root = useRef<HTMLDivElement>(null);
  const report = view && (view.state === 'reported' || view.clearedAt !== null);
  const active = !!view && inFlight(view);
  const confirm = view?.state === 'awaiting_confirmation' && !active;
  const [editing, setEditing] = useState(false);
  const canRepair = !!view && !busy && repairEnabled && !repairBlock(view);
  const screen =
    problem ||
    (editing
      ? 'repair'
      : report
        ? 'report'
        : active
          ? 'progress'
          : (view?.state ?? (sources && 'picker')));
  useLayoutEffect(() => {
    if (!screen) return;
    const title = root.current?.querySelector('h1');
    if (title) {
      title.tabIndex = -1;
      title.focus();
    }
  }, [screen]);

  const issues = {
    denied: tr(
      '当前会话无权查看或操作这项检查。请用项目所有者的本地指挥台重新打开。',
      'Access denied. Open the local console as the project owner.',
    ),
    changed: tr(
      '检查记录已变化或此版本不可用。请核对原记录或重新选择改动。',
      'This inspection changed or the requested version is unavailable. Check the original record or reselect changes.',
    ),
    unavailable: tr(
      '无法准备这次检查。请核对本地分支、提交差异和项目检查配置，再重新选择。',
      'Cannot prepare this inspection. Check local branches, committed differences and project checks before reselecting.',
    ),
    offline: tr(
      '未能读取检查信息。请检查连接后重试。',
      'Could not read the inspection. Check your connection and retry.',
    ),
    missing: tr(
      '尚未查到本次回执。没有重发操作，请再次查询或核对当前状态。',
      'No receipt found yet. Nothing was resubmitted. Check again or review the current state.',
    ),
    unconfirmed: tr(
      '尚未确认操作结果。请恢复连接后查询原回执。',
      'Outcome unknown. Reconnect to check the original receipt.',
    ),
  };
  const title = !view
    ? tr('要检查哪些改动？', 'Which changes should be checked?')
    : view.stopRequested
      ? tr('正在取消检查', 'Stopping the inspection')
      : view.execution === 'unknown'
        ? tr('等待核对执行状态', 'Checking execution status')
        : active
          ? view.state === 'queued'
            ? tr('检查正在排队', 'Inspection queued')
            : tr('正在检查固定快照', 'Checking the fixed snapshot')
          : confirm
            ? tr('核对这次只读检查', 'Review this read-only inspection')
            : view.state === 'cancelled'
              ? tr('检查已取消', 'Inspection cancelled')
              : tr('检查未完成', 'Inspection incomplete');
  const uncertain = problem === 'missing' || problem === 'unconfirmed';
  if (editing && canRepair)
    return (
      <div ref={root} className={s.page}>
        <RepairEditor
          first={first}
          view={view}
          projectName={projectName}
          navigate={navigate}
          onBack={() => {
            setEditing(false);
            refresh();
          }}
        />
      </div>
    );
  const goBack = onBack ?? home;
  const refreshBtn =
    !problem && (view || sources) ? (
      <button type="button" className={b.ghostCompact} disabled={busy} onClick={refresh}>
        {tr('刷新', 'Refresh')}
      </button>
    ) : null;
  const firstBanner = page.first ? (
    <ReturnBanner
      context={tr(
        '来自首次项目准备 · 核对或完成检查后可返回继续准备。',
        'From initial project setup · Return to continue setup after reviewing.',
      )}
      label={tr('返回首次准备', 'Back to setup')}
      onReturn={() => navigate({ kind: 'onboarding', projectId: page.projectId })}
    />
  ) : null;
  return (
    <div className={active ? s.progress : s.page} ref={root}>
      {(!report || problem || !view) && (
        <SubpageTopline
          taskId={page.inspectionId ?? ''}
          sectionLabel={
            page.inspectionId
              ? tr('只读检查', 'Read-only check')
              : tr('检查已有改动', 'Check existing changes')
          }
          backText={backText}
          backLabel={backLabel}
          onBack={goBack}
          extra={refreshBtn}
        />
      )}
      {firstBanner}
      {first && (
        <p className={s.warning}>
          <bdi>{first.saved.checkpoint?.goal}</bdi>{' '}
          {view &&
            tr(
              '重新选择会另开普通检查，保留原交接。',
              'Reselecting opens a separate inspection and keeps the original handoff.',
            )}
        </p>
      )}
      {recovering && (
        <p role="status">
          {tr(
            '正在按原操作查询回执，没有重新提交。',
            'Checking the original receipt without resubmitting.',
          )}
        </p>
      )}
      {submitting && !recovering && submitting !== 'prepare' && (
        <p role="status">
          {submitting === 'cancel'
            ? tr('正在核对取消结果…', 'Checking the cancellation request…')
            : tr('正在核对启动结果…', 'Checking the start request…')}
        </p>
      )}
      {problem ? (
        <>
          <h1>{tr('只读检查', 'Read-only inspection')}</h1>
          <p role="alert" className={s.warning}>
            {issues[problem]}
          </p>
          <footer className={s.actions}>
            {problem === 'changed' && (
              <button type="button" className={b.secondary} onClick={reselect}>
                {tr('重新选择改动', 'Reselect changes')}
              </button>
            )}
            {problem === 'missing' && (
              <button
                type="button"
                className={b.secondary}
                disabled={busy}
                onClick={afterMissingReceipt}
              >
                {page.inspectionId
                  ? tr('核对原检查', 'Check original inspection')
                  : tr('重新选择改动', 'Reselect changes')}
              </button>
            )}
            {problem !== 'denied' && (
              <button type="button" className={b.primary} disabled={busy} onClick={refresh}>
                {uncertain ? tr('查询原回执', 'Check receipt') : tr('重新核对', 'Recheck')}
              </button>
            )}
          </footer>
        </>
      ) : report && view ? (
        <InspectionReport
          key={view.inspectionId}
          onBack={goBack}
          backText={backText}
          backLabel={backLabel}
          menu={refreshBtn}
          view={view}
          onReselect={reselect}
          onRepair={canRepair ? () => setEditing(true) : undefined}
          readControl={busy ? null : readControl}
        />
      ) : !sources && !view ? (
        !recovering && <p role="status">{tr('正在核对检查信息…', 'Loading inspection…')}</p>
      ) : (
        <>
          <header className={s.heading}>
            <div className={s.meta}>
              <span>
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
                {tr('只读检查', 'Read-only inspection')}
              </span>
              {projectName}
              {view && (
                <>
                  {' '}
                  · <bdi>{view.inspectionId}</bdi>
                </>
              )}
            </div>
            <h1>{title}</h1>
            <p>
              {active
                ? tr(
                    '可以继续编辑原文件。检查只针对已确认的快照，结果将显示在今天。',
                    'Keep editing the original files. The report in Today will cover only the confirmed snapshot.',
                  )
                : confirm || sources
                  ? tr(
                      '检查在隔离副本中进行，不修改原工作区、暂存区或任何分支。',
                      'Checks run in an isolated copy. The original working tree, index and branches stay untouched.',
                    )
                  : view?.state === 'cancelled'
                    ? tr(
                        '本次检查已结束，没有生成报告。',
                        'This inspection ended without a report.',
                      )
                    : view?.failure === 'authorization_changed'
                      ? tr(
                          '运行条件或授权已变化，检查未启动。',
                          'Conditions or permissions changed before the inspection could run.',
                        )
                      : tr(
                          '本次未生成报告。请核对来源与检查配置。',
                          'No report was produced. Check the source and configured checks.',
                        )}
            </p>
          </header>
          {sources && (
            <InspectionPicker
              sources={sources}
              busy={busy}
              onPrepare={prepare}
              menu={menu}
              onWorkspace={chooseWorkspace}
            />
          )}
          {view && (
            <>
              {view.freshness !== 'current' ? (
                <p className={s.warning} role="status">
                  {view.freshness === 'changed'
                    ? tr(
                        '来源已有新改动。请重新选择，核对新快照后再检查。',
                        'The source changed. Reselect and review a new snapshot before checking.',
                      )
                    : tr(
                        '无法确认来源是否仍然有效。请核对本地分支后刷新。',
                        'Source freshness is unknown. Check local branches and refresh.',
                      )}
                </p>
              ) : (
                confirm &&
                !ready && (
                  <p className={s.warning} role="status">
                    {tr(
                      '当前不能启动。请由原发起人核对项目权限、策略和检查配置。',
                      'Cannot start. The original owner should check access, policy and configured checks.',
                    )}
                  </p>
                )
              )}
              {cancelConflict && canCancel(view) && (
                <p className={s.warning} role="alert">
                  {tr(
                    '检查状态已变化，本次取消未受理。请核对当前状态后再次决定。',
                    'The inspection changed before cancellation. Review its current state before deciding again.',
                  )}
                </p>
              )}
              {active && <Progress view={view} />}
              {view.plan &&
                (confirm ? (
                  <InspectionPlanDetails plan={view.plan} />
                ) : (
                  <details className={s.details}>
                    <summary>{tr('查看原检查范围', 'View original scope')}</summary>
                    <InspectionPlanDetails plan={view.plan} />
                  </details>
                ))}
              {!active &&
                view.state === 'failed' &&
                view.failure &&
                view.failure !== 'authorization_changed' && (
                  <p className={s.warning} role="alert">
                    {inspectionExplanation(view.failure)}
                  </p>
                )}
              {confirm &&
                view.freshness === 'current' &&
                !busy &&
                (canRepair ? (
                  <div className={s.direct}>
                    <span>
                      {tr(
                        '已有可复现的失败？可以跳过本次检查，单独建立修复草稿。',
                        'Already have a reproducible failure? Create a separate draft without running this check.',
                      )}
                    </span>
                    <button type="button" className={b.secondary} onClick={() => setEditing(true)}>
                      {tr('提交已有失败证据', 'Provide failure evidence')}
                    </button>
                  </div>
                ) : (
                  (view.plan?.kind === 'selection' || view.repairReason !== undefined) && (
                    <p className={s.warning}>
                      {repairBlock(view) ??
                        tr(
                          '本项目未开放关联修复。',
                          'Linked repair is unavailable for this project.',
                        )}
                    </p>
                  )
                ))}
              <footer className={s.actions}>
                {canCancel(view) && (
                  <button
                    type="button"
                    className={b.ghost}
                    disabled={busy}
                    onClick={() => decide('cancel')}
                  >
                    {tr('取消检查', 'Cancel inspection')}
                  </button>
                )}
                {!active && (
                  <button
                    type="button"
                    className={ready ? b.secondary : b.primary}
                    disabled={busy}
                    onClick={reselect}
                  >
                    {tr('重新选择改动', 'Reselect changes')}
                  </button>
                )}
                {ready && (
                  <button
                    type="button"
                    className={b.primary}
                    disabled={busy}
                    onClick={() => decide('start')}
                  >
                    {tr('确认并开始检查', 'Confirm and start inspection')}
                  </button>
                )}
                {active && (
                  <button type="button" className={b.primary} onClick={home}>
                    {tr('后台继续，返回今天', 'Keep running in background')}
                  </button>
                )}
              </footer>
            </>
          )}
        </>
      )}
    </div>
  );
}

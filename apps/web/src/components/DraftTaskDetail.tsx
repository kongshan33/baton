import { useRef, useState, type ReactNode } from 'react';
import { useI18n } from '../i18n';
import b from '../styles/button.module.css';
import type { DraftViewData, ProjectView } from '../types';
import { AttemptBudget } from './AttemptBudget';
import { DraftPreflight, useDraftDestination } from './DraftSummary';
import {
  DetailAC,
  DetailCode,
  DetailFold,
  DetailIcon,
  DetailMeta,
  DetailSection,
  DetailSplit,
  InlinePanel,
  TaskDetail,
  TaskFocus,
  type DetailTab,
} from './TaskDetail';
import { TaskJournal, type DraftJournalEntry } from './TaskJournal';
import d from './TaskDetail.module.css';

type Props = {
  draft: DraftViewData;
  project: ProjectView;
  updatedAt: number;
  disabled: boolean;
  onBack: () => void;
  backText?: string;
  backLabel?: string;
  onRepair?: (area: 'agents' | 'settings', href?: string) => void;
  onNavigate?: (href: string) => void;
  onManage: (action: 'edit' | 'discuss' | 'discard' | 'view') => void;
  onStart: () => void;
  children?: ReactNode;
};

function DraftCriteria({ draft }: Pick<Props, 'draft'>) {
  const { tr } = useI18n();
  const { task } = draft;
  if (!task.acceptance.length)
    return (
      <p className={d.muted}>{tr('尚未记录验收条件。', 'No acceptance criteria recorded.')}</p>
    );
  return task.acceptance.map((text, index) => {
    const key = task.acceptanceIds?.[index];
    const item = draft.acceptanceItems.find((ac) => ac.text === text && (!key || ac.id === key));
    const verify = item?.verify;
    return (
      <DetailAC
        key={index}
        id={key ?? item?.id ?? `AC-${index + 1}`}
        text={text}
        kind={verify?.kind}
        state={tr('未开始', 'Not started')}
      >
        {verify?.kind === 'command' ? (
          <p>
            {tr('项目检查', 'Project check')} <DetailCode>{verify.checkId}</DetailCode>
          </p>
        ) : verify?.kind === 'acceptance_test' ? (
          <p>
            {tr('测试标记', 'Test tag')} <DetailCode>{verify.testTag}</DetailCode>
          </p>
        ) : verify?.kind === 'manual' ? (
          <p>
            {tr(
              '提交候选后，由你核对这项要求。',
              'Check this requirement once a candidate is available.',
            )}
          </p>
        ) : verify?.kind === 'review' ? (
          <p>
            {tr(
              '由独立审查者核对这项要求。',
              'The independent reviewer will check this requirement.',
            )}
          </p>
        ) : null}
      </DetailAC>
    );
  });
}

function DraftHistory({
  draft,
  full,
  onOpen,
}: Pick<Props, 'draft'> & { full?: boolean; onOpen?: () => void }) {
  const { tr } = useI18n();
  const journal: DraftJournalEntry[] = [];
  const at = draft.task.createdAt;
  if (at != null)
    journal.push({
      id: 'created',
      at,
      phase: 'DRAFT',
      actor: 'Baton',
      source: 'system',
      tone: 'neutral',
      label: tr('已保存草稿', 'Draft saved'),
    });
  const imported = draft.importedDiscussion;
  if (imported)
    journal.push({
      id: imported.id,
      at: imported.importedAt,
      phase: 'DRAFT',
      actor: 'Baton',
      source: 'system',
      tone: 'neutral',
      label: tr('已导入讨论', 'Discussion imported'),
      details: imported.title ? [imported.title] : undefined,
    });
  for (const [index, call] of draft.coordinatorProgress.toolCalls.entries()) {
    if (call.at == null) continue;
    journal.push({
      id: `tool-${index}`,
      at: call.at,
      phase: 'DRAFT',
      actor: tr('协调者', 'Coordinator'),
      source: 'tool',
      label: [call.tool, call.target].filter(Boolean).join(' '),
      tone: call.status === 'error' ? 'warn' : 'neutral',
    });
  }
  if (!journal.length)
    return (
      <DetailSection title={full ? tr('执行记录', 'Activity') : tr('最新进展', 'Latest progress')}>
        <p className={d.muted}>
          {tr(
            '确认启动后才会生成执行记录。',
            'Execution history will appear after you confirm the start.',
          )}
        </p>
      </DetailSection>
    );
  return <TaskJournal detail={{ journal }} full={full} onOpenHistory={onOpen} />;
}

export function DraftTaskDetail({
  draft,
  project,
  updatedAt,
  disabled,
  onBack,
  backText,
  backLabel,
  onRepair,
  onNavigate,
  onManage,
  onStart,
  children,
}: Props) {
  const { tr } = useI18n();
  const { risk, target } = useDraftDestination(draft);
  const [tab, setTab] = useState<DetailTab>('overview');
  // A manually filled contract already has its start preflight on screen.
  const manual = draft.coordinatorProgress.status === 'idle';
  const [checking, setChecking] = useState(manual);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  function review(open: boolean) {
    setChecking(open);
    requestAnimationFrame(() => (open ? confirmButton : reviewButton).current?.focus());
  }

  const { task } = draft;
  const minutes = Math.ceil(task.maxMs / 60000);
  const waiting = draft.readiness?.some(
    (item) => item.gate === 'capacity' && item.state === 'busy',
  );
  const paths = task.scopePaths ?? [];
  const unbounded = tr('未设置路径限制。', 'No path limit is set.');
  const preflight = (
    <DraftPreflight
      draft={draft}
      project={project}
      disableStart={disabled}
      onRepair={onRepair}
      onNavigate={onNavigate}
    />
  );
  const details = (
    <>
      <DetailFold
        icon="doc"
        title={tr('任务契约', 'Task contract')}
        sub={<DetailCode>v{task.specVersion}</DetailCode>}
        open
      >
        <dl className={d.dataList}>
          <div>
            <dt>{tr('目标', 'Goal')}</dt>
            <dd>{task.goal}</dd>
          </div>
          <div>
            <dt>{tr('修改范围', 'Scope')}</dt>
            <dd>{task.scope}</dd>
          </div>
          <div>
            <dt>{tr('允许路径', 'Allowed paths')}</dt>
            <dd>
              {paths.length
                ? paths.map((path) => (
                    <div key={path}>
                      <code>{path}</code>
                    </div>
                  ))
                : unbounded}
            </dd>
          </div>
          {draft.invariants
            .filter((inv) => inv.confirmedBy || inv.source === 'user')
            .map((inv) => (
              <div key={inv.id}>
                <dt>
                  <DetailCode>{inv.id}</DetailCode>
                </dt>
                <dd>{inv.text}</dd>
              </div>
            ))}
          <div>
            <dt>{tr('风险', 'Risk')}</dt>
            <dd>{risk}</dd>
          </div>
          <div>
            <dt>{tr('交付目标', 'Delivery')}</dt>
            <dd>{target}</dd>
          </div>
        </dl>
        <button
          className={d.link}
          type="button"
          disabled={disabled}
          onClick={() => onManage('view')}
        >
          {tr('查看完整草稿与来源', 'View full draft and sources')}
          <DetailIcon name="next" size={13} />
        </button>
      </DetailFold>
      <DetailFold icon="shield" title={tr('启动前核对', 'Before starting')} sub={project.name}>
        {preflight}
      </DetailFold>
      <DetailFold
        icon="wait"
        title={tr('时间与执行预算', 'Time and execution budget')}
        sub={tr(`${minutes} 分钟`, `${minutes} min`)}
      >
        <dl className={d.dataList}>
          <div>
            <dt>{tr('执行上限', 'Attempt limit')}</dt>
            <dd>
              {draft.attemptBudget ? (
                <AttemptBudget budget={draft.attemptBudget} draft />
              ) : (
                task.maxAttempts
              )}
            </dd>
          </div>
          <div>
            <dt>{tr('修复轮次上限', 'Repair limit')}</dt>
            <dd>{task.maxRepairs}</dd>
          </div>
        </dl>
      </DetailFold>
    </>
  );

  const historyCount =
    (task.createdAt != null ? 1 : 0) +
    (draft.importedDiscussion ? 1 : 0) +
    draft.coordinatorProgress.toolCalls.filter((c) => c.at != null).length;

  return (
    <TaskDetail
      taskId={task.id}
      onBack={onBack}
      backText={backText}
      backLabel={backLabel}
      updatedAt={updatedAt}
      title={task.title?.trim() || task.goal}
      badges={historyCount ? { journal: { count: historyCount } } : undefined}
      meta={
        <DetailMeta
          branch={draft.startFacts?.targetRef}
          specVersion={task.specVersion}
          onContract={() => setTab('info')}
          onBranch={() => setTab('info')}
        >
          {draft.importedDiscussion?.submitter && (
            <span className={d.inline}>
              <DetailIcon name="agent" size={15} />
              {draft.importedDiscussion.submitter}
            </span>
          )}
        </DetailMeta>
      }
      menu={
        <>
          {!manual && (
            <button type="button" disabled={disabled} onClick={() => onManage('edit')}>
              <DetailIcon name="edit" />
              {tr('手工编辑', 'Edit manually')}
            </button>
          )}
          <button type="button" disabled={disabled} onClick={() => onManage('discuss')}>
            <DetailIcon name="chat" />
            {tr('调整契约', 'Adjust Contract')}
          </button>
          <button
            type="button"
            className={d.dangerItem}
            disabled={disabled}
            onClick={() => onManage('discard')}
          >
            <DetailIcon name="stop" />
            {tr('丢弃草稿', 'Discard draft')}
          </button>
        </>
      }
      focus={
        <TaskFocus
          icon="doc"
          title={tr('确认任务范围后才能开始', 'Confirm the scope before starting')}
          body={
            <>
              {task.scope}{' '}
              {tr('合并入队仍需你确认。', 'Joining the merge queue still needs your approval.')}
            </>
          }
          actions={
            !checking && (
              <button
                ref={reviewButton}
                type="button"
                className={b.primary}
                disabled={disabled}
                onClick={() => review(true)}
              >
                {tr('核对并启动', 'Review and start')}
              </button>
            )
          }
        >
          {checking && (
            <InlinePanel
              disabled={disabled}
              returnFocus={reviewButton}
              onClose={() => review(false)}
            >
              <strong>{tr('确认本版任务', 'Confirm this version')}</strong>
              <p>
                {paths.length
                  ? tr(
                      `仅允许修改匹配 ${paths.join('、')} 的文件。`,
                      `Only files matching ${paths.join(', ')} may change.`,
                    )
                  : unbounded}
              </p>
              <p>
                {tr(
                  `任务上限 ${minutes} 分钟，最多修复 ${task.maxRepairs} 轮。通过检查和独立审查后，由你决定是否入队。`,
                  `Allow up to ${minutes} min and ${task.maxRepairs} repair rounds. After checks and independent review pass, you decide whether to queue the merge.`,
                )}
              </p>
              <p>{target}</p>
              {waiting && !manual && (
                <p role="status">
                  {tr(
                    '当前没有空位，确认后会自动排队。',
                    'No free slots. The task will queue after confirmation.',
                  )}
                </p>
              )}
              {!manual && tab !== 'info' && (
                <DetailFold icon="shield" title={tr('启动前核对', 'Before starting')} sub={risk}>
                  {preflight}
                </DetailFold>
              )}
              <div className={d.actions}>
                <button
                  ref={confirmButton}
                  className={b.primary}
                  type="button"
                  disabled={disabled}
                  onClick={onStart}
                >
                  {tr('确认并启动', 'Confirm & Start')}
                </button>
                <button
                  type="button"
                  className={b.secondary}
                  disabled={disabled}
                  onClick={() => review(false)}
                >
                  {tr('取消', 'Cancel')}
                </button>
              </div>
            </InlinePanel>
          )}
          {children}
        </TaskFocus>
      }
      tab={tab}
      onTab={setTab}
      overview={
        <DetailSplit
          main={
            <div data-testid="draft-contract-card">
              <DetailSection
                title={tr('本次验收范围', 'Acceptance criteria')}
                action={
                  manual && (
                    <button
                      type="button"
                      disabled={disabled}
                      className={d.link}
                      onClick={() => onManage('edit')}
                    >
                      <DetailIcon name="edit" size={14} />
                      {tr('手工编辑', 'Edit manually')}
                    </button>
                  )
                }
              >
                {task.title && task.title !== task.goal && <p className={d.muted}>{task.goal}</p>}
                <DraftCriteria draft={draft} />
              </DetailSection>
            </div>
          }
          side={
            manual && checking ? (
              preflight
            ) : (
              <DraftHistory draft={draft} onOpen={() => setTab('journal')} />
            )
          }
        />
      }
      journal={<DraftHistory draft={draft} full />}
      evidence={
        <>
          <DetailSection title={tr('核对原始记录', 'Original records')}>
            <p className={d.muted}>
              {tr(
                '确认启动后才会生成执行记录。',
                'Execution records will appear after you confirm the start.',
              )}
            </p>
          </DetailSection>
          <DetailSection
            title={tr(
              `验收依据 · 契约 v${task.specVersion}`,
              `Acceptance criteria · Contract v${task.specVersion}`,
            )}
          >
            <DraftCriteria draft={draft} />
          </DetailSection>
        </>
      }
      info={details}
    />
  );
}

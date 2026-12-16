import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import { cx } from '../cx';
import { optionLabel, routineRecommendation } from '../draft-question';
import { useAction } from '../hooks/useAction';
import { useConfirmLeave } from '../hooks/useConsolePage';
import { useDraftDecision } from '../hooks/useDraftDecision';
import { buildConsolePageUrl, type RepairOrigin } from '../navigate';
import { isRepairDraft, matchesOrigin, repairDraftBlock, validOrigin } from './repairEligibility';
import { tr as trStatic, useI18n, type Locale } from '../i18n';
import b from '../styles/button.module.css';
import type {
  DraftStartMode,
  DraftViewData,
  IntegrationModelsView,
  ProjectView,
  StartAvailabilityReason,
} from '../types';
import { ActionButton } from './ActionButton';
import { DeveloperModelSelector } from './DeveloperModelSelector';
import { DraftChanges } from './DraftChanges';
import { DraftContractCard } from './DraftContractCard';
import { DraftDiscussion } from './DraftDiscussion';
import { DraftTaskDetail } from './DraftTaskDetail';
import { SubpageTopline, TaskReadState } from './TaskDetail';
import { DraftQuestionCard } from './DraftQuestionCard';
import { DraftSummary, draftModeAvailable, hasDraftAssessment } from './DraftSummary';
import { ErrorLine } from './Message';
import s from './DraftView.module.css';

interface Props {
  taskId: string;
  project: ProjectView;
  expectedRevision?: string;
  canWrite?: boolean;
  localOwner?: boolean;
  repairOrigin?: RepairOrigin;
  onBack: () => void;
  backText?: string;
  backLabel?: string;
  onStarted: (taskId: string) => void;
  onNavigate?: (href: string) => void;
  onRevisionAccepted?: () => void;
  onRepair?: (area: 'agents' | 'settings', href?: string) => void;
}

function defaultLinkLabel(reason: StartAvailabilityReason, locale: Locale): string {
  if (reason.code === 'check_set_missing' || reason.code === 'check_set_proposal_open')
    return trStatic('检查设置', 'Check settings', locale);
  if (reason.code === 'git_identity_missing') return trStatic('Git 身份', 'Git identity', locale);
  if (reason.code.includes('agent') || reason.code.includes('integration'))
    return trStatic('Agent 页', 'Agents page', locale);
  return trStatic('前往处理', 'Resolve', locale);
}

function repairArea(href: string, projectId: string) {
  if (href === '/settings/projects/' + encodeURIComponent(projectId) + '/git') return 'settings';
  if (!href.startsWith('/?')) return;
  const params = new URLSearchParams(href.slice(2));
  if (
    params.getAll('project').length !== 1 ||
    params.get('project') !== projectId ||
    params.getAll('view').length !== 1 ||
    [...params.keys()].some((key) => !['project', 'view', 'section', 'proposal'].includes(key))
  )
    return;
  const view = params.get('view');
  if (view === 'settings' || view === 'agents') return view;
}

interface Input {
  kind: 'editor' | 'answer' | 'message' | 'model';
  before: DraftViewData;
  value: string;
}

export function DraftView({
  taskId,
  project,
  onBack,
  backText,
  backLabel,
  onStarted,
  onNavigate,
  expectedRevision,
  canWrite = false,
  localOwner = false,
  repairOrigin,
  onRevisionAccepted,
  onRepair,
}: Props) {
  const { locale, tr } = useI18n();
  const client = useQueryClient();
  const [managing, setManaging] = useState(false);
  const [talkOpen, setTalkOpen] = useState(false);
  const [input, setInput] = useState<Input | null>(null);
  const [conflict, setConflict] = useState<DraftViewData | null>(null);
  const [saved, setSaved] = useState<DraftViewData | null>(null);
  const [startAccepted, setStartAccepted] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const opened = useRef(false);
  const started = useRef(false);
  const actionBar = useRef<HTMLDivElement>(null);
  const leaveGuard = useConfirmLeave(
    !!input,
    tr('还有未保存的内容，确定放弃并离开？', 'Discard unsaved changes and leave?'),
  );
  const manualEditOpen = input?.kind === 'editor';

  // A handoff and a direct visit must never share an unverified cache entry.
  // Keep this key stable while replacing the URL after a successful edit.
  const [initialRevision] = useState(expectedRevision);
  const verified = useRef<DraftViewData | null>(null);
  const draftQuery = useQuery({
    queryKey: [
      'draft',
      project.id,
      taskId,
      initialRevision,
      ...(repairOrigin ? [repairOrigin] : []),
    ],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const pinned = !verified.current && initialRevision;
      const data = await api<DraftViewData>(
        'draft_get',
        {
          projectId: project.id,
          taskId,
          ...(pinned ? { expectedRevision: pinned } : {}),
        },
        signal,
      );
      if (
        data.task?.id !== taskId ||
        data.task.projectId !== project.id ||
        (repairOrigin && !matchesOrigin(data, repairOrigin)) ||
        (verified.current && isRepairDraft(verified.current) !== isRepairDraft(data)) ||
        (pinned && (data.revision !== pinned || data.task.status !== 'DRAFT')) ||
        (data.handoff &&
          (data.handoff.projectId !== project.id ||
            data.handoff.taskId !== taskId ||
            data.handoff.revision !== data.revision))
      ) {
        throw new ApiError(tr('草稿链接已失效', 'Draft link expired'), 409);
      }
      if (!signal.aborted) verified.current ??= data;
      return data;
    },
    refetchInterval: (query) =>
      query.state.data?.coordinatorProgress?.status === 'running' ? 1000 : false,
  });
  const draft = draftQuery.data;
  const repair = !!draft && isRepairDraft(draft);
  const modelsQuery = useQuery({
    enabled: !!draft && canWrite && !repair,
    queryKey: ['integration-models', project.id],
    queryFn: () =>
      api<{ integrations?: IntegrationModelsView[] } | IntegrationModelsView[]>(
        'integration_models_list',
        { projectId: project.id },
      ),
  });
  const integrations = Array.isArray(modelsQuery.data)
    ? modelsQuery.data
    : (modelsQuery.data?.integrations ?? []);
  function refreshDraft() {
    void client.invalidateQueries({ queryKey: ['today', project.id] });
    void client.invalidateQueries({ queryKey: ['needs-you'] });
    return draftQuery.refetch();
  }
  const discard = useAction(
    async () => {
      await api('tasks_cancel', { taskId, expectedStatus: 'DRAFT' });
    },
    {
      onSuccess() {
        leaveGuard.current = false;
        void client.invalidateQueries({ queryKey: ['today', project.id] });
        void client.invalidateQueries({ queryKey: ['needs-you'] });
        onBack();
      },
    },
  );
  const investigate = useAction(
    async (mode: 'stop' | 'retry') => {
      await api(mode === 'stop' ? 'draft_investigate_stop' : 'draft_investigate_retry', { taskId });
    },
    {
      onSuccess: () => {
        void refreshDraft();
      },
    },
  );

  const decision = useDraftDecision(
    ({ before, method }) => {
      setInput(null);
      setConflict(null);
      if (method === 'tasks_draft_start') setStartAccepted(true);
      else {
        setSaved(before);
        onRevisionAccepted?.();
      }
      void refreshDraft();
    },
    (before) => {
      setConflict(before);
      void refreshDraft();
    },
  );

  const isDraft = draft?.task.status === 'DRAFT';
  const writable = !!(
    canWrite &&
    (!repair || localOwner) &&
    isDraft &&
    draft?.revision &&
    /^[a-f0-9]{64}$/.test(draft.revision)
  );
  const busy =
    decision.pending ||
    !!decision.retry ||
    discard.state === 'pending' ||
    investigate.state === 'pending' ||
    startAccepted;
  useEffect(() => {
    if (!draft || repair || !writable || opened.current) return;
    opened.current = true;
    if (
      ['idle', 'unavailable', 'budget_exceeded'].includes(draft.coordinatorProgress.status) &&
      !draft.task.scope.trim() &&
      !draft.task.scopePaths?.length &&
      !draft.task.acceptance.length
    ) {
      setManaging(true);
      setInput({ kind: 'editor', before: draft, value: '' });
    }
  }, [draft, repair, writable]);
  useEffect(() => {
    if (startAccepted && draft && !isDraft && !draftQuery.error && !started.current) {
      started.current = true;
      onStarted(taskId);
    }
  }, [startAccepted, draft, isDraft, draftQuery.error, onStarted, taskId]);

  const denied =
    repair &&
    (!localOwner ||
      (draftQuery.error instanceof ApiError && [401, 403].includes(draftQuery.error.status)));
  if (!draft || denied)
    return (
      <div data-testid="draft-view">
        <TaskReadState
          mode={denied ? 'denied' : draftQuery.error ? 'error' : 'loading'}
          onBack={onBack}
          backText={backText}
          backLabel={backLabel}
          onRetry={draftQuery.error && !denied ? () => void refreshDraft() : undefined}
          title={
            denied
              ? tr('无法查看关联修复草稿', 'Linked repair unavailable')
              : draftQuery.error
                ? tr('暂时无法读取草稿', 'Could not read draft')
                : tr('正在读取草稿', 'Reading draft')
          }
          message={
            denied
              ? tr(
                  '请由项目所有者从本地指挥台查看关联修复。',
                  'Open this linked repair in the local console as project owner.',
                )
              : draftQuery.error
                ? initialRevision
                  ? tr(
                      '链接已失效或无权访问。请从菜单栏进入指挥台，选择原项目，在「全部任务」按短号找回草稿。',
                      'This link expired or access was denied. Open the console from the menu bar, choose the original project and find the draft by short ID in All tasks.',
                    )
                  : draftQuery.error.message
                : undefined
          }
        />
      </div>
    );

  const changed =
    conflict ??
    (input && input.before.revision !== draft.revision ? input.before : null) ??
    (expectedRevision && expectedRevision !== draft.revision && !saved ? verified.current : null);
  const blocked = busy || !writable || !!draftQuery.error || confirmDiscard;
  const stale = !!changed;
  const selected = input?.kind === 'answer' ? input.value : null;
  const modelChanged =
    input?.kind === 'model' &&
    input.before.developerPreference?.integrationId !== draft.developerPreference?.integrationId;
  const canInput = (kind: Input['kind']) =>
    !repair && !blocked && !stale && (!input || input.kind === kind);
  function edit(kind: Input['kind'], value: string | null) {
    if (!value && kind !== 'editor') {
      setInput(null);
      return;
    }
    if (!draft || !canInput(kind)) return;
    setManaging(true);
    setInput({ kind, value: value ?? '', before: input?.before ?? draft });
    setSaved(null);
  }
  function rebase() {
    if (!draft || blocked || draftQuery.isFetching) return;
    decision.reset();
    setConflict(null);
    setSaved(null);
    // A choice may no longer mean the same thing even when its ID is reused.
    setInput(input && input.kind !== 'answer' ? { ...input, before: draft } : null);
    if (expectedRevision) onRevisionAccepted?.();
  }
  function navigate(href: string) {
    const area = repairArea(href, project.id);
    if (!area) return;
    if (onRepair) onRepair(area, href);
    else onNavigate?.(href);
  }

  const link = draft.task.linkedRepair;
  const repairProblem = repair && repairDraftBlock(draft);
  const original =
    link && validOrigin(link)
      ? buildConsolePageUrl(
          link.reportVersion
            ? {
                kind: 'inspection',
                projectId: project.id,
                inspectionId: link.sourceInspectionId,
                reportVersion: link.reportVersion,
              }
            : { kind: 'inspect', projectId: project.id, inspectionId: link.sourceInspectionId },
          '',
          '/',
        )
      : null;
  const recommendation = !repair && routineRecommendation(draft);
  const complete = hasDraftAssessment(draft);
  const investigating = draft.coordinatorProgress.status === 'running';
  const disableStart =
    blocked || !!input || stale || investigating || draftQuery.isFetching || !!repairProblem;
  const canStart = (mode: DraftStartMode) =>
    !disableStart && draftModeAvailable(draft, mode) && (mode === 'confirm' || !!recommendation);
  const reasons = (draft.startAvailability?.confirm?.reasons ?? []).filter(
    (r) => r.code !== 'open_blocking_question',
  );
  const agentsHref = '/?' + new URLSearchParams({ project: project.id, view: 'agents' });
  const before = changed ?? saved;
  const answer = draft.openQuestion;
  const currentQuestion =
    answer &&
    answer.state === 'open' &&
    answer.taskId === taskId &&
    answer.specVersion === draft.task.specVersion;
  const loadError = (
    <>
      {draftQuery.error && (
        <div role="alert" className={s.unavailCard}>
          {tr(
            '未能刷新草稿，已暂停修改和启动。',
            'Could not refresh the draft. Changes and start are paused.',
          )}
          <button type="button" className={b.secondary} onClick={() => void refreshDraft()}>
            {tr('重新读取', 'Reload')}
          </button>
        </div>
      )}
    </>
  );
  const startReceipt = (
    <>
      {startAccepted && isDraft && (
        <p role="status">
          {tr(
            '已收到启动回执，等待读取任务状态。',
            'Start acknowledged. Waiting for current task status.',
          )}
          <button
            type="button"
            className={b.ghostCompact}
            disabled={draftQuery.isFetching}
            onClick={() => void refreshDraft()}
          >
            {tr('查询任务状态', 'Check task status')}
          </button>
        </p>
      )}
    </>
  );
  const outcome = (
    <>
      <ErrorLine text={decision.error} />
      {decision.retry && (
        <button
          type="button"
          className={b.secondary}
          disabled={
            decision.pending ||
            !canWrite ||
            (repair &&
              (!writable ||
                draftQuery.isFetching ||
                !!draftQuery.error ||
                !!repairProblem ||
                !draftModeAvailable(draft, 'confirm') ||
                decision.retryRevision !== draft.revision ||
                decision.retryDigest !== link?.repairDigest))
          }
          onClick={() => void decision.retry?.()}
        >
          {tr('结果未知，按原请求重试', 'Outcome unknown. Retry original request')}
        </button>
      )}
    </>
  );

  function confirmStart() {
    if (draft && canStart('confirm'))
      void decision.send(draft, 'tasks_draft_start', { mode: 'confirm' });
  }
  const ready =
    writable &&
    !repair &&
    !input &&
    !stale &&
    (draft.coordinatorProgress.status === 'ok' || draft.coordinatorProgress.status === 'idle') &&
    draftModeAvailable(draft, 'confirm');
  if (ready && !managing) {
    return (
      <div data-testid="draft-view">
        <DraftTaskDetail
          key={draft.revision}
          project={project}
          draft={draft}
          updatedAt={draftQuery.dataUpdatedAt}
          disabled={!canStart('confirm')}
          onBack={onBack}
          backText={backText}
          backLabel={backLabel}
          onRepair={onRepair}
          onNavigate={navigate}
          onStart={confirmStart}
          onManage={(action) => {
            setManaging(true);
            if (action === 'edit') edit('editor', '');
            if (action === 'discuss') setTalkOpen(true);
            if (action === 'discard') setConfirmDiscard(true);
          }}
        >
          {loadError}
          {outcome}
          {startReceipt}
        </DraftTaskDetail>
      </div>
    );
  }
  return (
    <div className={s.page} data-testid="draft-view">
      {ready && managing ? (
        <SubpageTopline
          taskId={draft.handoff?.shortId || taskId}
          sectionLabel={tr('编辑草稿', 'Edit draft')}
          backText={tr('任务详情', 'Task details')}
          backLabel={tr('返回任务详情', 'Back to task details')}
          onBack={() => {
            if (blocked) return;
            setManaging(false);
            setTalkOpen(false);
          }}
        />
      ) : (
        <SubpageTopline
          taskId={draft.handoff?.shortId || taskId}
          sectionLabel={repair ? tr('关联修复', 'Linked repair') : tr('任务草稿', 'Task draft')}
          backText={backText}
          backLabel={backLabel}
          onBack={onBack}
        />
      )}
      <div className={s.topRow}>
        <div className={s.topActs}>
          <span className={s.tag}>
            {isDraft
              ? repair
                ? tr('关联修复', 'Linked repair')
                : tr('草稿', 'Draft')
              : draft.task.status}{' '}
            {draft.handoff?.shortId}
          </span>
          {draft.importedDiscussion?.submitter && (
            <span className={s.fine}>
              {' '}
              · {tr('来自', 'From')} {draft.importedDiscussion.submitter}
            </span>
          )}
        </div>
        {writable && !repair && (
          <div className={s.topActs}>
            {investigating && (
              <ActionButton
                type="button"
                variant="ghost"
                state={investigate.state}
                disabled={blocked}
                error={investigate.error}
                onClick={() => {
                  setManaging(true);
                  void investigate.run('stop');
                }}
              >
                {tr('停止自动整理', 'Stop auto-drafting')}
              </ActionButton>
            )}
            {confirmDiscard ? (
              <>
                <button
                  type="button"
                  className={b.ghost}
                  disabled={busy}
                  onClick={() => setConfirmDiscard(false)}
                >
                  {tr('取消', 'Cancel')}
                </button>
                <ActionButton
                  type="button"
                  variant="secondary"
                  state={discard.state}
                  error={discard.error}
                  disabled={busy || stale || !!draftQuery.error}
                  onClick={() => void discard.run()}
                >
                  {tr('确认丢弃草稿和未保存内容', 'Discard draft and unsaved changes')}
                </ActionButton>
              </>
            ) : (
              <button
                type="button"
                className={b.ghost}
                disabled={blocked || stale}
                onClick={() => setConfirmDiscard(true)}
              >
                {tr('丢弃草稿', 'Discard draft')}
              </button>
            )}
          </div>
        )}
      </div>
      {loadError}
      {before && <DraftChanges before={before} current={draft} conflict={stale} />}
      {changed && !manualEditOpen && (
        <div className={s.barActs}>
          {(input?.kind === 'model' || input?.kind === 'message') && (
            <span className={s.pendingInput}>
              {tr('未提交内容', 'Unsubmitted text')} · {input.value}
            </span>
          )}
          {modelChanged && (
            <button
              type="button"
              className={b.secondary}
              disabled={busy}
              onClick={() => setInput(null)}
            >
              {tr(
                '开发工具已变更，放弃原模型输入',
                'Developer tool changed. Discard the original model ID',
              )}
            </button>
          )}
          {selected && (
            <span>
              {tr('之前选择', 'Previous choice')} ·{' '}
              {changed.openQuestion?.options.find((o) => o.id === selected)?.text ?? selected}
            </span>
          )}
          <button
            type="button"
            className={b.secondary}
            disabled={blocked || draftQuery.isFetching || modelChanged}
            onClick={rebase}
          >
            {tr('已核对当前版本', 'Use reviewed version')}
          </button>
        </div>
      )}
      {startReceipt}
      <div
        className={cx(s.layout, !talkOpen && s.layoutSingle)}
        onFocus={(event) => {
          const bar = actionBar.current;
          if (!bar || !event.target.matches(':focus-visible')) return;
          const overlap =
            event.target.getBoundingClientRect().bottom + 8 - bar.getBoundingClientRect().top;
          if (bar.offsetHeight && overlap > 0) window.scrollBy(0, Math.ceil(overlap));
        }}
      >
        <div className={s.primary}>
          {!repair && (
            <DraftQuestionCard
              question={answer}
              inferredAnswer={draft.inferredAnswer}
              progress={draft.coordinatorProgress}
              disabled={!canInput('answer') || (!!answer && !currentQuestion)}
              selected={selected}
              onSelect={(value) => edit('answer', value)}
              allowDelegate={!!recommendation && draftModeAvailable(draft, 'defaults')}
              onLater={() => {
                if (selected) setInput(null);
                else onBack();
              }}
              answering={busy}
              retrying={busy || stale || !!draftQuery.error || confirmDiscard}
              retryError={investigate.error}
              agentsHref={agentsHref}
              onAnswer={(questionId, choice) => {
                if (!canInput('answer') || !currentQuestion || questionId !== answer.id) return;
                if (choice.inferred && choice.optionIndex !== undefined)
                  void decision.send(draft, 'draft_inferred_confirm', {
                    questionId,
                    optionIndex: choice.optionIndex,
                  });
                else if (choice.coordinatorDecides || choice.optionId)
                  void decision.send(draft, 'draft_answer', {
                    questionId,
                    optionId: choice.coordinatorDecides ? 'coordinator_decides' : choice.optionId!,
                  });
              }}
              onManualEdit={() => edit('editor', '')}
              onRetryAutoDraft={writable ? () => void investigate.run('retry') : undefined}
              onNavigate={navigate}
            />
          )}
          <DraftSummary
            disableStart={disableStart}
            allowDefaults={!!recommendation}
            draft={draft}
            project={project}
            onNavigate={navigate}
            onRepair={onRepair}
          >
            <DraftContractCard
              draft={draft}
              manualEditOpen={manualEditOpen}
              busy={blocked || (!!input && !manualEditOpen) || (stale && draftQuery.isFetching)}
              stale={stale}
              onRebase={rebase}
              onToggleManualEdit={() => {
                if (manualEditOpen) {
                  setInput(null);
                  decision.reset();
                } else edit('editor', '');
              }}
              onSaveManualEdit={async (patch) => {
                if (manualEditOpen && canInput('editor'))
                  await decision.send(draft, 'draft_edit', { patch });
              }}
              onAcceptSuggestion={async (suggestionId) => {
                if (!blocked && !input && !stale)
                  await decision.send(draft, 'draft_suggestion_accept', { suggestionId });
              }}
              onConfirmInvariant={async (invariantId, confirmed) => {
                if (blocked || input || stale) return;
                if (confirmed)
                  await decision.send(draft, 'draft_invariant_confirm', { invariantId });
                else
                  await decision.send(draft, 'draft_edit', {
                    patch: {
                      invariants: draft.invariants.map((inv) =>
                        inv.id === invariantId ? { ...inv, confirmedBy: undefined } : inv,
                      ),
                    },
                  });
              }}
            >
              {!repair && (
                <DeveloperModelSelector
                  preference={draft.developerPreference}
                  integrations={integrations}
                  locked={!canInput('model')}
                  agentsHref={agentsHref}
                  onRepair={() => navigate(agentsHref)}
                  customInput={input?.kind === 'model' ? input.value : ''}
                  onInput={(value) => edit('model', value)}
                  onChange={async (next) =>
                    canInput('model') &&
                    decision.send(draft, 'draft_developer_preference_set', {
                      integrationId: next?.integrationId ?? null,
                      model: next?.model ?? null,
                    })
                  }
                />
              )}
            </DraftContractCard>
          </DraftSummary>
        </div>
        {talkOpen && (
          <aside className={s.aside} aria-label={tr('契约讨论侧栏', 'Contract discussion')}>
            <DraftDiscussion
              messages={draft.messages}
              text={input?.kind === 'message' ? input.value : ''}
              onText={(value) => edit('message', value)}
              sending={decision.pending && input?.kind === 'message'}
              disabled={!canInput('message')}
              onSend={(text) => {
                if (canInput('message')) void decision.send(draft, 'draft_message_send', { text });
              }}
            />
          </aside>
        )}
      </div>
      <div ref={actionBar} className={s.bar} data-testid="draft-action-bar">
        {outcome}
        <div className={s.barIn}>
          <div className={s.reasons} role="status">
            {!writable ? (
              tr(
                '当前状态、会话或版本不允许修改草稿。',
                'This state, session or revision does not allow edits.',
              )
            ) : repairProblem ? (
              <span>{repairProblem}</span>
            ) : stale ? (
              tr('草稿已变化，先核对差异。', 'Review draft changes first.')
            ) : input ? (
              manualEditOpen ? (
                tr('请先保存或取消编辑', 'Save or cancel your edits first')
              ) : input.kind === 'message' ? (
                tr('请先发送或清空补充内容', 'Send or clear your message first')
              ) : input.kind === 'answer' ? (
                tr('请先确认选择', 'Confirm your choice first')
              ) : (
                tr('请应用或取消自定义模型', 'Apply or cancel the custom model')
              )
            ) : investigating ? (
              tr(
                '正在只读调查，可以停止并手工填写。',
                'Inspecting read-only. Stop to edit manually.',
              )
            ) : (
              <>
                {!complete && (
                  <span>
                    {tr('启动预检不完整，请保留草稿。', 'Preflight incomplete. Keep the draft.')}
                  </span>
                )}
                {reasons.map((r, i) => (
                  <span key={i}>
                    {r.text}
                    {r.link && repairArea(r.link, project.id) && (
                      <a
                        className={s.reasonLink}
                        href={r.link}
                        data-inline-link=""
                        onClick={(e) => {
                          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                          e.preventDefault();
                          navigate(r.link!);
                        }}
                      >
                        {defaultLinkLabel(r, locale)}
                      </a>
                    )}
                  </span>
                ))}
                {recommendation && canStart('defaults') && (
                  <span>
                    {tr('按默认启动将采用并记录', 'Start with defaults will apply and record')} ·{' '}
                    {optionLabel(recommendation)}
                  </span>
                )}
              </>
            )}
          </div>
          <div className={s.barActs}>
            <button type="button" className={b.ghost} onClick={onBack} disabled={busy}>
              {tr('保留草稿', 'Keep draft')}
            </button>
            {repair ? (
              original && (
                <a
                  className={cx(b.secondary, b.link)}
                  href={original}
                  onClick={(event) => {
                    if (
                      !onNavigate ||
                      event.metaKey ||
                      event.ctrlKey ||
                      event.shiftKey ||
                      event.button !== 0
                    )
                      return;
                    event.preventDefault();
                    onNavigate(original);
                  }}
                >
                  {link?.reportVersion
                    ? tr('返回原报告', 'Back to report')
                    : tr('返回原检查', 'Back to inspection')}
                </a>
              )
            ) : (
              <button
                type="button"
                className={b.secondary}
                aria-expanded={talkOpen}
                disabled={!talkOpen && !canInput('message')}
                onClick={() => setTalkOpen((v) => !v)}
              >
                {tr('调整契约', 'Adjust Contract')}
                {input?.kind === 'message' && !talkOpen ? ' •' : ''}
              </button>
            )}
            {recommendation && (
              <button
                type="button"
                className={b.secondary}
                disabled={!canStart('defaults')}
                onClick={() => void decision.send(draft, 'tasks_draft_start', { mode: 'defaults' })}
              >
                {tr('按默认启动', 'Start with Defaults')}
              </button>
            )}
            <button
              type="button"
              className={b.primary}
              disabled={!canStart('confirm')}
              onClick={confirmStart}
            >
              {repair
                ? tr('确认并启动修复', 'Confirm and start repair')
                : tr('确认并启动', 'Confirm & Start')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

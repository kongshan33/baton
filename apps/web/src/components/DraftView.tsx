import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { cx } from '../cx';
import { useAction } from '../hooks/useAction';
import { useBatonReaction } from '../hooks/useBatonReaction';
import { tr as trStatic, useI18n, type Locale } from '../i18n';
import b from '../styles/button.module.css';
import type {
  AcceptanceVerify,
  DraftViewData,
  IntegrationModelsView,
  ProjectView,
  RiskLevel,
  StartAvailabilityReason,
  StartAvailabilityView,
} from '../types';
import { ActionButton } from './ActionButton';
import { DeveloperModelSelector, type DeveloperPreferenceValue } from './DeveloperModelSelector';
import { DraftContractCard, type ManualEditPayload } from './DraftContractCard';
import { DraftDiscussion } from './DraftDiscussion';
import { DraftQuestionCard } from './DraftQuestionCard';
import { Mascot } from './Mascot';
import { ErrorLine } from './Message';
import s from './DraftView.module.css';
import p from '../styles/page.module.css';
import { Skeleton } from './Skeleton';

interface Props {
  taskId: string;
  project: ProjectView;
  onBack: () => void;
  onStarted: (taskId: string) => void;
  justCreated?: boolean;
  onNavigate?: (href: string) => void;
}

function defaultLinkLabel(reason: StartAvailabilityReason, locale: Locale): string {
  if (reason.code === 'check_set_missing' || reason.code === 'check_set_proposal_open')
    return trStatic('检查设置', 'Check settings', locale);
  if (reason.code === 'git_identity_missing') return trStatic('Git 身份', 'Git identity', locale);
  if (reason.code.includes('agent') || reason.code.includes('integration'))
    return trStatic('Agent 页', 'Agents page', locale);
  return trStatic('前往处理', 'Resolve', locale);
}

/**
 * Full Task Formation / Draft View (Tasks 29.2 & 37.4 draft part).
 */
export function DraftView({ taskId, project, onBack, onStarted, onNavigate, justCreated }: Props) {
  const { event, play } = useBatonReaction();
  const { locale, tr } = useI18n();
  const client = useQueryClient();
  const [talkOpen, setTalkOpen] = useState(false);
  const [manualEditOpen, setManualEditOpen] = useState(false);
  const [answerError, setAnswerError] = useState<string | null>(null);
  const [discussError, setDiscussError] = useState<string | null>(null);
  const [answering, setAnswering] = useState(false);
  const [sendingMsg, setSendingMsg] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const [retryingAutoDraft, setRetryingAutoDraft] = useState(false);
  const [retryAutoDraftError, setRetryAutoDraftError] = useState<string | null>(null);
  const autoOpenedForTask = useRef<string | null>(null);
  const actionBar = useRef<HTMLDivElement>(null);

  const draftQuery = useQuery({
    queryKey: ['draft', taskId],
    queryFn: () => api<DraftViewData>('draft_get', { taskId }),
    refetchInterval: (query) =>
      query.state.data?.coordinatorProgress?.status === 'running' ? 1000 : false,
  });

  const modelsQuery = useQuery({
    queryKey: ['integration-models', project.id],
    queryFn: () =>
      api<{ integrations?: IntegrationModelsView[] } | IntegrationModelsView[]>(
        'integration_models_list',
        { projectId: project.id },
      ),
  });

  const refreshDraft = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ['draft', taskId] }),
      client.invalidateQueries({ queryKey: ['today', project.id] }),
      client.invalidateQueries({ queryKey: ['needs-you'] }),
    ]);

  const discard = useAction(
    async () => {
      await api('tasks_cancel', { taskId, expectedStatus: 'DRAFT' });
    },
    {
      onSuccess: () => {
        void refreshDraft();
        onBack();
      },
    },
  );
  const stopInvestigation = useAction(async () => {
    await api('draft_investigate_stop', { taskId });
    await refreshDraft();
  });

  const startConfirm = useAction(
    async () => {
      await api('tasks_draft_start', { taskId, mode: 'confirm' });
    },
    {
      onSuccess: () => {
        void refreshDraft();
        onStarted(taskId);
      },
    },
  );

  const startDefaults = useAction(
    async () => {
      await api('tasks_draft_start', { taskId, mode: 'defaults' });
    },
    {
      onSuccess: () => {
        void refreshDraft();
        onStarted(taskId);
      },
    },
  );

  const draft = draftQuery.data ?? null;

  useEffect(() => {
    if (!draft) return;
    if (autoOpenedForTask.current === draft.task.id) return;
    if (
      (draft.coordinatorProgress?.status === 'unavailable' ||
        draft.coordinatorProgress?.status === 'idle') &&
      !draft.task.scope.trim() &&
      draft.task.acceptance.length === 0
    ) {
      autoOpenedForTask.current = draft.task.id;
      setManualEditOpen(true);
    }
  }, [draft]);
  const integrations: IntegrationModelsView[] = Array.isArray(modelsQuery.data)
    ? modelsQuery.data
    : (modelsQuery.data?.integrations ?? []);

  const availability: StartAvailabilityView = draft?.startAvailability ?? {
    confirm: { available: false, reasons: [] },
    defaults: { available: false, reasons: [] },
  };
  const displayReasons =
    availability.confirm.reasons.length > 0
      ? availability.confirm.reasons
      : availability.defaults.reasons;

  async function handleAnswer(
    questionId: string,
    choice: {
      optionId?: string;
      optionIndex?: number;
      coordinatorDecides?: boolean;
      inferred?: boolean;
    },
  ) {
    setAnswering(true);
    setAnswerError(null);
    try {
      if (choice.inferred) {
        await api('draft_inferred_confirm', {
          taskId,
          questionId,
          optionIndex: choice.optionIndex,
        });
      } else
        await api('draft_answer', {
          taskId,
          questionId,
          optionId: choice.coordinatorDecides
            ? 'coordinator_decides'
            : (choice.optionId ?? String(choice.optionIndex ?? 0)),
        });
      play('hop');
      await refreshDraft();
    } catch (e) {
      setAnswerError(
        e instanceof Error ? e.message : tr('提交答复失败', 'Failed to submit answer'),
      );
    } finally {
      setAnswering(false);
    }
  }

  async function handleAcceptSuggestion(suggestionId: string) {
    setEditing(true);
    setEditError(null);
    try {
      await api('draft_suggestion_accept', { taskId, suggestionId });
      await refreshDraft();
    } catch (e) {
      setEditError(
        e instanceof Error ? e.message : tr('接受建议失败', 'Failed to accept suggestion'),
      );
    } finally {
      setEditing(false);
    }
  }

  async function handleManualEdit(patch: ManualEditPayload) {
    setEditing(true);
    setEditError(null);
    try {
      await api('draft_edit', { taskId, ...patch });
      setManualEditOpen(false);
      await refreshDraft();
    } catch (e) {
      setEditError(e instanceof Error ? e.message : tr('保存契约失败', 'Failed to save contract'));
    } finally {
      setEditing(false);
    }
  }

  async function handleConfirmInvariant(invariantId: string, confirmed: boolean) {
    setEditing(true);
    setEditError(null);
    try {
      if (confirmed) {
        await api('draft_invariant_confirm', { taskId, invariantId });
      } else {
        const nextInvariants = (draft?.invariants ?? []).map((inv) =>
          inv.id === invariantId ? { ...inv, confirmedBy: undefined } : inv,
        );
        await api('draft_edit', { taskId, invariants: nextInvariants });
      }
      await refreshDraft();
    } catch (e) {
      setEditError(
        e instanceof Error
          ? e.message
          : tr('更新不变量确认状态失败', 'Failed to update invariant confirmation'),
      );
    } finally {
      setEditing(false);
    }
  }

  async function handleUpdateRiskLevel(riskLevel: RiskLevel) {
    setEditing(true);
    setEditError(null);
    try {
      await api('draft_edit', { taskId, riskLevel });
      await refreshDraft();
    } catch (e) {
      setEditError(
        e instanceof Error ? e.message : tr('更新风险等级失败', 'Failed to update risk level'),
      );
    } finally {
      setEditing(false);
    }
  }

  async function handleUpdateAcceptanceVerify(acceptanceId: string, verify: AcceptanceVerify) {
    setEditing(true);
    setEditError(null);
    try {
      const current =
        draft?.acceptanceItems && draft.acceptanceItems.length > 0
          ? draft.acceptanceItems
          : (draft?.task.acceptance ?? []).map((text, idx) => ({
              id: `AC-${idx + 1}`,
              text,
              verify: { kind: 'command' as const, checkId: 'default' },
            }));
      const nextItems = current.map((ac) => (ac.id === acceptanceId ? { ...ac, verify } : ac));
      await api('draft_edit', { taskId, acceptanceItems: nextItems });
      await refreshDraft();
    } catch (e) {
      setEditError(
        e instanceof Error
          ? e.message
          : tr('更新验收验证方式失败', 'Failed to update acceptance verification method'),
      );
    } finally {
      setEditing(false);
    }
  }

  async function handleDevPrefChange(next: DeveloperPreferenceValue | null) {
    await api('draft_developer_preference_set', {
      taskId,
      integrationId: next ? next.integrationId : null,
      model: next ? (next.model ?? null) : null,
    });
    await refreshDraft();
  }

  async function handleRetryAutoDraft() {
    setRetryingAutoDraft(true);
    setRetryAutoDraftError(null);
    try {
      await api('draft_investigate_retry', { taskId });
      await Promise.all([
        client.invalidateQueries({ queryKey: ['draft', taskId] }),
        client.invalidateQueries({ queryKey: ['today', project.id] }),
      ]);
    } catch (e) {
      setRetryAutoDraftError(
        e instanceof Error ? e.message : tr('重试自动整理失败', 'Failed to retry auto-drafting'),
      );
    } finally {
      setRetryingAutoDraft(false);
    }
  }

  async function handleSendMessage(text: string) {
    setSendingMsg(true);
    setDiscussError(null);
    try {
      await api('draft_message_send', { taskId, text });
      await refreshDraft();
    } catch (e) {
      setDiscussError(
        e instanceof Error ? e.message : tr('发送消息失败', 'Failed to send message'),
      );
    } finally {
      setSendingMsg(false);
    }
  }

  const agentsHref = '/?' + new URLSearchParams({ project: project.id, view: 'agents' });

  return (
    <div className={s.page} data-testid="draft-view">
      <div className={s.topRow}>
        <button type="button" className={p.back} onClick={onBack}>
          {tr('← 今天', '← Today')}
        </button>
        <div className={s.topActs}>
          {draft?.task.status === 'DRAFT' && (
            <ActionButton
              type="button"
              variant="ghost"
              state={discard.state}
              error={discard.error}
              onClick={() => void discard.run()}
            >
              {tr('丢弃草稿', 'Discard draft')}
            </ActionButton>
          )}
          {draft?.coordinatorProgress?.status === 'running' && (
            <ActionButton
              type="button"
              variant="ghost"
              state={stopInvestigation.state}
              error={stopInvestigation.error}
              onClick={() => void stopInvestigation.run()}
            >
              {tr('停止自动整理', 'Stop auto-drafting')}
            </ActionButton>
          )}
        </div>
      </div>
      <section className={p.intro}>
        <Mascot
          mood={availability.confirm.available ? 'idle' : 'need'}
          reaction={justCreated ? 'hop' : event?.reaction}
        />
        <div className={p.bubble} aria-live="polite">
          {draft?.openQuestion
            ? tr(
                '先把下面这个关键问题定下来，确认无误后再启动。',
                'Resolve the key question below first, then confirm and start.',
              )
            : manualEditOpen
              ? tr(
                  '填写目标、范围和验收条件，然后保存契约字段。',
                  'Enter the goal, scope, and acceptance criteria, then save the contract fields.',
                )
              : availability.confirm.available
                ? tr(
                    '契约已就绪，确认后即可启动任务。',
                    'The contract is ready. Confirm to start the task.',
                  )
                : tr(
                    '正在整理契约，你可以查看下方字段或补充细节。',
                    'Drafting the contract. You can inspect fields below or add details.',
                  )}
        </div>
      </section>

      <ErrorLine text={draftQuery.error?.message ?? editError} />

      {draftQuery.isLoading && <Skeleton label={tr('正在读取草稿…', 'Loading draft…')} />}

      {draft && (
        <>
          <div
            className={cx(s.layout, !talkOpen && s.layoutSingle)}
            onFocus={(event) => {
              // The sticky bar wraps when actions or blocking reasons span multiple lines.
              const bar = actionBar.current;
              if (!bar || !event.target.matches(':focus-visible')) return;
              const bottom = event.target.getBoundingClientRect().bottom;
              const overlap = bottom + 8 - bar.getBoundingClientRect().top;
              if (bar.offsetHeight && overlap > 0) window.scrollBy(0, Math.ceil(overlap));
            }}
          >
            <div className={s.primary}>
              <DraftQuestionCard
                question={draft.openQuestion}
                inferredAnswer={draft.inferredAnswer}
                progress={draft.coordinatorProgress}
                answering={answering}
                answerError={answerError}
                retrying={retryingAutoDraft}
                retryError={retryAutoDraftError}
                agentsHref={agentsHref}
                onAnswer={(qid, choice) => void handleAnswer(qid, choice)}
                onManualEdit={() => setManualEditOpen(true)}
                onRetryAutoDraft={() => void handleRetryAutoDraft()}
                onNavigate={onNavigate}
              />

              <DraftContractCard
                draft={draft}
                manualEditOpen={manualEditOpen}
                canLaunch={availability.confirm.available}
                busy={editing}
                onToggleManualEdit={() => setManualEditOpen((v) => !v)}
                onSaveManualEdit={handleManualEdit}
                onAcceptSuggestion={handleAcceptSuggestion}
                onConfirmInvariant={handleConfirmInvariant}
                onUpdateRiskLevel={handleUpdateRiskLevel}
                onUpdateAcceptanceVerify={handleUpdateAcceptanceVerify}
              >
                <DeveloperModelSelector
                  preference={draft.developerPreference}
                  integrations={integrations}
                  locked={draft.task.status !== 'DRAFT'}
                  agentsHref={agentsHref}
                  onChange={handleDevPrefChange}
                />
              </DraftContractCard>
            </div>
            {talkOpen && (
              <aside className={s.aside} aria-label={tr('契约讨论侧栏', 'Contract discussion')}>
                <DraftDiscussion
                  open={talkOpen}
                  messages={draft.messages}
                  sending={sendingMsg}
                  error={discussError}
                  onSend={handleSendMessage}
                />
              </aside>
            )}
          </div>

          <div ref={actionBar} className={s.bar} data-testid="draft-action-bar">
            <div className={s.barIn}>
              <div className={s.reasons} role="status">
                {manualEditOpen && availability.confirm.available ? (
                  tr('请先保存或取消编辑', 'Save or cancel your edits first')
                ) : availability.confirm.available ? null : displayReasons.length > 0 ? (
                  displayReasons.map((r, i) => (
                    <span key={i}>
                      {r.text}
                      {r.link && (
                        <a
                          className={s.reasonLink}
                          href={r.link}
                          onClick={
                            onNavigate
                              ? (e) => {
                                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0)
                                    return;
                                  e.preventDefault();
                                  onNavigate(r.link!);
                                }
                              : undefined
                          }
                        >
                          {defaultLinkLabel(r, locale)}
                        </a>
                      )}
                    </span>
                  ))
                ) : (
                  <span>
                    {tr(
                      '请补全契约或确认问题后再启动。',
                      'Complete the contract or resolve open questions before starting.',
                    )}
                  </span>
                )}
              </div>

              <div className={s.barActs}>
                <button
                  type="button"
                  className={b.ghost}
                  aria-expanded={talkOpen}
                  onClick={() => setTalkOpen((v) => !v)}
                >
                  {tr('调整契约', 'Adjust Contract')}
                </button>
                <ActionButton
                  type="button"
                  variant="ghost"
                  state={startDefaults.state}
                  error={startDefaults.error}
                  timedOut={startDefaults.timedOut}
                  disabled={manualEditOpen || !availability.defaults.available}
                  pendingLabel={tr('启动中…', 'Starting…')}
                  onClick={() => void startDefaults.run()}
                >
                  {tr('按默认启动', 'Start with Defaults')}
                </ActionButton>
                <ActionButton
                  type="button"
                  variant="primary"
                  state={startConfirm.state}
                  error={startConfirm.error}
                  timedOut={startConfirm.timedOut}
                  disabled={manualEditOpen || !availability.confirm.available}
                  pendingLabel={tr('启动中…', 'Starting…')}
                  onClick={() => void startConfirm.run()}
                >
                  {tr('确认并启动', 'Confirm & Start')}
                </ActionButton>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

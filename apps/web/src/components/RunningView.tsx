import { AttemptBudget, AttemptExtension, type BudgetDetail } from './AttemptBudget';
import { needHref } from '../model';
import { readConsolePage, type ConsolePage } from '../navigate';
import {
  authorizationRequest,
  AuthorizationFocus,
  HumanAcceptanceNeedCard,
  GenericNeedCard,
} from './RunningRequests';
import { ReviewSplit } from './ReviewSplit';
import { ResolveSession } from './ResolveSession';
import { TaskRouting } from './TaskRouting';
import { waitLabel } from './routingLabels';
import { useReviewRetry, type ReviewRetryOffer } from './ReviewRetry';
import { ExecutionStatus, isExecuting, reviewTimeoutLabel } from './ExecutionStatus';
import { TaskStopProgress, useTaskStop } from './TaskStop';
import { DeliveryQuality } from './DeliveryQuality';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useBatonReaction } from '../hooks/useBatonReaction';
import { Mascot } from './Mascot';
import { api, ApiError } from '../api';
import { cx } from '../cx';
import { useAction } from '../hooks/useAction';
import { useI18n } from '../i18n';
import a from '../styles/alert.module.css';
import b from '../styles/button.module.css';
import type {
  ReviewSplitView,
  ExecutionView,
  NeedsYouItem,
  IntegrationModelsView,
  Phase,
  ProjectView,
  QueueWait,
  Status,
  Task,
  TodayProcessing,
  TaskStageProgress,
  TaskJournalEntry,
  TaskVerification,
  TaskAuthorizationCheck,
} from '../types';
import { ActionButton } from './ActionButton';
import {
  CircuitBreakWaiverView,
  waiverContext,
  type DependencyApprovalContext,
} from './CircuitBreakWaiverView';
import { CloseIcon } from './CloseIcon';
import { closeOnBackdropClick } from './dialogUtils';
import { ErrorLine } from './Message';
import f from '../styles/form.module.css';
import s from './RunningView.module.css';
import d from './Dialog.module.css';
import {
  TaskDetail,
  TaskReadState,
  TaskFocus,
  DetailMeta,
  DetailSection,
  DetailFold,
  DetailSplit,
  DetailBranch,
  DetailCode,
  DetailCopy,
  DetailIcon,
  InlinePanel,
  type DetailTab,
  type DetailIconName,
} from './TaskDetail';
import { CodeBlock } from './CodeBlock';
import { TaskSteps, TaskJournal, type JournalTarget, type JournalPhase } from './TaskJournal';
import {
  CheckList,
  RunningCriteria,
  RunningChecks,
  RunningGates,
  taskCriteria,
  currentVerification,
} from './RunningEvidence';
import t from './TaskDetail.module.css';

export const REVISION_VOID_NOTICE = '如果你确认前任务就完成了，这份修改会作废';
export const REVISION_STOP_IN_PROGRESS_MESSAGE =
  '停止请求已发出、无法撤回；修订应用后，可以再发起一次新的契约修改来改回';

export interface RunningRoutingDecision {
  id: string;
  phase: Phase | string;
  chosen: string | null;
  effectiveModel?: string | null;
  requestedPreference?: { integrationId: string; model?: string | null } | null;
  deviatedFromUserChoice?: boolean;
  deviationReason?: string | null;
  candidates?: Array<{
    integrationId: string;
    selected?: boolean;
    rejected?: string[];
    missing?: string[];
    reason?: string | null;
  }>;
  createdAt?: number;
}

export interface RunningGateCheck {
  id: string;
  gateLevel: 'GATE_1_BOUNDARY' | 'GATE_2_SEMANTIC' | 'GATE_3_SANDBOX_TEST';
  ruleId: string;
  status: 'PASS' | 'FAIL' | 'WARN' | 'SKIPPED' | 'ERROR' | 'ESCALATE' | 'WAIVED';
  blocking?: boolean;
  summary: string;
  errorKind?: 'env' | 'cache_missing' | 'timeout' | 'sandbox';
  offending?: Array<{ file: string; line?: number; hunkHash: string }>;
}

export interface RunningRepairRouting {
  round: number;
  action:
    | 'RESUME_SAME_DEVELOPER'
    | 'REBUILD_SAME_HARNESS'
    | 'SWITCH_HETEROGENEOUS_DEVELOPER'
    | 'CIRCUIT_BREAK';
  reason: string;
  targetHarness?: string;
  excludedHarnesses?: string[];
}

export interface RunningCheckpoint {
  taskId: string;
  n: number;
  kind: 'turn' | 'attempt' | 'pre_rollback';
  attemptId?: string | null;
  runId?: string | null;
  tree?: string | null;
  commit: string | null;
  status: 'pending' | 'ok' | 'missing' | 'deleted';
  reason?: string | null;
  createdAt: number;
}

export interface RevisionPreviewData {
  revision: {
    id: string;
    taskId: string;
    state: 'pending' | 'applying' | 'applied' | 'cancelled' | 'voided';
    stopStatus?: 'requested' | 'confirmed' | 'timed_out' | null;
    baseSpecVersion: number;
    appliedSpecVersion?: number | null;
  };
  preview: {
    revisionId: string;
    taskId: string;
    state: string;
    voidNotice: string;
    specVersion: { from: number; to: number };
    fieldDiff: {
      goal?: { from: string; to: string };
      scopePaths?: { from: string[]; to: string[]; added: string[]; removed: string[] };
      acceptance?: { from: string[]; to: string[] };
    };
    ineligibleEvidence: {
      checkRunIds: string[];
      reviewIds: string[];
      approvalIds: string[];
    };
    requiresStop: boolean;
  };
  previewDigest: string;
}

export interface RunningTaskDetail extends BudgetDetail {
  progress?: TaskStageProgress;
  journal?: TaskJournalEntry[];
  verification?: TaskVerification;
  authorizationCheck?: TaskAuthorizationCheck;
  activity?: Array<{ at: number; label: string }>;
  reviewSplit?: ReviewSplitView;
  execution?: ExecutionView | null;
  reviewTimeoutRetries?: number;
  reviewRetry?: ReviewRetryOffer;
  queueWait?: QueueWait | null;
  candidateRisk?: { tier: 'docs' | 'standard' | 'high'; sensitivePaths: string[] };
  task: Task;
  branch?: string | null;
  baseCommit?: string | null;
  requests: Array<{
    id: string;
    taskId: string;
    question: string;
    answer: string | null;
    status: 'open' | 'answered' | 'superseded';
    specVersion: number;
    kind?: string;
    lockfileHash?: string | null;
    options?: string[];
    meta?: Record<string, unknown>;
  }>;
  attempts: Array<{
    runId: string;
    phase: Phase | string;
    status: string;
    driver: { name: string; version: string; provider: string | null; model: string | null };
    failureKind?: string;
    error?: string | null;
  }>;
  candidates: Array<{
    id: string;
    base?: string;
    createdAt?: number;
    purpose?: 'baseline' | 'implementation';
    kind?: 'replay';
    tree?: string;
    specVersion?: number;
    excluded_generated?: string[];
    scopeViolations?: string[];
  }>;
  routingDecisions?: RunningRoutingDecision[];
  gateChecks?: RunningGateCheck[];
  repairRouting?: RunningRepairRouting[];
  developerHistory?: Array<{
    integrationId: string;
    runId: string;
    failureKind: string;
    replacedBy: string;
    at: number;
  }>;
  authorTests?: {
    enabled: boolean;
    status: 'pending' | 'running' | 'red_verified' | 'locked' | 'failed';
    summary?: string;
  } | null;
  activeRevision?: RevisionPreviewData | null;
  dependencyApproval?: DependencyApprovalContext | null;
  humanAcceptance?: {
    required: boolean;
    candidateId: string | null;
    approved: boolean;
  } | null;
}

export interface RunningViewProps {
  reconnect?: () => void;
  actorId?: string;
  taskId: string;
  processing?: TodayProcessing | null;
  project: ProjectView;
  onBack: () => void;
  backText?: string;
  backLabel?: string;
  onOpenReport?: (taskId: string) => void;
  onRedirectToReport?: (taskId: string) => void;
  routingItem?: NeedsYouItem;
  owner?: boolean;
  userConsole?: boolean;
  manage?: boolean;
  requestItems?: NeedsYouItem[];
  returnId?: string;
  navigate?: (page: ConsolePage) => void;
  onOpenAgents?: () => void;
}

const STATUS_LABEL: Record<Status, { text: string; en: string }> = {
  DRAFT: { text: '草稿', en: 'Draft' },
  QUEUED: { text: '排队中', en: 'Queued' },
  RUNNING: { text: '进行中', en: 'Running' },
  WAITING_INPUT: { text: '等你确认', en: 'Needs you' },
  PAUSED: { text: '已暂停', en: 'Paused' },
  RECOVERING: { text: '恢复中', en: 'Recovering' },
  DONE: { text: '已通过门禁', en: 'Gate passed' },
  FAILED: { text: '已失败', en: 'Failed' },
  CANCELLED: { text: '已取消', en: 'Cancelled' },
};

const PHASE_LABEL: Record<string, { zh: string; en: string }> = {
  PLAN: { zh: '整理', en: 'Plan' },
  AUTHOR_TESTS: { zh: '先红测试', en: 'Red Tests' },
  IMPLEMENT: { zh: '开发', en: 'Implement' },
  VERIFY: { zh: '检查', en: 'Verify' },
  REVIEW: { zh: '审查', en: 'Review' },
  REPAIR: { zh: '修复', en: 'Repair' },
  FINALIZE: { zh: '门禁', en: 'Finalize' },
};

const CHECKPOINT_KIND_LABEL: Record<RunningCheckpoint['kind'], { zh: string; en: string }> = {
  turn: { zh: '回合', en: 'Turn' },
  attempt: { zh: '执行', en: 'Attempt' },
  pre_rollback: { zh: '回滚前快照', en: 'Pre-rollback' },
};

function formatTime(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

type RunningRequestItem = RunningTaskDetail['requests'][number];

const SPECIALIZED_REQUEST_KINDS = new Set([
  'scope_violation',
  'circuit_broken',
  'dependency_cache_missing',
  'invalid_model',
]);

function isAcceptanceRequest(r: RunningRequestItem): boolean {
  return r.kind === 'acceptance' || r.kind === 'human_acceptance';
}

export function isPendingHumanAcceptanceDetail(
  detail: Partial<RunningTaskDetail> | null | undefined,
  taskId: string,
): boolean {
  const task = detail?.task;
  if (!task || task.id !== taskId) return false;
  if (task.status !== 'WAITING_INPUT' || task.phase !== 'FINALIZE') return false;
  if (task.stopRequested || task.activeRun || isExecuting(detail.execution)) return false;
  if (detail.activeRevision || detail.dependencyApproval) return false;
  if (detail.reviewSplit && !detail.reviewSplit.children) {
    return false;
  }
  const acceptance = detail.humanAcceptance;
  if (!acceptance?.required || acceptance.approved || !acceptance.candidateId) return false;
  const latestCandidate = detail.candidates?.at(-1);
  if (latestCandidate && latestCandidate.id !== acceptance.candidateId) return false;
  const open = (detail.requests ?? []).filter(
    (r) => r.status === 'open' && r.taskId === taskId && r.specVersion === task.specVersion,
  );
  const matchingAcceptance = open.find(
    (r) =>
      isAcceptanceRequest(r) &&
      (!r.question ||
        r.question === 'Human acceptance required for candidate ' + acceptance.candidateId),
  );
  if (!matchingAcceptance) return false;
  return open.every((r) => r.id === matchingAcceptance.id);
}

function RevisionDrawerDialog({
  label,
  locked,
  onClose,
  children,
}: {
  label: string;
  locked: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const trigger = document.activeElement;
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => {
      if (dialog?.open) dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) {
        trigger.focus({ preventScroll: true });
      }
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={d.drawer}
      aria-label={label}
      data-testid="revision-panel"
      onCancel={(event) => {
        event.preventDefault();
        if (!locked) onClose();
      }}
      onClick={(event) => {
        if (!locked) closeOnBackdropClick(event, onClose);
      }}
    >
      {children}
    </dialog>
  );
}

function CancelTaskDialog({
  task,
  onClose,
  onConfirm,
}: {
  task: Task;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { tr } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className={cx(f.surface, d.dialog, s.cancelDialog)}
      aria-labelledby={heading}
      onClose={onClose}
      onClick={(event) => closeOnBackdropClick(event, () => ref.current?.close())}
    >
      <div className={s.cancelTitle}>
        <span className={s.cancelHead}>
          <span className={s.cancelIcon} aria-hidden="true">
            <DetailIcon name="stop" size={18} tone="bad" />
          </span>
          <h2 className={d.heading} id={heading}>
            {tr('请求取消任务？', 'Request task cancellation?')}
          </h2>
        </span>
        <button
          className={b.icon}
          type="button"
          aria-label={tr('关闭', 'Close')}
          onClick={() => ref.current?.close()}
        >
          <CloseIcon />
        </button>
      </div>
      <p>{task.title || task.goal}</p>
      <p className={s.subNote}>
        {tr(
          '受理后仍须等待所有执行者停止写入。',
          'After acceptance, all executors must still confirm they have stopped writing.',
        )}
      </p>
      <div className={s.cancelActions}>
        <button type="button" className={b.secondary} onClick={() => ref.current?.close()}>
          {tr('不取消', 'Keep running')}
        </button>
        <button type="button" className={b.danger} onClick={onConfirm}>
          {tr('确定取消', 'Confirm cancel')}
        </button>
      </div>
    </dialog>
  );
}

/** Never substitute the authorized scope or a baseline for a diff of the frozen candidate. */
function CandidateDiff({
  projectId,
  taskId,
  candidate,
  initiallyOpen,
  basePath,
}: {
  projectId: string;
  taskId: string;
  initiallyOpen: boolean;
  candidate: RunningTaskDetail['candidates'][number];
  basePath?: string | null;
}) {
  const { tr } = useI18n();
  const [open, setOpen] = useState(initiallyOpen);
  const { id, base, tree } = candidate;
  const diff = useQuery({
    queryKey: ['candidate-diff', projectId, taskId, id, base, tree],
    queryFn: ({ signal }) =>
      api<{ diff: string }>(
        'checkpoint_diff',
        { taskId, fromCommit: base, toCommit: tree },
        signal,
      ),
    gcTime: 0,
    enabled: open,
    retry: false,
  });
  return (
    <details className={t.row} open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className={t.summary}>
        <DetailIcon name="layers" tone="sub" />
        <span className={t.grow}>{tr('查看本次改动', 'View changes')}</span>
        <DetailCode>{id.slice(0, 12)}</DetailCode>
        <span className={t.chev}>
          <DetailIcon name="next" size={14} />
        </span>
      </summary>
      <div className={t.fold}>
        <code>
          {base} → {tree}
        </code>
        {open &&
          (diff.error || (!diff.isPending && !diff.data?.diff) ? (
            <p className={s.subNote}>
              {tr(
                '未取得候选差异，请核对检查点。',
                'Candidate diff unavailable. Review the checkpoints.',
              )}
            </p>
          ) : diff.isPending ? (
            <p role="status">{tr('正在读取差异…', 'Loading diff…')}</p>
          ) : (
            <CodeBlock
              code={diff.data?.diff ?? ''}
              diff
              basePath={basePath}
              label={base && tree ? `${base.slice(0, 8)} → ${tree.slice(0, 8)}` : undefined}
            />
          ))}
      </div>
    </details>
  );
}

export function RunningView(props: RunningViewProps) {
  // An open confirmation or write callback belongs to just one console and task.
  const key = JSON.stringify([
    props.actorId,
    props.project.id,
    props.taskId,
    props.owner,
    props.userConsole,
  ]);
  return <RunningTask key={key} {...props} />;
}

function RunningTask({
  actorId,
  reconnect,
  taskId,
  processing,
  project,
  onBack,
  backText,
  backLabel,
  onOpenReport,
  onRedirectToReport,
  onOpenAgents,
  routingItem,
  owner = false,
  userConsole = false,
  manage = false,
  requestItems,
  returnId,
  navigate,
}: RunningViewProps) {
  const { locale, tr } = useI18n();
  const client = useQueryClient();

  const reviewRetry = useReviewRetry(taskId, project.id);
  const detailQuery = useQuery({
    queryKey: ['task-detail', taskId, project.id],
    queryFn: ({ signal }) => api<RunningTaskDetail>('tasks_get', { taskId }, signal),
    gcTime: 0,
    // A slot in a different project can be released without emitting a local task event.
    refetchInterval: (query) => {
      const t = query.state.data?.task;
      return t?.status === 'RUNNING' ||
        t?.status === 'RECOVERING' ||
        t?.status === 'QUEUED' ||
        t?.stopRequested === 'cancel' ||
        routingItem ||
        isExecuting(query.state.data?.execution)
        ? 2000
        : false;
    },
  });

  const checkpointsQuery = useQuery({
    queryKey: ['checkpoints', taskId, project.id],
    gcTime: 0,
    queryFn: async ({ signal }) => {
      try {
        return await api<RunningCheckpoint[]>('checkpoint_list', { taskId }, signal);
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return [];
        throw e;
      }
    },
  });

  const detail =
    !detailQuery.error && detailQuery.isFetchedAfterMount ? (detailQuery.data ?? null) : null;
  const task = detail?.task ?? null;
  const { event, play } = useBatonReaction();
  const previousStatus = useRef<Status | undefined>(undefined);
  const status =
    detailQuery.isError || (task?.status === 'DONE' && isExecuting(detail?.execution))
      ? undefined
      : task?.status;
  useEffect(() => {
    if (previousStatus.current && previousStatus.current !== 'DONE' && status === 'DONE') {
      play('celebrate');
    }
    previousStatus.current = status;
  }, [status, play]);

  const originRequestId = routingItem?.requestId ?? routingItem?.retry?.requestId;
  const originRequest = detail?.requests.find(
    (r) =>
      r.id === originRequestId &&
      (r.status === 'open' ||
        (r.status === 'answered' && detail.reviewSplit?.requestId === r.id)) &&
      r.taskId === taskId &&
      r.specVersion === task?.specVersion &&
      routingItem?.projectId === project.id &&
      routingItem.taskId === taskId &&
      (!routingItem.retry || routingItem.retry.requestId === r.id),
  );
  const invalidModelRequest = (originRequest ? [originRequest] : detail?.requests)?.find(
    (r) =>
      r.status === 'open' &&
      (r.kind === 'invalid_model' || r.meta?.failureKind === 'invalid_model'),
  );
  const isInvalidModel = Boolean(
    task?.status === 'WAITING_INPUT' &&
      (invalidModelRequest ||
        (!originRequestId &&
          (task.error?.includes('invalid_model') ||
            detail?.attempts.some((a) => a.failureKind === 'invalid_model')))),
  );

  const modelsQuery = useQuery({
    queryKey: ['integration-models', project.id],
    enabled: isInvalidModel && userConsole && (!originRequestId || !!originRequest),
    queryFn: () =>
      api<{ integrations?: IntegrationModelsView[] } | IntegrationModelsView[]>(
        'integration_models_list',
        { projectId: project.id },
      ),
  });

  const [tab, setTab] = useState<DetailTab>('overview');
  const [phaseFilter, setPhaseFilter] = useState<JournalPhase>();
  const [destination, setDestination] = useState<{
    target: JournalTarget | 'budget' | 'permission' | 'operation';
    index: number;
  }>();
  const [panel, setPanel] = useState<{ id: string; kind: 'pause' | 'overlap' | 'decision' }>();
  function openTab(next: DetailTab) {
    setTab(next);
    setPhaseFilter(undefined);
    setDestination(undefined);
  }
  function historyFor(phase?: JournalPhase) {
    openTab('journal');
    setPhaseFilter(phase);
  }
  function onTarget(target: JournalTarget | 'budget' | 'permission' | 'operation') {
    if (target === 'delivery' && onOpenReport) {
      onOpenReport(taskId);
      return;
    }
    setTab(
      ['contract', 'workspace', 'routing', 'budget', 'checkpoints'].includes(target)
        ? 'info'
        : 'evidence',
    );
    setDestination((old) => ({ target, index: (old?.index ?? 0) + 1 }));
  }
  const target = destination?.target;
  const selectedGroup = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!destination) return;
    const item = selectedGroup.current?.querySelector<HTMLElement>('details[open] > summary');
    item?.focus({ preventScroll: true });
    item?.scrollIntoView?.({ block: 'nearest' });
  }, [destination]);
  const [cancelTarget, setCancelTarget] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // invalid_model model-change state
  const [changeModelOpen, setChangeModelOpen] = useState(false);
  const [selectedIntegration, setSelectedIntegration] = useState('');
  const [selectedModel, setSelectedModel] = useState('');

  // Contract revision dialog/panel state
  const [revOpen, setRevOpen] = useState(false);
  const [revOrigin, setRevOrigin] = useState<'manual' | 'scope_violation'>('manual');
  const [revGoal, setRevGoal] = useState('');
  const [revAddScopes, setRevAddScopes] = useState('');
  const [revRemoveScopes, setRevRemoveScopes] = useState('');
  const [revAddAc, setRevAddAc] = useState('');
  const [revAcChanges, setRevAcChanges] = useState<Record<string, string | null>>({});
  const [revError, setRevError] = useState<string | null>(null);
  const revErrorId = useId();

  // Checkpoint comparison & rollback state
  const [selectedCps, setSelectedCps] = useState<number[]>([]);
  const [diffText, setDiffText] = useState<string | null>(null);
  const [diffLabel, setDiffLabel] = useState<string | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<number | null>(null);

  const refreshAll = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ['task-detail', taskId] }),
      client.invalidateQueries({ queryKey: ['checkpoints', taskId] }),
      client.invalidateQueries({ queryKey: ['today', project.id] }),
      client.invalidateQueries({ queryKey: ['needs-you'] }),
    ]);

  const stop = useTaskStop({
    actorId,
    userConsole,
    projectId: project.id,
    taskId,
    task,
    execution: detail?.execution,
    authorized: userConsole && owner && manage,
    refresh: refreshAll,
  });
  // A prompt may not survive loss of the visible task, operation or grant.
  useEffect(() => {
    setCancelTarget(null);
  }, [stop.version, detail?.execution?.state, processing?.canCancel, processing?.stopPending]);

  const pauseTask = useAction(async () => {
    await api('tasks_pause', { taskId });
    await refreshAll();
  });

  const resumeTaskAction = useAction(async () => {
    await api('tasks_resume', { taskId });
    setStatusMessage(tr('已请求继续任务。', 'Task resume requested.'));
    await refreshAll();
  });

  const rejectScopeAction = useAction(async () => {
    await api('scope_violation_reject', { taskId });
    setStatusMessage(
      tr(
        '已拒绝扩大范围，契约版本保持不变，已通知执行者撤回越界改动。',
        'Scope expansion rejected. Contract version unchanged; executor notified to revert out-of-scope changes.',
      ),
    );
    await refreshAll();
  });

  const recoverDefaultModelAction = useAction(async () => {
    await api('developer_model_recover', { taskId, action: 'use_default' });
    setStatusMessage(
      tr(
        '已改回工具默认模型并重新排队重试。',
        'Reset to tool default model and re-queued for retry.',
      ),
    );
    await refreshAll();
  });

  const recoverChangeModelAction = useAction(async () => {
    const targetIntegration = selectedIntegration || task?.developerPreference?.integrationId || '';
    const trimmedModel = selectedModel.trim();
    await api('developer_model_recover', {
      taskId,
      action: 'change_model',
      integrationId: targetIntegration,
      model: trimmedModel || null,
    });
    setChangeModelOpen(false);
    setStatusMessage(
      tr(
        `已更换开发模型（${targetIntegration}${trimmedModel ? ` / ${trimmedModel}` : ' / 默认'}）并重试。`,
        `Switched developer model (${targetIntegration}${trimmedModel ? ` / ${trimmedModel}` : ' / default'}) and retried.`,
      ),
    );
    await refreshAll();
  });

  const createRevisionAction = useAction(async () => {
    setRevError(null);
    const addScopeList = revAddScopes
      .split(/[\n,]/)
      .map((x) => x.trim())
      .filter(Boolean);
    const removeScopeList = revRemoveScopes
      .split(/[\n,]/)
      .map((x) => x.trim())
      .filter(Boolean);
    const addAcList = revAddAc
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean);

    const diff: Record<string, unknown> = {};
    if (revGoal.trim() && revGoal.trim() !== task?.goal) diff.goal = revGoal.trim();
    if (addScopeList.length || removeScopeList.length) {
      diff.scope_paths = {
        ...(addScopeList.length ? { add: addScopeList } : {}),
        ...(removeScopeList.length ? { remove: removeScopeList } : {}),
      };
    }
    const edit: Array<{ id: string; text: string }> = [];
    const remove: string[] = [];
    task?.acceptance.forEach((text, index) => {
      const id = task.acceptanceIds?.[index] ?? `AC-${index + 1}`;
      const value = revAcChanges[id];
      if (value === null) remove.push(id);
      else if (value !== undefined && value.trim() !== text) edit.push({ id, text: value.trim() });
    });
    if (addAcList.length || edit.length || remove.length) {
      diff.acceptance = {
        ...(addAcList.length && { add: addAcList }),
        ...(edit.length && { edit }),
        ...(remove.length && { remove }),
      };
    }
    if (Object.keys(diff).length === 0) {
      setRevError(
        tr(
          '请至少修改一项契约内容后再预览。',
          'Modify at least one contract field before previewing.',
        ),
      );
      return;
    }
    await api('contract_revision_create', {
      taskId,
      diff,
      origin: revOrigin,
    });
    await client.invalidateQueries({ queryKey: ['task-detail', taskId] });
  });

  const confirmRevisionAction = useAction(async () => {
    const active = detail?.activeRevision;
    if (!active) return;
    await api('contract_revision_confirm', {
      revisionId: active.revision.id,
      previewDigest: active.previewDigest,
      idempotencyKey: `rev_confirm:${active.revision.id}:${Date.now()}`,
    });
    setRevOpen(false);
    setStatusMessage(tr('已确认契约修改。', 'Contract revision confirmed.'));
    await refreshAll();
  });

  const retryRevisionStop = useAction(async () => {
    const revision = detail?.activeRevision?.revision;
    if (!revision) return;
    await api('contract_revision_retry_stop', { revisionId: revision.id });
    await refreshAll();
  });
  const cancelRevisionAction = useAction(async () => {
    const active = detail?.activeRevision;
    if (!active) return;
    await api('contract_revision_cancel', {
      revisionId: active.revision.id,
      idempotencyKey: `rev_cancel:${active.revision.id}:${Date.now()}`,
    });
    setRevOpen(false);
    setStatusMessage(tr('已取消本次契约修改草稿。', 'Contract revision draft cancelled.'));
    await refreshAll();
  });

  const rollbackAction = useAction(async () => {
    if (rollbackTarget == null) return;
    await api('checkpoint_rollback', {
      taskId,
      targetN: rollbackTarget,
      idempotencyKey: `cp_rollback:${taskId}:${rollbackTarget}:${Date.now()}`,
    });
    setStatusMessage(
      tr(`已回滚到检查点 #${rollbackTarget}。`, `Rolled back to checkpoint #${rollbackTarget}.`),
    );
    setRollbackTarget(null);
    await refreshAll();
  });

  function openRevisionPanel(
    prefillAddScopes?: string[],
    origin: 'manual' | 'scope_violation' = 'manual',
  ) {
    setRevOrigin(origin);
    setRevGoal(task?.goal ?? '');
    setRevAddScopes(prefillAddScopes?.join('\n') ?? '');
    setRevRemoveScopes('');
    setRevAddAc('');
    setRevAcChanges({});
    setRevError(null);
    setRevOpen(true);
  }

  async function loadDiff(fromCommit: string, toCommit: string, label: string) {
    setDiffError(null);
    setDiffLabel(label);
    try {
      const res = await api<{ diff: string }>('checkpoint_diff', {
        taskId,
        fromCommit,
        toCommit,
      });
      setDiffText(res.diff || tr('（无代码差异）', '(No code diff)'));
    } catch (e) {
      setDiffText(null);
      setDiffError(e instanceof Error ? e.message : tr('加载差异失败', 'Failed to load diff'));
    }
  }

  function toggleCheckpointSelection(n: number) {
    setSelectedCps((prev) => {
      if (prev.includes(n)) return prev.filter((x) => x !== n);
      if (prev.length >= 2) return [prev[1], n];
      return [...prev, n];
    });
  }

  const redirectToReport = Boolean(
    onRedirectToReport &&
      !detailQuery.isLoading &&
      detailQuery.isFetchedAfterMount &&
      !detailQuery.error &&
      detail &&
      task?.projectId === project.id &&
      !reconnect &&
      !stop.accepted &&
      !stop.waiting &&
      (!originRequestId || (originRequest && isAcceptanceRequest(originRequest))) &&
      isPendingHumanAcceptanceDetail(detail, taskId),
  );
  useEffect(() => {
    if (redirectToReport) onRedirectToReport?.(taskId);
  }, [redirectToReport, onRedirectToReport, taskId]);

  if (detailQuery.isLoading || (!detailQuery.error && !detailQuery.isFetchedAfterMount)) {
    return (
      <TaskReadState mode="loading" onBack={onBack} backText={backText} backLabel={backLabel} />
    );
  }

  if (redirectToReport) {
    return (
      <TaskReadState mode="loading" onBack={onBack} backText={backText} backLabel={backLabel} />
    );
  }

  if (
    detailQuery.error ||
    !task ||
    !detail ||
    task.id !== taskId ||
    task.projectId !== project.id
  ) {
    const error = detailQuery.error;
    const denied = !error || (error instanceof ApiError && [401, 403, 404].includes(error.status));
    return (
      <TaskReadState
        mode={denied ? 'denied' : 'error'}
        onBack={onBack}
        backText={backText}
        backLabel={backLabel}
        onRetry={() => void refreshAll()}
      />
    );
  }

  if (reconnect)
    return (
      <TaskReadState
        mode="offline"
        onBack={onBack}
        backText={backText}
        backLabel={backLabel}
        onRetry={reconnect}
      >
        <h1>{task.title || task.goal}</h1>
        <p className={t.small}>
          {tr('最后读取于 ', 'Last read at ')}
          {formatTime(detailQuery.dataUpdatedAt)}
        </p>
        <TaskJournal detail={detail} stopped />
      </TaskReadState>
    );
  const selectedTarget =
    routingItem?.itemId &&
    originRequestId &&
    routingItem.projectId === project.id &&
    routingItem.taskId === taskId
      ? { projectId: project.id, taskId, itemId: routingItem.itemId, requestId: originRequestId }
      : undefined;
  const isTerminal =
    task.status === 'DONE' || task.status === 'FAILED' || task.status === 'CANCELLED';
  if (originRequestId && (!originRequest || isTerminal)) {
    const label = originRequest
      ? tr('原待办', 'Original request')
      : routingItem?.retry
        ? tr('派工受阻', 'Dispatch blocked')
        : tr('待办已变化', 'Item changed');
    return (
      <TaskReadState
        mode="error"
        onBack={onBack}
        backText={backText}
        backLabel={backLabel}
        hideBackAction
        title={label}
        message={
          originRequest
            ? tr(
                '原请求尚未处理。任务已结束，当前不能答复。',
                'This request is still open. The task has ended and cannot receive answers.',
              )
            : tr(
                '原事项已处理、已变化或不再可见。',
                'The selected item was resolved, changed or is no longer visible.',
              )
        }
        actions={
          <button
            type="button"
            className={b.primary}
            onClick={() => (navigate ? navigate({ kind: 'home', focusNeeds: true }) : onBack())}
          >
            {tr('查看最新待办', 'View current items')}
          </button>
        }
      >
        <section className={s.wrap} aria-label={label}>
          <TaskStopProgress stop={stop} />
          {selectedTarget && owner && userConsole && actorId && navigate && (
            <ResolveSession
              actor={actorId}
              target={selectedTarget}
              returnId={returnId}
              navigate={navigate}
              refresh={refreshAll}
            />
          )}
          {originRequest &&
            originRequest.meta?.action !== 'retry_routing' &&
            originRequest.kind !== 'dependency_cache_missing' && (
              <h2>{originRequest.question || routingItem?.summary}</h2>
            )}
        </section>
      </TaskReadState>
    );
  }
  const execution = detail.execution;
  const currentProcessing =
    processing?.projectId === project.id &&
    processing.taskId === taskId &&
    processing.phase === task.phase &&
    processing.status === task.status &&
    !processing.mergeEntryId
      ? processing
      : undefined;
  const cancelPending = stop.accepted && !stop.stopped;
  const waitingForStop =
    stop.waiting ||
    !!currentProcessing?.stopPending ||
    (isTerminal && isExecuting(execution)) ||
    (!isTerminal &&
      isExecuting(execution) &&
      (execution?.stopRequested ||
        execution?.state === 'stopping' ||
        execution?.state === 'unknown'));
  const retryControl =
    !waitingForStop && !task.stopRequested && task.status === 'FAILED' && task.phase === 'REVIEW'
      ? reviewRetry.control(detail.reviewRetry, true)
      : null;
  const cancelKey = JSON.stringify([
    stop.version,
    project.id,
    task.id,
    task.specVersion,
    task.version,
    task.status,
    task.activeRun,
    execution?.operationId,
    execution?.attemptId,
  ]);
  const canCancel =
    userConsole &&
    owner &&
    manage &&
    !isTerminal &&
    !waitingForStop &&
    !task.stopRequested &&
    // Today puts a task with a decision in that section only. If a processing
    // row is present, it must also authorize cancellation of this exact task.
    (processing == null || currentProcessing?.canCancel === true) &&
    !!stop.version &&
    (isExecuting(execution)
      ? execution?.allowedActions.includes('tasks_cancel')
      : !task.activeRun && task.status !== 'RUNNING' && task.status !== 'RECOVERING');
  const statusInfo = STATUS_LABEL[task.status];
  const isRevisionStopWindow =
    task.stopRequested === 'contract_revision' ||
    task.stopRequested === 'revision' ||
    detail.activeRevision?.revision.state === 'applying';

  const allowRevision =
    !waitingForStop || (isRevisionStopWindow && !cancelPending && !stop.pending && !stop.blocked);
  const activeRevision = detail.activeRevision;
  const stopNeedsDecision =
    ['timed_out', 'confirmed'].includes(activeRevision?.revision.stopStatus ?? '') &&
    activeRevision?.revision.state === 'applying';
  const fault = task.status === 'PAUSED' ? task.workflowFault : undefined;
  const handoffBranch = task.status === 'PAUSED' ? task.handedOffBranch : null;
  const checkoutCommand =
    handoffBranch &&
    'git checkout ' +
      (/^[a-zA-Z0-9_./-]+$/.test(handoffBranch)
        ? handoffBranch
        : "'" + handoffBranch.replaceAll("'", "'\"'\"'") + "'");
  const latestCandidate =
    detail.candidates.findLast(
      (candidate) =>
        candidate.specVersion === task.specVersion &&
        candidate.purpose !== 'baseline' &&
        candidate.kind !== 'replay',
    ) ?? null;
  const branchName = detail.branch || tr('分支待确认', 'Branch unconfirmed');
  // Scope violation detection
  // A task can have more than one request. A linked decision is scoped to the selected one.
  const split =
    !originRequestId || detail.reviewSplit?.requestId === originRequestId
      ? detail.reviewSplit
      : undefined;
  const openRequests = originRequest
    ? [originRequest]
    : detail.requests.filter((r) => r.status === 'open');
  const scopeReq = openRequests.find((r) => r.kind === 'scope_violation');
  const scopeViolationFiles: string[] = Array.isArray(scopeReq?.meta?.files)
    ? (scopeReq.meta.files as string[])
    : Array.isArray(scopeReq?.meta?.paths)
      ? (scopeReq.meta.paths as string[])
      : (detail.candidates.at(-1)?.scopeViolations ?? []);
  const hasScopeViolation = Boolean(scopeReq || (!originRequest && scopeViolationFiles.length > 0));

  // Circuit breaking and waivers retain their independent decisions.
  const { circuitBreak: circuitBreakCtx, escalations } = waiverContext(
    originRequest
      ? {
          ...detail,
          requests: openRequests,
          dependencyApproval:
            detail.dependencyApproval?.requestId === originRequest.id
              ? detail.dependencyApproval
              : null,
          gateChecks: detail.gateChecks?.filter(
            (check) =>
              check.gateLevel === originRequest.meta?.gateLevel &&
              (!originRequest.meta?.ruleId || check.ruleId === originRequest.meta.ruleId),
          ),
        }
      : detail,
  );
  const gateChecks = detail.gateChecks ?? [];
  // Unified "Needs You" decision cards (P0-2)
  const routingRequest = openRequests.find((r) => r.meta?.action === 'retry_routing');
  const dependencyRequest = openRequests.find((r) => r.kind === 'dependency_cache_missing');
  const recovery = routingRequest ?? dependencyRequest;
  const retry = routingItem?.retry;
  const currentRecovery =
    recovery &&
    recovery.id === selectedTarget?.requestId &&
    task.status === 'WAITING_INPUT' &&
    !task.stopRequested &&
    !task.activeRun &&
    !isExecuting(execution) &&
    recovery.specVersion === task.specVersion &&
    recovery.taskId === taskId &&
    (routingRequest
      ? retry?.action === 'retry_routing' &&
        retry.reason === routingRequest.meta?.reason &&
        retry.requestId === routingRequest.id &&
        retry.decisionId === routingRequest.meta?.decisionId
      : !retry);
  const unhandledOpenRequests = openRequests.filter(
    (r) =>
      r.taskId === task.id &&
      r.specVersion === task.specVersion &&
      r.meta?.action !== 'retry_routing' &&
      !(stopNeedsDecision && r.kind === 'revision_stop_unconfirmed') &&
      !(r.kind && SPECIALIZED_REQUEST_KINDS.has(r.kind)) &&
      !(isInvalidModel && r.meta?.failureKind === 'invalid_model'),
  );
  const acceptanceRequest = unhandledOpenRequests.find(isAcceptanceRequest);
  const genericOpenRequests = unhandledOpenRequests.filter(
    (r) => !isAcceptanceRequest(r) && r.id !== split?.requestId,
  );

  const authorization = genericOpenRequests.find(authorizationRequest);
  const questions = genericOpenRequests.filter((request) => !authorizationRequest(request));
  const acceptanceCandidateId = detail.humanAcceptance?.candidateId ?? null;
  const showHumanAcceptanceCard = Boolean(
    owner &&
      userConsole &&
      !routingRequest &&
      !retry &&
      !task.stopRequested &&
      !isExecuting(execution) &&
      !waitingForStop &&
      task.status === 'WAITING_INPUT' &&
      task.phase === 'FINALIZE' &&
      acceptanceRequest?.taskId === taskId &&
      acceptanceRequest.specVersion === task.specVersion &&
      detail.humanAcceptance?.required &&
      !detail.humanAcceptance.approved &&
      !task.activeRun &&
      !authorization &&
      (!latestCandidate || latestCandidate.id === acceptanceCandidateId) &&
      acceptanceCandidateId,
  );
  const hasAnyNeedsCard = Boolean(
    (split && !split.children) ||
      routingRequest ||
      stopNeedsDecision ||
      isInvalidModel ||
      hasScopeViolation ||
      circuitBreakCtx ||
      dependencyRequest ||
      escalations.length > 0 ||
      showHumanAcceptanceCard ||
      genericOpenRequests.length > 0,
  );

  const canContinueAfterAnswer =
    manage &&
    task.status === 'WAITING_INPUT' &&
    !task.activeRun &&
    !task.stopRequested &&
    !waitingForStop &&
    !isExecuting(execution) &&
    !split &&
    !hasAnyNeedsCard &&
    !openRequests.length &&
    detail.requests.some(
      (r) =>
        r.taskId === taskId &&
        r.specVersion === task.specVersion &&
        r.status === 'answered' &&
        !isAcceptanceRequest(r) &&
        r.kind === 'blocker' &&
        authorizationRequest(r),
    );
  const noCurrentAction =
    !waitingForStop &&
    !canContinueAfterAnswer &&
    task.status === 'WAITING_INPUT' &&
    (!hasAnyNeedsCard || (!userConsole && !routingRequest && !split));

  async function handleNeedResolved(msg: string) {
    setStatusMessage(msg);
    play('hop');
    await refreshAll();
  }

  // Checkpoints
  const checkpoints =
    !checkpointsQuery.error && checkpointsQuery.isFetchedAfterMount
      ? (checkpointsQuery.data?.filter((cp) => cp.taskId === taskId) ?? [])
      : [];
  const validCps = checkpoints.filter((c) => c.status === 'ok' && c.commit);
  const cpMap = new Map(checkpoints.map((c) => [c.n, c] as const));

  const integrations: IntegrationModelsView[] = Array.isArray(modelsQuery.data)
    ? modelsQuery.data
    : (modelsQuery.data?.integrations ?? []);

  const phase = PHASE_LABEL[task.phase];
  const phaseLabel = phase ? tr(phase.zh, phase.en) : task.phase;
  const progress = detail.progress;
  const activeSummary =
    !waitingForStop &&
    !isTerminal &&
    !openRequests.length &&
    task.status !== 'PAUSED' &&
    (progress?.summary ?? currentProcessing?.summary);
  const subtitle = activeSummary ? (
    <span role="status">
      {activeSummary}
      {progress?.startedAt != null && progress?.deadline != null && (
        <span className={s.progressTime}>
          {tr(
            `本次 ${formatTime(progress?.startedAt)} 开始，${formatTime(progress?.deadline)} 截止`,
            `Started at ${formatTime(progress?.startedAt)} · Deadline ${formatTime(progress?.deadline)}`,
          )}
        </span>
      )}
    </span>
  ) : !waitingForStop && task.status === 'RUNNING' && !openRequests.length ? (
    tr(
      `${phaseLabel}中。可以关闭页面，有结果时再回来。`,
      `${phaseLabel} in progress. You can leave and return when results are ready.`,
    )
  ) : undefined;
  const spentMin = Math.round(task.spentMs / 60_000);
  const budgetMin = Math.max(1, Math.round(task.maxMs / 60_000));

  const stopped = !!(
    waitingForStop ||
    hasAnyNeedsCard ||
    openRequests.length ||
    task.stopRequested
  );
  const activeRun = task.status === 'RUNNING' && !stopped;
  const lastStep = detail.journal
    ?.filter(
      (item) =>
        item.specVersion === task.specVersion && item.phase === (progress?.phase ?? task.phase),
    )
    .sort((a, b) => b.at - a.at)[0];
  const lastAt = Math.max(lastStep?.at ?? 0, progress?.startedAt ?? 0);
  const minutesSinceUpdate = Math.floor((detailQuery.dataUpdatedAt - lastAt) / 60_000);
  const quiet = !!(activeRun && progress?.startedAt && task.activeRun && minutesSinceUpdate >= 4);
  const steps = task.status !== 'DRAFT' && !(authorization && !task.workspace) && (
    <TaskSteps detail={detail} onOpenHistory={historyFor} stopped={stopped || quiet} />
  );
  const recent = (
    <TaskJournal
      detail={detail}
      onOpenHistory={historyFor}
      onTarget={onTarget}
      stopped={stopped || quiet}
    />
  );
  const sign = showHumanAcceptanceCard && !!acceptanceRequest && !!acceptanceCandidateId;
  // A stop receipt can arrive after first paint. Only the cancellation prompt
  // is bound to that receipt. A receipt refresh must not close a request panel.
  const panelKey = JSON.stringify([
    task.id,
    task.specVersion,
    task.status,
    task.phase,
    task.activeRun,
    latestCandidate?.id,
    openRequests.map((r) => r.id),
  ]);
  const selectedPanel = panel?.id === panelKey ? panel.kind : null;
  const showPanel = (kind: 'pause' | 'overlap' | 'decision') => setPanel({ id: panelKey, kind });
  const closePanel = () => setPanel(undefined);
  const frozen = !!(task.stopRequested || waitingForStop);
  const overlap = task.status === 'QUEUED' && detail.queueWait?.reason === 'scope_overlap';
  const canPause = manage && !frozen && (task.status === 'RUNNING' || task.status === 'QUEUED');
  const decision =
    !isTerminal &&
    !frozen &&
    (split
      ? split.children
        ? tr('查看关联草稿', 'Related drafts')
        : tr('预览拆分', 'Preview split')
      : hasScopeViolation
        ? tr('核对范围变化', 'Review scope')
        : circuitBreakCtx
          ? tr('核对剩余问题', 'Review issues')
          : escalations.length
            ? tr('查看命中规则', 'Review rules')
            : isInvalidModel
              ? tr('核对模型', 'Review model')
              : dependencyRequest
                ? tr('查看依赖', 'View dependencies')
                : routingRequest
                  ? tr('核对派工条件', 'Review dispatch')
                  : null);
  const decisionOpen =
    decision && (selectedPanel === 'decision' || !!originRequestId || !!activeRevision || revOpen);
  const questionMode =
    task.status === 'WAITING_INPUT' &&
    !frozen &&
    !routingRequest &&
    !retry &&
    !isExecuting(execution) &&
    !task.activeRun;
  const showQuestions = questionMode && userConsole;
  const missing = tr('未知', 'Unknown');
  const hasApproval = !!authorization && detail.authorizationCheck?.requestId === authorization.id;
  const manual = taskCriteria(detail)
    .filter((c) => c.kind === 'manual' && c.status !== 'pass')
    .map((c) => c.text);
  const v = currentVerification(detail);
  const verification = <RunningGates detail={detail} onTarget={onTarget} />;
  const criteria = <RunningCriteria detail={detail} onTarget={onTarget} sign={sign} />;
  const hasGateBlock = openRequests.some((r) => r.meta?.gateLevel);

  const viewVerification = !!(
    hasGateBlock ||
    split ||
    circuitBreakCtx ||
    escalations.length ||
    dependencyRequest ||
    task.phase === 'REVIEW' ||
    task.phase === 'FINALIZE' ||
    isTerminal
  );
  const release = (
    <DetailSection title={tr('停止与占用', 'Stop and resources')}>
      <dl className={t.dataList}>
        <div>
          <dt>{tr('原请求', 'Request')}</dt>
          <dd>
            {stop.accepted
              ? tr('已受理', 'Accepted')
              : stop.pending
                ? tr('提交中', 'Submitting')
                : task.stopRequested
                  ? tr('已请求停止', 'Stop requested')
                  : missing}
          </dd>
        </div>
        <div>
          <dt>{tr('执行者停写', 'Stop confirmed')}</dt>
          <dd>
            {stop.stopped
              ? tr('已确认', 'Confirmed')
              : stop.unknown
                ? missing
                : tr('等待确认', 'Awaiting confirmation')}
          </dd>
        </div>
        <div>
          <dt>{tr('执行权', 'Execution')}</dt>
          <dd>
            {stop.stopped
              ? tr('已释放', 'Released')
              : stop.receipt?.executionHeld
                ? tr('仍保留', 'Held')
                : tr('待核实', 'Unconfirmed')}
          </dd>
        </div>
      </dl>
    </DetailSection>
  );
  const checks = detail.progress?.phase === 'BASELINE' || task.phase === 'VERIFY';
  const evidenceSummary =
    task.phase === 'REPAIR' ? (
      <RunningGates detail={detail} onTarget={onTarget} repair />
    ) : viewVerification ? (
      verification
    ) : checks ? (
      <RunningChecks detail={detail} onTarget={onTarget} />
    ) : (
      criteria
    );
  const overview = sign ? (
    <DetailSplit main={criteria} side={verification} />
  ) : activeRun ? (
    <DetailSplit main={recent} side={evidenceSummary} />
  ) : (
    <DetailSplit
      main={frozen || stop.stopped ? release : authorization ? criteria : evidenceSummary}
      side={recent}
    />
  );
  const rawRecord = authorization && (
    <DetailFold
      icon="shield"
      title={tr('授权核对', 'Authorization check')}
      open={target === 'permission'}
      sub={tr('契约 v', 'Contract v') + authorization.specVersion}
    >
      <p>{authorization.question}</p>
      <dl className={t.dataList}>
        <div>
          <dt>{tr('请求', 'Request')}</dt>
          <dd>
            <DetailCode>{authorization.id}</DetailCode>
          </dd>
        </div>
        <div>
          <dt>{tr('策略版本', 'Policy version')}</dt>
          <dd>{hasApproval ? (detail.authorizationCheck?.policyVersion ?? missing) : missing}</dd>
        </div>
      </dl>
    </DetailFold>
  );
  const evidence = (
    <div key={destination?.index} ref={selectedGroup}>
      <DetailSection title={tr('核对原始记录', 'Original records')}>
        {rawRecord}
        {openRequests
          .filter((r) => !authorizationRequest(r))
          .map((r) => (
            <DetailFold key={r.id} icon="chat" title={tr('待处理请求', 'Open request')} sub={r.id}>
              <p>{r.question}</p>
              <p>{tr('契约 v', 'Contract v') + r.specVersion}</p>
            </DetailFold>
          ))}
        {execution && (
          <DetailFold
            icon="receipt"
            title={tr('执行与停写', 'Execution and stop')}
            open={target === 'operation'}
          >
            <ExecutionStatus execution={execution} compact />
          </DetailFold>
        )}
        {latestCandidate?.base && latestCandidate.tree && (
          <CandidateDiff
            key={latestCandidate.id}
            projectId={project.id}
            taskId={taskId}
            candidate={latestCandidate}
            initiallyOpen={target === 'diff'}
            basePath={task.workspace ?? project.repoPath ?? null}
          />
        )}
        {!!v?.baseline.length && (
          <DetailFold
            icon="doc"
            title={tr('基线检查记录', 'Baseline check records')}
            open={target === 'checks' && progress?.phase === 'BASELINE'}
          >
            <CheckList items={v.baseline} />
          </DetailFold>
        )}
        {(latestCandidate || v?.checks.length || target === 'checks') && (
          <DetailFold
            icon="doc"
            title={tr('改动检查记录', 'Change check records')}
            sub={latestCandidate?.tree?.slice(0, 8)}
            open={target === 'checks' && (!v?.baseline.length || progress?.phase !== 'BASELINE')}
          >
            <CheckList items={v?.checks ?? []} />
          </DetailFold>
        )}
        {!(
          latestCandidate ||
          v?.checks.length ||
          v?.baseline.length ||
          execution ||
          openRequests.length ||
          gateChecks.length
        ) && (
          <p className={t.small}>
            {tr('还没有候选或检查回执。', 'No candidate or check receipts yet.')}
          </p>
        )}
      </DetailSection>
      {(latestCandidate ||
        gateChecks.length ||
        hasGateBlock ||
        target === 'review' ||
        target === 'checks') && (
        <RunningGates
          detail={detail}
          onTarget={onTarget}
          open={target === 'review' ? 'review' : undefined}
        />
      )}
      {gateChecks.some((g) => g.status === 'FAIL' || g.status === 'ESCALATE') && (
        <DeliveryQuality taskId={taskId} canWrite={userConsole && !frozen} />
      )}
      <RunningCriteria
        detail={detail}
        onTarget={onTarget}
        sign={sign}
        all
        open={target === 'acceptance'}
      />
    </div>
  );
  const info = (
    <div key={destination?.index} ref={selectedGroup}>
      <DetailFold
        icon="doc"
        title={tr('任务契约', 'Contract')}
        sub={tr(
          'v' + task.specVersion + ' · ' + task.acceptance.length + ' 条验收条件',
          'v' + task.specVersion + ' · ' + task.acceptance.length + ' criteria',
        )}
        open={target === 'contract'}
      >
        <dl className={t.dataList}>
          <div>
            <dt>{tr('目标', 'Goal')}</dt>
            <dd>{task.goal}</dd>
          </div>
          <div>
            <dt>{tr('允许修改', 'Allowed scope')}</dt>
            <dd>{task.scopePaths?.join('、') || task.scope || missing}</dd>
          </div>
          {!!task.invariants?.length && (
            <div>
              <dt>{tr('保持不变', 'Invariants')}</dt>
              <dd>
                {task.invariants.map((item) => (
                  <p key={item.id}>
                    <DetailCode>{item.id}</DetailCode> {item.text}
                  </p>
                ))}
              </dd>
            </div>
          )}
          <div>
            <dt>{tr('风险', 'Risk')}</dt>
            <dd>
              {task.riskLevel === 'high'
                ? tr('高风险', 'High risk')
                : task.riskLevel === 'standard'
                  ? tr('标准', 'Standard')
                  : (task.riskLevel ?? missing)}
            </dd>
          </div>
          <div>
            <dt>{tr('目标分支', 'Target branch')}</dt>
            <dd>
              <DetailBranch name={project.targetBranch} fallback={tr('未配置', 'Not configured')} />
            </dd>
          </div>
        </dl>
        {taskCriteria(detail).map((item) => (
          <p key={item.id}>
            <DetailCode>{item.id}</DetailCode> {item.text}
          </p>
        ))}
      </DetailFold>
      <DetailFold
        icon="branch"
        testId="workspace-section"
        title={tr('工作区与候选', 'Workspace & Candidate')}
        sub={
          latestCandidate
            ? latestCandidate.id.slice(0, 10) +
              ' · ' +
              (latestCandidate.tree?.slice(0, 8) ?? missing)
            : task.workspace
              ? tr('尚未冻结候选', 'No candidate frozen yet')
              : tr('尚未创建', 'Not created yet')
        }
        open={target === 'workspace'}
      >
        <dl className={t.dataList}>
          <div>
            <dt>{tr('任务编号', 'Task ID')}</dt>
            <dd>
              <span className={t.copyGroup}>
                <code>{task.id}</code>
                <DetailCopy value={task.id} label={tr('任务编号', 'task ID')} />
              </span>
            </dd>
          </div>
          <div>
            <dt>{tr('项目', 'Project')}</dt>
            <dd>{project.name}</dd>
          </div>
          <div>
            <dt>{tr('目标分支', 'Target branch')}</dt>
            <dd>
              <DetailBranch
                name={project.targetBranch}
                fallback={tr('待核对', 'Unknown')}
                copyable
              />
            </dd>
          </div>
          <div>
            <dt>{tr('任务分支', 'Task branch')}</dt>
            <dd>
              <DetailBranch
                name={detail.branch}
                fallback={tr('分支待确认', 'Branch unconfirmed')}
                copyable
              />
            </dd>
          </div>
          <div>
            <dt>{tr('工作树', 'Worktree')}</dt>
            <dd>
              {task.workspace ? (
                <span className={t.copyGroup}>
                  <code>{task.workspace}</code>
                  <DetailCopy value={task.workspace} label={tr('工作树路径', 'worktree path')} />
                </span>
              ) : (
                <code>{tr('尚未创建', 'Not created yet')}</code>
              )}
            </dd>
          </div>
          {detail.baseCommit && (
            <div>
              <dt>{tr('起点提交', 'Base commit')}</dt>
              <dd>
                <span className={t.copyGroup}>
                  <code>{detail.baseCommit}</code>
                  <DetailCopy value={detail.baseCommit} label={tr('起点提交', 'base commit')} />
                </span>
              </dd>
            </div>
          )}
          <div>
            <dt>{tr('当前候选', 'Current candidate')}</dt>
            <dd>
              {latestCandidate ? (
                <>
                  <span className={t.copyGroup}>
                    <code>{latestCandidate.id}</code>
                    <DetailCopy value={latestCandidate.id} label={tr('候选编号', 'candidate ID')} />
                  </span>
                  {latestCandidate.base && (
                    <>
                      <br />
                      <code>{latestCandidate.base}</code>
                    </>
                  )}
                  {latestCandidate.tree && (
                    <>
                      {' · '}
                      <code>{latestCandidate.tree}</code>
                    </>
                  )}
                  <span className={s.subNote}>
                    {tr(
                      `绑定契约 v${latestCandidate.specVersion ?? task.specVersion}；检查与审查结果请按候选核对`,
                      `Bound to contract v${latestCandidate.specVersion ?? task.specVersion}; verify checks and reviews against this candidate`,
                    )}
                  </span>
                </>
              ) : (
                <span className={s.subNote}>{tr('尚未冻结候选', 'No candidate frozen yet')}</span>
              )}
            </dd>
          </div>
        </dl>

        {latestCandidate?.base && latestCandidate.tree && (
          <button type="button" className={t.link} onClick={() => onTarget('diff')}>
            {tr('核对改动差异', 'View changes')}
            <DetailIcon name="next" size={13} />
          </button>
        )}
      </DetailFold>
      <TaskRouting detail={detail} open={target === 'routing'} />
      <DetailFold
        icon="wait"
        title={tr('时间与执行预算', 'Time and attempt budget')}
        sub={tr(spentMin + ' / ' + budgetMin + ' 分钟', spentMin + ' / ' + budgetMin + ' min')}
        open={target === 'budget'}
      >
        <dl className={t.dataList}>
          <div>
            <dt>{tr('任务用时', 'Elapsed')}</dt>
            <dd>
              {tr(spentMin + ' / ' + budgetMin + ' 分钟', spentMin + ' / ' + budgetMin + ' min')}
            </dd>
          </div>
          <div>
            <dt>{tr('修复轮次', 'Repair rounds')}</dt>
            <dd>
              {task.repairRounds} / {task.maxRepairs}
            </dd>
          </div>
          <div>
            <dt>{tr('模型用量', 'Usage')}</dt>
            <dd>
              {task.units > 0 ? task.units : missing}
              {task.maxUnits != null && ' / ' + task.maxUnits}
            </dd>
          </div>
        </dl>
        {detail.attemptBudget && <AttemptBudget budget={detail.attemptBudget} />}
      </DetailFold>
      <DetailFold
        icon="layers"
        testId="checkpoints-section"
        title={tr('逐回合检查点', 'Turn checkpoints')}
        sub={
          checkpointsQuery.error
            ? missing
            : checkpoints.length
              ? tr(checkpoints.length + ' 条记录', checkpoints.length + ' records')
              : tr('尚未生成', 'None yet')
        }
        open={target === 'checkpoints'}
      >
        {checkpointsQuery.error ? (
          <ErrorLine
            text={tr(
              '检查点读取失败，请刷新后重试。',
              'Could not read checkpoints. Refresh and retry.',
            )}
          />
        ) : checkpoints.length === 0 ? (
          <p className={s.subNote}>{tr('还没有检查点记录。', 'No checkpoints recorded yet.')}</p>
        ) : (
          <>
            <ul className={s.cpList}>
              {checkpoints.map((cp) => {
                const isMissing = cp.status === 'missing';
                const checked = selectedCps.includes(cp.n);
                return (
                  <li
                    key={cp.n}
                    data-checkpoint={cp.n}
                    className={cx(s.cpRow, isMissing && s.cpRowMissing)}
                  >
                    <input
                      type="checkbox"
                      aria-label={tr(`选择检查点 #${cp.n}`, `Select checkpoint #${cp.n}`)}
                      disabled={isMissing || !cp.commit}
                      checked={checked}
                      onChange={() => toggleCheckpointSelection(cp.n)}
                    />
                    <button
                      type="button"
                      className={s.cpBtn}
                      disabled={isMissing || !cp.commit}
                      onClick={() => {
                        if (!cp.commit) return;
                        const prevValid = [...validCps]
                          .reverse()
                          .find((x) => x.n < cp.n && x.commit);
                        const fromRef = prevValid?.commit ?? `${cp.commit}~1`;
                        void loadDiff(
                          fromRef,
                          cp.commit,
                          prevValid
                            ? tr(
                                `检查点 #${prevValid.n} → #${cp.n}`,
                                `Checkpoint #${prevValid.n} → #${cp.n}`,
                              )
                            : tr(`检查点 #${cp.n}`, `Checkpoint #${cp.n}`),
                        );
                      }}
                    >
                      <strong>#{cp.n}</strong>
                      <span>
                        {CHECKPOINT_KIND_LABEL[cp.kind]
                          ? tr(CHECKPOINT_KIND_LABEL[cp.kind].zh, CHECKPOINT_KIND_LABEL[cp.kind].en)
                          : cp.kind}
                      </span>
                      {cp.commit && <code>{cp.commit.slice(0, 7)}</code>}
                      <span>{formatTime(cp.createdAt)}</span>
                    </button>
                    {isMissing ? (
                      <span className={cx(s.tag, s.tagWarn)}>
                        {tr('检查点缺失', 'Checkpoint missing')}
                      </span>
                    ) : (
                      userConsole &&
                      manage &&
                      !isTerminal &&
                      !waitingForStop && (
                        <button
                          type="button"
                          className={b.ghostCompact}
                          onClick={() => setRollbackTarget(cp.n)}
                        >
                          {tr('回滚到检查点', 'Roll back')}
                        </button>
                      )
                    )}
                  </li>
                );
              })}
            </ul>

            <div className={s.cpBar}>
              {selectedCps.length === 2 && (
                <button
                  type="button"
                  className={b.primary}
                  onClick={() => {
                    const [a, bN] = [...selectedCps].sort((x, y) => x - y);
                    const cpA = cpMap.get(a);
                    const cpB = cpMap.get(bN);
                    if (cpA?.commit && cpB?.commit) {
                      void loadDiff(
                        cpA.commit,
                        cpB.commit,
                        tr(`比较检查点 #${a} → #${bN}`, `Compare checkpoints #${a} → #${bN}`),
                      );
                    }
                  }}
                >
                  {tr(
                    `比较检查点 #${Math.min(...selectedCps)} → #${Math.max(...selectedCps)}`,
                    `Compare checkpoints #${Math.min(...selectedCps)} → #${Math.max(...selectedCps)}`,
                  )}
                </button>
              )}
              <span className={s.subNote}>
                {tr(
                  '点击一行查看该回合差异；勾选任意两个检查点可比较差异。',
                  'Click a row to inspect that turn diff; check any two checkpoints to compare.',
                )}
              </span>
            </div>

            {rollbackTarget != null && userConsole && manage && !isTerminal && !waitingForStop && (
              <div
                className={s.confirmBox}
                role="alertdialog"
                aria-label={tr('确认回滚到检查点', 'Confirm rollback to checkpoint')}
              >
                <span>
                  {tr(
                    `确认回滚工作区到检查点 #${rollbackTarget}？系统会先保存回滚前快照，且记录 1 次人工介入。`,
                    `Roll back workspace to checkpoint #${rollbackTarget}? A pre-rollback snapshot will be saved and 1 manual intervention will be recorded.`,
                  )}
                </span>
                <button
                  type="button"
                  className={b.ghostCompact}
                  onClick={() => setRollbackTarget(null)}
                >
                  {tr('取消', 'Cancel')}
                </button>
                <ActionButton
                  type="button"
                  state={rollbackAction.state}
                  error={rollbackAction.error}
                  timedOut={rollbackAction.timedOut}
                  pendingLabel={tr('回滚中…', 'Rolling back…')}
                  onClick={() => void rollbackAction.run()}
                >
                  {tr('确认回滚', 'Confirm rollback')}
                </ActionButton>
              </div>
            )}

            {diffError && <ErrorLine text={diffError} />}
            {diffText != null && (
              <div data-testid="checkpoint-diff-viewer">
                <CodeBlock
                  code={diffText}
                  diff
                  basePath={task.workspace ?? project.repoPath ?? null}
                  label={diffLabel ?? undefined}
                />
              </div>
            )}
          </>
        )}
      </DetailFold>
    </div>
  );

  const heading = tr(statusInfo.text, statusInfo.en);
  const pauseOpen = canPause && selectedPanel === 'pause';
  const overlapOpen = overlap && selectedPanel === 'overlap';
  const signOff = sign && (
    <HumanAcceptanceNeedCard
      key={JSON.stringify([acceptanceRequest.id, acceptanceCandidateId, task.specVersion])}
      taskId={task.id}
      candidateId={acceptanceCandidateId}
      request={acceptanceRequest}
      manual={manual}
      onResolved={handleNeedResolved}
    >
      {steps}
    </HumanAcceptanceNeedCard>
  );
  const access = authorization && questionMode && (
    <AuthorizationFocus
      key={authorization.id}
      request={authorization}
      check={hasApproval ? detail.authorizationCheck : undefined}
      canResolve={owner && userConsole && manage && !frozen}
      hasWorkspace={!!task.workspace}
      onProof={() => onTarget('permission')}
      onRead={async () => {
        const result = await detailQuery.refetch({ throwOnError: true });
        const entry = result.data?.authorizationCheck;
        return entry?.requestId === authorization.id ? entry : undefined;
      }}
      onResolved={handleNeedResolved}
    >
      {steps}
    </AuthorizationFocus>
  );
  const needsResponse = showQuestions && questions.length > 0;
  const questionPrimary = needsResponse && !access && !sign && !decision;
  const cards =
    needsResponse &&
    questions.map((req, i) => (
      <GenericNeedCard
        key={req.id}
        taskId={task.id}
        request={req}
        onOpenAgents={onOpenAgents}
        onResolved={handleNeedResolved}
      >
        {questionPrimary && i === 0 && steps}
      </GenericNeedCard>
    ));
  let icon: DetailIconName = 'wait';
  let title: ReactNode = heading;
  let body: ReactNode = subtitle;
  if (stop.unknown) {
    icon = 'warn';
    title = tr('暂时无法确认执行者是否停止', 'Unable to confirm the executor stopped');
    body = tr(
      '工作区继续保留，暂不派发替补。',
      'The workspace remains reserved. No replacement will be dispatched.',
    );
  } else if (stop.pending || stop.blocked || frozen) {
    title = stop.pending
      ? tr('正在请求取消', 'Requesting cancellation')
      : stop.blocked
        ? tr('请重新核对', 'Review required')
        : task.stopRequested === 'pause'
          ? tr('已请求暂停，正在等待停写', 'Pause requested. Waiting for stop confirmation')
          : stop.accepted
            ? tr(
                '已收到取消请求，等待停写确认',
                'Cancellation accepted. Waiting for stop confirmation',
              )
            : tr('等待停写确认', 'Waiting for stop confirmation');
    body = tr(
      '执行者可能仍在写入。Baton 会保留工作区。',
      'The executor may still be writing. Baton will retain the workspace.',
    );
  } else if (isTerminal) {
    icon = task.status === 'DONE' ? 'ok' : task.status === 'FAILED' ? 'bad' : 'stop';
    title = progress?.failure
      ? progress.summary
      : task.status === 'DONE'
        ? tr('已通过门禁，请核对交付状态', 'Gates passed. Check delivery status')
        : task.status === 'CANCELLED' && stop.stopped
          ? tr('已确认停写，任务已取消', 'Stop confirmed. Task cancelled.')
          : heading;
    body =
      task.status === 'DONE'
        ? tr(
            '任务已完成。请在汇报中核对证据和交付状态。',
            'Task complete. Review evidence and delivery status in the report.',
          )
        : task.status === 'CANCELLED'
          ? tr('已有记录和检查点仍可查看。', 'Existing records and checkpoints remain available.')
          : progress?.failure
            ? tr('请核对执行预算和已保留的工作。', 'Review the budget and saved work.')
            : tr('请在汇报中核对本次失败原因与证据。', 'Review failure evidence in the report.');
  } else if (task.status === 'RECOVERING') {
    icon = 'run';
    title = tr('正在核对上次执行', 'Reconciling the previous execution');
  } else if (decision) {
    icon = split?.children ? 'pause' : 'warn';
    title = split
      ? split.children
        ? tr(
            '已保留原任务，生成了 ' + split.children.length + ' 份草稿',
            'Original task retained. ' + split.children.length + ' drafts created',
          )
        : tr('改动超出单次审查上限', 'Changes exceed the review limit')
      : hasScopeViolation
        ? scopeViolationFiles.length
          ? tr(
              '多改了 ' + scopeViolationFiles.length + ' 个范围外文件',
              scopeViolationFiles.length + ' out-of-scope files',
            )
          : tr('改动超出约定范围', 'Changes exceed the agreed scope')
        : circuitBreakCtx
          ? tr('修复轮次已用完', 'Repair limit reached')
          : escalations.length
            ? tr('改动涉及受保护的文件', 'Changes affect protected files')
            : isInvalidModel
              ? tr('所选模型暂时不可用', 'Selected model unavailable')
              : dependencyRequest
                ? tr('离线检查缺少依赖', 'Dependency missing for offline checks')
                : task.phase === 'REVIEW'
                  ? tr('独立审查暂时无法开始', 'Independent review cannot start')
                  : tr('派工受阻', 'Dispatch blocked');
    body = split
      ? split.children
        ? tr(
            '原候选不会继续交付，子任务需要分别确认。',
            'The original candidate will not be delivered. Confirm each child task separately.',
          )
        : tr('拆分后各份草稿需分别确认。', 'Confirm each resulting draft separately.')
      : hasScopeViolation
        ? tr(
            '需调整契约或撤销越界改动，之后才能继续。',
            'Revise the contract or reject out-of-scope changes before continuing.',
          )
        : dependencyRequest
          ? tr('需要你单独批准本次依赖准备。', 'Dependency preparation requires explicit approval.')
          : tr(
              '请核对原请求及影响，再决定下一步。',
              'Check the original request and its impact before deciding.',
            );
  } else if (task.status === 'PAUSED') {
    icon = fault ? 'warn' : 'pause';
    title = fault
      ? tr('系统遇到异常，任务已暂停', 'A system error paused the task')
      : handoffBranch
        ? tr('任务已交由人工接管', 'Task handed off')
        : tr('任务已暂停', 'Task paused');
    body =
      fault || handoffBranch
        ? null
        : tr('继续时会重新核对派工条件。', 'Dispatch conditions are checked again on resume.');
  } else if (canContinueAfterAnswer) {
    title = tr('已核对授权，等待你继续', 'Authorization reviewed. Ready for your decision');
    body = tr(
      '继续时会重新核对项目策略和派工条件。',
      'Current policy and dispatch conditions will be checked again.',
    );
  } else if (task.status === 'WAITING_INPUT') {
    icon = 'warn';
    body = openRequests[0]?.question;
  } else if (task.status === 'QUEUED') {
    title = overlap
      ? tr('另一项任务正在改同一个文件', 'Another task is changing the same files')
      : detail.queueWait?.reason === 'no_slot'
        ? tr('正在等可用的执行者', 'Waiting for an available executor')
        : tr('排队中，等待调度', 'Queued for dispatch');
    body = detail.queueWait ? waitLabel(detail.queueWait) : subtitle;
  } else if (activeRun) {
    icon = quiet ? 'wait' : 'run';
    const agent =
      progress?.startedAt != null &&
      detail.journal?.find(
        (item) =>
          item.phase === task.phase &&
          item.source === 'execution' &&
          item.at === progress.startedAt &&
          item.specVersion === task.specVersion,
      )?.actor;
    const activity = activeSummary || tr('正在' + phaseLabel, phaseLabel + ' in progress');
    title = (
      <>
        {agent && agent !== 'Baton' ? agent + ' ' : ''}
        {activity}
        {quiet &&
          tr(
            '，' + minutesSinceUpdate + ' 分钟未收到新进展',
            ', no updates for ' + minutesSinceUpdate + ' min',
          )}
      </>
    );
    body = quiet ? (
      <>
        {tr(
          '最近一次记录在 ' + formatTime(lastAt) + '。',
          'Last recorded at ' + formatTime(lastAt) + '. ',
        )}
        {progress?.deadline != null &&
          tr(
            '本次执行截至 ' + formatTime(progress.deadline) + '。',
            'Deadline ' + formatTime(progress.deadline) + '. ',
          )}
        {tr('暂时没有更细的动作记录。', 'No more detailed activity recorded.')}
      </>
    ) : activeSummary && progress?.startedAt != null && progress?.deadline != null ? (
      tr(
        '本次 ' +
          formatTime(progress?.startedAt) +
          ' 开始，' +
          formatTime(progress?.deadline) +
          ' 截止',
        'Started at ' +
          formatTime(progress?.startedAt) +
          ' · Deadline ' +
          formatTime(progress?.deadline),
      )
    ) : progress?.phase === 'BASELINE' ? (
      tr(
        '完成起点检查后，再核对本轮改动。',
        'The starting version is checked separately from the changes.',
      )
    ) : task.phase === 'PLAN' ? (
      tr(
        '正在整理 ' + task.acceptance.length + ' 条验收条件，完成后检查开发环境。',
        'Preparing ' + task.acceptance.length + ' criteria before environment checks.',
      )
    ) : task.phase === 'AUTHOR_TESTS' ? (
      tr(
        '先验证新测试能否在旧版本上复现问题，再锁定测试。',
        'New tests must reproduce the original issue before they can be locked.',
      )
    ) : task.phase === 'VERIFY' ? (
      tr('必需检查通过后再交给独立审查者。', 'Required checks must pass before independent review.')
    ) : task.phase === 'FINALIZE' ? (
      tr(
        '正在确认本次证据是否属于当前候选和契约版本。',
        'Matching evidence to this candidate and contract version.',
      )
    ) : (
      tr('可以离开此页，稍后回来查看结果。', 'You can leave this page and return later.')
    );
  }

  const canExtend = !frozen && task.status === 'FAILED' && detail.attemptExtension;
  const timedOut =
    !frozen &&
    task.phase === 'REVIEW' &&
    (task.status === 'RUNNING' || task.status === 'FAILED') &&
    reviewTimeoutLabel(detail.reviewTimeoutRetries, locale);
  if (fault && !frozen) {
    title =
      fault === 'review_dispatch'
        ? tr('审查派工异常，系统已暂停', 'Review dispatch paused due to a system error')
        : fault === 'workspace'
          ? tr('工作区准备失败，系统已暂停', 'Workspace setup failed. Task paused.')
          : tr('后台执行异常，系统已暂停', 'Background execution failed. Task paused.');
    body =
      fault === 'review_dispatch'
        ? tr(
            '审查员尚未接手。原改动和检查记录已保留。重试会重新派工，无需答复或验收。',
            'No reviewer started. Your changes and checks are preserved. Retry to dispatch a reviewer. No reply or approval is needed.',
          )
        : tr(
            '当前进度已保留。排除故障后可从这里重试，无需答复。',
            'Progress is saved. Retry here once the issue is fixed. No reply is needed.',
          );
  } else if (task.status === 'FAILED' && !frozen) {
    if (canExtend && !progress?.failure)
      title = tr('常规执行次数已用完', 'Regular attempt limit reached');
    if (timedOut) {
      if (canExtend || progress?.failure) body = timedOut;
      else {
        title = timedOut;
        body = tr(
          '尚未取得独立审查结论，原候选和检查记录已保留。',
          'No independent verdict yet. The candidate and checks have been retained.',
        );
      }
    }
  }
  const actionPanel = pauseOpen ? (
    <InlinePanel disabled={pauseTask.state === 'pending'} onClose={closePanel}>
      <strong>{tr('暂停当前任务', 'Pause task')}</strong>
      <p>
        {task.status === 'QUEUED'
          ? tr('暂停后停止自动派工。', 'Automatic dispatch will pause.')
          : tr(
              'Baton 会请求执行者停止。只有确认停写后，才会显示已暂停。',
              'Baton requests a stop. The task pauses only after confirmation.',
            )}
      </p>
      <div className={t.actions}>
        <ActionButton
          type="button"
          state={pauseTask.state}
          error={pauseTask.error}
          timedOut={pauseTask.timedOut}
          disabled={pauseTask.state === 'pending'}
          onClick={() =>
            void pauseTask.run().then((ok) => {
              if (ok) closePanel();
            })
          }
        >
          {tr('确认暂停', 'Confirm pause')}
        </ActionButton>
        <button
          type="button"
          className={b.secondary}
          disabled={pauseTask.state === 'pending'}
          onClick={closePanel}
        >
          {tr('返回', 'Back')}
        </button>
      </div>
    </InlinePanel>
  ) : overlapOpen ? (
    <InlinePanel onClose={closePanel}>
      {detail.queueWait?.blockedBy.map((link) => (
        <p key={link.taskId}>
          <DetailCode>{link.taskId}</DetailCode> {link.paths.join('、')}
        </p>
      ))}
      <button type="button" className={t.link} onClick={() => onTarget('contract')}>
        {tr('查看任务范围', 'View scope')}
        <DetailIcon name="next" size={13} />
      </button>
      <div className={t.actions}>
        <button type="button" className={b.secondary} onClick={closePanel}>
          {tr('收起', 'Close')}
        </button>
      </div>
    </InlinePanel>
  ) : decisionOpen ? (
    <InlinePanel onClose={!originRequestId && !revOpen && !activeRevision ? closePanel : undefined}>
      {!waitingForStop && split && (
        <ReviewSplit
          key={JSON.stringify([task.id, split.requestId, split.revision])}
          task={task}
          view={split}
          canConfirm={owner && userConsole}
          answered={detail.requests.some(
            (r) => r.id === split.requestId && r.status === 'answered',
          )}
          refresh={refreshAll}
          embedded
          onResolved={() => {
            if (originRequestId) navigate?.({ kind: 'running', taskId });
          }}
        />
      )}
      {recovery && !waitingForStop && !isTerminal && (
        <section
          aria-label={
            routingRequest
              ? tr('派工受阻', 'Dispatch blocked')
              : tr('依赖审批', 'Dependency approval')
          }
          data-request-id={recovery.id}
        >
          {owner && userConsole && actorId && navigate && selectedTarget && currentRecovery ? (
            <ResolveSession
              actor={actorId}
              target={selectedTarget}
              returnId={returnId}
              kind={routingRequest ? 'routing' : 'dependency'}
              question={routingRequest?.question}
              navigate={navigate}
              refresh={refreshAll}
              embedded
            />
          ) : (
            <div className={s.needCard}>
              <strong>
                {routingRequest
                  ? tr('派工受阻', 'Dispatch blocked')
                  : tr('依赖构建需要单独批准', 'Dependency build requires separate approval')}
              </strong>
              <p>
                {!owner || !userConsole
                  ? tr(
                      '请由项目所有者在指挥台处理。',
                      'Ask the project owner to review this in the console.',
                    )
                  : tr(
                      '请从当前待办核对原请求。未确认停写前不会重新派工。',
                      'Review the original item. Dispatch requires a confirmed stop.',
                    )}
              </p>
              {!routingItem &&
                navigate &&
                requestItems
                  ?.filter(
                    (item) =>
                      item.projectId === project.id &&
                      item.taskId === taskId &&
                      (item.requestId ?? item.retry?.requestId) === recovery.id,
                  )
                  .map((item) => (
                    <button
                      key={item.itemId}
                      type="button"
                      className={b.secondary}
                      onClick={() => navigate(readConsolePage(needHref(item).split('?')[1]))}
                    >
                      {tr('查看原事项', 'View original item')}
                    </button>
                  ))}
              {navigate && (
                <button
                  type="button"
                  className={b.ghost}
                  onClick={() => navigate({ kind: 'home', focusNeeds: true })}
                >
                  {tr('查看最新待办', 'View current items')}
                </button>
              )}
            </div>
          )}
        </section>
      )}
      {/* invalid_model recovery card (R6.18, Task 29.3) */}
      {isInvalidModel && userConsole && !waitingForStop && !routingRequest && (
        <section
          className={s.needCard}
          data-testid="invalid-model-card"
          data-request-id={invalidModelRequest?.id}
          aria-label={tr('开发模型不可用', 'Developer model unavailable')}
        >
          <div className={s.needHead}>
            <span className={cx(s.tag, s.tagDanger)}>{tr('模型不可用', 'Model unavailable')}</span>
            <strong>
              {tr(
                '所选开发模型不可用或无权限',
                'Selected developer model is unavailable or unauthorized',
              )}
            </strong>
          </div>
          <p>
            {tr('原指定工具：', 'Requested tool: ')}
            <code>{task.developerPreference?.integrationId ?? tr('未知工具', 'Unknown tool')}</code>
            {tr('，模型：', ', model: ')}
            <code>{task.developerPreference?.model ?? tr('默认', 'Default')}</code>
            {tr('。', '.')}
            {task.error ? tr(` 错误摘要：${task.error}`, ` Error summary: ${task.error}`) : ''}
          </p>
          <div className={s.needBtns}>
            <ActionButton
              type="button"
              state={recoverDefaultModelAction.state}
              error={recoverDefaultModelAction.error}
              timedOut={recoverDefaultModelAction.timedOut}
              pendingLabel={tr('重试中…', 'Retrying…')}
              onClick={() => void recoverDefaultModelAction.run()}
            >
              {tr('改回工具默认模型并重试', 'Use tool default model & retry')}
            </ActionButton>
            <button
              type="button"
              className={b.ghost}
              onClick={() => {
                setSelectedIntegration(
                  task.developerPreference?.integrationId ?? integrations[0]?.integrationId ?? '',
                );
                setSelectedModel('');
                setChangeModelOpen((v) => !v);
              }}
            >
              {tr('更换开发模型', 'Change developer model')}
            </button>
            {onOpenAgents && (
              <button type="button" className={b.ghostCompact} onClick={onOpenAgents}>
                {tr('查看 Agent 页', 'Open Agents')}
              </button>
            )}
          </div>

          {changeModelOpen && (
            <div className={s.modelPicker} data-testid="change-model-panel">
              <div className={s.rowFlex}>
                <label className={s.field}>
                  {tr('开发工具', 'Developer tool')}
                  <select
                    className={f.control}
                    aria-label={tr('选择开发工具', 'Select developer tool')}
                    value={selectedIntegration}
                    onChange={(e) => setSelectedIntegration(e.target.value)}
                  >
                    {integrations.length > 0 ? (
                      integrations.map((it) => (
                        <option
                          key={it.integrationId}
                          value={it.integrationId}
                          disabled={!it.certifiedDeveloper}
                        >
                          {it.integrationId}
                          {!it.certifiedDeveloper ? tr('（未认证）', ' (uncertified)') : ''}
                        </option>
                      ))
                    ) : (
                      <option value={task.developerPreference?.integrationId ?? ''}>
                        {task.developerPreference?.integrationId ?? tr('当前工具', 'Current tool')}
                      </option>
                    )}
                  </select>
                </label>
                <label className={s.field}>
                  {tr(
                    '新模型 ID（留空表示使用工具默认）',
                    'New model ID (leave blank for tool default)',
                  )}
                  <input
                    type="text"
                    className={f.control}
                    aria-label={tr('新模型 ID', 'New model ID')}
                    placeholder={tr('例如 gpt-5.3-codex', 'e.g. gpt-5.3-codex')}
                    value={selectedModel}
                    onChange={(e) => setSelectedModel(e.target.value)}
                  />
                </label>
              </div>
              <div className={s.rowFlex}>
                <ActionButton
                  type="button"
                  state={recoverChangeModelAction.state}
                  error={recoverChangeModelAction.error}
                  timedOut={recoverChangeModelAction.timedOut}
                  pendingLabel={tr('提交中…', 'Submitting…')}
                  onClick={() => void recoverChangeModelAction.run()}
                >
                  {tr('确认更换并重试', 'Confirm & retry')}
                </ActionButton>
                <button
                  type="button"
                  className={b.ghostCompact}
                  onClick={() => setChangeModelOpen(false)}
                >
                  {tr('取消', 'Cancel')}
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Scope violation card (Task 29.3) */}
      {hasScopeViolation && (
        <section
          className={s.needCard}
          data-testid="scope-violation-card"
          data-request-id={scopeReq?.id}
          aria-label={tr('越界改动确认', 'Out-of-scope change confirmation')}
        >
          <div className={s.needHead}>
            <span className={cx(s.tag, s.tagWarn)}>
              {tr('需要你 · 范围越界', 'Needs you · Out of scope')}
            </span>
            <strong>{tr('改动超出了声明范围', 'Changes exceed declared scope')}</strong>
          </div>
          <p>
            {scopeReq?.question ||
              tr(
                '冻结候选时发现改动超出声明范围，确认前不会进入审查。',
                'Out-of-scope changes were detected when freezing the candidate. Review will not start until you confirm.',
              )}
          </p>
          {scopeViolationFiles.length > 0 && (
            <ul className={s.fileList} aria-label={tr('越界文件列表', 'Out-of-scope files')}>
              {scopeViolationFiles.map((f) => (
                <li key={f} className={s.fileChip}>
                  {f}
                </li>
              ))}
            </ul>
          )}
          {userConsole && !waitingForStop && !routingRequest && (
            <div className={s.needBtns}>
              <button
                type="button"
                className={b.primary}
                onClick={() => openRevisionPanel(scopeViolationFiles, 'scope_violation')}
              >
                {tr('扩大范围', 'Expand scope')}
              </button>
              <ActionButton
                type="button"
                variant="ghost"
                state={rejectScopeAction.state}
                error={rejectScopeAction.error}
                timedOut={rejectScopeAction.timedOut}
                pendingLabel={tr('处理中…', 'Processing…')}
                onClick={() => void rejectScopeAction.run()}
              >
                {tr('拒绝扩大', 'Reject expansion')}
              </ActionButton>
            </div>
          )}
        </section>
      )}

      {/* Circuit break and ESCALATE waiver adjudication (Task 37.3) */}
      {userConsole &&
        !waitingForStop &&
        !routingRequest &&
        (circuitBreakCtx || escalations.length > 0) && (
          <div data-request-id={circuitBreakCtx?.requestId ?? originRequest?.id}>
            <CircuitBreakWaiverView
              taskId={task.id}
              projectId={project.id}
              task={{
                id: task.id,
                goal: task.goal,
                status: task.status,
                specVersion: task.specVersion,
                repairRounds: task.repairRounds,
                maxRepairs: task.maxRepairs,
                circuitBreakExtended: task.circuitBreakExtended,
                handedOffBranch: task.handedOffBranch,
                branch: branchName,
              }}
              circuitBreak={circuitBreakCtx}
              escalations={escalations}
              onOpenRevise={(paths) => openRevisionPanel(paths, 'manual')}
              onResolved={() => void refreshAll()}
              embedded
            />
          </div>
        )}

      {!originRequestId && !revOpen && !activeRevision && (
        <div className={t.actions}>
          <button type="button" className={b.secondary} onClick={closePanel}>
            {tr('收起', 'Close')}
          </button>
        </div>
      )}
    </InlinePanel>
  ) : null;
  const actions = (
    <>
      {decision && (
        <button type="button" className={b.primary} onClick={() => showPanel('decision')}>
          {decision}
        </button>
      )}
      {overlap && (
        <button type="button" className={b.secondary} onClick={() => showPanel('overlap')}>
          {tr('查看重叠范围', 'View overlapping paths')}
        </button>
      )}
      {activeRun && task.phase === 'REPAIR' && (
        <button type="button" className={b.secondary} onClick={() => onTarget('review')}>
          {tr('查看问题', 'View issues')}
        </button>
      )}
      {canPause && !decision && task.phase !== 'REPAIR' && !overlap && (
        <button type="button" className={b.secondary} onClick={() => showPanel('pause')}>
          {tr('暂停', 'Pause')}
        </button>
      )}
      {canExtend && (
        <AttemptExtension
          key={canExtend.revision}
          taskId={taskId}
          projectId={project.id}
          offer={canExtend}
          reviewCheck
        />
      )}
      {retryControl}
      {isTerminal && !frozen && onOpenReport && !retryControl && !canExtend && (
        <button type="button" className={b.primary} onClick={() => onOpenReport(task.id)}>
          {task.status === 'DONE'
            ? tr('查看完成汇报', 'View completion report')
            : tr('查看汇报', 'View report')}
        </button>
      )}
      {frozen && (
        <button
          type="button"
          className={b.secondary}
          disabled={detailQuery.isFetching}
          onClick={() => {
            void refreshAll();
            void client.invalidateQueries({ queryKey: ['task-stop'] });
          }}
        >
          {tr('核对停写', 'Check stop')}
        </button>
      )}
      {manage &&
        (task.status === 'PAUSED' || canContinueAfterAnswer) &&
        !detail.reviewSplit &&
        !task.handedOffBranch &&
        !waitingForStop &&
        !task.stopRequested &&
        !task.activeRun &&
        !isExecuting(execution) &&
        !recovery && (
          <ActionButton
            type="button"
            variant="secondary"
            state={resumeTaskAction.state}
            error={resumeTaskAction.error}
            pendingLabel={tr('继续中…', 'Resuming…')}
            onClick={() => void resumeTaskAction.run()}
          >
            {fault === 'review_dispatch'
              ? tr('重试审查', 'Retry review')
              : fault
                ? tr('重试', 'Retry')
                : tr('继续任务', 'Resume task')}
          </ActionButton>
        )}
    </>
  );
  const stopBlock = <TaskStopProgress stop={stop} embedded />;
  const focus = (
    <div className={s.focus}>
      {access ||
        signOff ||
        (!questionPrimary && (
          <TaskFocus title={title} icon={icon} body={body} actions={!actionPanel && actions}>
            {actionPanel || steps}
            {stopBlock}
          </TaskFocus>
        ))}
      {(access || signOff || questionPrimary) && stopBlock}
      {cards}
    </div>
  );
  const journalCount = detail.journal?.length ?? detail.activity?.length ?? 0;
  const hasBadEvidence =
    gateChecks.some((g) => g.status === 'FAIL') ||
    (v?.checks.some((c) => c.status === 'fail') ?? false);
  const hasWarnEvidence =
    gateChecks.some((g) => ['ERROR', 'ESCALATE', 'WARN'].includes(g.status)) || hasGateBlock;
  return (
    <TaskDetail
      taskId={task.id}
      title={task.title || task.goal}
      onBack={onBack}
      backText={backText}
      backLabel={backLabel}
      updatedAt={detailQuery.dataUpdatedAt}
      badges={{
        journal: journalCount ? { count: journalCount } : undefined,
        evidence: hasBadEvidence ? { tone: 'bad' } : hasWarnEvidence ? { tone: 'warn' } : undefined,
      }}
      meta={
        <DetailMeta
          branch={project.targetBranch}
          specVersion={task.specVersion}
          candidateId={latestCandidate?.id}
          onBranch={() => onTarget('workspace')}
          onContract={() => onTarget('contract')}
          onCandidate={() =>
            onTarget(latestCandidate?.base && latestCandidate.tree ? 'diff' : 'workspace')
          }
        >
          {(task.riskLevel === 'high' || detail.candidateRisk?.tier === 'high') && (
            <span className={s.highRisk}>
              <DetailIcon name="warn" tone="warn" size={14} />
              {tr('高风险', 'High risk')}
            </span>
          )}
          {task.repairRounds > 0 && (
            <span>
              <DetailIcon name="retry" size={14} />
              {tr('修复轮 ', 'Repair ')}
              {task.repairRounds}/{task.maxRepairs}
            </span>
          )}
        </DetailMeta>
      }
      menu={
        <>
          {canPause && (task.phase === 'REPAIR' || overlap) && (
            <button type="button" onClick={() => showPanel('pause')}>
              <DetailIcon name="pause" />
              {tr('暂停', 'Pause')}
            </button>
          )}
          {userConsole && !isTerminal && !frozen && (
            <button type="button" onClick={() => openRevisionPanel()}>
              <DetailIcon name="edit" />
              {tr('修改契约', 'Revise contract')}
            </button>
          )}
          {canCancel && (
            <button
              type="button"
              className={t.dangerItem}
              onClick={() => setCancelTarget(cancelKey)}
            >
              <DetailIcon name="stop" />
              {tr('取消任务', 'Cancel task')}
            </button>
          )}
        </>
      }
      focus={focus}
      tab={tab}
      onTab={openTab}
      overview={overview}
      info={info}
      evidence={evidence}
      journal={
        <TaskJournal
          detail={detail}
          full
          phase={phaseFilter}
          onTarget={onTarget}
          stopped={stopped || quiet}
        />
      }
    >
      {task.status === 'RUNNING' && timedOut && (
        <p role="status" className={s.subNote}>
          {timedOut}
        </p>
      )}
      {event && (
        <div className={s.reaction} aria-hidden="true">
          <Mascot mood="idle" reaction={event.reaction} />
        </div>
      )}
      {checkoutCommand && (
        <section className={s.banner}>
          <label className={s.field}>
            {tr('请在项目仓库切换到接管分支', 'Switch to the handoff branch in your repository')}
            <div className={s.rowFlex}>
              <input
                className={f.control}
                readOnly
                value={checkoutCommand}
                onFocus={(e) => e.currentTarget.select()}
              />
              <DetailCopy value={checkoutCommand} text={tr('复制命令', 'Copy command')} />
            </div>
          </label>
          {canCancel && (
            <button
              type="button"
              className={b.dangerText}
              onClick={() => setCancelTarget(cancelKey)}
            >
              {tr('我已手动处理完，取消此任务', 'Finished manually, cancel this task')}
            </button>
          )}
        </section>
      )}
      {isRevisionStopWindow && (
        <div
          className={cx(s.banner, s.bannerWarn)}
          role="status"
          data-testid="revision-stop-banner"
        >
          <span>
            <strong>
              {stopNeedsDecision
                ? tr(
                    '停写等待超时，请处理本次契约修改',
                    'Stop confirmation timed out. Review this revision.',
                  )
                : tr('正在停止以应用契约修改', 'Stopping to apply contract revision')}
            </strong>
            {!stopNeedsDecision &&
              tr(
                ' · 等待当前执行者停写确认后再应用新契约版本。',
                ' · Waiting for the current executor to confirm stop before applying the new contract version.',
              )}
          </span>
          <button type="button" className={b.ghostCompact} onClick={() => setRevOpen(true)}>
            {tr('查看修改详情', 'View revision details')}
          </button>
        </div>
      )}

      {canCancel && cancelTarget === cancelKey && (
        <CancelTaskDialog
          task={task}
          onClose={() => setCancelTarget(null)}
          onConfirm={() => {
            setCancelTarget(null);
            if (canCancel) stop.submit();
          }}
        />
      )}

      {isExecuting(execution) &&
        !(
          activeSummary &&
          execution?.action === 'check' &&
          execution.state === 'running' &&
          !execution.stopRequested
        ) && <ExecutionStatus execution={execution} foldConfirmed compact className={s.subNote} />}
      {!waitingForStop && statusMessage && (
        <div className={s.statusMsg} role="status">
          {statusMessage}
        </div>
      )}
      {noCurrentAction && (
        <div className={cx(s.banner, s.bannerWarn)} role="status">
          {tr(
            '没有可用的处理动作，请刷新并核对最新待办和权限。',
            'No available action. Refresh and check current items and permissions.',
          )}
        </div>
      )}
      {/* Contract Revision Slide-Over Drawer (Task 29.3, R19) */}
      {(revOpen || activeRevision) && allowRevision && (
        <RevisionDrawerDialog
          label={tr('修改契约', 'Revise contract')}
          locked={Boolean(activeRevision)}
          onClose={() => setRevOpen(false)}
        >
          <div className={s.revHeader}>
            <div className={s.needHead}>
              <strong>{tr('修改契约', 'Revise contract')}</strong>
              <span className={cx(s.tag, s.tagGray)}>
                {tr(
                  `当前版本 v${task.specVersion} → v${task.specVersion + 1}`,
                  `Current v${task.specVersion} → v${task.specVersion + 1}`,
                )}
              </span>
              {isRevisionStopWindow && !stopNeedsDecision && (
                <span className={cx(s.tag, s.tagWarn)}>
                  {tr('正在停止以应用契约修改', 'Stopping to apply contract revision')}
                </span>
              )}
            </div>
            {!activeRevision && (
              <button
                type="button"
                className={b.icon}
                aria-label={tr('关闭', 'Close')}
                onClick={() => setRevOpen(false)}
              >
                <CloseIcon />
              </button>
            )}
          </div>

          <div className={s.revBody}>
            <div className={s.voidNotice} data-testid="revision-void-notice">
              {activeRevision?.preview.voidNotice &&
              activeRevision.preview.voidNotice !== REVISION_VOID_NOTICE
                ? activeRevision.preview.voidNotice
                : tr(
                    REVISION_VOID_NOTICE,
                    'If the task completes before you confirm, this revision will be voided',
                  )}
            </div>

            {!activeRevision &&
              (() => {
                const revFormError = revError ?? createRevisionAction.error;
                return (
                  <>
                    <label className={s.field}>
                      {tr('任务目标', 'Task goal')}
                      <input
                        type="text"
                        className={f.control}
                        aria-label={tr('修改任务目标', 'Edit task goal')}
                        aria-invalid={revFormError ? true : undefined}
                        aria-describedby={revFormError ? revErrorId : undefined}
                        value={revGoal}
                        onChange={(e) => {
                          setRevGoal(e.target.value);
                          if (revError) setRevError(null);
                        }}
                      />
                    </label>
                    <label className={s.field}>
                      {tr(
                        '新增范围路径（每行或逗号分隔）',
                        'Add scope paths (one per line or comma-separated)',
                      )}
                      <textarea
                        className={f.control}
                        aria-label={tr('新增范围路径', 'Add scope paths')}
                        aria-invalid={revFormError ? true : undefined}
                        aria-describedby={revFormError ? revErrorId : undefined}
                        placeholder={tr('例如 src/auth/legacy.ts', 'e.g. src/auth/legacy.ts')}
                        value={revAddScopes}
                        onChange={(e) => {
                          setRevAddScopes(e.target.value);
                          if (revError) setRevError(null);
                        }}
                      />
                    </label>
                    <label className={s.field}>
                      {tr('移除范围路径（可选）', 'Remove scope paths (optional)')}
                      <input
                        type="text"
                        className={f.control}
                        aria-label={tr('移除范围路径', 'Remove scope paths')}
                        aria-invalid={revFormError ? true : undefined}
                        aria-describedby={revFormError ? revErrorId : undefined}
                        value={revRemoveScopes}
                        onChange={(e) => {
                          setRevRemoveScopes(e.target.value);
                          if (revError) setRevError(null);
                        }}
                      />
                    </label>
                    {task.acceptance.map((text, index) => {
                      const id = task.acceptanceIds?.[index] ?? `AC-${index + 1}`;
                      if (revAcChanges[id] === null) return null;
                      return (
                        <div key={id} className={s.acEditRow}>
                          <label className={s.field}>
                            {id}
                            <input
                              className={f.control}
                              aria-invalid={revFormError ? true : undefined}
                              aria-describedby={revFormError ? revErrorId : undefined}
                              value={revAcChanges[id] ?? text}
                              onChange={(e) => {
                                setRevAcChanges({ ...revAcChanges, [id]: e.target.value });
                                if (revError) setRevError(null);
                              }}
                            />
                          </label>
                          <button
                            type="button"
                            className={b.ghost}
                            aria-label={tr(`删除 ${id}`, `Remove ${id}`)}
                            onClick={() => {
                              setRevAcChanges({ ...revAcChanges, [id]: null });
                              if (revError) setRevError(null);
                            }}
                          >
                            {tr('删除', 'Remove')}
                          </button>
                        </div>
                      );
                    })}
                    <label className={s.field}>
                      {tr(
                        '新增验收条件（每行一条，可选）',
                        'Add acceptance criteria (one per line, optional)',
                      )}
                      <textarea
                        className={f.control}
                        aria-label={tr('新增验收条件', 'Add acceptance criteria')}
                        aria-invalid={revFormError ? true : undefined}
                        aria-describedby={revFormError ? revErrorId : undefined}
                        value={revAddAc}
                        onChange={(e) => {
                          setRevAddAc(e.target.value);
                          if (revError) setRevError(null);
                        }}
                      />
                    </label>
                    {revFormError && (
                      <p id={revErrorId} className={a.fieldError} role="alert">
                        {revFormError}
                      </p>
                    )}
                    <div className={s.rowFlex}>
                      <ActionButton
                        type="button"
                        state={createRevisionAction.state}
                        error={null}
                        timedOut={createRevisionAction.timedOut}
                        pendingLabel={tr('生成预览…', 'Generating preview…')}
                        onClick={() => void createRevisionAction.run()}
                      >
                        {tr('预览修改影响', 'Preview impact')}
                      </ActionButton>
                      <button
                        type="button"
                        className={b.secondary}
                        onClick={() => setRevOpen(false)}
                      >
                        {tr('关闭', 'Close')}
                      </button>
                    </div>
                  </>
                );
              })()}

            {activeRevision && (
              <div className={s.previewBox} data-testid="revision-preview">
                <div>
                  <strong>{tr('契约版本升版：', 'Contract version bump: ')}</strong>
                  <code>
                    v{activeRevision.preview.specVersion.from} → v
                    {activeRevision.preview.specVersion.to}
                  </code>
                </div>

                {activeRevision.preview.fieldDiff.goal && (
                  <div>
                    <strong>{tr('目标变更：', 'Goal change: ')}</strong>
                    <span>
                      {activeRevision.preview.fieldDiff.goal.from} →{' '}
                      {activeRevision.preview.fieldDiff.goal.to}
                    </span>
                  </div>
                )}

                {activeRevision.preview.fieldDiff.acceptance && (
                  <div className={s.diffGroup}>
                    <strong>{tr('验收条件变更', 'Acceptance changes')}</strong>
                    <div>
                      <del className={s.diffDel}>
                        {activeRevision.preview.fieldDiff.acceptance.from.join(' · ')}
                      </del>
                    </div>
                    <div>
                      <ins className={s.diffIns}>
                        {activeRevision.preview.fieldDiff.acceptance.to.join(' · ')}
                      </ins>
                    </div>
                  </div>
                )}
                {activeRevision.preview.fieldDiff.scopePaths && (
                  <div>
                    <strong>{tr('范围变更：', 'Scope change: ')}</strong>
                    {activeRevision.preview.fieldDiff.scopePaths.added.length > 0 && (
                      <ins className={s.diffIns}>
                        + {activeRevision.preview.fieldDiff.scopePaths.added.join(', ')}
                      </ins>
                    )}{' '}
                    {activeRevision.preview.fieldDiff.scopePaths.removed.length > 0 && (
                      <del className={s.diffDel}>
                        - {activeRevision.preview.fieldDiff.scopePaths.removed.join(', ')}
                      </del>
                    )}
                  </div>
                )}

                <div>
                  <strong>
                    {tr(
                      '以下旧证据将失去门禁资格（需按新契约重新产生）：',
                      'The following evidence will become ineligible for gating (must be regenerated under the new contract):',
                    )}
                  </strong>
                  <ul
                    className={s.fileList}
                    aria-label={tr('失去资格的证据列表', 'Ineligible evidence list')}
                  >
                    {activeRevision.preview.ineligibleEvidence.checkRunIds.map((id) => (
                      <li key={`chk-${id}`} className={s.fileChip}>
                        {tr(`检查 ${id}`, `Check ${id}`)}
                      </li>
                    ))}
                    {activeRevision.preview.ineligibleEvidence.reviewIds.map((id) => (
                      <li key={`rev-${id}`} className={s.fileChip}>
                        {tr(`审查 ${id}`, `Review ${id}`)}
                      </li>
                    ))}
                    {activeRevision.preview.ineligibleEvidence.approvalIds.map((id) => (
                      <li key={`app-${id}`} className={s.fileChip}>
                        {tr(`批准 ${id}`, `Approval ${id}`)}
                      </li>
                    ))}
                    {activeRevision.preview.ineligibleEvidence.checkRunIds.length === 0 &&
                      activeRevision.preview.ineligibleEvidence.reviewIds.length === 0 &&
                      activeRevision.preview.ineligibleEvidence.approvalIds.length === 0 && (
                        <li className={s.fileChip}>
                          {tr('暂无已失效证据', 'No invalidated evidence')}
                        </li>
                      )}
                  </ul>
                </div>

                <div className={s.rowFlex}>
                  {stopNeedsDecision && (
                    <ActionButton
                      type="button"
                      state={retryRevisionStop.state}
                      error={retryRevisionStop.error}
                      onClick={() => void retryRevisionStop.run()}
                    >
                      {tr('重试停止', 'Retry stop')}
                    </ActionButton>
                  )}
                  {!isRevisionStopWindow && (
                    <ActionButton
                      type="button"
                      state={confirmRevisionAction.state}
                      error={confirmRevisionAction.error}
                      timedOut={confirmRevisionAction.timedOut}
                      pendingLabel={tr('确认中…', 'Confirming…')}
                      onClick={() => void confirmRevisionAction.run()}
                    >
                      {tr('确认修改契约', 'Confirm revision')}
                    </ActionButton>
                  )}
                  <ActionButton
                    type="button"
                    variant="secondary"
                    state={cancelRevisionAction.state}
                    error={cancelRevisionAction.error}
                    timedOut={cancelRevisionAction.timedOut}
                    pendingLabel={tr('取消中…', 'Cancelling…')}
                    unavailable={
                      isRevisionStopWindow && !stopNeedsDecision
                        ? tr(
                            REVISION_STOP_IN_PROGRESS_MESSAGE,
                            'Stop request already sent and cannot be undone; once applied, you can start a new contract revision to revert.',
                          )
                        : null
                    }
                    onClick={() => void cancelRevisionAction.run()}
                  >
                    {stopNeedsDecision
                      ? tr('取消本次修改', 'Cancel this revision')
                      : tr('取消修改', 'Cancel revision')}
                  </ActionButton>
                </div>
              </div>
            )}
          </div>
        </RevisionDrawerDialog>
      )}
    </TaskDetail>
  );
}

import { AttemptBudget, AttemptExtension, type BudgetDetail } from './AttemptBudget';
import { needHref } from '../model';
import { readConsolePage, type ConsolePage } from '../navigate';
import { ReviewSplit } from './ReviewSplit';
import { ResolveSession } from './ResolveSession';
import { rejectionLabel, waitLabel } from './routingLabels';
import { useReviewRetry, type ReviewRetryOffer } from './ReviewRetry';
import { ExecutionStatus, isExecuting, reviewTimeoutLabel } from './ExecutionStatus';
import { TaskStopProgress, useTaskStop } from './TaskStop';
import { DeliveryQuality } from './DeliveryQuality';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useId, useRef, useState } from 'react';
import { useBatonReaction } from '../hooks/useBatonReaction';
import { Mascot } from './Mascot';
import { api, ApiError } from '../api';
import { cx } from '../cx';
import { useAction } from '../hooks/useAction';
import { type Locale, tr as trLocale, useI18n } from '../i18n';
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
} from '../types';
import { ActionButton } from './ActionButton';
import {
  CircuitBreakWaiverView,
  waiverContext,
  type DependencyApprovalContext,
} from './CircuitBreakWaiverView';
import { ErrorLine } from './Message';
import f from '../styles/form.module.css';
import s from './RunningView.module.css';
import d from './Dialog.module.css';
import p from '../styles/page.module.css';
import { PageHeader } from './PageHeader';
import { Skeleton } from './Skeleton';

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
  actorId?: string;
  taskId: string;
  processing?: TodayProcessing | null;
  project: ProjectView;
  onBack: () => void;
  onOpenReport?: (taskId: string) => void;
  routingItem?: NeedsYouItem;
  owner?: boolean;
  userConsole?: boolean;
  manage?: boolean;
  requestItems?: NeedsYouItem[];
  returnId?: string;
  navigate?: (page: ConsolePage) => void;
  onOpenAgents?: () => void;
}

const STATUS_LABEL: Record<
  Status,
  { text: string; en: string; tone: 'info' | 'ok' | 'warn' | 'danger' | 'gray' }
> = {
  DRAFT: { text: '草稿', en: 'Draft', tone: 'gray' },
  QUEUED: { text: '排队中', en: 'Queued', tone: 'gray' },
  RUNNING: { text: '进行中', en: 'Running', tone: 'info' },
  WAITING_INPUT: { text: '等你确认', en: 'Needs you', tone: 'warn' },
  PAUSED: { text: '已暂停', en: 'Paused', tone: 'gray' },
  RECOVERING: { text: '恢复中', en: 'Recovering', tone: 'warn' },
  DONE: { text: '已通过门禁', en: 'Gate passed', tone: 'ok' },
  FAILED: { text: '已失败', en: 'Failed', tone: 'danger' },
  CANCELLED: { text: '已取消', en: 'Cancelled', tone: 'gray' },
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

const GATE_LABEL: Record<RunningGateCheck['gateLevel'], { zh: string; en: string }> = {
  GATE_1_BOUNDARY: { zh: 'Gate 1 · 边界检查', en: 'Gate 1 · Boundary' },
  GATE_2_SEMANTIC: { zh: 'Gate 2 · 语义防雷', en: 'Gate 2 · Semantic' },
  GATE_3_SANDBOX_TEST: { zh: 'Gate 3 · 沙箱测试', en: 'Gate 3 · Sandbox Test' },
};

const ERROR_KIND_LABEL: Record<string, { zh: string; en: string }> = {
  env: { zh: '环境异常', en: 'Environment error' },
  cache_missing: { zh: '依赖缓存缺失', en: 'Dependency cache missing' },
  timeout: { zh: '执行超时', en: 'Execution timed out' },
  sandbox: { zh: '沙箱异常', en: 'Sandbox error' },
};

const DEVIATION_REASON_LABEL: Record<string, { zh: string; en: string }> = {
  quota_limited: { zh: '原指定工具额度受限', en: 'Requested tool is quota-limited' },
  role_unverified: {
    zh: '原指定工具开发角色未认证',
    en: 'Requested tool is not certified for developer role',
  },
  failed_this_attempt: {
    zh: '原指定工具本轮执行失败',
    en: 'Requested tool failed this attempt',
  },
};

function statusToneClass(tone: 'info' | 'ok' | 'warn' | 'danger' | 'gray'): string {
  if (tone === 'ok') return s.tagOk;
  if (tone === 'warn') return s.tagWarn;
  if (tone === 'danger') return s.tagDanger;
  if (tone === 'gray') return s.tagGray;
  return '';
}

function gateStatusBadge(status: RunningGateCheck['status'] | 'PENDING', locale: Locale) {
  switch (status) {
    case 'PASS':
      return { text: 'PASS', cls: s.tagOk };
    case 'WAIVED':
      return { text: 'WAIVED', cls: s.tagWarn };
    case 'WARN':
      return { text: 'WARN', cls: s.tagWarn };
    case 'ERROR':
      return { text: trLocale('ERROR · 环境错误', 'ERROR · Env Error', locale), cls: s.tagWarn };
    case 'ESCALATE':
      return {
        text: trLocale('ESCALATE · 需裁决', 'ESCALATE · Decision Needed', locale),
        cls: s.tagDanger,
      };
    case 'FAIL':
      return {
        text: trLocale('FAIL · 候选失败', 'FAIL · Candidate Failed', locale),
        cls: s.tagDanger,
      };
    case 'SKIPPED':
      return { text: 'SKIPPED', cls: s.tagGray };
    default:
      return { text: trLocale('待运行', 'Pending', locale), cls: s.tagGray };
  }
}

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
    'WARN',
    'WAIVED',
    'PASS',
    'SKIPPED',
  ];
  for (const st of order) {
    if (items.some((i) => i.status === st)) return { status: st, items };
  }
  return { status: items[0].status, items };
}

function latestRoutingByPhase(
  decisions: RunningRoutingDecision[],
): Map<string, RunningRoutingDecision> {
  const map = new Map<string, RunningRoutingDecision>();
  for (const d of decisions) {
    const prev = map.get(d.phase);
    if (!prev || (d.createdAt ?? 0) >= (prev.createdAt ?? 0)) {
      map.set(d.phase, d);
    }
  }
  return map;
}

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

function mentionsAgentContext(question: string): boolean {
  return /agent|qa|认证|额度|quota|reviewer|审查者|certif|harness/i.test(question);
}

function useRequestWrite(taskId: string) {
  const client = useQueryClient();
  const { tr } = useI18n();
  return async (method: 'tasks_approve' | 'tasks_answer', params: object) => {
    try {
      await api(method, { taskId, ...params });
    } catch (error) {
      if (error instanceof ApiError && [403, 409].includes(error.status)) {
        await Promise.all(
          [['task-detail', taskId], ['needs-you'], ['identity']].map((queryKey) =>
            client.invalidateQueries({ queryKey }),
          ),
        );
        throw new Error(
          tr(
            '请求或权限已变化，请刷新并核对最新待办。',
            'Request or access changed. Refresh and check current items.',
          ),
        );
      }
      throw error;
    }
  };
}

function HumanAcceptanceNeedCard({
  taskId,
  candidateId,
  request,
  onResolved,
}: {
  taskId: string;
  candidateId: string;
  request: RunningRequestItem;
  onResolved: (msg: string) => Promise<void>;
}) {
  const { tr } = useI18n();
  const write = useRequestWrite(taskId);
  const [changesOpen, setChangesOpen] = useState(false);
  const [changesText, setChangesText] = useState('');

  const approveAction = useAction(async () => {
    await write('tasks_approve', {
      candidateId,
      source: 'command_center',
    });
    await onResolved(tr('已确认验收通过。', 'Candidate approved.'));
  });

  const requestChangesAction = useAction(async () => {
    const trimmed = changesText.trim();
    if (!trimmed) return;
    await write('tasks_answer', {
      requestId: request.id,
      text: trimmed,
    });
    setChangesText('');
    setChangesOpen(false);
    await onResolved(tr('已提交继续修改意见。', 'Change request submitted.'));
  });

  const submitted = [approveAction.state, requestChangesAction.state].some(
    (state) => state === 'pending' || state === 'ok',
  );
  return (
    <section
      className={s.needCard}
      data-testid="human-acceptance-need-card"
      data-request-id={request.id}
      aria-label={tr('需要你决定 · 人工验收确认', 'Decision needed · Human acceptance')}
    >
      <div className={s.needHead}>
        <span className={cx(s.tag, s.tagWarn)}>{tr('需要你决定', 'Decision needed')}</span>
        <strong>{tr('待你验收确认', 'Awaiting your sign-off')}</strong>
      </div>
      <p className={s.needQuestion}>
        {request.question ||
          tr(`待验收候选 ${candidateId}`, `Candidate awaiting approval: ${candidateId}`)}
      </p>
      <div className={s.needBtns}>
        <ActionButton
          type="button"
          state={approveAction.state}
          error={approveAction.error}
          timedOut={approveAction.timedOut}
          pendingLabel={tr('确认中…', 'Approving…')}
          disabled={submitted}
          onClick={() => void approveAction.run()}
        >
          {tr('确认验收通过', 'Approve & Complete')}
        </ActionButton>
        <button
          type="button"
          className={b.ghost}
          disabled={submitted}
          onClick={() => setChangesOpen((v) => !v)}
        >
          {tr('要求继续修改', 'Request changes')}
        </button>
      </div>
      {changesOpen && (
        <form
          className={s.replyForm}
          onSubmit={(e) => {
            e.preventDefault();
            if (!submitted && changesText.trim()) void requestChangesAction.run();
          }}
        >
          <input
            type="text"
            className={s.replyInput}
            aria-label={tr('修改意见', 'Requested changes')}
            placeholder={tr('输入需要继续修改的原因…', 'Describe the changes needed…')}
            value={changesText}
            onChange={(e) => setChangesText(e.target.value)}
          />
          <ActionButton
            type="submit"
            variant="ghost"
            state={requestChangesAction.state}
            error={requestChangesAction.error}
            timedOut={requestChangesAction.timedOut}
            pendingLabel={tr('发送中…', 'Sending…')}
            disabled={submitted || !changesText.trim()}
          >
            {tr('发送修改意见', 'Send feedback')}
          </ActionButton>
        </form>
      )}
    </section>
  );
}

function GenericNeedCard({
  taskId,
  request,
  onOpenAgents,
  onResolved,
}: {
  taskId: string;
  request: RunningRequestItem;
  onOpenAgents?: () => void;
  onResolved: (msg: string) => Promise<void>;
}) {
  const { tr } = useI18n();
  const write = useRequestWrite(taskId);
  const [replyText, setReplyText] = useState('');

  const answerAction = useAction(async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    await write('tasks_answer', {
      requestId: request.id,
      text: trimmed,
    });
    setReplyText('');
    await onResolved(tr('已发送答复。', 'Reply sent.'));
  });

  const submitted = answerAction.state === 'pending' || answerAction.state === 'ok';
  const options = Array.isArray(request.options) ? request.options.filter(Boolean) : [];
  const showAgentsLink = Boolean(onOpenAgents && mentionsAgentContext(request.question));

  return (
    <section
      className={s.needCard}
      data-testid="decision-need-card"
      data-request-id={request.id}
      aria-label={tr('需要你决定', 'Needs your decision')}
    >
      <div className={s.needHead}>
        <span className={cx(s.tag, s.tagWarn)}>{tr('需要你决定', 'Needs your decision')}</span>
      </div>
      <p className={s.needQuestion}>{request.question}</p>
      {options.length > 0 && (
        <div className={s.optionRow} role="group" aria-label={tr('快捷选项', 'Quick options')}>
          {options.map((opt) => (
            <button
              key={opt}
              type="button"
              className={b.secondary}
              disabled={submitted}
              onClick={() => void answerAction.run(opt)}
            >
              {opt}
            </button>
          ))}
        </div>
      )}
      <form
        className={s.replyForm}
        onSubmit={(e) => {
          e.preventDefault();
          if (!submitted && replyText.trim()) void answerAction.run(replyText);
        }}
      >
        <input
          type="text"
          className={s.replyInput}
          aria-label={tr('输入答复', 'Enter reply')}
          placeholder={tr('输入你的决定或答复…', 'Type your decision or reply…')}
          value={replyText}
          onChange={(e) => setReplyText(e.target.value)}
        />
        <ActionButton
          type="submit"
          state={answerAction.state}
          error={answerAction.error}
          timedOut={answerAction.timedOut}
          pendingLabel={tr('发送中…', 'Sending…')}
          disabled={submitted || !replyText.trim()}
        >
          {tr('发送答复', 'Send reply')}
        </ActionButton>
        {showAgentsLink && (
          <button type="button" className={b.ghostCompact} onClick={onOpenAgents}>
            {tr('查看 Agent 状态', 'View Agent status')}
          </button>
        )}
      </form>
    </section>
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
    >
      <div className={s.cancelTitle}>
        <h2 className={d.heading} id={heading}>
          {tr('请求取消任务？', 'Request task cancellation?')}
        </h2>
        <button
          className={b.icon}
          type="button"
          aria-label={tr('关闭', 'Close')}
          onClick={() => ref.current?.close()}
        >
          ×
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
        <button type="button" className={b.ghost} onClick={() => ref.current?.close()}>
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
}: {
  projectId: string;
  taskId: string;
  candidate: RunningTaskDetail['candidates'][number];
}) {
  const { tr } = useI18n();
  const [open, setOpen] = useState(false);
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
    <details className={s.more} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className={s.moreSummary}>
        {tr('查看本次改动', 'View changes')}
        <code>{id.slice(0, 12)}</code>
      </summary>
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
          <pre className={s.diffPre}>{diff.data?.diff}</pre>
        ))}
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
  taskId,
  processing,
  project,
  onBack,
  onOpenReport,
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

  if (detailQuery.isLoading || (!detailQuery.error && !detailQuery.isFetchedAfterMount)) {
    return (
      <div className={s.wrap}>
        <button type="button" className={p.back} onClick={onBack}>
          {tr('← 今天', '← Today')}
        </button>
        <Skeleton shape="page" label={tr('正在加载任务详情…', 'Loading task details…')} />
      </div>
    );
  }

  if (
    detailQuery.error ||
    !task ||
    !detail ||
    task.id !== taskId ||
    task.projectId !== project.id
  ) {
    return (
      <div className={s.wrap}>
        <button type="button" className={p.back} onClick={onBack}>
          {tr('← 今天', '← Today')}
        </button>
        <ErrorLine
          text={detailQuery.error?.message ?? tr('未能读取任务信息', 'Failed to load task details')}
        />
      </div>
    );
  }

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
    return (
      <section
        className={s.wrap}
        aria-label={
          originRequest
            ? tr('原待办', 'Original request')
            : routingItem?.retry
              ? tr('派工受阻', 'Dispatch blocked')
              : tr('待办已变化', 'Item changed')
        }
      >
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
        <p role="status">
          {originRequest
            ? tr(
                '原请求尚未处理。任务已结束，当前不能答复。',
                'This request is still open. The task has ended and cannot receive answers.',
              )
            : tr(
                '原事项已处理、已变化或不再可见。',
                'The selected item was resolved, changed or is no longer visible.',
              )}
        </p>
        <button type="button" className={p.back} onClick={onBack}>
          {tr('查看最新待办', 'View current items')}
        </button>
      </section>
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
    !waitingForStop && task.status === 'FAILED' && task.phase === 'REVIEW'
      ? reviewRetry.control(detail.reviewRetry)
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
  const statusInfo = STATUS_LABEL[task.status] ?? {
    text: task.status,
    en: task.status,
    tone: 'gray' as const,
  };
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
      (candidate) => candidate.specVersion === task.specVersion && candidate.purpose !== 'baseline',
    ) ?? null;
  const branchName = detail.branch || tr('分支待确认', 'Branch unconfirmed');
  // The service uses this placeholder before it has a named branch. Keep the raw value for Git.
  const branchTitle = detail.branch === `baton/${task.id}` ? task.title?.trim() || task.goal : null;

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
  const gate3Blocker = detail.requests.find(
    (r) => r.status === 'open' && r.meta?.gateLevel === 'GATE_3_SANDBOX_TEST',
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
  const noCurrentAction =
    !waitingForStop &&
    task.status === 'WAITING_INPUT' &&
    (!hasAnyNeedsCard || (!userConsole && !routingRequest && !split));

  async function handleNeedResolved(msg: string) {
    setStatusMessage(msg);
    play('hop');
    await refreshAll();
  }

  // Phase bar (v0.8 optional AUTHOR_TESTS)
  const showAuthorTests = Boolean(
    task.phase === 'AUTHOR_TESTS' || task.riskLevel === 'high' || detail.authorTests?.enabled,
  );
  const steps: Array<{ key: Phase; label: string; sub: string }> = [
    { key: 'PLAN', label: tr('整理', 'Plan'), sub: tr('协调者', 'Coordinator') },
    ...(showAuthorTests
      ? [
          {
            key: 'AUTHOR_TESTS' as const,
            label: tr('先红测试', 'Red Tests'),
            sub:
              detail.authorTests?.status === 'red_verified'
                ? tr('初始必红已校验', 'Initial red verified')
                : detail.authorTests?.status === 'locked'
                  ? tr('验收测试已锁定', 'Acceptance tests locked')
                  : detail.authorTests?.status === 'running'
                    ? tr('QA 编写中', 'QA authoring')
                    : tr('QA 验收测试', 'QA acceptance tests'),
          },
        ]
      : []),
    {
      key: 'IMPLEMENT',
      label: tr('开发', 'Implement'),
      sub:
        task.repairRounds > 0
          ? tr(
              `修复 ${task.repairRounds}/${task.maxRepairs}`,
              `Repair ${task.repairRounds}/${task.maxRepairs}`,
            )
          : tr('开发执行', 'Development'),
    },
    { key: 'VERIFY', label: tr('检查', 'Verify'), sub: 'Gate 1/2/3' },
    { key: 'REVIEW', label: tr('审查', 'Review'), sub: tr('独立审查', 'Independent review') },
    { key: 'FINALIZE', label: tr('门禁', 'Finalize'), sub: tr('最终核对', 'Final check') },
  ];
  const activeStepKey = task.phase === 'REPAIR' ? 'IMPLEMENT' : task.phase;
  const activeStepIndex =
    task.status === 'DONE' && !waitingForStop
      ? steps.length
      : Math.max(
          0,
          steps.findIndex((st) => st.key === activeStepKey),
        );

  // Routing decisions per phase
  const routingMap = latestRoutingByPhase(detail.routingDecisions ?? []);
  const routingPhases: Phase[] = (
    ['PLAN', 'AUTHOR_TESTS', 'IMPLEMENT', 'REPAIR', 'REVIEW'] as Phase[]
  ).filter((phase) => routingMap.has(phase) || (phase !== 'PLAN' && phase !== 'AUTHOR_TESTS'));

  // Gate 1/2/3 summaries
  const gateLevels: RunningGateCheck['gateLevel'][] = [
    'GATE_1_BOUNDARY',
    'GATE_2_SEMANTIC',
    'GATE_3_SANDBOX_TEST',
  ];
  const envErrorChecks = gateChecks.filter((g) => g.status === 'ERROR');
  const codeFailChecks = gateChecks.filter((g) => g.status === 'FAIL');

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
    progress?.summary;
  const subtitle = activeSummary ? (
    <span role="status">
      {activeSummary}
      {progress.startedAt != null && progress.deadline != null && (
        <span className={s.progressTime}>
          {tr(
            `本次 ${formatTime(progress.startedAt)} 开始，${formatTime(progress.deadline)} 截止`,
            `Started at ${formatTime(progress.startedAt)} · Deadline ${formatTime(progress.deadline)}`,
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
  const recent = [
    ...(detail.activity ?? []).map(({ at, label }, index) => ({
      id: 'step-' + index,
      at,
      label,
      note: '',
    })),
    ...(detail.activity?.length ? [] : (detail.routingDecisions ?? []))
      .filter((item) => item.chosen && item.createdAt != null)
      .map((item) => ({
        id: item.id,
        at: item.createdAt!,
        label: tr(`已选用 ${item.chosen}`, `${item.chosen} selected`),
        note: PHASE_LABEL[item.phase]
          ? tr(PHASE_LABEL[item.phase].zh, PHASE_LABEL[item.phase].en)
          : item.phase,
      })),
    ...(!detail.activity?.length && latestCandidate?.createdAt != null
      ? [
          {
            id: latestCandidate.id,
            at: latestCandidate.createdAt,
            label: tr('已保存本轮改动', 'Changes saved for this round'),
            note: '',
          },
        ]
      : []),
    ...(!detail.activity?.length && task.statusChangedAt != null
      ? [
          {
            id: 'status',
            at: task.statusChangedAt,
            label: tr(
              `任务状态更新为${tr(statusInfo.text, statusInfo.en)}`,
              `Task status changed to ${statusInfo.en}`,
            ),
            note: tr(`契约 v${task.specVersion}`, `Contract v${task.specVersion}`),
          },
        ]
      : []),
  ]
    .filter((item) => Number.isFinite(new Date(item.at).getTime()))
    .sort((a, b) => b.at - a.at)
    .slice(0, detail.activity?.length ? 5 : 3);
  const spentMin = Math.round(task.spentMs / 60_000);
  const budgetMin = Math.max(1, Math.round(task.maxMs / 60_000));

  return (
    <div className={s.wrap}>
      {event && (
        <div className={s.reaction} aria-hidden="true">
          <Mascot mood="idle" reaction={event.reaction} />
        </div>
      )}
      <button type="button" className={p.back} onClick={onBack}>
        {tr('← 今天', '← Today')}
      </button>

      <PageHeader
        title={task.title || task.goal}
        sub={subtitle}
        meta={
          <>
            <span className={cx(s.tag, statusToneClass(statusInfo.tone))}>
              {stop.unknown
                ? tr('执行状态未知', 'Execution unknown')
                : stop.pending
                  ? tr('正在请求取消', 'Requesting cancellation')
                  : stop.blocked
                    ? tr('请重新核对', 'Review required')
                    : waitingForStop
                      ? tr('等待停写确认', 'Waiting for stop confirmation')
                      : tr(statusInfo.text, statusInfo.en)}
            </span>
            <span className={cx(s.tag, s.tagGray)}>
              {tr(`契约 v${task.specVersion}`, `Contract v${task.specVersion}`)}
            </span>
            {(task.riskLevel === 'high' || detail.candidateRisk?.tier === 'high') && (
              <span className={cx(s.tag, s.tagWarn)}>{tr('高危任务', 'High Risk')}</span>
            )}
            {task.repairRounds > 0 && (
              <span className={cx(s.tag, s.tagWarn)}>
                {tr(
                  `修复轮 ${task.repairRounds}/${task.maxRepairs}`,
                  `Repair ${task.repairRounds}/${task.maxRepairs}`,
                )}
              </span>
            )}
            {(task.repairSwitches ?? 0) > 0 && (
              <span className={cx(s.tag, s.tagWarn)}>
                {tr(
                  `修复换人 ${task.repairSwitches} 次`,
                  `Repair handoffs: ${task.repairSwitches}`,
                )}
              </span>
            )}
            {(task.reassignments ?? 0) > 0 && (
              <span className={cx(s.tag, s.tagWarn)}>
                {tr(
                  `故障改派 ${task.reassignments} 次`,
                  `Fault reassignments: ${task.reassignments}`,
                )}
              </span>
            )}
          </>
        }
        actions={
          <>
            {manage && (task.status === 'RUNNING' || task.status === 'QUEUED') && (
              <ActionButton
                type="button"
                variant="secondary"
                state={pauseTask.state}
                error={pauseTask.error}
                disabled={waitingForStop || Boolean(task.stopRequested)}
                onClick={() => void pauseTask.run()}
              >
                {task.stopRequested === 'pause' ? tr('正在暂停…', 'Pausing…') : tr('暂停', 'Pause')}
              </ActionButton>
            )}
            {manage &&
              task.status === 'PAUSED' &&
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
                      : tr('继续', 'Resume')}
                </ActionButton>
              )}
            {userConsole && (
              <button
                type="button"
                className={b.secondary}
                disabled={isTerminal || waitingForStop}
                onClick={() => openRevisionPanel()}
              >
                {tr('修改契约', 'Revise contract')}
              </button>
            )}
          </>
        }
      />

      <div className={s.pipe} role="list" aria-label={tr('阶段进度条', 'Phase progress')}>
        {steps.map((st, idx) => {
          const isDone = idx < activeStepIndex;
          const isCur = idx === activeStepIndex && !isTerminal;
          const isNeed =
            isCur &&
            (task.status === 'WAITING_INPUT' || hasAnyNeedsCard || openRequests.length > 0);
          const running = isCur && task.status === 'RUNNING' && !waitingForStop && !isNeed;
          return (
            <Fragment key={st.key}>
              {idx > 0 && (
                <span
                  className={cx(s.stepLine, isDone && s.stepLineDone, running && s.stepFlow)}
                  aria-hidden="true"
                />
              )}
              <div
                role="listitem"
                aria-current={isCur ? 'step' : undefined}
                data-phase={st.key}
                className={cx(
                  s.step,
                  isDone && s.stepDone,
                  isCur && !isNeed && s.stepCur,
                  running && s.stepRunning,
                  isNeed && s.stepNeed,
                )}
              >
                <span className={s.dot} aria-hidden="true">
                  {isDone ? '✓' : isNeed ? '!' : idx + 1}
                </span>
                <span className={s.stepName}>{st.label}</span>
                <span className={s.stepSub}>{st.sub}</span>
              </div>
            </Fragment>
          );
        })}
      </div>

      <div className={s.layout}>
        <div className={s.primary}>
          <TaskStopProgress stop={stop} />
          {!waitingForStop &&
            task.status === 'FAILED' &&
            (progress?.failure || detail.attemptExtension) && (
              <section className={s.needCard} role="status">
                <strong>
                  {progress?.failure
                    ? progress.summary
                    : tr('执行次数已用完', 'Attempt limit reached')}
                </strong>
                {detail.attemptExtension && (
                  <AttemptExtension
                    key={detail.attemptExtension.revision}
                    taskId={taskId}
                    projectId={project.id}
                    offer={detail.attemptExtension}
                  />
                )}
              </section>
            )}
          {!waitingForStop &&
            (detail.reviewTimeoutRetries != null || retryControl) &&
            (task.status === 'FAILED' || task.status === 'RUNNING') &&
            task.phase === 'REVIEW' && (
              <section className={s.needCard} role="status">
                <strong>
                  {reviewTimeoutLabel(detail.reviewTimeoutRetries, locale) ??
                    tr('审查失败', 'Review failed')}
                </strong>
                {retryControl}
              </section>
            )}
          {!waitingForStop && fault && (
            <section className={s.needCard} role="status">
              <strong>
                {fault === 'review_dispatch'
                  ? tr('审查派工异常，系统已暂停', 'Review dispatch paused due to a system error')
                  : fault === 'workspace'
                    ? tr('工作区准备失败，系统已暂停', 'Workspace setup failed. Task paused.')
                    : tr('后台执行异常，系统已暂停', 'Background execution failed. Task paused.')}
              </strong>
              <p>
                {fault === 'review_dispatch'
                  ? tr(
                      '审查员尚未接手。原改动和检查记录已保留。重试会重新派工，无需答复或验收。',
                      'No reviewer started. Your changes and checks are preserved. Retry to dispatch a reviewer. No reply or approval is needed.',
                    )
                  : tr(
                      '当前进度已保留。排除故障后可从这里重试，无需答复。',
                      'Progress is saved. Retry here once the issue is fixed. No reply is needed.',
                    )}
              </p>
            </section>
          )}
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
              onResolved={() => {
                if (originRequestId) navigate?.({ kind: 'running', taskId });
              }}
            />
          )}
          {checkoutCommand && (
            <section className={s.banner}>
              <label className={s.field}>
                {tr(
                  '请在项目仓库切换到接管分支',
                  'Switch to the handoff branch in your repository',
                )}
                <input
                  className={f.control}
                  readOnly
                  value={checkoutCommand}
                  onFocus={(e) => e.currentTarget.select()}
                />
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

          {!(
            activeSummary &&
            execution?.action === 'check' &&
            execution.state === 'running' &&
            !execution.stopRequested
          ) && (
            <ExecutionStatus execution={execution} foldConfirmed compact className={s.subNote} />
          )}
          {!waitingForStop && statusMessage && (
            <div className={s.statusMsg} role="status">
              {statusMessage}
            </div>
          )}

          {!waitingForStop && task.status === 'QUEUED' && detail.queueWait && (
            <section className={s.banner} role="status">
              <div>
                {waitLabel(detail.queueWait)}
                {detail.queueWait.blockedBy.map((link) => (
                  <div key={link.taskId}>
                    <code>{link.taskId}</code> · {link.paths.join(', ')}
                  </div>
                ))}
              </div>
            </section>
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
                          className={b.secondary}
                          onClick={() => navigate(readConsolePage(needHref(item).split('?')[1]))}
                        >
                          {tr('查看原事项', 'View original item')}
                        </button>
                      ))}
                  {navigate && (
                    <button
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
                <span className={cx(s.tag, s.tagDanger)}>
                  {tr('invalid_model 阻塞', 'Blocked: invalid_model')}
                </span>
                <strong>
                  {tr(
                    '所选开发模型不可用或无权限',
                    'Selected developer model is unavailable or unauthorized',
                  )}
                </strong>
              </div>
              <p>
                {tr('原指定工具：', 'Requested tool: ')}
                <code>
                  {task.developerPreference?.integrationId ?? tr('未知工具', 'Unknown tool')}
                </code>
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
                      task.developerPreference?.integrationId ??
                        integrations[0]?.integrationId ??
                        '',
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
                            {task.developerPreference?.integrationId ??
                              tr('当前工具', 'Current tool')}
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
                />
              </div>
            )}

          {/* Unified "Needs You" decision cards (P0-2) */}
          {showHumanAcceptanceCard && acceptanceRequest && acceptanceCandidateId && (
            <HumanAcceptanceNeedCard
              key={acceptanceRequest.id}
              taskId={task.id}
              candidateId={acceptanceCandidateId}
              request={acceptanceRequest}
              onResolved={handleNeedResolved}
            />
          )}

          {userConsole &&
            !waitingForStop &&
            !routingRequest &&
            !retry &&
            task.status === 'WAITING_INPUT' &&
            genericOpenRequests.map((req) => (
              <GenericNeedCard
                key={req.id}
                taskId={task.id}
                request={req}
                onOpenAgents={onOpenAgents}
                onResolved={handleNeedResolved}
              />
            ))}

          {noCurrentAction && (
            <div className={s.statusMsg} role="status">
              {tr(
                '没有可用的处理动作，请刷新并核对最新待办和权限。',
                'No available action. Refresh and check current items and permissions.',
              )}
            </div>
          )}

          {/* Contract Revision Dialog / Panel (Task 29.3, R19) */}
          {(revOpen || activeRevision) && allowRevision && (
            <section
              className={s.revPanel}
              role="dialog"
              aria-label={tr('修改契约', 'Revise contract')}
              data-testid="revision-panel"
            >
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

              <div className={s.voidNotice} data-testid="revision-void-notice">
                {activeRevision?.preview.voidNotice &&
                activeRevision.preview.voidNotice !== REVISION_VOID_NOTICE
                  ? activeRevision.preview.voidNotice
                  : tr(
                      REVISION_VOID_NOTICE,
                      'If the task completes before you confirm, this revision will be voided',
                    )}
              </div>

              {!activeRevision && (
                <>
                  <label className={s.field}>
                    {tr('任务目标（goal）', 'Task goal')}
                    <input
                      type="text"
                      className={f.control}
                      aria-label={tr('修改任务目标', 'Edit task goal')}
                      value={revGoal}
                      onChange={(e) => setRevGoal(e.target.value)}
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
                      placeholder={tr('例如 src/auth/legacy.ts', 'e.g. src/auth/legacy.ts')}
                      value={revAddScopes}
                      onChange={(e) => setRevAddScopes(e.target.value)}
                    />
                  </label>
                  <label className={s.field}>
                    {tr('移除范围路径（可选）', 'Remove scope paths (optional)')}
                    <input
                      type="text"
                      className={f.control}
                      aria-label={tr('移除范围路径', 'Remove scope paths')}
                      value={revRemoveScopes}
                      onChange={(e) => setRevRemoveScopes(e.target.value)}
                    />
                  </label>
                  {task.acceptance.map((text, index) => {
                    const id = task.acceptanceIds?.[index] ?? `AC-${index + 1}`;
                    if (revAcChanges[id] === null) return null;
                    return (
                      <div key={id} className={s.rowFlex}>
                        <label className={s.field}>
                          {id}
                          <input
                            className={f.control}
                            value={revAcChanges[id] ?? text}
                            onChange={(e) =>
                              setRevAcChanges({ ...revAcChanges, [id]: e.target.value })
                            }
                          />
                        </label>
                        <button
                          type="button"
                          className={b.ghost}
                          aria-label={tr(`删除 ${id}`, `Remove ${id}`)}
                          onClick={() => setRevAcChanges({ ...revAcChanges, [id]: null })}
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
                      value={revAddAc}
                      onChange={(e) => setRevAddAc(e.target.value)}
                    />
                  </label>
                  {revError && <ErrorLine text={revError} />}
                  <div className={s.rowFlex}>
                    <ActionButton
                      type="button"
                      state={createRevisionAction.state}
                      error={createRevisionAction.error}
                      timedOut={createRevisionAction.timedOut}
                      pendingLabel={tr('生成预览…', 'Generating preview…')}
                      onClick={() => void createRevisionAction.run()}
                    >
                      {tr('预览修改影响', 'Preview impact')}
                    </ActionButton>
                    <button type="button" className={b.ghost} onClick={() => setRevOpen(false)}>
                      {tr('关闭', 'Close')}
                    </button>
                  </div>
                </>
              )}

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
                    <div>
                      <strong>{tr('验收条件变更', 'Acceptance changes')}</strong>
                      <div>
                        <del>{activeRevision.preview.fieldDiff.acceptance.from.join(' · ')}</del>
                      </div>
                      <div>
                        <ins>{activeRevision.preview.fieldDiff.acceptance.to.join(' · ')}</ins>
                      </div>
                    </div>
                  )}
                  {activeRevision.preview.fieldDiff.scopePaths && (
                    <div>
                      <strong>{tr('范围变更：', 'Scope change: ')}</strong>
                      {activeRevision.preview.fieldDiff.scopePaths.added.length > 0 && (
                        <span>
                          {' '}
                          + {activeRevision.preview.fieldDiff.scopePaths.added.join(', ')}
                        </span>
                      )}
                      {activeRevision.preview.fieldDiff.scopePaths.removed.length > 0 && (
                        <span>
                          {' '}
                          - {activeRevision.preview.fieldDiff.scopePaths.removed.join(', ')}
                        </span>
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
                      variant="ghost"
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
            </section>
          )}

          {!waitingForStop && (!isTerminal || !!detail.activity?.length) && (
            <section className={s.recent}>
              <h2 className={s.sectionLabel}>{tr('最近进展', 'Recent activity')}</h2>
              <ol>
                {!isTerminal && !activeSummary && currentProcessing?.summary && (
                  <li>
                    <span>{currentProcessing.summary}</span>
                  </li>
                )}
                {recent.map((item) => (
                  <li key={item.id}>
                    <span>
                      {item.label}
                      {item.note && <small>{item.note}</small>}
                    </span>
                    <time dateTime={new Date(item.at).toISOString()}>{formatTime(item.at)}</time>
                  </li>
                ))}
                {!recent.length && (activeSummary || !currentProcessing?.summary) && (
                  <li>{tr('尚无进展记录。', 'No activity recorded yet.')}</li>
                )}
              </ol>
            </section>
          )}
          {latestCandidate?.base && latestCandidate.tree && (
            <CandidateDiff
              key={latestCandidate.id}
              projectId={project.id}
              taskId={taskId}
              candidate={latestCandidate}
            />
          )}

          <section className={s.card} aria-label={tr('任务进度', 'Task progress')}>
            {/* Gate 1 / 2 / 3 Live Status Badges (Task 37.4) */}
            <div className={s.gateStrip} data-testid="gate-status-strip">
              <h2 className={s.sectionLabel}>{tr('门禁状态', 'Gate status')}</h2>
              <ul className={s.gateGrid}>
                {gateLevels.map((lvl) => {
                  const summary = summarizeGateLevel(gateChecks, lvl);
                  const blocker =
                    lvl === 'GATE_3_SANDBOX_TEST'
                      ? gate3Blocker
                      : detail.requests.find(
                          (r) => r.status === 'open' && r.meta?.gateLevel === lvl,
                        );
                  const badge = blocker
                    ? {
                        text:
                          lvl === 'GATE_1_BOUNDARY'
                            ? tr('已阻断', 'Blocked')
                            : tr('缺少证据', 'Missing evidence'),
                        cls: s.tagWarn,
                      }
                    : gateStatusBadge(summary.status, locale);
                  const envErr = summary.items.find((i) => i.status === 'ERROR');
                  const failItem = summary.items.find((i) => i.status === 'FAIL');
                  return (
                    <li
                      key={lvl}
                      data-gate-level={lvl}
                      className={cx(
                        s.gateItem,
                        summary.status === 'ERROR' && s.gateItemErr,
                        summary.status === 'FAIL' && s.gateItemFail,
                      )}
                    >
                      <div className={s.gateTop}>
                        <span>{tr(GATE_LABEL[lvl].zh, GATE_LABEL[lvl].en)}</span>
                        <span className={cx(s.tag, badge.cls)}>{badge.text}</span>
                      </div>
                      <div className={s.gateMeta}>
                        {blocker ? (
                          blocker.question
                        ) : envErr ? (
                          <>
                            {tr(
                              '环境错误（非候选代码失败）',
                              'Environment error (not a candidate code failure)',
                            )}
                            {envErr.errorKind
                              ? tr(
                                  `：${ERROR_KIND_LABEL[envErr.errorKind]?.zh ?? envErr.errorKind}`,
                                  `: ${ERROR_KIND_LABEL[envErr.errorKind]?.en ?? envErr.errorKind}`,
                                )
                              : ''}
                            {' · '}
                            {envErr.summary}
                          </>
                        ) : failItem ? (
                          <>
                            {tr('候选代码未通过：', 'Candidate code failed: ')}
                            {failItem.summary}
                          </>
                        ) : summary.items.length > 0 ? (
                          tr(
                            `${summary.items.length} 项检查已记录`,
                            `${summary.items.length} checks recorded`,
                          )
                        ) : (
                          tr('尚未执行', 'Not run yet')
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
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
            </div>

            {gateChecks.some((g) => g.status === 'FAIL' || g.status === 'ESCALATE') && (
              <DeliveryQuality taskId={taskId} canWrite={userConsole && !waitingForStop} />
            )}
            {task.status === 'DONE' && !waitingForStop && (
              <div className={s.doneCard}>
                <span>
                  {tr(
                    '任务已完成。请在汇报中核对证据和交付状态。',
                    'Task complete. Review evidence and delivery status in the report.',
                  )}
                </span>
                {onOpenReport && (
                  <button type="button" className={b.primary} onClick={() => onOpenReport(task.id)}>
                    {tr('查看完成汇报', 'View completion report')}
                  </button>
                )}
              </div>
            )}
          </section>
        </div>
        <aside className={s.aside} aria-label={tr('任务详情侧栏', 'Task inspector')}>
          <section>
            <h2 className={s.sectionLabel}>{tr('任务信息', 'Task information')}</h2>
            <dl className={s.dl}>
              <div className={s.dlRow}>
                <dt>{tr('项目', 'Project')}</dt>
                <dd>{project.name}</dd>
              </div>
              <div className={s.dlRow}>
                <dt>{tr('目标分支', 'Target branch')}</dt>
                <dd>{project.targetBranch || tr('待核对', 'Unknown')}</dd>
              </div>
              <div className={s.dlRow}>
                <dt>{tr('开发派工', 'Developer selected')}</dt>
                <dd>{routingMap.get('IMPLEMENT')?.chosen || '—'}</dd>
              </div>
              <div className={s.dlRow}>
                <dt>{tr('审查派工', 'Reviewer selected')}</dt>
                <dd>{routingMap.get('REVIEW')?.chosen || '—'}</dd>
              </div>
              <div className={s.dlRow}>
                <dt>{tr('门禁记录', 'Gate records')}</dt>
                <dd>{detail.gateChecks?.length ?? '—'}</dd>
              </div>
            </dl>
          </section>
          {/* Workspace, Branch & Candidate Identity (Task 29.3) */}
          <details className={s.more} open data-testid="workspace-section">
            <summary className={s.moreSummary}>
              {tr('工作区与候选', 'Workspace & Candidate')}{' '}
              <span>
                {branchTitle || branchName}
                {latestCandidate
                  ? tr(` · 候选 ${latestCandidate.id}`, ` · Candidate ${latestCandidate.id}`)
                  : ''}
              </span>
            </summary>
            <dl className={s.dl}>
              <div className={s.dlRow}>
                <dt>{tr('分支', 'Branch')}</dt>
                <dd>
                  {branchTitle ? (
                    <details>
                      <summary>{tr('查看分支标识', 'Show branch identifier')}</summary>
                      <code>{branchName}</code>
                    </details>
                  ) : (
                    <code>{branchName}</code>
                  )}
                </dd>
              </div>
              <div className={s.dlRow}>
                <dt>Worktree</dt>
                <dd>
                  <code>{task.workspace || tr('尚未创建', 'Not created yet')}</code>
                </dd>
              </div>
              {detail.baseCommit && (
                <div className={s.dlRow}>
                  <dt>{tr('起点提交', 'Base commit')}</dt>
                  <dd>
                    <code>{detail.baseCommit}</code>
                  </dd>
                </div>
              )}
              <div className={s.dlRow}>
                <dt>{tr('当前候选', 'Current candidate')}</dt>
                <dd>
                  {latestCandidate ? (
                    <>
                      <code>{latestCandidate.id}</code>
                      {latestCandidate.tree && (
                        <>
                          {' · '}
                          <code>{latestCandidate.tree.slice(0, 10)}</code>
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
                    <span className={s.subNote}>
                      {tr('尚未冻结候选', 'No candidate frozen yet')}
                    </span>
                  )}
                </dd>
              </div>
            </dl>
          </details>

          {/* RoutingDecision per phase + Repair Handoff vs Fault Reassignment (Tasks 29.3 & 37.4) */}
          <details className={s.more} open data-testid="routing-section">
            <summary className={s.moreSummary}>
              {tr('路由决策与换人记录', 'Routing & Handoffs')}
            </summary>

            {routingMap.size === 0 ? (
              <p className={s.subNote} data-testid="no-routing-record">
                {tr('无路由记录', 'No routing records')}
              </p>
            ) : (
              <div className={s.routeList}>
                {routingPhases.map((phase) => {
                  const rec = routingMap.get(phase);
                  return (
                    <div
                      key={phase}
                      data-routing-phase={phase}
                      className={cx(
                        s.routeCard,
                        rec?.deviatedFromUserChoice && s.routeCardDeviated,
                      )}
                    >
                      <div className={s.routeHead}>
                        <strong>
                          {PHASE_LABEL[phase]
                            ? tr(PHASE_LABEL[phase].zh, PHASE_LABEL[phase].en)
                            : phase}
                        </strong>
                        {rec ? (
                          <>
                            <code>{rec.chosen ?? tr('无可用 Agent', 'No available agent')}</code>
                            {rec.effectiveModel && <code>{rec.effectiveModel}</code>}
                            {rec.deviatedFromUserChoice && (
                              <span className={cx(s.tag, s.tagWarn)}>
                                {tr('已偏离用户指定', 'Deviated from user choice')}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className={s.subNote}>{tr('无路由记录', 'No routing record')}</span>
                        )}
                      </div>
                      {rec?.candidates
                        ?.filter((c) => c.rejected?.length)
                        .map((c) => (
                          <div className={s.subNote} key={c.integrationId}>
                            {c.integrationId} · {rejectionLabel(c)}
                          </div>
                        ))}
                      {rec?.deviatedFromUserChoice && (
                        <div className={s.subNote}>
                          {tr('原指定：', 'Requested: ')}
                          {rec.requestedPreference?.integrationId ?? tr('未知', 'Unknown')}
                          {rec.requestedPreference?.model
                            ? ` / ${rec.requestedPreference.model}`
                            : ''}
                          {' · '}
                          {tr('偏离原因：', 'Reason: ')}
                          {DEVIATION_REASON_LABEL[rec.deviationReason ?? '']
                            ? tr(
                                DEVIATION_REASON_LABEL[rec.deviationReason ?? ''].zh,
                                DEVIATION_REASON_LABEL[rec.deviationReason ?? ''].en,
                              )
                            : (rec.deviationReason ??
                              tr('按规则自动改派', 'Auto-reassigned by policy'))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Repair handoff vs Fault reassignment distinction (Task 37.4) */}
            <div className={s.distinctionGrid} data-testid="handoff-vs-reassign">
              <div className={s.distinctionBox}>
                <div className={s.distinctionTitle}>
                  {tr(
                    `修复换人（质量/审查触发）· ${task.repairSwitches ?? 0} 次`,
                    `Repair handoffs (quality/review) · ${task.repairSwitches ?? 0}`,
                  )}
                </div>
                {detail.repairRouting && detail.repairRouting.length > 0 ? (
                  detail.repairRouting.map((rr, i) => (
                    <div key={i} className={s.subNote}>
                      {tr(`第 ${rr.round} 轮：`, `Round ${rr.round}: `)}
                      {rr.action}
                      {rr.targetHarness ? ` → ${rr.targetHarness}` : ''}
                      {tr(`（${rr.reason}）`, ` (${rr.reason})`)}
                    </div>
                  ))
                ) : (
                  <div className={s.subNote}>
                    {tr(
                      '未触发异构修复换人（与故障改派分开计数）。',
                      'No heterogeneous repair handoff triggered (counted separately from fault reassignments).',
                    )}
                  </div>
                )}
              </div>
              <div className={s.distinctionBox}>
                <div className={s.distinctionTitle}>
                  {tr(
                    `故障改派（R4 额度/认证故障）· ${task.reassignments ?? 0}/${task.maxReassignments ?? 2} 次`,
                    `Fault reassignments (R4 quota/auth) · ${task.reassignments ?? 0}/${task.maxReassignments ?? 2}`,
                  )}
                </div>
                {detail.developerHistory && detail.developerHistory.length > 0 ? (
                  detail.developerHistory.map((h, i) => (
                    <div key={i} className={s.subNote}>
                      {tr(
                        `${h.integrationId}（${h.failureKind}）→ ${h.replacedBy}`,
                        `${h.integrationId} (${h.failureKind}) → ${h.replacedBy}`,
                      )}
                    </div>
                  ))
                ) : (
                  <div className={s.subNote}>
                    {tr('未发生额度或认证故障改派。', 'No quota or auth fault reassignments.')}
                  </div>
                )}
              </div>
            </div>
          </details>

          {/* Turn Checkpoints (Task 29.3, R28) */}
          <details className={s.more} open data-testid="checkpoints-section">
            <summary className={s.moreSummary}>
              {tr('逐回合检查点', 'Turn Checkpoints')}{' '}
              <span>{tr(`${checkpoints.length} 条记录`, `${checkpoints.length} records`)}</span>
            </summary>
            {checkpoints.length === 0 ? (
              <p className={s.subNote}>
                {tr('还没有检查点记录。', 'No checkpoints recorded yet.')}
              </p>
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
                          <span>{cp.kind}</span>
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

                {rollbackTarget != null &&
                  userConsole &&
                  manage &&
                  !isTerminal &&
                  !waitingForStop && (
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
                    <div className={s.subNote}>{diffLabel}</div>
                    <pre className={s.diffPre}>{diffText}</pre>
                  </div>
                )}
              </>
            )}
          </details>

          {/* Contract Summary */}
          <details className={s.more}>
            <summary className={s.moreSummary}>
              {tr('契约', 'Contract')}{' '}
              <span>
                {tr(
                  `v${task.specVersion} · ${task.acceptance.length} 条验收条件`,
                  `v${task.specVersion} · ${task.acceptance.length} acceptance criteria`,
                )}
              </span>
            </summary>
            <ul className={s.acList}>
              {task.acceptance.map((ac, i) => (
                <li key={i}>
                  <code className={s.acId}>{task.acceptanceIds?.[i] ?? `AC-${i + 1}`}</code>
                  <span>{ac}</span>
                </li>
              ))}
            </ul>
          </details>

          <div className={s.stats}>
            {detail.attemptBudget && <AttemptBudget budget={detail.attemptBudget} />}
            <span>
              {tr('用时 ', 'Elapsed ')}
              <b>{tr(`${spentMin} 分钟`, `${spentMin} min`)}</b>
              {tr(` / 预算 ${budgetMin} 分钟`, ` / budget ${budgetMin} min`)}
            </span>
            <span>
              {tr('修复轮 ', 'Repairs ')}
              <b>
                {task.repairRounds}/{task.maxRepairs}
              </b>
            </span>
          </div>
        </aside>
      </div>
      <footer className={s.cancelActions}>
        {canCancel && (
          <button type="button" className={b.dangerText} onClick={() => setCancelTarget(cancelKey)}>
            {tr('取消任务', 'Cancel task')}
          </button>
        )}
        <button className={b.secondary} type="button" onClick={onBack}>
          {tr('回到今天', 'Back to Today')}
        </button>
      </footer>
    </div>
  );
}

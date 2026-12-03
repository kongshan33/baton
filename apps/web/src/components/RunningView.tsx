import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { api, ApiError } from '../api';
import { cx } from '../cx';
import { useAction } from '../hooks/useAction';
import b from '../styles/button.module.css';
import type { IntegrationModelsView, Phase, ProjectView, Status, Task } from '../types';
import { ActionButton } from './ActionButton';
import {
  CircuitBreakWaiverView,
  type CircuitBreakContext,
  type DependencyApprovalContext,
  type EscalationItem,
  type SbomDiffEntry,
} from './CircuitBreakWaiverView';
import { ErrorLine } from './Message';
import s from './RunningView.module.css';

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

export interface RunningTaskDetail {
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
}

export interface RunningViewProps {
  taskId: string;
  project: ProjectView;
  onBack: () => void;
  onOpenReport?: (taskId: string) => void;
  onOpenAgents?: () => void;
}

const STATUS_LABEL: Record<
  Status,
  { text: string; tone: 'info' | 'ok' | 'warn' | 'danger' | 'gray' }
> = {
  DRAFT: { text: '草稿', tone: 'gray' },
  QUEUED: { text: '排队中', tone: 'gray' },
  RUNNING: { text: '进行中', tone: 'info' },
  WAITING_INPUT: { text: '等你确认', tone: 'warn' },
  PAUSED: { text: '已暂停', tone: 'gray' },
  RECOVERING: { text: '恢复中', tone: 'warn' },
  DONE: { text: '已通过门禁', tone: 'ok' },
  FAILED: { text: '已失败', tone: 'danger' },
  CANCELLED: { text: '已取消', tone: 'gray' },
};

const PHASE_LABEL: Record<string, string> = {
  PLAN: '整理',
  AUTHOR_TESTS: '先红测试',
  IMPLEMENT: '开发',
  VERIFY: '检查',
  REVIEW: '审查',
  REPAIR: '修复',
  FINALIZE: '门禁',
};

const GATE_LABEL: Record<RunningGateCheck['gateLevel'], string> = {
  GATE_1_BOUNDARY: 'Gate 1 · 边界检查',
  GATE_2_SEMANTIC: 'Gate 2 · 语义防雷',
  GATE_3_SANDBOX_TEST: 'Gate 3 · 沙箱测试',
};

const ERROR_KIND_LABEL: Record<string, string> = {
  env: '环境异常',
  cache_missing: '依赖缓存缺失',
  timeout: '执行超时',
  sandbox: '沙箱异常',
};

const DEVIATION_REASON_LABEL: Record<string, string> = {
  quota_limited: '原指定工具额度受限',
  role_unverified: '原指定工具开发角色未认证',
  failed_this_attempt: '原指定工具本轮执行失败',
};

function statusToneClass(tone: 'info' | 'ok' | 'warn' | 'danger' | 'gray'): string {
  if (tone === 'ok') return s.tagOk;
  if (tone === 'warn') return s.tagWarn;
  if (tone === 'danger') return s.tagDanger;
  if (tone === 'gray') return s.tagGray;
  return '';
}

function gateStatusBadge(status: RunningGateCheck['status'] | 'PENDING') {
  switch (status) {
    case 'PASS':
      return { text: 'PASS', cls: s.tagOk };
    case 'WAIVED':
      return { text: 'WAIVED', cls: s.tagWarn };
    case 'WARN':
      return { text: 'WARN', cls: s.tagWarn };
    case 'ERROR':
      return { text: 'ERROR · 环境错误', cls: s.tagWarn };
    case 'ESCALATE':
      return { text: 'ESCALATE · 需裁决', cls: s.tagDanger };
    case 'FAIL':
      return { text: 'FAIL · 候选失败', cls: s.tagDanger };
    case 'SKIPPED':
      return { text: 'SKIPPED', cls: s.tagGray };
    default:
      return { text: '待运行', cls: s.tagGray };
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

/**
 * Running Task View (Tasks 29.3, 37.3 embedded, 37.4 Running v0.8 incremental fields).
 */
export function RunningView({
  taskId,
  project,
  onBack,
  onOpenReport,
  onOpenAgents,
}: RunningViewProps) {
  const client = useQueryClient();

  const detailQuery = useQuery({
    queryKey: ['task-detail', taskId],
    queryFn: () => api<RunningTaskDetail>('tasks_get', { taskId }),
  });

  const checkpointsQuery = useQuery({
    queryKey: ['checkpoints', taskId],
    queryFn: async () => {
      try {
        return await api<RunningCheckpoint[]>('checkpoint_list', { taskId });
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return [];
        throw e;
      }
    },
  });

  const detail = detailQuery.data ?? null;
  const task = detail?.task ?? null;

  const isInvalidModel = Boolean(
    task &&
      task.status === 'WAITING_INPUT' &&
      (task.error?.includes('invalid_model') ||
        detail?.requests.some(
          (r) => r.status === 'open' && r.meta?.failureKind === 'invalid_model',
        ) ||
        detail?.attempts.some((a) => a.failureKind === 'invalid_model')),
  );

  const modelsQuery = useQuery({
    queryKey: ['integration-models', project.id],
    enabled: isInvalidModel,
    queryFn: () =>
      api<{ integrations?: IntegrationModelsView[] } | IntegrationModelsView[]>(
        'integration_models_list',
        { projectId: project.id },
      ),
  });

  const [confirmCancel, setConfirmCancel] = useState(false);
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
  const [revData, setRevData] = useState<RevisionPreviewData | null>(null);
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

  const cancelTaskAction = useAction(async () => {
    await api('tasks_cancel', { taskId });
    setConfirmCancel(false);
    setStatusMessage('已请求取消任务，等待执行者停写确认。');
    await refreshAll();
  });

  const resumeTaskAction = useAction(async () => {
    await api('tasks_resume', { taskId });
    setStatusMessage('已请求继续任务。');
    await refreshAll();
  });

  const rejectScopeAction = useAction(async () => {
    await api('scope_violation_reject', { taskId });
    setStatusMessage('已拒绝扩大范围，契约版本保持不变，已通知执行者撤回越界改动。');
    await refreshAll();
  });

  const recoverDefaultModelAction = useAction(async () => {
    await api('developer_model_recover', { taskId, action: 'use_default' });
    setStatusMessage('已改回工具默认模型并重新排队重试。');
    await refreshAll();
  });

  const recoverChangeModelAction = useAction(async () => {
    const targetIntegration = selectedIntegration || task?.developerPreference?.integrationId || '';
    await api('developer_model_recover', {
      taskId,
      action: 'change_model',
      integrationId: targetIntegration,
      model: selectedModel.trim() || null,
    });
    setChangeModelOpen(false);
    setStatusMessage(
      `已更换开发模型（${targetIntegration}${selectedModel.trim() ? ` / ${selectedModel.trim()}` : ' / 默认'}）并重试。`,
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
    if (addAcList.length) {
      diff.acceptance = { add: addAcList };
    }
    const res = await api<RevisionPreviewData>('contract_revision_create', {
      taskId,
      diff,
      origin: revOrigin,
    });
    setRevData(res);
  });

  const confirmRevisionAction = useAction(async () => {
    const active = revData ?? detail?.activeRevision ?? null;
    if (!active) return;
    await api('contract_revision_confirm', {
      revisionId: active.revision.id,
      previewDigest: active.previewDigest,
      idempotencyKey: `rev_confirm:${active.revision.id}:${Date.now()}`,
    });
    setStatusMessage('已确认契约修改。');
    await refreshAll();
  });

  const cancelRevisionAction = useAction(async () => {
    const active = revData ?? detail?.activeRevision ?? null;
    if (!active) return;
    await api('contract_revision_cancel', {
      revisionId: active.revision.id,
      idempotencyKey: `rev_cancel:${active.revision.id}:${Date.now()}`,
    });
    setRevData(null);
    setRevOpen(false);
    setStatusMessage('已取消本次契约修改草稿。');
    await refreshAll();
  });

  const rollbackAction = useAction(async () => {
    if (rollbackTarget == null) return;
    await api('checkpoint_rollback', {
      taskId,
      targetN: rollbackTarget,
      idempotencyKey: `cp_rollback:${taskId}:${rollbackTarget}:${Date.now()}`,
    });
    setStatusMessage(`已回滚到检查点 #${rollbackTarget}。`);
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
      setDiffText(res.diff || '（无代码差异）');
    } catch (e) {
      setDiffText(null);
      setDiffError(e instanceof Error ? e.message : '加载差异失败');
    }
  }

  function toggleCheckpointSelection(n: number) {
    setSelectedCps((prev) => {
      if (prev.includes(n)) return prev.filter((x) => x !== n);
      if (prev.length >= 2) return [prev[1], n];
      return [...prev, n];
    });
  }

  if (detailQuery.isLoading) {
    return (
      <div className={s.wrap}>
        <button type="button" className={s.back} onClick={onBack}>
          ← 今天
        </button>
        <p>正在加载任务详情…</p>
      </div>
    );
  }

  if (detailQuery.error || !task || !detail) {
    return (
      <div className={s.wrap}>
        <button type="button" className={s.back} onClick={onBack}>
          ← 今天
        </button>
        <ErrorLine text={detailQuery.error?.message ?? '未能读取任务信息'} />
      </div>
    );
  }

  const isTerminal =
    task.status === 'DONE' || task.status === 'FAILED' || task.status === 'CANCELLED';
  const statusInfo = STATUS_LABEL[task.status] ?? { text: task.status, tone: 'gray' as const };
  const isRevisionStopWindow =
    task.stopRequested === 'contract_revision' ||
    task.stopRequested === 'revision' ||
    (revData ?? detail.activeRevision)?.revision.state === 'applying';

  const activeRevision = revData ?? detail.activeRevision ?? null;
  const latestCandidate = detail.candidates[detail.candidates.length - 1] ?? null;
  const branchName = detail.branch || `baton/${task.id}`;

  // Scope violation detection
  const scopeReq = detail.requests.find((r) => r.status === 'open' && r.kind === 'scope_violation');
  const scopeViolationFiles: string[] = Array.isArray(scopeReq?.meta?.files)
    ? (scopeReq.meta.files as string[])
    : Array.isArray(scopeReq?.meta?.paths)
      ? (scopeReq.meta.paths as string[])
      : (latestCandidate?.scopeViolations ?? []);
  const hasScopeViolation = Boolean(scopeReq || scopeViolationFiles.length > 0);

  // Circuit break / Dependency SBOM / ESCALATE detection for CircuitBreakWaiverView (37.3)
  const cbReq = detail.requests.find((r) => r.status === 'open' && r.kind === 'circuit_broken');
  const circuitBreakCtx: CircuitBreakContext | null = cbReq
    ? {
        requestId: cbReq.id,
        summary: cbReq.question,
        repairRounds: task.repairRounds,
        maxRepairs: task.maxRepairs,
        alreadyExtended: Boolean(task.circuitBreakExtended),
      }
    : null;

  const depReq = detail.requests.find(
    (r) => r.status === 'open' && r.kind === 'dependency_cache_missing',
  );
  const dependencyCtx: DependencyApprovalContext | null =
    detail.dependencyApproval ??
    (depReq
      ? {
          requestId: depReq.id,
          ecosystem: String(depReq.meta?.ecosystem ?? 'npm'),
          lockfileHash: depReq.lockfileHash ?? String(depReq.meta?.lockfileHash ?? 'unknown'),
          summary: depReq.question,
          sbomDiff: Array.isArray(depReq.meta?.sbomDiff)
            ? (depReq.meta.sbomDiff as SbomDiffEntry[])
            : [],
        }
      : null);

  const gateChecks = detail.gateChecks ?? [];
  const escalations: EscalationItem[] = gateChecks
    .filter((g) => g.status === 'ESCALATE')
    .map((g) => ({
      id: g.id,
      ruleId: g.ruleId,
      gateLevel: g.gateLevel,
      summary: g.summary,
      offending: g.offending ?? [],
    }));

  // Phase bar (v0.8 optional AUTHOR_TESTS)
  const showAuthorTests = Boolean(task.riskLevel === 'high' || detail.authorTests?.enabled);
  const steps: Array<{ key: string; label: string; sub: string }> = [
    { key: 'PLAN', label: '整理', sub: '协调者' },
    ...(showAuthorTests
      ? [
          {
            key: 'AUTHOR_TESTS',
            label: '先红测试',
            sub:
              detail.authorTests?.status === 'red_verified'
                ? '初始必红已校验'
                : detail.authorTests?.status === 'locked'
                  ? '验收测试已锁定'
                  : detail.authorTests?.status === 'running'
                    ? 'QA 编写中'
                    : 'AUTHOR_TESTS',
          },
        ]
      : []),
    {
      key: 'IMPLEMENT',
      label: '开发',
      sub: task.repairRounds > 0 ? `修复 ${task.repairRounds}/${task.maxRepairs}` : '开发执行',
    },
    { key: 'VERIFY', label: '检查', sub: 'Gate 1/2/3' },
    { key: 'REVIEW', label: '审查', sub: '独立审查' },
    { key: 'FINALIZE', label: '门禁', sub: '最终核对' },
  ];
  const activeStepKey = task.phase === 'REPAIR' ? 'IMPLEMENT' : task.phase;
  const activeStepIndex =
    task.status === 'DONE'
      ? steps.length
      : Math.max(
          0,
          steps.findIndex((st) => st.key === activeStepKey),
        );

  // Routing decisions per phase
  const routingMap = latestRoutingByPhase(detail.routingDecisions ?? []);
  const routingPhases: Phase[] = ['IMPLEMENT', 'REPAIR', 'REVIEW'];

  // Gate 1/2/3 summaries
  const gateLevels: RunningGateCheck['gateLevel'][] = [
    'GATE_1_BOUNDARY',
    'GATE_2_SEMANTIC',
    'GATE_3_SANDBOX_TEST',
  ];
  const envErrorChecks = gateChecks.filter((g) => g.status === 'ERROR');
  const codeFailChecks = gateChecks.filter((g) => g.status === 'FAIL');

  // Checkpoints
  const checkpoints = checkpointsQuery.data ?? [];
  const validCps = checkpoints.filter((c) => c.status === 'ok' && c.commit);
  const cpMap = new Map(checkpoints.map((c) => [c.n, c] as const));

  const integrations: IntegrationModelsView[] = Array.isArray(modelsQuery.data)
    ? modelsQuery.data
    : (modelsQuery.data?.integrations ?? []);

  const spentMin = Math.round(task.spentMs / 60_000);
  const budgetMin = Math.max(1, Math.round(task.maxMs / 60_000));

  return (
    <div className={s.wrap}>
      <button type="button" className={s.back} onClick={onBack}>
        ← 今天
      </button>

      <div className={s.head}>
        <div className={s.headMain}>
          <h1 className={s.title}>{task.title || task.goal}</h1>
          <div className={s.tags}>
            <span className={cx(s.tag, statusToneClass(statusInfo.tone))}>{statusInfo.text}</span>
            <span className={cx(s.tag, s.tagGray)}>契约 v{task.specVersion}</span>
            {task.riskLevel === 'high' && <span className={cx(s.tag, s.tagWarn)}>高危任务</span>}
            {task.repairRounds > 0 && (
              <span className={cx(s.tag, s.tagWarn)}>
                修复轮 {task.repairRounds}/{task.maxRepairs}
              </span>
            )}
            {(task.repairSwitches ?? 0) > 0 && (
              <span className={cx(s.tag, s.tagWarn)}>修复换人 {task.repairSwitches} 次</span>
            )}
            {(task.reassignments ?? 0) > 0 && (
              <span className={cx(s.tag, s.tagWarn)}>故障改派 {task.reassignments} 次</span>
            )}
          </div>
        </div>
        <div className={s.acts}>
          {task.status === 'PAUSED' && (
            <ActionButton
              type="button"
              variant="ghost"
              className={s.ghostSm}
              state={resumeTaskAction.state}
              error={resumeTaskAction.error}
              pendingLabel="继续中…"
              onClick={() => void resumeTaskAction.run()}
            >
              继续
            </ActionButton>
          )}
          <button
            type="button"
            className={s.ghostSm}
            disabled={isTerminal}
            onClick={() => openRevisionPanel()}
          >
            修改契约
          </button>
          <button
            type="button"
            className={cx(s.ghostSm, s.dangerText)}
            disabled={isTerminal || task.stopRequested === 'cancel'}
            onClick={() => setConfirmCancel(true)}
          >
            取消任务
          </button>
        </div>
      </div>

      {isRevisionStopWindow && (
        <div
          className={cx(s.banner, s.bannerWarn)}
          role="status"
          data-testid="revision-stop-banner"
        >
          <span>
            <strong>正在停止以应用契约修改</strong> · 等待当前执行者停写确认后再应用新契约版本。
          </span>
          <button type="button" className={s.ghostSm} onClick={() => setRevOpen(true)}>
            查看修改详情
          </button>
        </div>
      )}

      {confirmCancel && (
        <div className={s.confirmBox} role="alertdialog" aria-label="确认取消任务">
          <span>取消后，正在运行的 Agent 会先停下，改动不会合并。</span>
          <button type="button" className={s.ghostSm} onClick={() => setConfirmCancel(false)}>
            不取消
          </button>
          <button
            type="button"
            className={s.dangerBtn}
            disabled={cancelTaskAction.state === 'pending'}
            onClick={() => void cancelTaskAction.run()}
          >
            {cancelTaskAction.state === 'pending' ? '正在取消…' : '确定取消'}
          </button>
        </div>
      )}

      {statusMessage && (
        <div className={s.statusMsg} role="status">
          {statusMessage}
        </div>
      )}

      {/* invalid_model recovery card (R6.18, Task 29.3) */}
      {isInvalidModel && (
        <section
          className={s.needCard}
          data-testid="invalid-model-card"
          aria-label="开发模型不可用"
        >
          <div className={s.needHead}>
            <span className={cx(s.tag, s.tagDanger)}>invalid_model 阻塞</span>
            <strong>所选开发模型不可用或无权限</strong>
          </div>
          <p>
            原指定工具：<code>{task.developerPreference?.integrationId ?? '未知工具'}</code>，模型：
            <code>{task.developerPreference?.model ?? '默认'}</code>。
            {task.error ? ` 错误摘要：${task.error}` : ''}
          </p>
          <div className={s.needBtns}>
            <ActionButton
              type="button"
              state={recoverDefaultModelAction.state}
              error={recoverDefaultModelAction.error}
              timedOut={recoverDefaultModelAction.timedOut}
              pendingLabel="重试中…"
              onClick={() => void recoverDefaultModelAction.run()}
            >
              改回工具默认模型并重试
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
              更换开发模型
            </button>
            {onOpenAgents && (
              <button type="button" className={s.ghostSm} onClick={onOpenAgents}>
                查看 Agent 页
              </button>
            )}
          </div>

          {changeModelOpen && (
            <div className={s.modelPicker} data-testid="change-model-panel">
              <div className={s.rowFlex}>
                <label className={s.field}>
                  开发工具
                  <select
                    className={s.input}
                    aria-label="选择开发工具"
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
                          {!it.certifiedDeveloper ? '（未认证）' : ''}
                        </option>
                      ))
                    ) : (
                      <option value={task.developerPreference?.integrationId ?? ''}>
                        {task.developerPreference?.integrationId ?? '当前工具'}
                      </option>
                    )}
                  </select>
                </label>
                <label className={s.field}>
                  新模型 ID（留空表示使用工具默认）
                  <input
                    type="text"
                    className={s.input}
                    aria-label="新模型 ID"
                    placeholder="例如 gpt-5.3-codex"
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
                  pendingLabel="提交中…"
                  onClick={() => void recoverChangeModelAction.run()}
                >
                  确认更换并重试
                </ActionButton>
                <button
                  type="button"
                  className={s.ghostSm}
                  onClick={() => setChangeModelOpen(false)}
                >
                  取消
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
          aria-label="越界改动确认"
        >
          <div className={s.needHead}>
            <span className={cx(s.tag, s.tagWarn)}>需要你 · 范围越界</span>
            <strong>改动超出了声明范围</strong>
          </div>
          <p>{scopeReq?.question || '冻结候选时发现改动超出声明范围，确认前不会进入审查。'}</p>
          {scopeViolationFiles.length > 0 && (
            <ul className={s.fileList} aria-label="越界文件列表">
              {scopeViolationFiles.map((f) => (
                <li key={f} className={s.fileChip}>
                  {f}
                </li>
              ))}
            </ul>
          )}
          <div className={s.needBtns}>
            <button
              type="button"
              className={b.primary}
              onClick={() => openRevisionPanel(scopeViolationFiles, 'scope_violation')}
            >
              扩大范围
            </button>
            <ActionButton
              type="button"
              variant="ghost"
              state={rejectScopeAction.state}
              error={rejectScopeAction.error}
              timedOut={rejectScopeAction.timedOut}
              pendingLabel="处理中…"
              onClick={() => void rejectScopeAction.run()}
            >
              拒绝扩大
            </ActionButton>
          </div>
        </section>
      )}

      {/* Embedded Circuit Break / Dependency SBOM / ESCALATE Waiver adjudication (Task 37.3) */}
      {(circuitBreakCtx || dependencyCtx || escalations.length > 0) && (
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
          dependencyApproval={dependencyCtx}
          escalations={escalations}
          onOpenRevise={(paths) => openRevisionPanel(paths, 'manual')}
          onResolved={() => void refreshAll()}
        />
      )}

      {/* Contract Revision Dialog / Panel (Task 29.3, R19) */}
      {(revOpen || activeRevision) && (
        <section
          className={s.revPanel}
          role="dialog"
          aria-label="修改契约"
          data-testid="revision-panel"
        >
          <div className={s.needHead}>
            <strong>修改契约</strong>
            <span className={cx(s.tag, s.tagGray)}>
              当前版本 v{task.specVersion} → v{task.specVersion + 1}
            </span>
            {isRevisionStopWindow && (
              <span className={cx(s.tag, s.tagWarn)}>正在停止以应用契约修改</span>
            )}
          </div>

          <div className={s.voidNotice} data-testid="revision-void-notice">
            {activeRevision?.preview.voidNotice ?? REVISION_VOID_NOTICE}
          </div>

          {!activeRevision && (
            <>
              <label className={s.field}>
                任务目标（goal）
                <input
                  type="text"
                  className={s.input}
                  aria-label="修改任务目标"
                  value={revGoal}
                  onChange={(e) => setRevGoal(e.target.value)}
                />
              </label>
              <label className={s.field}>
                新增范围路径（每行或逗号分隔）
                <textarea
                  className={s.textarea}
                  aria-label="新增范围路径"
                  placeholder="例如 src/auth/legacy.ts"
                  value={revAddScopes}
                  onChange={(e) => setRevAddScopes(e.target.value)}
                />
              </label>
              <label className={s.field}>
                移除范围路径（可选）
                <input
                  type="text"
                  className={s.input}
                  aria-label="移除范围路径"
                  value={revRemoveScopes}
                  onChange={(e) => setRevRemoveScopes(e.target.value)}
                />
              </label>
              <label className={s.field}>
                新增验收条件（每行一条，可选）
                <textarea
                  className={s.textarea}
                  aria-label="新增验收条件"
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
                  pendingLabel="生成预览…"
                  onClick={() => void createRevisionAction.run()}
                >
                  预览修改影响
                </ActionButton>
                <button type="button" className={b.ghost} onClick={() => setRevOpen(false)}>
                  关闭
                </button>
              </div>
            </>
          )}

          {activeRevision && (
            <div className={s.previewBox} data-testid="revision-preview">
              <div>
                <strong>契约版本升版：</strong>
                <code>
                  v{activeRevision.preview.specVersion.from} → v
                  {activeRevision.preview.specVersion.to}
                </code>
              </div>

              {activeRevision.preview.fieldDiff.goal && (
                <div>
                  <strong>目标变更：</strong>
                  <span>
                    {activeRevision.preview.fieldDiff.goal.from} →{' '}
                    {activeRevision.preview.fieldDiff.goal.to}
                  </span>
                </div>
              )}

              {activeRevision.preview.fieldDiff.scopePaths && (
                <div>
                  <strong>范围变更：</strong>
                  {activeRevision.preview.fieldDiff.scopePaths.added.length > 0 && (
                    <span> + {activeRevision.preview.fieldDiff.scopePaths.added.join(', ')}</span>
                  )}
                  {activeRevision.preview.fieldDiff.scopePaths.removed.length > 0 && (
                    <span> - {activeRevision.preview.fieldDiff.scopePaths.removed.join(', ')}</span>
                  )}
                </div>
              )}

              <div>
                <strong>以下旧证据将失去门禁资格（需按新契约重新产生）：</strong>
                <ul className={s.fileList} aria-label="失去资格的证据列表">
                  {activeRevision.preview.ineligibleEvidence.checkRunIds.map((id) => (
                    <li key={`chk-${id}`} className={s.fileChip}>
                      检查 {id}
                    </li>
                  ))}
                  {activeRevision.preview.ineligibleEvidence.reviewIds.map((id) => (
                    <li key={`rev-${id}`} className={s.fileChip}>
                      审查 {id}
                    </li>
                  ))}
                  {activeRevision.preview.ineligibleEvidence.approvalIds.map((id) => (
                    <li key={`app-${id}`} className={s.fileChip}>
                      批准 {id}
                    </li>
                  ))}
                  {activeRevision.preview.ineligibleEvidence.checkRunIds.length === 0 &&
                    activeRevision.preview.ineligibleEvidence.reviewIds.length === 0 &&
                    activeRevision.preview.ineligibleEvidence.approvalIds.length === 0 && (
                      <li className={s.fileChip}>暂无已失效证据</li>
                    )}
                </ul>
              </div>

              <div className={s.rowFlex}>
                {!isRevisionStopWindow && (
                  <ActionButton
                    type="button"
                    state={confirmRevisionAction.state}
                    error={confirmRevisionAction.error}
                    timedOut={confirmRevisionAction.timedOut}
                    pendingLabel="确认中…"
                    onClick={() => void confirmRevisionAction.run()}
                  >
                    确认修改契约
                  </ActionButton>
                )}
                <ActionButton
                  type="button"
                  variant="ghost"
                  state={cancelRevisionAction.state}
                  error={cancelRevisionAction.error}
                  timedOut={cancelRevisionAction.timedOut}
                  pendingLabel="取消中…"
                  unavailable={isRevisionStopWindow ? REVISION_STOP_IN_PROGRESS_MESSAGE : null}
                  onClick={() => void cancelRevisionAction.run()}
                >
                  取消修改
                </ActionButton>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Progress Pipeline & Gate 1/2/3 Live Status (Task 29.3 + 37.4) */}
      <section className={s.card} aria-label="任务进度">
        <div className={s.pipe} role="list" aria-label="阶段进度条">
          {steps.map((st, idx) => {
            const isDone = idx < activeStepIndex;
            const isCur = idx === activeStepIndex && !isTerminal;
            const isNeed = isCur && task.status === 'WAITING_INPUT';
            return (
              <Fragment key={st.key}>
                {idx > 0 && (
                  <span
                    className={cx(s.stepLine, idx <= activeStepIndex && s.stepLineDone)}
                    aria-hidden="true"
                  />
                )}
                <div
                  role="listitem"
                  data-phase={st.key}
                  className={cx(
                    s.step,
                    isDone && s.stepDone,
                    isCur && !isNeed && s.stepCur,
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

        {/* Gate 1 / 2 / 3 Live Status Badges (Task 37.4) */}
        <div className={s.gateStrip} data-testid="gate-status-strip">
          <div className={s.sectionLabel}>Gate 1 / 2 / 3 实时门禁状态</div>
          <div className={s.gateGrid}>
            {gateLevels.map((lvl) => {
              const summary = summarizeGateLevel(gateChecks, lvl);
              const badge = gateStatusBadge(summary.status);
              const envErr = summary.items.find((i) => i.status === 'ERROR');
              const failItem = summary.items.find((i) => i.status === 'FAIL');
              return (
                <div
                  key={lvl}
                  data-gate-level={lvl}
                  className={cx(
                    s.gateItem,
                    summary.status === 'ERROR' && s.gateItemErr,
                    summary.status === 'FAIL' && s.gateItemFail,
                  )}
                >
                  <div className={s.gateTop}>
                    <span>{GATE_LABEL[lvl]}</span>
                    <span className={cx(s.tag, badge.cls)}>{badge.text}</span>
                  </div>
                  <div className={s.gateMeta}>
                    {envErr ? (
                      <>
                        环境错误（非候选代码失败）
                        {envErr.errorKind
                          ? `：${ERROR_KIND_LABEL[envErr.errorKind] ?? envErr.errorKind}`
                          : ''}
                        {' · '}
                        {envErr.summary}
                      </>
                    ) : failItem ? (
                      <>候选代码未通过：{failItem.summary}</>
                    ) : summary.items.length > 0 ? (
                      `${summary.items.length} 项检查已记录`
                    ) : (
                      '尚未执行'
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {(envErrorChecks.length > 0 || codeFailChecks.length > 0) && (
            <div className={s.subNote} data-testid="error-fail-distinction">
              {envErrorChecks.length > 0 && (
                <span>环境 ERROR（{envErrorChecks.length} 项，不归咎于候选代码）</span>
              )}
              {envErrorChecks.length > 0 && codeFailChecks.length > 0 && ' · '}
              {codeFailChecks.length > 0 && (
                <span>候选 FAIL（{codeFailChecks.length} 项，需修复代码）</span>
              )}
            </div>
          )}
        </div>

        {task.status === 'DONE' && (
          <div className={s.doneCard}>
            <span>任务已通过最终门禁，下一步由你决定是否合并。</span>
            {onOpenReport && (
              <button type="button" className={b.primary} onClick={() => onOpenReport(task.id)}>
                查看完成汇报
              </button>
            )}
          </div>
        )}
      </section>

      {/* Workspace, Branch & Candidate Identity (Task 29.3) */}
      <details className={s.more} open data-testid="workspace-section">
        <summary className={s.moreSummary}>
          工作区与候选{' '}
          <span>
            {branchName}
            {latestCandidate ? ` · 候选 ${latestCandidate.id}` : ''}
          </span>
        </summary>
        <dl className={s.dl}>
          <div className={s.dlRow}>
            <dt>分支</dt>
            <dd>
              <code>{branchName}</code>
              <span className={s.subNote}>由 Baton 创建和管理，无需手动切换</span>
            </dd>
          </div>
          <div className={s.dlRow}>
            <dt>Worktree</dt>
            <dd>
              <code>{task.workspace || '尚未创建'}</code>
            </dd>
          </div>
          {detail.baseCommit && (
            <div className={s.dlRow}>
              <dt>起点提交</dt>
              <dd>
                <code>{detail.baseCommit}</code>
              </dd>
            </div>
          )}
          <div className={s.dlRow}>
            <dt>当前候选</dt>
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
                    绑定契约 v{latestCandidate.specVersion ?? task.specVersion}
                    ；检查与审查均绑定在该候选上
                  </span>
                </>
              ) : (
                <span className={s.subNote}>尚未冻结候选</span>
              )}
            </dd>
          </div>
        </dl>
      </details>

      {/* RoutingDecision per phase + Repair Handoff vs Fault Reassignment (Tasks 29.3 & 37.4) */}
      <details className={s.more} open data-testid="routing-section">
        <summary className={s.moreSummary}>
          路由决策与换人记录 <span>按阶段展示最新 RoutingDecision</span>
        </summary>

        {routingMap.size === 0 ? (
          <p className={s.subNote} data-testid="no-routing-record">
            无路由记录
          </p>
        ) : (
          <div className={s.routeList}>
            {routingPhases.map((phase) => {
              const rec = routingMap.get(phase);
              return (
                <div
                  key={phase}
                  data-routing-phase={phase}
                  className={cx(s.routeCard, rec?.deviatedFromUserChoice && s.routeCardDeviated)}
                >
                  <div className={s.routeHead}>
                    <strong>{PHASE_LABEL[phase] ?? phase}</strong>
                    {rec ? (
                      <>
                        <code>{rec.chosen ?? '无可用 Agent'}</code>
                        {rec.effectiveModel && <code>{rec.effectiveModel}</code>}
                        {rec.deviatedFromUserChoice && (
                          <span className={cx(s.tag, s.tagWarn)}>已偏离用户指定</span>
                        )}
                      </>
                    ) : (
                      <span className={s.subNote}>无路由记录</span>
                    )}
                  </div>
                  {rec?.deviatedFromUserChoice && (
                    <div className={s.subNote}>
                      原指定：{rec.requestedPreference?.integrationId ?? '未知'}
                      {rec.requestedPreference?.model ? ` / ${rec.requestedPreference.model}` : ''}
                      {' · '}偏离原因：
                      {DEVIATION_REASON_LABEL[rec.deviationReason ?? ''] ??
                        rec.deviationReason ??
                        '按规则自动改派'}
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
              修复换人（质量/审查触发）· {task.repairSwitches ?? 0} 次
            </div>
            {detail.repairRouting && detail.repairRouting.length > 0 ? (
              detail.repairRouting.map((rr, i) => (
                <div key={i} className={s.subNote}>
                  第 {rr.round} 轮：{rr.action}
                  {rr.targetHarness ? ` → ${rr.targetHarness}` : ''}（{rr.reason}）
                </div>
              ))
            ) : (
              <div className={s.subNote}>未触发异构修复换人（与故障改派分开计数）。</div>
            )}
          </div>
          <div className={s.distinctionBox}>
            <div className={s.distinctionTitle}>
              故障改派（R4 额度/认证故障）· {task.reassignments ?? 0}/{task.maxReassignments ?? 2}{' '}
              次
            </div>
            {detail.developerHistory && detail.developerHistory.length > 0 ? (
              detail.developerHistory.map((h, i) => (
                <div key={i} className={s.subNote}>
                  {h.integrationId}（{h.failureKind}）→ {h.replacedBy}
                </div>
              ))
            ) : (
              <div className={s.subNote}>未发生额度或认证故障改派。</div>
            )}
          </div>
        </div>
      </details>

      {/* Turn Checkpoints (Task 29.3, R28) */}
      <details className={s.more} open data-testid="checkpoints-section">
        <summary className={s.moreSummary}>
          逐回合检查点 <span>{checkpoints.length} 条记录</span>
        </summary>
        {checkpoints.length === 0 ? (
          <p className={s.subNote}>还没有检查点记录。</p>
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
                      aria-label={`选择检查点 #${cp.n}`}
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
                          prevValid ? `检查点 #${prevValid.n} → #${cp.n}` : `检查点 #${cp.n}`,
                        );
                      }}
                    >
                      <strong>#{cp.n}</strong>
                      <span>{cp.kind}</span>
                      {cp.commit && <code>{cp.commit.slice(0, 7)}</code>}
                      <span>{formatTime(cp.createdAt)}</span>
                    </button>
                    {isMissing ? (
                      <span className={cx(s.tag, s.tagWarn)}>检查点缺失</span>
                    ) : (
                      <button
                        type="button"
                        className={s.ghostSm}
                        onClick={() => setRollbackTarget(cp.n)}
                      >
                        回滚到检查点
                      </button>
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
                      void loadDiff(cpA.commit, cpB.commit, `比较检查点 #${a} → #${bN}`);
                    }
                  }}
                >
                  比较检查点 #{Math.min(...selectedCps)} → #{Math.max(...selectedCps)}
                </button>
              )}
              <span className={s.subNote}>
                点击一行查看该回合差异；勾选任意两个检查点可比较差异。
              </span>
            </div>

            {rollbackTarget != null && (
              <div className={s.confirmBox} role="alertdialog" aria-label="确认回滚到检查点">
                <span>
                  确认回滚工作区到检查点 #{rollbackTarget}？系统会先保存回滚前快照，且记录 1
                  次人工介入。
                </span>
                <button type="button" className={s.ghostSm} onClick={() => setRollbackTarget(null)}>
                  取消
                </button>
                <ActionButton
                  type="button"
                  state={rollbackAction.state}
                  error={rollbackAction.error}
                  timedOut={rollbackAction.timedOut}
                  pendingLabel="回滚中…"
                  onClick={() => void rollbackAction.run()}
                >
                  确认回滚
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
          契约{' '}
          <span>
            v{task.specVersion} · {task.acceptance.length} 条验收条件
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
        <span>
          用时 <b>{spentMin} 分钟</b> / 预算 {budgetMin} 分钟
        </span>
        <span>
          修复轮{' '}
          <b>
            {task.repairRounds}/{task.maxRepairs}
          </b>
        </span>
      </div>
    </div>
  );
}

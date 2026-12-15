import { AttemptExtension, type BudgetDetail } from './AttemptBudget';
import { ReportDecision, decisionLabel } from './ReportDecision';
import { ReportReview } from './ReportReview';
import { INDEPENDENCE_LABELS } from './gateLabels';
import { reportExpired, useReportSession } from './ReportSession';
import { CheckReceipts, ReportFindings, REDLINE_LABELS } from './ReportFindings';
import { AuditReceipts, ProjectHistory, useDeliveryQuality } from './DeliveryQuality';
import { useReviewRetry, type ReviewRetryOffer } from './ReviewRetry';
import { ExecutionStatus, isExecuting, reviewTimeoutLabel } from './ExecutionStatus';
import { useTaskDelivery } from './deliveryStatus';
import type {
  ExecutionView,
  TaskStageProgress,
  NeedsYouItem,
  DeliveryAssurance,
  ReportCheck,
  ReportGate,
  ReportActions,
  ReportLocator,
  Task,
} from '../types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import { cx } from '../cx';
import { useAction } from '../hooks/useAction';
import { type Locale, tr as translate, useI18n } from '../i18n';
import b from '../styles/button.module.css';
import type { ProjectView, ReviewerIndependence } from '../types';
import { ActionButton } from './ActionButton';
import { phaseLabel, taskUrl } from '../model';
import { navigateTabs } from './navigateTabs';
import { ErrorLine } from './Message';
import s from './ReportView.module.css';
import p from '../styles/page.module.css';
import { Skeleton } from './Skeleton';

export type ReportEvidenceCategory = 'diff' | 'checks' | 'review' | 'turns' | 'events';

export interface ReportTagItem {
  id: string;
  label: string;
  value: string;
  tone?: 'ok' | 'neutral' | 'warn' | 'danger';
  deviation?: boolean;
  unknown?: boolean;
  sourceRef?: string;
  targetCategory?: ReportEvidenceCategory | 'timeline';
}

export interface ReportPhaseLine {
  phase: string;
  actor: string;
  duration: string;
  summary: string;
  warning?: boolean;
}

export interface ReportAcceptanceRow {
  id: string;
  text: string;
  verifyKind?: 'acceptance_test' | 'command' | 'review' | 'manual';
  status: 'pass' | 'fail' | 'unknown' | 'missing';
  evidenceRef?: string;
}

export interface ReportWaiverDeviation {
  id: string;
  ruleId: string;
  file: string;
  hunkHash?: string;
  reason: string;
  decisionId?: string;
}

export interface ReportGateWarning {
  ruleId: string;
  kind: 'WARN' | 'flaky';
  summary: string;
  rerunOutcomes?: ('PASS' | 'FAIL')[];
}

export interface ReportRedlineItem {
  id:
    | 'no_scope_creep'
    | 'no_hardcoding_or_fake'
    | 'minimal_diff'
    | 'resource_and_concurrency_safety';
  verdict: 'pass' | 'fail';
  evidence: string;
  file?: string;
  line?: number;
}

export interface ReportTrailerPreview {
  taskId: string;
  policyHash: string;
  gatesPassed: string[];
  reviewedBy: string;
  treeHash: string;
  evidenceDigest: string;
}

export interface TaskReportData extends Partial<ReportActions> {
  gates?: ReportGate[];
  checkResults?: ReportCheck[];
  assurance?: DeliveryAssurance;
  taskId: string;
  title: string;
  specVersion: number;
  candidateId?: string | null;
  /** L0 conclusion line (<= 40 code points). */
  l0: string;
  l0Parts?: { result: string; evidence: string; action: string };
  /** L1 tags (<= 5 tags). */
  l1Tags: ReportTagItem[];
  /** Deviations driving auto-expansion of L1. */
  deviations: string[];
  expandedByDefault?: boolean;
  /** Optional coordinator summary; labeled "摘要", never overrides facts. */
  coordinatorSummary?: string | null;
  /** L2 per-phase summary lines. */
  l2Phases: ReportPhaseLine[];
  durationLabel?: string;
  usageLabel?: string;
  /** Available L3 evidence categories (absent when purged). */
  l3Categories?: ReportEvidenceCategory[];
  /** Files modified by git commit/pre-commit hooks. */
  hookModifiedFiles?: string[];
  /** Commit delivery & enqueue state. */
  commitMessage?: string;
  commitTargetBranch?: string;
  commitRemote?: string;
  autoPush?: boolean;
  squashCommitHash?: string | null;
  signingStatus?: 'signed' | 'unsigned' | 'waiting' | 'failed' | null;
  pushStatus?: 'pushed' | 'unpushed' | 'pushing' | 'failed' | null;
  pushError?: string | null;
  /** Reverted merge state. */
  reverted?: boolean;
  revertedByTaskId?: string | null;
  revertCommitHash?: string | null;
  /** Evidence retention purge state. */
  evidencePurged?: boolean;
  evidencePurgedAt?: string | null;
  /** Rework budget. */
  repairRounds?: number;
  maxRepairs?: number;
  /** v0.8 incremental fields (Task 37.4). */
  acceptanceTraceability?: {
    total: number;
    covered: number;
    items: ReportAcceptanceRow[];
  };
  reviewerIndependence?: 'L0' | ReviewerIndependence;
  minReviewerIndependence?: ReviewerIndependence;
  waivers?: ReportWaiverDeviation[];
  gateWarnings?: ReportGateWarning[];
  redlines?: ReportRedlineItem[];
  trailers?: ReportTrailerPreview | null;
  /** Optional raw formatted trailer preview string (from server `ReportCard.v08.trailerPreview`). */
  trailerPreviewText?: string | null;
}

/** Raw `ReportCard` shape returned by the server `task_report_get` RPC (`workflow/report.ts`). */
export interface ServerReportCardPayload extends Partial<ReportActions> {
  gates?: ReportGate[];
  checkResults?: ReportCheck[];
  assurance?: DeliveryAssurance;
  taskId: string;
  l0: string;
  l0Parts?: TaskReportData['l0Parts'];
  l1: { label: string; value: string; sourceRef: string | null; deviation: boolean }[];
  l1Summary?: string;
  expandedByDefault: boolean;
  deviations: { kind: string; label: string; detail: string; sourceRef: string | null }[];
  l2: { phase: string; executor: string; durationMs: number; outcome: string; sourceRef: string }[];
  l3?: { kind: string; id: string; label: string; endpoint: string }[];
  summary: { label: string; text: string } | null;
  evidencePurged: boolean;
  evidencePurgedNotice?: string | null;
  v08?: {
    acceptanceTraceability?: {
      total: number;
      verified: number;
      coverage?: number;
      items: { id: string; status: 'pass' | 'fail' | 'unknown'; sourceRef: string | null }[];
    };
    reviewerIndependenceLevel?: 'L0' | ReviewerIndependence | null;
    waivers?: {
      id: string;
      ruleId: string;
      file: string;
      hunkHash: string;
      reason: string;
      issuedBy?: string;
    }[];
    warnAndFlaky?: {
      ruleId: string;
      status: string;
      flaky: boolean;
      summary: string;
      sourceRef: string;
    }[];
    redlines?: {
      id: string;
      verdict: 'pass' | 'fail';
      evidence: string;
      location: string | null;
      sourceRef: string;
    }[];
    trailerPreview?: string | null;
  };
}

export interface ReportViewProps {
  taskId: string;
  project: ProjectView;
  locator?: ReportLocator;
  /** Optional pre-loaded report; when omitted, fetches via `task_report_get`. */
  report?: TaskReportData | ServerReportCardPayload | null;
  onBack?: () => void;
  onOpenMergeQueue?: (entryId?: string) => void;
  onSampleResolved?: () => void;
  needs?: NeedsYouItem[] | null;
  allowApproval?: boolean;
  approvalRequestId?: string;
  canWrite?: boolean;
  onOpenTask?: (taskId: string) => void;
  onLoadEvidence?: (taskId: string, category: ReportEvidenceCategory) => Promise<string>;
}

const EVIDENCE_TABS: { key: ReportEvidenceCategory; labelZh: string; labelEn: string }[] = [
  { key: 'diff', labelZh: '差异', labelEn: 'Diff' },
  { key: 'checks', labelZh: '检查日志', labelEn: 'Check logs' },
  { key: 'review', labelZh: '审查意见', labelEn: 'Review comments' },
  { key: 'turns', labelZh: '每回合', labelEn: 'Turns' },
  { key: 'events', labelZh: '事件', labelEn: 'Events' },
];

function formatTrailers(t: ReportTrailerPreview): string {
  return [
    `Baton-Task: ${t.taskId}`,
    `Baton-Policy-Hash: ${t.policyHash}`,
    `Baton-Gates-Passed: ${t.gatesPassed.join(',')}`,
    `Baton-Reviewed-By: ${t.reviewedBy}`,
    `Baton-Tree-Hash: ${t.treeHash}`,
    `Baton-Evidence-Digest: ${t.evidenceDigest}`,
  ].join('\n');
}

function signingText(status: TaskReportData['signingStatus'], locale?: Locale): string {
  if (status === 'signed') return translate('已签名', 'Signed', locale);
  if (status === 'waiting') return translate('等待签名解锁', 'Waiting for signing unlock', locale);
  if (status === 'failed') return translate('签名失败', 'Signing failed', locale);
  if (status === 'unsigned') return translate('未签名', 'Unsigned', locale);
  return '';
}

function pushText(
  status: TaskReportData['pushStatus'],
  remote?: string,
  branch?: string,
  locale?: Locale,
): string {
  const target = `${remote || 'origin'}/${branch || 'main'}`;
  if (status === 'pushed') return translate(`已推送到 ${target}`, `Pushed to ${target}`, locale);
  if (status === 'pushing')
    return translate(`正在推送到 ${target}`, `Pushing to ${target}`, locale);
  if (status === 'failed') return translate('推送失败', 'Push failed', locale);
  if (status === 'unpushed') return translate('未推送', 'Not pushed', locale);
  return '';
}

function formatDurationMs(ms: number, locale?: Locale): string {
  if (!Number.isFinite(ms) || ms <= 0) return translate('<1 秒', '<1s', locale);
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const secs = Math.round(ms / 1000);
  if (secs < 60) return translate(`${secs} 秒`, `${secs}s`, locale);
  const mins = Math.round(secs / 60);
  return translate(`${mins} 分钟`, `${mins}m`, locale);
}

function failureSummary(error: string, locale: Locale) {
  if (locale !== 'zh-CN') return error;
  const retry = 'infrastructure retry budget exhausted: ';
  const reason = error.startsWith(retry) ? error.slice(retry.length) : error;
  const label =
    new Map([
      ['developer execution failed', '开发阶段执行失败'],
      ['review timeout', '审查超时'],
      ['review execution failed', '审查阶段执行失败'],
      ['QA_Author execution failed or stop unconfirmed', '测试编写失败或未确认停止'],
    ]).get(reason) ?? reason;
  return reason === error ? label : `${label}，已达到基础设施重试上限。`;
}

function focusSection(summary: HTMLElement | null) {
  summary?.focus({ preventScroll: true });
  summary?.scrollIntoView?.({ block: 'center' });
}

// A disclosure near the bottom can grow past the viewport after the initial focus.
function revealPanel(panel: HTMLDetailsElement) {
  if (!panel.open) return;
  const animations = panel.getAnimations?.() ?? [];
  void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
    if (panel.open && panel.isConnected && panel.firstElementChild === document.activeElement) {
      panel.scrollIntoView?.({ block: 'nearest' });
    }
  });
}

function parseLocation(loc: string | null): { file?: string; line?: number } {
  if (!loc) return {};
  const match = loc.match(/^(.*):(\d+)$/);
  if (match) return { file: match[1], line: Number(match[2]) };
  return { file: loc };
}

function isTaskReportData(raw: TaskReportData | ServerReportCardPayload): raw is TaskReportData {
  return Array.isArray((raw as TaskReportData).l1Tags);
}

function tagTarget(ref: string | null): ReportTagItem['targetCategory'] {
  switch (ref?.split(':', 1)[0]) {
    case 'check':
      return 'checks';
    case 'review':
      return 'review';
    case 'attempt':
      return 'timeline';
    case 'event':
      return 'events';
  }
}

function CheckLimits({ checks }: { checks: DeliveryAssurance['checkLimits'] }) {
  const { tr } = useI18n();
  if (!checks.length)
    return <p>{tr('已记录的检查清单中无此类项目', 'None in the recorded check inventory')}</p>;

  const names = new Map([
    ['blind_checks', tr('盲测', 'Blind checks')],
    ['high_risk_quality', tr('高风险复验', 'High-risk verification')],
    ['mutation_scope', tr('变异测试范围', 'Mutation test scope')],
    ['check_set', tr('检查清单', 'Check inventory')],
    ['check_detection', tr('检查发现记录', 'Check discovery')],
    ['gate2.semantic', tr('语义检查', 'Semantic checks')],
  ]);
  const rows = checks.map(({ id, reason }) => ({
    id,
    reason,
    name: id.startsWith('pair:AC-')
      ? tr(`${id.slice(5)} 基线对照`, `${id.slice(5)} baseline comparison`)
      : names.get(id),
  }));
  const named = rows.filter((row) => row.name);
  return (
    <>
      <ul>
        {rows.map(({ id, name, reason }) => (
          <li key={id}>
            {name ?? <code>{id}</code>} · {reason}
          </li>
        ))}
      </ul>
      {named.length > 0 && (
        <details className={s.checkIds}>
          <summary>{tr('查看检查标识', 'Check identifiers')}</summary>
          <ul>
            {named.map(({ id, name }) => (
              <li key={id}>
                {name} · <code>{id}</code>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/** Normalizes either a pre-formatted `TaskReportData` or a live server `ReportCard` response. */
export function normalizeReportData(
  raw: TaskReportData | ServerReportCardPayload,
  locale?: Locale,
): TaskReportData {
  if (isTaskReportData(raw)) {
    return {
      ...raw,
      deviations: Array.isArray(raw.deviations) ? raw.deviations : [],
      l2Phases: Array.isArray(raw.l2Phases) ? raw.l2Phases : [],
    };
  }
  const v08 = raw.v08;
  const waivers = v08?.waivers ?? [];
  const gateWarnings: ReportGateWarning[] = (v08?.warnAndFlaky ?? []).map((w) => ({
    ruleId: w.ruleId,
    kind: w.flaky ? 'flaky' : 'WARN',
    summary: w.summary,
  }));
  const deviations = (raw.deviations ?? [])
    .filter(
      (d) =>
        !(d.kind === 'waiver' && waivers.length > 0) &&
        !(d.kind === 'warn_or_flaky' && gateWarnings.length > 0),
    )
    .map((d) =>
      d.detail ? translate(`${d.label}：${d.detail}`, `${d.label}: ${d.detail}`, locale) : d.label,
    );

  const redlines: ReportRedlineItem[] | undefined = v08?.redlines?.map((r) => {
    const loc = parseLocation(r.location);
    return {
      id: r.id as ReportRedlineItem['id'],
      verdict: r.verdict,
      evidence: r.evidence,
      file: loc.file,
      line: loc.line,
    };
  });

  const traceability = v08?.acceptanceTraceability
    ? {
        total: v08.acceptanceTraceability.total,
        covered: v08.acceptanceTraceability.verified,
        items: v08.acceptanceTraceability.items.map((it) => ({
          id: it.id,
          text: it.id,
          status: it.status,
          evidenceRef: it.sourceRef ?? undefined,
        })),
      }
    : undefined;

  return {
    taskId: raw.taskId,
    title: raw.taskId,
    specVersion: raw.specVersion ?? raw.assurance?.specVersion ?? 1,
    candidateId: raw.decision ? raw.candidateId : (raw.candidateId ?? raw.assurance?.candidateId),
    decision: raw.decision,
    reportVersion: raw.reportVersion,
    canEnqueue: raw.canEnqueue,
    enqueueDisabledReason: raw.enqueueDisabledReason,
    canRework: raw.canRework,
    reworkDisabledReason: raw.reworkDisabledReason,
    assurance: raw.assurance,
    checkResults: raw.checkResults,
    gates: raw.gates,
    l0: raw.l0,
    l0Parts: raw.l0Parts,
    l1Tags: (raw.l1 ?? []).map((tag, i) => ({
      id: `l1-${i}`,
      label: tag.label,
      value: tag.value,
      deviation: tag.deviation,
      unknown: tag.value === '未知',
      tone: tag.deviation || tag.value === '未知' ? 'warn' : 'ok',
      sourceRef: tag.sourceRef ?? undefined,
      targetCategory: tagTarget(tag.sourceRef),
    })),
    deviations,
    expandedByDefault: raw.expandedByDefault,
    coordinatorSummary: raw.summary?.text ?? null,
    l2Phases: (raw.l2 ?? []).map((p) => ({
      phase: p.phase,
      actor: p.executor,
      duration: formatDurationMs(p.durationMs, locale),
      summary: p.outcome,
    })),
    evidencePurged: raw.evidencePurged,
    evidencePurgedAt: raw.evidencePurgedNotice ?? undefined,
    acceptanceTraceability: traceability,
    reviewerIndependence: v08?.reviewerIndependenceLevel ?? undefined,
    waivers: waivers.length > 0 ? waivers : undefined,
    gateWarnings: gateWarnings.length > 0 ? gateWarnings : undefined,
    redlines: redlines && redlines.length > 0 ? redlines : undefined,
    trailerPreviewText: v08?.trailerPreview ?? null,
  };
}

/**
 * Task Completion Report View (Tasks 29.4 & 37.4).
 */
export function ReportView(props: ReportViewProps) {
  const { taskId, project, locator } = props;
  return <ReportScreen key={JSON.stringify([project.id, taskId, locator])} {...props} />;
}

function ReportScreen({
  locator,
  taskId,
  project,
  report: initialReport,
  needs,
  allowApproval = false,
  approvalRequestId,
  canWrite = false,
  onBack,
  onOpenMergeQueue,
  onSampleResolved,
  onOpenTask,
  onLoadEvidence,
}: ReportViewProps) {
  const { locale, tr } = useI18n();
  const client = useQueryClient();
  const reviewRetry = useReviewRetry(taskId, project.id);
  const session = useReportSession({ project, taskId, locator, report: initialReport, onOpenTask });
  const reportQuery = session.query;
  const taskDetailQuery = useQuery({
    queryKey: ['task-detail', taskId, project.id, locator ?? null],
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) =>
      api<
        BudgetDetail & {
          task?: Task;
          execution?: ExecutionView | null;
          progress?: TaskStageProgress;
          activity?: Array<{ at: number; label: string }>;
          reviewTimeoutRetries?: number;
          reviewRetry?: ReviewRetryOffer;
          requests?: Array<{
            id: string;
            taskId: string;
            kind?: string;
            status: string;
            specVersion: number;
          }>;
          humanAcceptance?: { required: boolean; candidateId: string | null; approved: boolean };
        }
      >('tasks_get', { taskId }, signal),
    refetchInterval: (q) =>
      isExecuting(q.state.data?.execution) || q.state.data?.task?.stopRequested === 'cancel'
        ? 2000
        : false,
    enabled: initialReport === undefined && !session.expired,
  });

  const rawReport = session.raw;
  const normalized = useMemo(
    () => (rawReport ? normalizeReportData(rawReport, locale) : null),
    [rawReport, locale],
  );

  const task =
    taskDetailQuery.error || !taskDetailQuery.isFetchedAfterMount
      ? undefined
      : taskDetailQuery.data?.task;
  const wrongTask =
    (task?.projectId && task.projectId !== project.id) ||
    (task?.id && task.id !== taskId) ||
    (normalized && normalized.taskId !== taskId);
  const expired =
    session.expired ||
    reportExpired(taskDetailQuery.error) ||
    (!!normalized?.decision &&
      task?.specVersion != null &&
      task.specVersion !== normalized.specVersion);
  const report =
    expired ||
    wrongTask ||
    taskDetailQuery.error ||
    reportQuery.error ||
    (initialReport === undefined && !task)
      ? null
      : normalized;
  const decision = report?.decision;
  const completed = !!report && task?.status === 'DONE';
  const quality = useDeliveryQuality(taskId, initialReport === undefined && !!report?.assurance);
  const delivery = useTaskDelivery(project.id, taskId, completed && !decision, needs);
  const writeReady =
    canWrite &&
    !session.busy &&
    !reportQuery.isFetching &&
    !taskDetailQuery.isFetching &&
    (initialReport !== undefined || (task?.projectId === project.id && task.id === taskId));
  const execution = taskDetailQuery.data?.execution;
  const waitingForStop = !!task?.stopRequested || isExecuting(execution);
  // Earlier report payloads contain only criterion IDs. Use the task contract's own IDs.
  const criteria = new Map(
    task?.acceptanceItems?.map(({ id, text }) => [id, text] as const) ??
      task?.acceptance?.map(
        (text, index) => [task.acceptanceIds?.[index] ?? `AC-${index + 1}`, text] as const,
      ),
  );
  const specVersion =
    decision?.locator.specVersion ??
    report?.assurance?.specVersion ??
    task?.specVersion ??
    (rawReport && isTaskReportData(rawReport) ? report?.specVersion : undefined);
  const title =
    (report?.title !== taskId && report?.title) ||
    task?.title ||
    task?.goal ||
    tr('任务汇报', 'Task report');

  const hasDeviations = useMemo(() => {
    if (!report) return false;
    return (
      Boolean(report.expandedByDefault) ||
      report.deviations.length > 0 ||
      (report.waivers?.length ?? 0) > 0 ||
      (report.gateWarnings?.length ?? 0) > 0 ||
      report.l1Tags.some((t) => t.deviation || t.unknown) ||
      (report.redlines?.some((r) => r.verdict === 'fail') ?? false)
    );
  }, [report]);

  const [l1Expanded, setL1Expanded] = useState(false);
  useEffect(() => {
    setL1Expanded(false);
  }, [report?.taskId]);

  const [approvedId, setApprovedId] = useState<string | null>(null);
  const request = taskDetailQuery.data?.requests?.find(
    (r) =>
      r.taskId === taskId &&
      (approvalRequestId === undefined || r.id === approvalRequestId) &&
      r.kind === 'acceptance' &&
      r.status === 'open' &&
      r.specVersion === task?.specVersion,
  );
  const approved = !!request && request.id === approvedId;

  const pendingHumanAcceptance =
    allowApproval &&
    !session.busy &&
    !reportQuery.isFetching &&
    !taskDetailQuery.isFetching &&
    task?.status === 'WAITING_INPUT' &&
    task.phase === 'FINALIZE' &&
    !task.stopRequested &&
    !isExecuting(execution) &&
    request &&
    taskDetailQuery.data?.humanAcceptance?.candidateId &&
    taskDetailQuery.data.humanAcceptance.required &&
    !taskDetailQuery.data.humanAcceptance.approved &&
    (!decision || decision.locator.candidateId) &&
    (!report?.candidateId ||
      report.candidateId === taskDetailQuery.data.humanAcceptance.candidateId) &&
    (!report?.assurance || report.assurance.specVersion === task.specVersion) &&
    !approved
      ? taskDetailQuery.data.humanAcceptance
      : null;

  async function submitDecision<T>(method: string, params: object) {
    try {
      return await api<T>(method, params);
    } catch (error) {
      if (reportExpired(error)) {
        session.expire();
        await Promise.all(
          [
            ['task-detail', taskId],
            ['task-report', taskId],
            ['merge-queue', project.id],
            ['delivery-history', project.id],
            ['needs-you'],
            ['identity'],
          ].map((queryKey) => client.invalidateQueries({ queryKey })),
        );
        throw new Error(
          tr(
            '权限、候选或请求已变化，请刷新后核对最新记录。',
            'Access, candidate or request changed. Refresh and review current records.',
          ),
        );
      }
      throw error;
    }
  }
  const approveAction = useAction(
    async (requestId: string) => {
      if (!report || !pendingHumanAcceptance || request?.id !== requestId) return;
      await submitDecision('tasks_approve', {
        taskId: report.taskId,
        candidateId: pendingHumanAcceptance.candidateId,
        requestId,
        source: 'command_center',
      });
    },
    {
      onSuccess: (requestId) => {
        setApprovedId(requestId);
        void client.invalidateQueries({ queryKey: ['task-report', taskId] });
        void client.invalidateQueries({ queryKey: ['task-detail', taskId] });
        void client.invalidateQueries({ queryKey: ['today', project.id] });
        void client.invalidateQueries({ queryKey: ['needs-you'] });
      },
    },
  );

  const processSummary = useRef<HTMLElement>(null);
  const evidenceSummary = useRef<HTMLElement>(null);
  const [processOpen, setProcessOpen] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [selectedCategory, setActiveCategory] = useState<ReportEvidenceCategory>('diff');
  const evidenceTabs = EVIDENCE_TABS.filter(
    (tab) => !report?.l3Categories || report.l3Categories.includes(tab.key),
  );
  const activeCategory =
    evidenceTabs.find((tab) => tab.key === selectedCategory)?.key ??
    evidenceTabs[0]?.key ??
    selectedCategory;
  const [evCache, setEvCache] = useState<Partial<Record<ReportEvidenceCategory, string>>>({});
  const [evLoading, setEvLoading] = useState<Partial<Record<ReportEvidenceCategory, boolean>>>({});
  const [evError, setEvError] = useState<Partial<Record<ReportEvidenceCategory, string>>>({});
  const evCacheRef = useRef<Partial<Record<ReportEvidenceCategory, string>>>({});
  const inFlightRef = useRef<Set<ReportEvidenceCategory>>(new Set());

  const [location, setLocation] = useState<string | null>(null);
  const evidenceVersion = report?.reportVersion;
  useEffect(() => {
    evCacheRef.current = {};
    inFlightRef.current = new Set();
    setEvCache({});
    setEvError({});
    setEvLoading({});
    setLocation(null);
    setEvidenceOpen(false);
  }, [evidenceVersion]);

  async function loadCategory(category: ReportEvidenceCategory, force = false) {
    if (!report || report.evidencePurged) return;
    setActiveCategory(category);
    if (!force && (evCacheRef.current[category] !== undefined || inFlightRef.current.has(category)))
      return;
    const requests = inFlightRef.current;
    requests.add(category);
    setEvLoading((prev) => ({ ...prev, [category]: true }));
    setEvError((prev) => ({ ...prev, [category]: undefined }));
    try {
      const content = onLoadEvidence
        ? await onLoadEvidence(report.taskId, category)
        : (
            await api<{ content: string }>('task_evidence_get', {
              taskId: report.taskId,
              category,
            })
          ).content;
      if (requests !== inFlightRef.current) return;
      // task_evidence_get returns the latest candidate. Require the exact header to
      // avoid displaying a different version (including a longer numeric prefix).
      const header =
        decision &&
        `Candidate: ${decision.locator.candidateId} (spec v${decision.locator.specVersion}`;
      if (
        header &&
        category === 'diff' &&
        !onLoadEvidence &&
        !content.startsWith(header + ')') &&
        !content.startsWith(header + ',')
      ) {
        throw new Error(
          tr(
            '未找到本次候选的差异，请重新核对报告。',
            'Diff for this candidate is unavailable. Review the report again.',
          ),
        );
      }
      evCacheRef.current[category] = content;
      setEvCache((prev) => ({ ...prev, [category]: content }));
    } catch (e) {
      if (requests !== inFlightRef.current) return;
      if (e instanceof ApiError && [401, 403, 409].includes(e.status)) session.expire();
      const msg = e instanceof Error ? e.message : tr('证据加载失败', 'Failed to load evidence');
      setEvError((prev) => ({ ...prev, [category]: msg }));
    } finally {
      requests.delete(category);
      if (requests === inFlightRef.current)
        setEvLoading((prev) => ({ ...prev, [category]: false }));
    }
  }

  function handleOpenEvidence(category: ReportEvidenceCategory = 'diff') {
    if (report?.evidencePurged) return;
    setEvidenceOpen(true);
    void loadCategory(evidenceTabs.find((tab) => tab.key === category)?.key ?? activeCategory);
    focusSection(evidenceSummary.current);
  }

  function openProcess() {
    setProcessOpen(true);
    focusSection(processSummary.current);
  }

  function handleTagJump(tag: ReportTagItem) {
    if (tag.targetCategory === 'timeline') {
      openProcess();
      return;
    }
    if (tag.targetCategory) {
      handleOpenEvidence(tag.targetCategory);
    }
  }

  // A compact deviation may already be shown verbatim by its linked tag.
  const deviations =
    report?.deviations.filter(
      (detail) =>
        !report.l1Tags.some(
          (tag) =>
            tag.deviation &&
            detail === tr(`${tag.label}：${tag.value}`, `${tag.label}: ${tag.value}`),
        ),
    ) ?? [];

  const independenceWarn =
    report?.reviewerIndependence === 'L0' ||
    (report?.reviewerIndependence &&
      report?.minReviewerIndependence &&
      report.reviewerIndependence < report.minReviewerIndependence);
  const failed = task?.status === 'FAILED' || report?.redlines?.some((r) => r.verdict === 'fail');
  const failure = task?.status === 'FAILED' ? task.error : null;
  const timeout =
    task?.status === 'FAILED' && task.phase === 'REVIEW' && !waitingForStop
      ? reviewTimeoutLabel(taskDetailQuery.data?.reviewTimeoutRetries, locale)
      : undefined;
  const progressFailure =
    task?.status === 'FAILED' && !waitingForStop && taskDetailQuery.data?.progress?.failure
      ? taskDetailQuery.data.progress.summary
      : undefined;
  const errorSummary = progressFailure ?? timeout ?? (failure && failureSummary(failure, locale));
  const showProcessAction = task?.status === 'FAILED' && !!report?.l2Phases.length;
  const deliveryLabel = waitingForStop
    ? tr('等待停写确认', 'Waiting for stop confirmation')
    : report?.decision
      ? decisionLabel(report, writeReady, tr)
      : (delivery?.label ??
        (initialReport === undefined && !task
          ? tr('正在核对任务', 'Checking task')
          : report?.l0Parts?.action));
  const gaps: string[] = [];
  if (completed && !decision) {
    const evidence = report.assurance;
    if (report.evidencePurged) gaps.push(tr('原始证据已清除', 'Raw evidence purged'));
    if (!report.candidateId) gaps.push(tr('候选未知', 'Unknown candidate'));
    if (!report.reviewerIndependence) gaps.push(tr('独立性未知', 'Unknown review independence'));
    if (evidence?.waivers.length)
      gaps.push(tr(`豁免 ${evidence.waivers.length} 项`, `Waivers: ${evidence.waivers.length}`));
    if (report.gateWarnings?.length)
      gaps.push(
        tr(`检查告警 ${report.gateWarnings.length} 项`, `Warnings: ${report.gateWarnings.length}`),
      );
    if (!evidence?.acceptance.length) gaps.push(tr('缺少逐项验收证据', 'No criterion evidence'));
    else {
      const missing = evidence.acceptance.filter((ac) => ac.basis === 'unknown').map((ac) => ac.id);
      if (missing.length) gaps.push(tr('缺少证据', 'No evidence') + ' · ' + missing.join(', '));
    }
    if (evidence?.checkLimits.length)
      gaps.push(
        tr(
          `检查限制 ${evidence.checkLimits.length} 项`,
          `Check limits: ${evidence.checkLimits.length}`,
        ),
      );
    if (evidence && (!evidence.executionPlatforms?.length || evidence.unknownPlatforms?.length))
      gaps.push(tr('检查平台未知', 'Unknown check platform'));
    if (evidence && !evidence.baselineInventoryKnown)
      gaps.push(tr('基线清单未知', 'Baseline inventory unknown'));
    if (evidence?.waiverHistoryIncomplete)
      gaps.push(tr('豁免记录不完整', 'Incomplete waiver history'));
  }
  const needsAttention =
    (decision &&
      (!decision.review.actual?.length ||
        !decision.review.required ||
        decision.review.missingEvidence.length > 0 ||
        decision.review.deviations.length > 0 ||
        decision.review.waivers.length > 0 ||
        decision.review.actual.some((level) => level < decision.review.required!))) ||
    (decision &&
      decision.review.baseline !== 'passed' &&
      decision.review.baseline !== 'not_required') ||
    gaps.length > 0 ||
    !!delivery?.detail ||
    hasDeviations ||
    pendingHumanAcceptance ||
    task?.status === 'WAITING_INPUT' ||
    independenceWarn;

  if (reviewRetry.queued)
    return (
      <div className={s.page}>
        <p role="status">{tr('重新审查已排队。', 'Review queued.')}</p>
        <a className={b.primary} href={taskUrl(project.id, { id: taskId })}>
          {tr('查看任务进度', 'View task progress')}
        </a>
      </div>
    );

  return (
    <div className={cx(s.page, !!decision && s.versioned)} data-testid="report-view">
      {onBack && (
        <button type="button" className={p.back} onClick={onBack}>
          {tr('← 返回', '← Back')}
        </button>
      )}

      <ErrorLine
        text={
          expired
            ? tr(
                '报告已过期或权限已变化，请返回列表重新打开。',
                'This report expired or access changed. Reopen it from the list.',
              )
            : wrongTask
              ? tr(
                  '任务与当前项目不匹配，请从待办重新打开。',
                  'Task does not match this project. Reopen from your items.',
                )
              : (reportQuery.error?.message ?? taskDetailQuery.error?.message)
        }
      />
      {!expired && (reportQuery.isLoading || taskDetailQuery.isLoading) && (
        <Skeleton shape="page" label={tr('正在加载汇报…', 'Loading report…')} />
      )}

      {report && (
        <>
          <article className={s.report} aria-labelledby="report-title">
            <div className={s.headerRow}>
              <h1 id="report-title" className={s.title}>
                {title}
              </h1>
              <div className={s.statusBadges}>
                {decision &&
                  !decision.disposition.accepted &&
                  !decision.disposition.enqueued &&
                  !decision.disposition.returned &&
                  decision.locator.candidateId &&
                  !pendingHumanAcceptance &&
                  (report.canEnqueue || report.canRework) && (
                    <span className={s.pill}>{tr('等你验收', 'Awaiting review')}</span>
                  )}
                <span className={s.pill}>
                  {specVersion == null
                    ? tr('契约版本未知', 'Unknown spec version')
                    : tr(`契约 v${specVersion}`, `Spec v${specVersion}`)}
                </span>
                {decision && (
                  <span className={s.pill}>
                    {tr('候选', 'Candidate')}{' '}
                    {decision.locator.candidateId?.slice(0, 8) ?? tr('未知', 'Unknown')}
                  </span>
                )}
                {!decision && report.reviewerIndependence && (
                  <span
                    className={cx(s.pill, independenceWarn && s.pillWarn)}
                    data-testid="report-independence-badge"
                  >
                    {tr(
                      INDEPENDENCE_LABELS[report.reviewerIndependence][0],
                      INDEPENDENCE_LABELS[report.reviewerIndependence][1],
                    )}
                  </span>
                )}
                {report.reverted && (
                  <span className={cx(s.pill, s.pillWarn)} data-testid="report-reverted-badge">
                    {tr('已撤销', 'Reverted')}
                  </span>
                )}
                {report.evidencePurged && (
                  <span className={s.pill} data-testid="report-purged-badge">
                    {tr('证据已过期清除', 'Evidence purged')}
                  </span>
                )}
              </div>
            </div>

            {/* L0 Conclusion */}
            <div className={s.overview}>
              <div className={s.conclusion}>
                <p className={s.verdict} id="report-verdict" data-testid="report-l0">
                  <span
                    className={cx(
                      s.signal,
                      (report.reverted || needsAttention) && s.signalWarn,
                      failed && s.signalDanger,
                    )}
                    aria-hidden="true"
                  />
                  {report.l0Parts ? (
                    <>
                      <strong>{report.l0Parts.result}</strong>
                      <span>
                        {report.l0Parts.evidence
                          .replace('AC 执行证据', '有执行证据的验收项')
                          .replaceAll('+', ' · ')
                          .replace(/检查(?=\d)/g, '检查 ')}
                      </span>
                      {!showProcessAction && <span>{deliveryLabel}</span>}
                    </>
                  ) : decision ? (
                    deliveryLabel
                  ) : completed ? (
                    <>
                      <strong>{tr('已完成', 'Completed')}</strong>
                      <span>{deliveryLabel}</span>
                    </>
                  ) : waitingForStop || (initialReport === undefined && !task) ? (
                    deliveryLabel
                  ) : (
                    report.l0
                  )}
                </p>
                {approvalRequestId !== undefined && !request && (
                  <p role="status">
                    {tr(
                      '原验收请求已变化，请返回待办列表。',
                      'This approval request changed. Return to the inbox.',
                    )}
                  </p>
                )}
                {errorSummary && <p className={s.failure}>{errorSummary}</p>}
                {!waitingForStop &&
                  task?.status === 'FAILED' &&
                  taskDetailQuery.data?.attemptExtension && (
                    <AttemptExtension
                      key={taskDetailQuery.data.attemptExtension.revision}
                      taskId={taskId}
                      projectId={project.id}
                      offer={taskDetailQuery.data.attemptExtension}
                    />
                  )}
                {progressFailure && !!taskDetailQuery.data?.activity?.length && (
                  <p className={s.needLine}>
                    {taskDetailQuery.data.activity
                      .slice(0, 2)
                      .reverse()
                      .map((step) => step.label)
                      .join(' · ')}
                  </p>
                )}
                {!waitingForStop &&
                  task?.status === 'FAILED' &&
                  task.phase === 'REVIEW' &&
                  reviewRetry.control(taskDetailQuery.data?.reviewRetry)}
                <ExecutionStatus execution={execution ?? delivery?.execution} foldConfirmed />
                {decision ? (
                  <ReportReview
                    report={report}
                    decision={decision}
                    criteria={criteria}
                    onEvidence={handleOpenEvidence}
                    loadDiff={() => void loadCategory('diff')}
                    location={location}
                    close={() => setLocation(null)}
                    showCode={setLocation}
                    diff={evCache.diff}
                    diffError={evError.diff}
                  />
                ) : (
                  <ReportFindings report={report} criteria={criteria} />
                )}
                {completed && !decision && (
                  <div className={s.decision} data-testid="decision-summary">
                    {delivery?.detail && <p role="status">{delivery.detail}</p>}
                    {hasDeviations && (
                      <p>
                        {tr('偏差', 'Deviation')} ·{' '}
                        {report.deviations[0] ??
                          report.l1Tags.find((tag) => tag.deviation)?.label ??
                          tr('查看下方记录', 'See details below')}
                      </p>
                    )}
                    {gaps.length > 0 && <p className={s.gap}>{gaps.join(' · ')}</p>}
                    {report.assurance && (
                      <a href="#delivery-assurance">
                        {tr('核对候选、验收与豁免', 'Review candidate, evidence and waivers')}
                        {report.candidateId && (
                          <>
                            {' '}
                            · <code>{report.candidateId.slice(0, 8)}</code>
                          </>
                        )}
                      </a>
                    )}
                    {delivery?.unmerged && !report.enqueueDisabledReason && (
                      <p>
                        {tr(
                          '未确认入队权限，请核对交付记录。',
                          'Enqueue permission unconfirmed. Review delivery records.',
                        )}
                      </p>
                    )}
                  </div>
                )}

                {request &&
                  !approved &&
                  !pendingHumanAcceptance &&
                  task?.status === 'WAITING_INPUT' &&
                  !waitingForStop && (
                    <p className={s.needLine}>
                      {!allowApproval
                        ? tr(
                            '请由所有者在用户指挥台核对验收。',
                            'Ask the owner to review acceptance in the Command Center.',
                          )
                        : tr(
                            '当前候选或请求尚未核对，请刷新。',
                            'Candidate or request not confirmed. Refresh to check.',
                          )}
                    </p>
                  )}
                {pendingHumanAcceptance && (
                  <p className={s.needLine} data-testid="report-human-acceptance-need">
                    {tr(
                      '请核对当前候选与证据，决定是否验收。',
                      'Review the current candidate and evidence before signing off.',
                    )}
                  </p>
                )}
                {!decision && report.enqueueDisabledReason && (
                  <p className={s.needLine}>{report.enqueueDisabledReason}</p>
                )}
                {!decision &&
                  report.reworkDisabledReason &&
                  report.reworkDisabledReason !== report.enqueueDisabledReason && (
                    <p className={s.needLine}>{report.reworkDisabledReason}</p>
                  )}
                {!decision && !pendingHumanAcceptance && !completed && !failed && hasDeviations && (
                  <p className={s.needLine}>
                    {tr(
                      '请核对下方偏差和验收记录。',
                      'Review the deviations and acceptance records below.',
                    )}
                  </p>
                )}
              </div>
              {/* Enqueue / Rework / Evidence actions */}
              <div className={s.actions}>
                {showProcessAction && (
                  <button type="button" className={b.primary} onClick={openProcess}>
                    {tr('查看执行过程', 'View process')}
                  </button>
                )}
                {pendingHumanAcceptance && (
                  <ActionButton
                    type="button"
                    variant="primary"
                    state={approved ? 'ok' : approveAction.state}
                    okLabel={tr('✓ 已确认验收', '✓ Approved')}
                    pendingLabel={tr('确认中…', 'Approving…')}
                    error={approveAction.error}
                    timedOut={approveAction.timedOut}
                    disabled={approved}
                    onClick={() => request && void approveAction.run(request.id)}
                  >
                    {tr('确认验收通过', 'Approve & Complete')}
                  </ActionButton>
                )}
                {delivery?.entryId && onOpenMergeQueue && (
                  <button
                    type="button"
                    className={b.secondary}
                    onClick={() => onOpenMergeQueue(delivery.entryId)}
                  >
                    {tr('查看合并条目', 'View merge entry')}
                  </button>
                )}
                {!decision && !report.evidencePurged && (
                  <button
                    type="button"
                    className={pendingHumanAcceptance ? b.ghost : b.secondary}
                    onClick={() => handleOpenEvidence('diff')}
                  >
                    {tr('查看证据', 'View evidence')}
                  </button>
                )}
              </div>
            </div>
            {decision && (
              <ReportDecision
                key={report.reportVersion}
                report={report}
                decision={decision}
                session={session}
                canWrite={
                  writeReady &&
                  !pendingHumanAcceptance &&
                  !waitingForStop &&
                  approvalRequestId === undefined
                }
                onOpenMergeQueue={onOpenMergeQueue}
                onOpenTask={onOpenTask}
                criteria={criteria}
              />
            )}

            {/* Hook-modified files */}
            {report.hookModifiedFiles && report.hookModifiedFiles.length > 0 && (
              <div className={s.hookBox} data-testid="report-hook-files">
                <p className={s.hookTitle}>
                  {tr(
                    `被钩子修改的文件（${report.hookModifiedFiles.length}）`,
                    `Files modified by hooks (${report.hookModifiedFiles.length})`,
                  )}
                </p>
                <ul className={s.hookList}>
                  {report.hookModifiedFiles.map((file) => (
                    <li key={file}>
                      <code>{file}</code>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {!hasDeviations && (
              <button
                type="button"
                className={s.allOkBtn}
                data-testid="report-l1-collapsed"
                aria-expanded={l1Expanded}
                onClick={() => setL1Expanded((expanded) => !expanded)}
              >
                <span className={s.chevron} aria-hidden="true" />
                <span>{tr('未记录偏差', 'No recorded deviations')}</span>
              </button>
            )}
            {(hasDeviations || l1Expanded) && (
              <div className={s.l1} data-testid="report-l1-expanded">
                <div className={s.chips}>
                  {report.l1Tags.map((tag) => {
                    const isWarn = tag.deviation || tag.unknown || tag.tone === 'warn';
                    const isDanger = tag.tone === 'danger';
                    const isOk = !isWarn && !isDanger && tag.tone === 'ok';
                    const canJump =
                      tag.targetCategory === 'timeline' ||
                      (!report.evidencePurged &&
                        evidenceTabs.some((tab) => tab.key === tag.targetCategory));
                    const Tag = canJump ? 'button' : 'span';
                    return (
                      <Tag
                        key={tag.id}
                        type={canJump ? 'button' : undefined}
                        className={cx(
                          s.chip,
                          isOk && s.chipOk,
                          isWarn && s.chipWarn,
                          isDanger && s.chipDanger,
                        )}
                        data-deviation={isWarn ? 'true' : undefined}
                        onClick={canJump ? () => handleTagJump(tag) : undefined}
                      >
                        <span>{tag.label}</span>
                        <b>{tag.value}</b>
                        {canJump && (
                          <svg
                            width="14"
                            height="14"
                            viewBox="0 0 16 16"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.4"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M4 12 12 4M5 4h7v7" />
                          </svg>
                        )}
                      </Tag>
                    );
                  })}
                </div>

                {deviations.length > 0 && (
                  <div className={s.deviationBox} data-testid="report-deviations">
                    <strong>
                      {tr(`偏差项（${deviations.length}）`, `Deviations (${deviations.length})`)}
                    </strong>
                    <ul className={s.deviationList}>
                      {deviations.map((d, i) => (
                        <li key={i}>{d}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {report.coordinatorSummary && (
                  <p className={s.summaryLine} data-testid="report-coordinator-summary">
                    <i className={s.summaryTag}>
                      {tr('摘要 · 以事实记录为准', 'Summary · Recorded facts take precedence')}
                    </i>
                    {report.coordinatorSummary}
                  </p>
                )}
              </div>
            )}

            {/* Reverted banner with link */}
            {report.reverted && (
              <div className={s.revertBanner} data-testid="report-revert-banner">
                <span>
                  {tr(
                    '已撤销：该次合并已被撤销任务回滚。',
                    'Reverted: this merge was rolled back by a revert task.',
                  )}
                </span>
                {report.revertCommitHash && (
                  <span>
                    {tr('撤销提交', 'Revert commit')} <code>{report.revertCommitHash}</code>
                  </span>
                )}
                {report.revertedByTaskId &&
                  (onOpenTask ? (
                    <button
                      type="button"
                      className={s.inlineLink}
                      onClick={() => onOpenTask(report.revertedByTaskId!)}
                    >
                      {tr(
                        `查看撤销任务 ${report.revertedByTaskId}`,
                        `View revert task ${report.revertedByTaskId}`,
                      )}
                    </button>
                  ) : (
                    <a
                      className={s.inlineLink}
                      href={`/?project=${encodeURIComponent(project.id)}&task=${encodeURIComponent(report.revertedByTaskId)}`}
                    >
                      {tr(
                        `查看撤销任务 ${report.revertedByTaskId}`,
                        `View revert task ${report.revertedByTaskId}`,
                      )}
                    </a>
                  ))}
              </div>
            )}

            {/* Purged evidence notice */}
            {report.evidencePurged && (
              <div className={s.purgedBanner} data-testid="report-purged-notice">
                <span>
                  {tr('证据已过期清除', 'Evidence expired and purged')}
                  {report.evidencePurgedAt
                    ? tr(
                        `（清除时间：${report.evidencePurgedAt}）`,
                        ` (purged at ${report.evidencePurgedAt})`,
                      )
                    : ''}
                  {tr(
                    '，仅保留结构化结论与摘要。',
                    '; only structured verdicts and summaries remain.',
                  )}
                </span>
              </div>
            )}

            {/* Squash commit hash, signing & push status */}
            {(report.squashCommitHash ||
              report.signingStatus ||
              (!decision && report.pushStatus && !delivery?.fromRecovery)) && (
              <div className={s.metaBar} data-testid="report-delivery-meta">
                {report.squashCommitHash && (
                  <span>
                    {tr('压缩提交', 'Squash commit')} <code>{report.squashCommitHash}</code>
                  </span>
                )}
                {report.signingStatus && (
                  <span
                    className={cx(
                      s.pill,
                      report.signingStatus === 'signed'
                        ? s.pillOk
                        : report.signingStatus === 'failed'
                          ? s.pillDanger
                          : s.pillWarn,
                    )}
                  >
                    {signingText(report.signingStatus, locale)}
                  </span>
                )}
                {!decision && report.pushStatus && !delivery?.fromRecovery && (
                  <span
                    className={cx(
                      s.pill,
                      report.pushStatus === 'pushed'
                        ? s.pillOk
                        : report.pushStatus === 'failed'
                          ? s.pillDanger
                          : s.pillWarn,
                    )}
                  >
                    {pushText(
                      report.pushStatus,
                      report.commitRemote,
                      report.commitTargetBranch,
                      locale,
                    )}
                  </span>
                )}
                {!decision && report.pushError && !delivery?.fromRecovery && (
                  <span className={s.commitHintBad}>{report.pushError}</span>
                )}
              </div>
            )}
          </article>

          {!report.assurance && report.checkResults && (
            <CheckReceipts checks={report.checkResults} />
          )}
          {report.assurance && (
            <section
              id="delivery-assurance"
              tabIndex={-1}
              className={s.section}
              aria-label={tr('交付保证度声明', 'Delivery assurance')}
            >
              <h2>{tr('交付保证度声明', 'Delivery assurance')}</h2>
              <p className={s.candidate}>
                {tr('完成候选', 'Completion candidate')} ·{' '}
                <code>{report.assurance.candidateId ?? tr('未知', 'Unknown')}</code>
                {!report.assurance.waivers.length &&
                  !report.assurance.waiverHistoryIncomplete &&
                  tr(' · 无豁免', ' · No waivers')}
                {report.assurance.baselineInventoryKnown &&
                  !report.assurance.acceptedBaselines?.length &&
                  tr(' · 未接受基线失败', ' · No baseline failures accepted')}
              </p>
              <h3>{tr('验收条件与对应文件', 'Criteria and files')}</h3>
              <ul className={s.traceList}>
                {report.assurance.acceptance.map((ac) => {
                  const changes =
                    report.assurance!.changeTrace?.filter((h) => h.target === ac.id) ?? [];
                  return (
                    <li className={s.traceItem} key={ac.id}>
                      <span className={s.traceId}>{ac.id}</span>
                      <span className={s.traceText}>
                        {ac.text !== ac.id && ac.text}
                        {changes.length > 0 && (
                          <code className={s.reference}>
                            {changes[0].file}:{changes[0].line}
                            {changes.length > 1 && ' +' + (changes.length - 1)}
                          </code>
                        )}
                      </span>
                      <span className={cx(s.pill, ac.basis === 'unknown' && s.pillWarn)}>
                        {
                          {
                            execution: tr('有执行证据', 'Execution evidenced'),
                            review: tr('仅审查确认', 'Review only'),
                            manual: tr('仅人工确认', 'Manual confirmation only'),
                            unknown: tr('无可核实证据', 'No verifiable evidence'),
                          }[ac.basis]
                        }
                      </span>
                      {(ac.sourceRef || ac.pair || changes.length > 0) && (
                        <details className={s.pair}>
                          <summary>{tr('查看依据', 'View evidence')}</summary>
                          {changes.map((h) => (
                            <p key={h.hunk}>
                              <code>
                                {h.file}:{h.line}
                              </code>{' '}
                              · {h.reason} <code>{h.hunk.slice(0, 12)}</code>
                            </p>
                          ))}
                          {ac.sourceRef && <code className={s.reference}>{ac.sourceRef}</code>}
                          {ac.pair && (
                            <p>
                              {ac.pair.outcome === 'fail_to_pass'
                                ? tr(
                                    '基线断言失败 → 候选通过',
                                    'Base assertion failed → candidate passed',
                                  )
                                : tr(
                                    '基线与候选同绿（兼容性）',
                                    'Base and candidate passed (compatibility)',
                                  )}{' '}
                              <code>
                                {ac.pair.title} · {ac.pair.baseRunId} → {ac.pair.candidateRunId}
                              </code>
                            </p>
                          )}
                        </details>
                      )}
                    </li>
                  );
                })}
              </ul>
              {report.assurance.changeTrace?.some((h) => h.target.startsWith('M-')) && (
                <details className={s.more}>
                  <summary>{tr('维护改动', 'Maintenance changes')}</summary>
                  <ul>
                    {report.assurance.changeTrace
                      .filter((h) => h.target.startsWith('M-'))
                      .map((h) => (
                        <li key={h.hunk}>
                          <code>
                            {h.file}:{h.line}
                          </code>{' '}
                          · {h.target} · {h.reason} <code>{h.hunk.slice(0, 12)}</code>
                        </li>
                      ))}
                  </ul>
                </details>
              )}
              {!!report.assurance.sensitivePaths?.length && (
                <p>
                  {tr('敏感路径', 'Sensitive paths')} ·{' '}
                  {report.assurance.sensitivePaths.join(' · ')}
                </p>
              )}
              {report.checkResults?.some((c) => c.status !== 'pass') && (
                <CheckReceipts checks={report.checkResults} />
              )}
              <details className={s.more}>
                <summary>
                  {tr('检查范围与限制', 'Check coverage and limits')}
                  <span className={s.summaryMeta}>{report.assurance.checkLimits.length}</span>
                </summary>
                {report.checkResults?.every((c) => c.status === 'pass') && (
                  <CheckReceipts checks={report.checkResults} />
                )}
                <h3>{tr('未运行或缺少回执的检查', 'Checks omitted or lacking receipts')}</h3>
                <CheckLimits checks={report.assurance.checkLimits} />
              </details>
              {!!report.assurance.acceptedBaselines?.length && (
                <details className={s.more} open>
                  <summary>
                    {tr('已接受的失败基线', 'Accepted failure baselines')}
                    <span className={s.summaryMeta}>
                      {report.assurance.baselineInventoryKnown
                        ? (report.assurance.acceptedBaselines?.length ?? 0)
                        : tr('未知', 'Unknown')}
                    </span>
                  </summary>
                  <ul>
                    {report.assurance.acceptedBaselines.map((row) => (
                      <li key={row.check}>
                        {row.check} · v{row.version} · {tr('已接受', 'Accepted')}{' '}
                        {row.accepted.join(', ')} ·{tr('本次命中', 'Observed in run')}{' '}
                        {row.observed === null
                          ? tr('未知', 'Unknown')
                          : row.observed.join(', ') || tr('无', 'None')}{' '}
                        · <code>{row.runId}</code>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              <details className={s.more}>
                <summary>
                  {tr('检查执行平台', 'Check execution platforms')}
                  <span className={s.summaryMeta}>
                    {report.assurance.executionPlatforms?.length ?? 0}
                  </span>
                </summary>
                {report.assurance.executionPlatforms?.length ? (
                  <ul>
                    {report.assurance.executionPlatforms.map((row) => (
                      <li key={row.runId}>
                        {row.check} · {row.os} {row.release} / {row.arch} · {row.runner} ·{' '}
                        <code>{row.runId}</code>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>{tr('缺少执行平台回执', 'No execution platform receipt')}</p>
                )}
                {!!report.assurance.unknownPlatforms?.length && (
                  <p>
                    {tr('平台未知', 'Unknown platform')} ·{' '}
                    {report.assurance.unknownPlatforms.join(', ')}
                  </p>
                )}
                <p>
                  {tr(
                    '远端 CI 重跑平台另需远端执行回执。',
                    'Remote CI requires its own execution receipt.',
                  )}
                </p>
              </details>
              {(report.assurance.waivers.length > 0 ||
                report.assurance.waiverHistoryIncomplete) && (
                <details className={s.more} open>
                  <summary>
                    {tr('本次豁免', 'Waivers applied')}{' '}
                    <span className={s.summaryMeta}>
                      {report.assurance.waiverHistoryIncomplete
                        ? tr('记录不完整', 'Incomplete')
                        : report.assurance.waivers.length}
                    </span>
                  </summary>
                  {report.assurance.waivers.length ? (
                    <ul>
                      {report.assurance.waivers.map((w) => (
                        <li key={w.id}>
                          <code>{w.ruleId}</code> · {w.file} · {w.reason} <code>{w.id}</code>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p>{tr('无使用记录', 'None recorded')}</p>
                  )}
                  {report.assurance.waiverHistoryIncomplete && (
                    <p>
                      {tr(
                        '历史回执不足以列全 Waiver',
                        'Historical receipts do not identify every waiver',
                      )}
                    </p>
                  )}
                </details>
              )}
              {initialReport === undefined && (
                <AuditReceipts
                  query={quality}
                  onSampleResolved={onSampleResolved}
                  taskId={taskId}
                  onOpenTask={onOpenTask}
                  canWrite={writeReady}
                  candidateId={report.assurance.candidateId}
                />
              )}
            </section>
          )}

          {/* v0.8 Top-level Acceptance Traceability Matrix Coverage */}
          {!report.assurance && report.acceptanceTraceability && (
            <section className={s.section} data-testid="report-traceability">
              <h2 className={s.sectionHeading}>
                <span>{tr('验收条件', 'Acceptance criteria')}</span>
                <span className={s.coverage}>
                  {tr(
                    `覆盖率 ${report.acceptanceTraceability.covered}/${report.acceptanceTraceability.total}（${
                      report.acceptanceTraceability.total > 0
                        ? Math.round(
                            (report.acceptanceTraceability.covered /
                              report.acceptanceTraceability.total) *
                              100,
                          )
                        : 0
                    }%）`,
                    `Coverage ${report.acceptanceTraceability.covered}/${report.acceptanceTraceability.total} (${
                      report.acceptanceTraceability.total > 0
                        ? Math.round(
                            (report.acceptanceTraceability.covered /
                              report.acceptanceTraceability.total) *
                              100,
                          )
                        : 0
                    }%)`,
                  )}
                </span>
              </h2>
              <ul className={s.traceList}>
                {report.acceptanceTraceability.items.map((item) => (
                  <li key={item.id} className={s.traceItem}>
                    <span className={s.traceId}>{item.id}</span>
                    <span className={s.traceText}>
                      {item.text !== item.id ? item.text : criteria.get(item.id)}
                      {item.verifyKind && (
                        <span className={s.verifyKind}>
                          {
                            {
                              acceptance_test: tr('验收测试', 'Acceptance test'),
                              command: tr('命令检查', 'Command'),
                              review: tr('审查', 'Review'),
                              manual: tr('人工验收', 'Manual'),
                            }[item.verifyKind]
                          }
                        </span>
                      )}
                    </span>
                    <span
                      className={cx(
                        s.pill,
                        item.status === 'pass'
                          ? s.pillOk
                          : item.status === 'fail'
                            ? s.pillDanger
                            : s.pillWarn,
                      )}
                    >
                      {item.status === 'pass'
                        ? tr('已验证', 'Verified')
                        : item.status === 'fail'
                          ? tr('未通过', 'Failed')
                          : item.status === 'missing'
                            ? tr('缺少证据', 'Missing evidence')
                            : tr('未知', 'Unknown')}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* v0.8 Waivers & WARN/flaky explicit details */}
          {((!report.assurance && (report.waivers?.length ?? 0) > 0) ||
            (report.gateWarnings?.length ?? 0) > 0) && (
            <section className={s.section} data-testid="report-waivers-warnings">
              <h2 className={s.sectionHeading}>
                <span>{tr('豁免与告警', 'Waivers and warnings')}</span>
                <span className={cx(s.pill, s.pillWarn)}>
                  {(() => {
                    const count =
                      (report.assurance ? 0 : (report.waivers?.length ?? 0)) +
                      (report.gateWarnings?.length ?? 0);
                    return tr(`${count} 项`, `${count} ${count === 1 ? 'item' : 'items'}`);
                  })()}
                </span>
              </h2>
              <ul className={s.waiverList}>
                {(!report.assurance ? (report.waivers ?? []) : []).map((w) => (
                  <li key={w.id} className={s.traceItem}>
                    <span className={cx(s.pill, s.pillWarn)}>Waiver</span>
                    <span className={s.traceText}>
                      <code>{w.ruleId}</code> · <code>{w.file}</code>
                      {w.hunkHash ? ` (${w.hunkHash.slice(0, 8)})` : ''}
                      {tr('：', ': ')}
                      {w.reason}
                    </span>
                  </li>
                ))}
                {(report.gateWarnings ?? []).map((g, i) => (
                  <li key={`${g.ruleId}-${i}`} className={s.traceItem}>
                    <span className={cx(s.pill, s.pillWarn)}>{g.kind}</span>
                    <span className={s.traceText}>
                      <code>{g.ruleId}</code>
                      {tr('：', ': ')}
                      {g.summary}
                      {g.rerunOutcomes?.length
                        ? tr(
                            `（重跑：${g.rerunOutcomes.join(' → ')}）`,
                            ` (reruns: ${g.rerunOutcomes.join(' → ')})`,
                          )
                        : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* v0.8 Review 4 Redlines with file:line */}
          {report.redlines && report.redlines.length > 0 && (
            <details
              className={s.more}
              data-testid="report-redlines"
              open={report.redlines.some((r) => r.verdict === 'fail')}
            >
              <summary>
                {tr('审查红线', 'Review redlines')}{' '}
                <span className={s.summaryMeta}>
                  {tr('范围、安全与最小改动', 'Scope, safety and minimal changes')}
                </span>
              </summary>
              <ul className={s.redlineList}>
                {report.redlines.map((r) => (
                  <li
                    key={r.id}
                    className={cx(s.redlineItem, r.verdict === 'fail' && s.redlineItemFail)}
                  >
                    <div className={s.redlineHead}>
                      <span className={cx(s.pill, r.verdict === 'pass' ? s.pillOk : s.pillDanger)}>
                        {r.verdict === 'pass' ? tr('通过', 'Pass') : tr('不通过', 'Fail')}
                      </span>
                      <strong>
                        {REDLINE_LABELS[r.id]
                          ? tr(REDLINE_LABELS[r.id][0], REDLINE_LABELS[r.id][1])
                          : r.id}
                      </strong>
                      {r.file && (
                        <code className={s.fileLine}>
                          {r.file}
                          {r.line !== undefined ? `:${r.line}` : ''}
                        </code>
                      )}
                    </div>
                    <span>{r.evidence}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}

          {/* v0.8 6-Trailer Preview */}
          {(report.trailers || report.trailerPreviewText) && (
            <details className={s.more} data-testid="report-trailers">
              <summary>
                {tr('提交凭证', 'Commit trailers')}
                <span className={s.summaryMeta}>baton verify</span>
              </summary>
              <pre className={s.trailerPre}>
                {report.trailers ? formatTrailers(report.trailers) : report.trailerPreviewText}
              </pre>
            </details>
          )}

          {/* L2 Per-phase summary lines */}
          <details
            className={s.more}
            open={processOpen}
            onToggle={(e) => {
              setProcessOpen(e.currentTarget.open);
              revealPanel(e.currentTarget);
            }}
            data-testid="report-l2"
          >
            <summary ref={processSummary}>
              {tr('执行过程', 'Process')}
              <span className={s.summaryMeta}>
                {tr(
                  `${report.l2Phases.length} 个阶段`,
                  `${report.l2Phases.length} ${report.l2Phases.length === 1 ? 'phase' : 'phases'}`,
                )}
                {report.durationLabel
                  ? tr(` · 用时 ${report.durationLabel}`, ` · Duration ${report.durationLabel}`)
                  : ''}
                {report.usageLabel
                  ? tr(` · 用量 ${report.usageLabel}`, ` · Usage ${report.usageLabel}`)
                  : ''}
              </span>
            </summary>
            <ol className={s.timeline}>
              {report.l2Phases.map((p, idx) => (
                <li key={`${p.phase}-${idx}`} className={cx(p.warning && s.timelineWarn)}>
                  <span className={s.phaseName}>
                    {phaseLabel(p.phase, locale)}
                    {phaseLabel(p.phase, locale) !== p.phase && <code>{p.phase}</code>}
                  </span>
                  <span className={s.phaseMuted}>{p.actor}</span>
                  <span className={s.phaseMuted}>{p.duration}</span>
                  <span>
                    {p.summary === 'recovered_stop'
                      ? tr('已确认停止', 'Stop confirmed')
                      : p.summary}
                  </span>
                </li>
              ))}
            </ol>
            {failure && failure !== errorSummary && (
              <p className={s.originalError}>
                {tr('原始错误', 'Original error')} · <code>{failure}</code>
              </p>
            )}
          </details>

          {/* L3 Lazy-loaded evidence */}
          <details
            className={s.more}
            open={evidenceOpen}
            onToggle={(e) => {
              const nextOpen = e.currentTarget.open;
              setEvidenceOpen(nextOpen);
              revealPanel(e.currentTarget);
              if (nextOpen && !report.evidencePurged && evCache[activeCategory] === undefined) {
                void loadCategory(activeCategory);
              }
            }}
            data-testid="report-l3"
          >
            <summary ref={evidenceSummary}>
              {tr('任务证据', 'Evidence')}
              {report.evidencePurged && (
                <span className={s.summaryMeta}>{tr('证据已过期清除', 'Evidence purged')}</span>
              )}
            </summary>

            {report.evidencePurged ? (
              <p className={s.loadingText} data-testid="report-l3-purged">
                {tr(
                  '证据已过期清除，不再提供原始正文。',
                  'Evidence has expired and been purged; raw content is no longer available.',
                )}
              </p>
            ) : (
              <>
                <div
                  className={s.tabs}
                  role="tablist"
                  onKeyDown={navigateTabs}
                  aria-label={tr('证据类型', 'Evidence category')}
                >
                  {evidenceTabs.map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      id={'evidence-' + tab.key}
                      aria-controls="evidence-panel"
                      tabIndex={activeCategory === tab.key ? 0 : -1}
                      aria-selected={activeCategory === tab.key}
                      onClick={() => {
                        setEvidenceOpen(true);
                        void loadCategory(tab.key);
                      }}
                    >
                      {tr(tab.labelZh, tab.labelEn)}
                    </button>
                  ))}
                </div>

                <div
                  className={s.pane}
                  role="tabpanel"
                  id="evidence-panel"
                  aria-labelledby={'evidence-' + activeCategory}
                  tabIndex={0}
                  data-testid="report-l3-pane"
                >
                  {evLoading[activeCategory] ? (
                    <div className={s.evLoading}>{tr('正在加载证据…', 'Loading evidence…')}</div>
                  ) : evError[activeCategory] ? (
                    <div className={s.errBox} role="alert" data-testid="report-l3-error">
                      <span>
                        {tr(
                          `加载失败：${evError[activeCategory]}。其他类别证据不受影响。`,
                          `Failed to load: ${evError[activeCategory]}. Other evidence categories are unaffected.`,
                        )}
                      </span>
                      <button
                        type="button"
                        className={s.retryBtn}
                        onClick={() => void loadCategory(activeCategory, true)}
                      >
                        {tr('重试', 'Retry')}
                      </button>
                    </div>
                  ) : evCache[activeCategory] !== undefined ? (
                    <pre className={s.code}>{evCache[activeCategory]}</pre>
                  ) : (
                    <p className={s.loadingText}>
                      {tr(
                        '选择上方类别以加载详细证据。',
                        'Select a category above to load detailed evidence.',
                      )}
                    </p>
                  )}
                </div>
              </>
            )}
          </details>
          {report.assurance && (
            <ProjectHistory
              assurance={report.assurance}
              q={initialReport === undefined ? quality.data : undefined}
            />
          )}
        </>
      )}
    </div>
  );
}

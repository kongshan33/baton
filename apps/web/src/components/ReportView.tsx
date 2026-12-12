import { DeliveryQuality } from './DeliveryQuality';
import type { DeliveryAssurance } from '../types';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { cx } from '../cx';
import { useAction } from '../hooks/useAction';
import { type Locale, tr as translate, useI18n } from '../i18n';
import b from '../styles/button.module.css';
import type { ProjectView, ReviewerIndependence } from '../types';
import { ActionButton } from './ActionButton';
import { Mascot } from './Mascot';
import { ErrorLine } from './Message';
import s from './ReportView.module.css';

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

export interface TaskReportData {
  assurance?: DeliveryAssurance;
  taskId: string;
  title: string;
  specVersion: number;
  candidateId?: string | null;
  /** L0 conclusion line (<= 40 code points). */
  l0: string;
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
  canEnqueue?: boolean;
  enqueueDisabledReason?: string | null;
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
export interface ServerReportCardPayload {
  assurance?: DeliveryAssurance;
  taskId: string;
  l0: string;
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
  /** Optional pre-loaded report; when omitted, fetches via `task_report_get`. */
  report?: TaskReportData | ServerReportCardPayload | null;
  onBack?: () => void;
  onOpenMergeQueue?: () => void;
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

const REDLINE_LABELS: Record<ReportRedlineItem['id'], [string, string]> = {
  no_scope_creep: ['无越界修改', 'No scope creep'],
  no_hardcoding_or_fake: ['无硬编码 / 假实现', 'No hardcoding or fake implementation'],
  minimal_diff: ['最小必要变更', 'Minimal necessary diff'],
  resource_and_concurrency_safety: ['资源与并发安全', 'Resource & concurrency safety'],
};

const INDEPENDENCE_LABELS: Record<'L0' | ReviewerIndependence, [string, string]> = {
  L0: ['L0 · 同源审查', 'L0 · Same-origin review'],
  L1: ['L1 · 独立会话', 'L1 · Separate session'],
  L2: ['L2 · 不同工具', 'L2 · Different tool'],
  L3: ['L3 · 异构模型族', 'L3 · Different model family'],
};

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

function parseLocation(loc: string | null): { file?: string; line?: number } {
  if (!loc) return {};
  const match = loc.match(/^(.*):(\d+)$/);
  if (match) return { file: match[1], line: Number(match[2]) };
  return { file: loc };
}

function isTaskReportData(raw: TaskReportData | ServerReportCardPayload): raw is TaskReportData {
  return Array.isArray((raw as TaskReportData).l1Tags);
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
    specVersion: raw.assurance?.specVersion ?? 1,
    candidateId: raw.assurance?.candidateId,
    assurance: raw.assurance,
    l0: raw.l0,
    l1Tags: (raw.l1 ?? []).map((tag, i) => ({
      id: `l1-${i}`,
      label: tag.label,
      value: tag.value,
      deviation: tag.deviation,
      unknown: tag.value === '未知',
      tone: tag.deviation || tag.value === '未知' ? 'warn' : 'ok',
      sourceRef: tag.sourceRef ?? undefined,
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

function validateCommitSubject(message: string, locale?: Locale): string | null {
  const first = message.split(/\r?\n/)[0]?.trim() ?? '';
  if (!first)
    return translate('提交说明首行不能为空', 'Commit subject line cannot be empty', locale);
  if (first.length > 72)
    return translate(
      `标题 ${first.length} 个字符，超过 72 字符限制`,
      `Subject is ${first.length} characters, exceeding the 72-character limit`,
      locale,
    );
  return null;
}

/**
 * Task Completion Report View (Tasks 29.4 & 37.4).
 */
export function ReportView({
  taskId,
  project,
  report: initialReport,
  onBack,
  onOpenMergeQueue,
  onOpenTask,
  onLoadEvidence,
}: ReportViewProps) {
  const { locale, tr } = useI18n();
  const client = useQueryClient();
  const reportQuery = useQuery({
    queryKey: ['task-report', taskId],
    queryFn: () => api<TaskReportData | ServerReportCardPayload>('task_report_get', { taskId }),
    enabled: initialReport === undefined,
  });

  const taskDetailQuery = useQuery({
    queryKey: ['task-detail', taskId],
    queryFn: async () => {
      try {
        return await api<{
          task?: { status?: string };
          humanAcceptance?: { required: boolean; candidateId: string | null; approved: boolean };
        }>('tasks_get', { taskId });
      } catch {
        return null;
      }
    },
    enabled: initialReport === undefined,
  });

  const rawReport = initialReport !== undefined ? initialReport : (reportQuery.data ?? null);
  const report = useMemo(
    () => (rawReport ? normalizeReportData(rawReport, locale) : null),
    [rawReport, locale],
  );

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

  const [l1Expanded, setL1Expanded] = useState(hasDeviations);
  useEffect(() => {
    setL1Expanded(hasDeviations);
  }, [hasDeviations, report?.taskId]);

  const [commitEditorOpen, setCommitEditorOpen] = useState(false);
  const [commitMessage, setCommitMessage] = useState(report?.commitMessage ?? '');
  useEffect(() => {
    if (report?.commitMessage !== undefined) {
      setCommitMessage(report.commitMessage);
    }
  }, [report?.commitMessage, report?.taskId]);

  const [reworkOpen, setReworkOpen] = useState(false);
  const [reworkReason, setReworkReason] = useState('');
  const [enqueued, setEnqueued] = useState(false);
  const [reworked, setReworked] = useState(false);
  const [approved, setApproved] = useState(false);

  const pendingHumanAcceptance =
    taskDetailQuery.data?.humanAcceptance?.required &&
    !taskDetailQuery.data.humanAcceptance.approved &&
    !approved
      ? taskDetailQuery.data.humanAcceptance
      : null;

  const approveAction = useAction(
    async () => {
      if (!report || !pendingHumanAcceptance) return;
      await api('tasks_approve', {
        taskId: report.taskId,
        candidateId: pendingHumanAcceptance.candidateId ?? report.candidateId ?? '',
        source: 'command_center',
      });
    },
    {
      onSuccess: () => {
        setApproved(true);
        void client.invalidateQueries({ queryKey: ['task-report', taskId] });
        void client.invalidateQueries({ queryKey: ['task-detail', taskId] });
        void client.invalidateQueries({ queryKey: ['today', project.id] });
        void client.invalidateQueries({ queryKey: ['needs-you'] });
      },
    },
  );

  const [processOpen, setProcessOpen] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [activeCategory, setActiveCategory] = useState<ReportEvidenceCategory>('diff');
  const [evCache, setEvCache] = useState<Partial<Record<ReportEvidenceCategory, string>>>({});
  const [evLoading, setEvLoading] = useState<Partial<Record<ReportEvidenceCategory, boolean>>>({});
  const [evError, setEvError] = useState<Partial<Record<ReportEvidenceCategory, string>>>({});
  const evCacheRef = useRef<Partial<Record<ReportEvidenceCategory, string>>>({});
  const inFlightRef = useRef<Set<ReportEvidenceCategory>>(new Set());

  const commitError = commitEditorOpen ? validateCommitSubject(commitMessage, locale) : null;

  const enqueueAction = useAction(
    async () => {
      if (!report) return;
      await api('merge_enqueue', {
        projectId: project.id,
        taskId: report.taskId,
        candidateId: report.candidateId ?? '',
        idempotencyKey: `enqueue-${report.taskId}-${report.candidateId ?? 'latest'}`,
        commitMessage: commitMessage.trim() || undefined,
      });
    },
    {
      onSuccess: () => {
        setEnqueued(true);
        void client.invalidateQueries({ queryKey: ['today', project.id] });
        void client.invalidateQueries({ queryKey: ['merge-queue', project.id] });
      },
    },
  );

  const reworkNextTaskId = useRef<string | null>(null);
  const reworkAction = useAction(
    async () => {
      if (!report) return;
      const res = await api<{ taskId?: string; status?: string }>('task_rework', {
        taskId: report.taskId,
        reason: reworkReason.trim(),
      });
      reworkNextTaskId.current = res?.taskId ?? null;
    },
    {
      onSuccess: () => {
        setReworked(true);
        setReworkOpen(false);
        void client.invalidateQueries({ queryKey: ['today', project.id] });
        void client.invalidateQueries({ queryKey: ['merge-queue', project.id] });
        void client.invalidateQueries({ queryKey: ['task-report', taskId] });
        const nextTaskId = reworkNextTaskId.current;
        reworkNextTaskId.current = null;
        if (nextTaskId && onOpenTask) {
          onOpenTask(nextTaskId);
        }
      },
    },
  );

  async function loadCategory(category: ReportEvidenceCategory, force = false) {
    if (!report || report.evidencePurged) return;
    setActiveCategory(category);
    if (!force && (evCacheRef.current[category] !== undefined || inFlightRef.current.has(category)))
      return;
    inFlightRef.current.add(category);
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
      evCacheRef.current[category] = content;
      setEvCache((prev) => ({ ...prev, [category]: content }));
    } catch (e) {
      const msg = e instanceof Error ? e.message : tr('证据加载失败', 'Failed to load evidence');
      setEvError((prev) => ({ ...prev, [category]: msg }));
    } finally {
      inFlightRef.current.delete(category);
      setEvLoading((prev) => ({ ...prev, [category]: false }));
    }
  }

  function handleOpenEvidence(category: ReportEvidenceCategory = 'diff') {
    setEvidenceOpen(true);
    void loadCategory(category);
  }

  function handleTagJump(tag: ReportTagItem) {
    if (tag.targetCategory === 'timeline') {
      setProcessOpen(true);
      return;
    }
    if (tag.targetCategory) {
      handleOpenEvidence(tag.targetCategory);
    }
  }

  const allDeviations = useMemo(() => {
    if (!report) return [];
    const list = [...report.deviations];
    for (const w of report.waivers ?? []) {
      list.push(
        tr(
          `Waiver 豁免（${w.ruleId} · ${w.file}）：${w.reason}`,
          `Waiver (${w.ruleId} · ${w.file}): ${w.reason}`,
        ),
      );
    }
    for (const g of report.gateWarnings ?? []) {
      const tag = g.kind === 'flaky' ? tr('flaky 抖动', 'Flaky') : 'WARN';
      list.push(tr(`${tag}（${g.ruleId}）：${g.summary}`, `${tag} (${g.ruleId}): ${g.summary}`));
    }
    return list;
  }, [report, tr]);

  const independenceWarn =
    report?.reviewerIndependence === 'L0' ||
    (report?.reviewerIndependence &&
      report?.minReviewerIndependence &&
      report.reviewerIndependence < report.minReviewerIndependence);

  return (
    <div className={s.page} data-testid="report-view">
      {onBack && (
        <button type="button" className={s.back} onClick={onBack}>
          {tr('← 返回', '← Back')}
        </button>
      )}

      <section className={s.intro}>
        <Mascot mood={hasDeviations ? 'need' : 'idle'} />
        <div className={s.bubble} aria-live="polite">
          {report
            ? hasDeviations
              ? tr(
                  '任务已完成，存在偏差项需要你留意，已自动展开。',
                  'Task complete with deviations that need your attention (auto-expanded).',
                )
              : tr(
                  '请根据验收证据和检查范围决定是否入队合并。',
                  'Review the acceptance evidence and check coverage before enqueueing.',
                )
            : tr('正在读取完成汇报…', 'Loading completion report…')}
        </div>
      </section>

      <ErrorLine text={reportQuery.error?.message} />
      {reportQuery.isLoading && (
        <p className={s.loadingText}>{tr('正在加载汇报…', 'Loading report…')}</p>
      )}

      {report && (
        <>
          <article className={s.report} aria-labelledby="report-verdict">
            <div className={s.headerRow}>
              <span
                className={cx(
                  s.icon,
                  report.reverted && s.iconWarn,
                  report.redlines?.some((r) => r.verdict === 'fail') && s.iconDanger,
                )}
                aria-hidden="true"
              >
                {report.reverted ? '↺' : '✓'}
              </span>
              <span className={s.titleMeta}>
                {tr(
                  `${report.title} · 契约 v${report.specVersion}`,
                  `${report.title} · Spec v${report.specVersion}`,
                )}
              </span>
              <div className={s.statusBadges}>
                {report.reviewerIndependence && (
                  <span
                    className={cx(s.pill, independenceWarn ? s.pillWarn : s.pillOk)}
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
            <p className={s.verdict} id="report-verdict" data-testid="report-l0">
              {report.l0}
            </p>

            {report.assurance && (
              <section
                className={s.v08Section}
                aria-label={tr('交付保证度声明', 'Delivery assurance')}
              >
                <h2>{tr('交付保证度声明', 'Delivery assurance')}</h2>
                <h3>{tr('验收条件与证据', 'Acceptance criteria and evidence')}</h3>
                <ul>
                  {report.assurance.acceptance.map((ac) => (
                    <li key={ac.id}>
                      <b>{ac.id}</b> {ac.text} ·{' '}
                      {
                        {
                          execution: tr('有执行证据', 'Execution evidenced'),
                          review: tr('仅审查确认', 'Review only'),
                          manual: tr('仅人工确认', 'Manual confirmation only'),
                          unknown: tr('无可核实证据', 'No verifiable evidence'),
                        }[ac.basis]
                      }{' '}
                      {ac.pair && (
                        <span>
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
                        </span>
                      )}
                      {ac.sourceRef && <code>{ac.sourceRef}</code>}
                    </li>
                  ))}
                </ul>
                {report.assurance.changeTrace?.length ? (
                  <>
                    <h3>{tr('改动归属', 'Change attribution')}</h3>
                    <ul>
                      {report.assurance.changeTrace.map((h) => (
                        <li key={h.hunk}>
                          <code>
                            {h.file}:{h.line} · {h.hunk.slice(0, 12)}
                          </code>{' '}
                          → <b>{h.target}</b> {h.reason}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
                <h3>{tr('未运行或缺少回执的检查', 'Checks omitted or lacking receipts')}</h3>
                {report.assurance.checkLimits.length ? (
                  <ul>
                    {report.assurance.checkLimits.map((c) => (
                      <li key={c.id}>
                        <code>{c.id}</code> · {c.reason}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>
                    {tr('已记录的检查清单中无此类项目', 'None in the recorded check inventory')}
                  </p>
                )}
                <h3>{tr('已接受的失败基线', 'Accepted failure baselines')}</h3>
                {report.assurance.acceptedBaselines?.length ? (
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
                ) : (
                  <p>
                    {report.assurance.baselineInventoryKnown
                      ? tr('该版本未接受失败基线', 'No accepted failures in this check set')
                      : tr('历史检查集基线未知', 'Historical baseline inventory unknown')}
                  </p>
                )}
                <h3>{tr('检查执行平台', 'Check execution platforms')}</h3>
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
                <h3>{tr('实际使用的 Waiver', 'Waivers applied')}</h3>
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
                <h3>
                  {tr('项目逃逸缺陷率（累计已观测）', 'Observed project escape rate (all merges)')}
                </h3>
                <p>
                  {report.assurance.escapedDefects.rate === null
                    ? tr('尚无已合并交付', 'No merged deliveries yet')
                    : tr(
                        `${report.assurance.escapedDefects.affected}/${report.assurance.escapedDefects.merged} 个已合并交付有 CI 失败、撤销或紧急修复记录（${(100 * report.assurance.escapedDefects.rate).toFixed(1)}%）`,
                        `${report.assurance.escapedDefects.affected}/${report.assurance.escapedDefects.merged} merged deliveries have a recorded CI failure, revert or hotfix (${(100 * report.assurance.escapedDefects.rate).toFixed(1)}%)`,
                      )}
                </p>
                {initialReport === undefined && (
                  <DeliveryQuality taskId={taskId} onOpenTask={onOpenTask} />
                )}
              </section>
            )}

            {pendingHumanAcceptance && (
              <p className={s.needLine} data-testid="report-human-acceptance-need">
                {tr(
                  '需要你：所有自动检查与审查已就绪，请确认验收通过',
                  'Action needed: automated checks and reviews are ready for your sign-off',
                )}
              </p>
            )}
            {!pendingHumanAcceptance && report.canEnqueue && !enqueued && !reworked && (
              <p className={s.needLine}>
                {tr(
                  '需要你：决定是否加入合并队列',
                  'Action needed: decide whether to add to the merge queue',
                )}
              </p>
            )}
            {enqueued && (
              <p className={cx(s.needLine, s.needLineOk)}>
                {tr('已入队，等待合并', 'Queued for merge')}
              </p>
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
            {(report.squashCommitHash || report.signingStatus || report.pushStatus) && (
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
                {report.pushStatus && (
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
                {report.pushError && <span className={s.commitHintBad}>{report.pushError}</span>}
              </div>
            )}

            {/* Enqueue / Rework / Evidence actions */}
            <div className={s.actions}>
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
                  onClick={() => void approveAction.run()}
                >
                  {tr('确认验收通过', 'Approve & Complete')}
                </ActionButton>
              )}
              {!pendingHumanAcceptance && report.canEnqueue && !reworked && (
                <ActionButton
                  type="button"
                  variant="primary"
                  state={enqueued ? 'ok' : enqueueAction.state}
                  okLabel={tr('✓ 已入队', '✓ Enqueued')}
                  pendingLabel={tr('入队中…', 'Enqueuing…')}
                  error={enqueueAction.error}
                  timedOut={enqueueAction.timedOut}
                  unavailable={
                    enqueued ? null : (report.enqueueDisabledReason ?? commitError ?? null)
                  }
                  disabled={enqueued}
                  onClick={() => void enqueueAction.run()}
                >
                  {tr('加入合并队列', 'Add to merge queue')}
                </ActionButton>
              )}

              {!pendingHumanAcceptance && report.canEnqueue && !enqueued && !reworked && (
                <button
                  type="button"
                  className={b.ghost}
                  aria-expanded={reworkOpen}
                  onClick={() => setReworkOpen((v) => !v)}
                >
                  {tr('退回修复', 'Send back for rework')}
                </button>
              )}

              {!report.evidencePurged && (
                <button
                  type="button"
                  className={b.ghost}
                  onClick={() => handleOpenEvidence('diff')}
                >
                  {tr('查看证据', 'View evidence')}
                </button>
              )}
            </div>

            {reworkOpen && (
              <div className={s.reworkBox}>
                <p>
                  {tr('说明需要修改的问题。', 'Describe what needs to be fixed.')}
                  {report.repairRounds !== undefined && report.maxRepairs !== undefined
                    ? tr(
                        `修复轮已用 ${report.repairRounds}/${report.maxRepairs}。`,
                        ` Repair rounds used: ${report.repairRounds}/${report.maxRepairs}.`,
                      )
                    : ''}
                </p>
                <form
                  className={s.reworkForm}
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!reworkReason.trim()) return;
                    void reworkAction.run();
                  }}
                >
                  <input
                    value={reworkReason}
                    onChange={(e) => setReworkReason(e.target.value)}
                    placeholder={tr('填写退回原因', 'Enter rework reason')}
                    aria-label={tr('退回原因', 'Rework reason')}
                  />
                  <ActionButton
                    type="submit"
                    variant="primary"
                    state={reworkAction.state}
                    error={reworkAction.error}
                    timedOut={reworkAction.timedOut}
                    disabled={!reworkReason.trim()}
                  >
                    {tr('确认退回', 'Confirm rework')}
                  </ActionButton>
                </form>
              </div>
            )}

            {enqueued && (
              <div className={s.queuedBanner} data-testid="report-enqueued-banner">
                <span>
                  {tr(
                    '已加入合并队列。合并时会重放到最新主干并复核门禁证据。',
                    'Added to the merge queue. It will be replayed onto the latest main branch and re-verified before merging.',
                  )}
                </span>
                {onOpenMergeQueue && (
                  <button type="button" className={s.inlineLink} onClick={onOpenMergeQueue}>
                    {tr('查看合并队列', 'View merge queue')}
                  </button>
                )}
              </div>
            )}

            {/* Commit message preview & inline editor next to enqueue button */}
            {report.commitMessage !== undefined && (
              <div className={s.commitSection} data-testid="report-commit-section">
                <p className={s.commitLine}>
                  <span>
                    {tr('合并说明：压缩为 1 个提交', 'Merge note: squash into 1 commit')}
                    {report.commitTargetBranch ? (
                      <>
                        {tr('，目标分支 ', ', target branch ')}
                        <code>{report.commitTargetBranch}</code>
                      </>
                    ) : null}
                    {report.autoPush ? (
                      <>
                        {tr('，自动推送到 ', ', auto-push to ')}
                        <code>
                          {report.commitRemote || 'origin'}/{report.commitTargetBranch || 'main'}
                        </code>
                      </>
                    ) : null}
                    {tr('。', '.')}
                  </span>
                  <button
                    type="button"
                    className={s.linkBtn}
                    aria-expanded={commitEditorOpen}
                    onClick={() => setCommitEditorOpen((v) => !v)}
                  >
                    {commitEditorOpen
                      ? tr('收起提交说明', 'Hide commit message')
                      : tr('查看/编辑提交说明', 'View/edit commit message')}
                  </button>
                </p>
                {commitEditorOpen && (
                  <div className={s.commitEditor}>
                    <textarea
                      className={s.commitTextarea}
                      rows={9}
                      aria-label={tr('提交说明', 'Commit message')}
                      spellCheck={false}
                      readOnly={enqueued}
                      value={commitMessage}
                      onChange={(e) => setCommitMessage(e.target.value)}
                    />
                    <p className={cx(s.commitHint, commitError && s.commitHintBad)}>
                      {commitError ??
                        (commitMessage === report.commitMessage
                          ? tr('使用默认生成的提交说明', 'Using default generated commit message')
                          : tr(
                              '已修改提交说明，入队时将使用你的版本',
                              'Commit message edited; your version will be used when enqueued',
                            ))}
                    </p>
                  </div>
                )}
              </div>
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

            {!l1Expanded ? (
              <button
                type="button"
                className={s.allOkBtn}
                data-testid="report-l1-collapsed"
                onClick={() => setL1Expanded(true)}
              >
                <span>{tr('未记录偏差', 'No recorded deviations')}</span>
                <span className={s.allOkExpand}>{tr('展开', 'Expand')}</span>
              </button>
            ) : (
              <div className={s.l1} data-testid="report-l1-expanded">
                <div className={s.chips}>
                  {report.l1Tags.map((tag) => {
                    const isWarn = tag.deviation || tag.unknown || tag.tone === 'warn';
                    const isDanger = tag.tone === 'danger';
                    const isOk = !isWarn && !isDanger && tag.tone === 'ok';
                    return (
                      <button
                        key={tag.id}
                        type="button"
                        className={cx(
                          s.chip,
                          isOk && s.chipOk,
                          isWarn && s.chipWarn,
                          isDanger && s.chipDanger,
                        )}
                        data-deviation={isWarn ? 'true' : undefined}
                        onClick={() => handleTagJump(tag)}
                      >
                        <span>{tag.label}</span>
                        <b>{tag.value}</b>
                      </button>
                    );
                  })}
                </div>

                {allDeviations.length > 0 && (
                  <div className={s.deviationBox} data-testid="report-deviations">
                    <strong>
                      {tr(
                        `偏差项（${allDeviations.length}）`,
                        `Deviations (${allDeviations.length})`,
                      )}
                    </strong>
                    <ul className={s.deviationList}>
                      {allDeviations.map((d, i) => (
                        <li key={i}>{d}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {report.coordinatorSummary && (
                  <p className={s.summaryLine} data-testid="report-coordinator-summary">
                    <i className={s.summaryTag}>{tr('摘要', 'Summary')}</i>
                    {report.coordinatorSummary}
                  </p>
                )}
              </div>
            )}
          </article>

          {/* v0.8 Top-level Acceptance Traceability Matrix Coverage */}
          {!report.assurance && report.acceptanceTraceability && (
            <section className={s.v08Section} data-testid="report-traceability">
              <h3 className={s.sectionHeading}>
                <span>{tr('验收追溯矩阵', 'Acceptance traceability matrix')}</span>
                <span
                  className={cx(
                    s.pill,
                    report.acceptanceTraceability.covered === report.acceptanceTraceability.total
                      ? s.pillOk
                      : s.pillWarn,
                  )}
                >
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
              </h3>
              <ul className={s.traceList}>
                {report.acceptanceTraceability.items.map((item) => (
                  <li key={item.id} className={s.traceItem}>
                    <span className={s.traceId}>{item.id}</span>
                    <span className={s.traceText}>{item.text}</span>
                    {item.verifyKind && <span className={s.pill}>{item.verifyKind}</span>}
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
          {((report.waivers?.length ?? 0) > 0 || (report.gateWarnings?.length ?? 0) > 0) && (
            <section className={s.v08Section} data-testid="report-waivers-warnings">
              <h3 className={s.sectionHeading}>
                <span>
                  {tr('Waiver 与告警 / 抖动偏差', 'Waivers & warnings / flaky deviations')}
                </span>
                <span className={cx(s.pill, s.pillWarn)}>
                  {(() => {
                    const count =
                      (report.waivers?.length ?? 0) + (report.gateWarnings?.length ?? 0);
                    return tr(`${count} 项`, `${count} ${count === 1 ? 'item' : 'items'}`);
                  })()}
                </span>
              </h3>
              <ul className={s.waiverList}>
                {(report.waivers ?? []).map((w) => (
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
            <section className={s.v08Section} data-testid="report-redlines">
              <h3 className={s.sectionHeading}>
                <span>{tr('审查 4 条红线', '4 Review Redlines')}</span>
                <span className={s.sectionSub}>
                  {tr('防作弊与最小变更核验', 'Anti-cheating & minimal-diff checks')}
                </span>
              </h3>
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
            </section>
          )}

          {/* v0.8 6-Trailer Preview */}
          {(report.trailers || report.trailerPreviewText) && (
            <section className={s.v08Section} data-testid="report-trailers">
              <h3 className={s.sectionHeading}>
                <span>
                  {tr('压缩提交 Trailer 预览（6 项）', 'Squash commit trailer preview (6)')}
                </span>
                <span className={s.sectionSub}>
                  {tr('供离线 baton verify 核验', 'For offline baton verify checks')}
                </span>
              </h3>
              <pre className={s.trailerPre}>
                {report.trailers ? formatTrailers(report.trailers) : report.trailerPreviewText}
              </pre>
            </section>
          )}

          {/* L2 Per-phase summary lines */}
          <details
            className={s.more}
            open={processOpen}
            onToggle={(e) => setProcessOpen(e.currentTarget.open)}
            data-testid="report-l2"
          >
            <summary>
              {tr('过程', 'Process')}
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
                  <span className={s.phaseName}>{p.phase}</span>
                  <span className={s.phaseMuted}>{p.actor}</span>
                  <span className={s.phaseMuted}>{p.duration}</span>
                  <span>{p.summary}</span>
                </li>
              ))}
            </ol>
          </details>

          {/* L3 Lazy-loaded evidence */}
          <details
            className={s.more}
            open={evidenceOpen}
            onToggle={(e) => {
              const nextOpen = e.currentTarget.open;
              setEvidenceOpen(nextOpen);
              if (nextOpen && !report.evidencePurged && evCache[activeCategory] === undefined) {
                void loadCategory(activeCategory);
              }
            }}
            data-testid="report-l3"
          >
            <summary>
              {tr('证据', 'Evidence')}
              <span className={s.summaryMeta}>
                {report.evidencePurged
                  ? tr('证据已过期清除', 'Evidence purged')
                  : tr('点开才加载', 'Loads on expand')}
              </span>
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
                  aria-label={tr('证据类型', 'Evidence category')}
                >
                  {EVIDENCE_TABS.filter(
                    (tab) => !report.l3Categories || report.l3Categories.includes(tab.key),
                  ).map((tab) => (
                    <button
                      key={tab.key}
                      type="button"
                      role="tab"
                      className={s.tab}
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

                <div className={s.pane} role="tabpanel" data-testid="report-l3-pane">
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
        </>
      )}
    </div>
  );
}

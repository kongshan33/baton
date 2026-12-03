import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { cx } from '../cx';
import { useAction } from '../hooks/useAction';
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

const EVIDENCE_TABS: { key: ReportEvidenceCategory; label: string }[] = [
  { key: 'diff', label: '差异' },
  { key: 'checks', label: '检查日志' },
  { key: 'review', label: '审查意见' },
  { key: 'turns', label: '每回合' },
  { key: 'events', label: '事件' },
];

const REDLINE_LABELS: Record<ReportRedlineItem['id'], string> = {
  no_scope_creep: '无越界修改',
  no_hardcoding_or_fake: '无硬编码 / 假实现',
  minimal_diff: '最小必要变更',
  resource_and_concurrency_safety: '资源与并发安全',
};

const INDEPENDENCE_LABELS: Record<'L0' | ReviewerIndependence, string> = {
  L0: 'L0 · 同源审查',
  L1: 'L1 · 独立会话',
  L2: 'L2 · 不同工具',
  L3: 'L3 · 异构模型族',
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

function signingText(status: TaskReportData['signingStatus']): string {
  if (status === 'signed') return '已签名';
  if (status === 'waiting') return '等待签名解锁';
  if (status === 'failed') return '签名失败';
  if (status === 'unsigned') return '未签名';
  return '';
}

function pushText(status: TaskReportData['pushStatus'], remote?: string, branch?: string): string {
  const target = `${remote || 'origin'}/${branch || 'main'}`;
  if (status === 'pushed') return `已推送到 ${target}`;
  if (status === 'pushing') return `正在推送到 ${target}`;
  if (status === 'failed') return '推送失败';
  if (status === 'unpushed') return '未推送';
  return '';
}

function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '<1 秒';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const secs = Math.round(ms / 1000);
  if (secs < 60) return `${secs} 秒`;
  const mins = Math.round(secs / 60);
  return `${mins} 分钟`;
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
export function normalizeReportData(raw: TaskReportData | ServerReportCardPayload): TaskReportData {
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
    .map((d) => (d.detail ? `${d.label}：${d.detail}` : d.label));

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
    specVersion: 1,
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
      duration: formatDurationMs(p.durationMs),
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

function validateCommitSubject(message: string): string | null {
  const first = message.split(/\r?\n/)[0]?.trim() ?? '';
  if (!first) return '提交说明首行不能为空';
  if (first.length > 72) return `标题 ${first.length} 个字符，超过 72 字符限制`;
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
  const client = useQueryClient();
  const reportQuery = useQuery({
    queryKey: ['task-report', taskId],
    queryFn: () => api<TaskReportData | ServerReportCardPayload>('task_report_get', { taskId }),
    enabled: initialReport === undefined,
  });

  const rawReport = initialReport !== undefined ? initialReport : (reportQuery.data ?? null);
  const report = useMemo(() => (rawReport ? normalizeReportData(rawReport) : null), [rawReport]);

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

  const [processOpen, setProcessOpen] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const [activeCategory, setActiveCategory] = useState<ReportEvidenceCategory>('diff');
  const [evCache, setEvCache] = useState<Partial<Record<ReportEvidenceCategory, string>>>({});
  const [evLoading, setEvLoading] = useState<Partial<Record<ReportEvidenceCategory, boolean>>>({});
  const [evError, setEvError] = useState<Partial<Record<ReportEvidenceCategory, string>>>({});
  const evCacheRef = useRef<Partial<Record<ReportEvidenceCategory, string>>>({});
  const inFlightRef = useRef<Set<ReportEvidenceCategory>>(new Set());

  const commitError = commitEditorOpen ? validateCommitSubject(commitMessage) : null;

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

  const reworkAction = useAction(
    async () => {
      if (!report) return;
      await api('task_rework', {
        taskId: report.taskId,
        reason: reworkReason.trim(),
      });
    },
    {
      onSuccess: () => {
        setReworked(true);
        setReworkOpen(false);
        void client.invalidateQueries({ queryKey: ['today', project.id] });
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
      const msg = e instanceof Error ? e.message : '证据加载失败';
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
      list.push(`Waiver 豁免（${w.ruleId} · ${w.file}）：${w.reason}`);
    }
    for (const g of report.gateWarnings ?? []) {
      const tag = g.kind === 'flaky' ? 'flaky 抖动' : 'WARN';
      list.push(`${tag}（${g.ruleId}）：${g.summary}`);
    }
    return list;
  }, [report]);

  const independenceWarn =
    report?.reviewerIndependence === 'L0' ||
    (report?.reviewerIndependence &&
      report?.minReviewerIndependence &&
      report.reviewerIndependence < report.minReviewerIndependence);

  return (
    <div className={s.page} data-testid="report-view">
      {onBack && (
        <button type="button" className={s.back} onClick={onBack}>
          ← 返回
        </button>
      )}

      <section className={s.intro}>
        <Mascot mood={hasDeviations ? 'need' : 'idle'} />
        <div className={s.bubble} aria-live="polite">
          {report
            ? hasDeviations
              ? '任务已完成，存在偏差项需要你留意，已自动展开。'
              : '任务已完成，一路正常，可以快速决定是否入队合并。'
            : '正在读取完成汇报…'}
        </div>
      </section>

      <ErrorLine text={reportQuery.error?.message} />
      {reportQuery.isLoading && <p className={s.loadingText}>正在加载汇报…</p>}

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
                {report.title} · 契约 v{report.specVersion}
              </span>
              <div className={s.statusBadges}>
                {report.reviewerIndependence && (
                  <span
                    className={cx(s.pill, independenceWarn ? s.pillWarn : s.pillOk)}
                    data-testid="report-independence-badge"
                  >
                    {INDEPENDENCE_LABELS[report.reviewerIndependence]}
                  </span>
                )}
                {report.reverted && (
                  <span className={cx(s.pill, s.pillWarn)} data-testid="report-reverted-badge">
                    已撤销
                  </span>
                )}
                {report.evidencePurged && (
                  <span className={s.pill} data-testid="report-purged-badge">
                    证据已过期清除
                  </span>
                )}
              </div>
            </div>

            {/* L0 Conclusion */}
            <p className={s.verdict} id="report-verdict" data-testid="report-l0">
              {report.l0}
            </p>

            {report.canEnqueue && !enqueued && !reworked && (
              <p className={s.needLine}>需要你：决定是否加入合并队列</p>
            )}
            {enqueued && <p className={cx(s.needLine, s.needLineOk)}>已入队，等待合并</p>}

            {/* Reverted banner with link */}
            {report.reverted && (
              <div className={s.revertBanner} data-testid="report-revert-banner">
                <span>已撤销：该次合并已被撤销任务回滚。</span>
                {report.revertCommitHash && (
                  <span>
                    撤销提交 <code>{report.revertCommitHash}</code>
                  </span>
                )}
                {report.revertedByTaskId &&
                  (onOpenTask ? (
                    <button
                      type="button"
                      className={s.inlineLink}
                      onClick={() => onOpenTask(report.revertedByTaskId!)}
                    >
                      查看撤销任务 {report.revertedByTaskId}
                    </button>
                  ) : (
                    <a
                      className={s.inlineLink}
                      href={`/?project=${encodeURIComponent(project.id)}&task=${encodeURIComponent(report.revertedByTaskId)}`}
                    >
                      查看撤销任务 {report.revertedByTaskId}
                    </a>
                  ))}
              </div>
            )}

            {/* Purged evidence notice */}
            {report.evidencePurged && (
              <div className={s.purgedBanner} data-testid="report-purged-notice">
                <span>
                  证据已过期清除
                  {report.evidencePurgedAt ? `（清除时间：${report.evidencePurgedAt}）` : ''}
                  ，仅保留结构化结论与摘要。
                </span>
              </div>
            )}

            {/* Squash commit hash, signing & push status */}
            {(report.squashCommitHash || report.signingStatus || report.pushStatus) && (
              <div className={s.metaBar} data-testid="report-delivery-meta">
                {report.squashCommitHash && (
                  <span>
                    压缩提交 <code>{report.squashCommitHash}</code>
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
                    {signingText(report.signingStatus)}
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
                    {pushText(report.pushStatus, report.commitRemote, report.commitTargetBranch)}
                  </span>
                )}
                {report.pushError && <span className={s.commitHintBad}>{report.pushError}</span>}
              </div>
            )}

            {/* Enqueue / Rework / Evidence actions */}
            <div className={s.actions}>
              {report.canEnqueue && !reworked && (
                <ActionButton
                  type="button"
                  variant="primary"
                  state={enqueued ? 'ok' : enqueueAction.state}
                  okLabel="✓ 已入队"
                  pendingLabel="入队中…"
                  error={enqueueAction.error}
                  timedOut={enqueueAction.timedOut}
                  unavailable={
                    enqueued ? null : (report.enqueueDisabledReason ?? commitError ?? null)
                  }
                  disabled={enqueued}
                  onClick={() => void enqueueAction.run()}
                >
                  加入合并队列
                </ActionButton>
              )}

              {report.canEnqueue && !enqueued && !reworked && (
                <button
                  type="button"
                  className={b.ghost}
                  aria-expanded={reworkOpen}
                  onClick={() => setReworkOpen((v) => !v)}
                >
                  退回修复
                </button>
              )}

              {!report.evidencePurged && (
                <button
                  type="button"
                  className={b.ghost}
                  onClick={() => handleOpenEvidence('diff')}
                >
                  查看证据
                </button>
              )}
            </div>

            {reworkOpen && (
              <div className={s.reworkBox}>
                <p>
                  说明需要修改的问题。
                  {report.repairRounds !== undefined && report.maxRepairs !== undefined
                    ? `修复轮已用 ${report.repairRounds}/${report.maxRepairs}。`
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
                    placeholder="填写退回原因"
                    aria-label="退回原因"
                  />
                  <ActionButton
                    type="submit"
                    variant="primary"
                    state={reworkAction.state}
                    error={reworkAction.error}
                    timedOut={reworkAction.timedOut}
                    disabled={!reworkReason.trim()}
                  >
                    确认退回
                  </ActionButton>
                </form>
              </div>
            )}

            {enqueued && (
              <div className={s.queuedBanner} data-testid="report-enqueued-banner">
                <span>已加入合并队列。合并时会重放到最新主干并复核门禁证据。</span>
                {onOpenMergeQueue && (
                  <button type="button" className={s.inlineLink} onClick={onOpenMergeQueue}>
                    查看合并队列
                  </button>
                )}
              </div>
            )}

            {/* Commit message preview & inline editor next to enqueue button */}
            {report.commitMessage !== undefined && (
              <div className={s.commitSection} data-testid="report-commit-section">
                <p className={s.commitLine}>
                  <span>
                    合并说明：压缩为 1 个提交
                    {report.commitTargetBranch ? (
                      <>
                        ，目标分支 <code>{report.commitTargetBranch}</code>
                      </>
                    ) : null}
                    {report.autoPush ? (
                      <>
                        ，自动推送到{' '}
                        <code>
                          {report.commitRemote || 'origin'}/{report.commitTargetBranch || 'main'}
                        </code>
                      </>
                    ) : null}
                    。
                  </span>
                  <button
                    type="button"
                    className={s.linkBtn}
                    aria-expanded={commitEditorOpen}
                    onClick={() => setCommitEditorOpen((v) => !v)}
                  >
                    {commitEditorOpen ? '收起提交说明' : '查看/编辑提交说明'}
                  </button>
                </p>
                {commitEditorOpen && (
                  <div className={s.commitEditor}>
                    <textarea
                      className={s.commitTextarea}
                      rows={9}
                      aria-label="提交说明"
                      spellCheck={false}
                      readOnly={enqueued}
                      value={commitMessage}
                      onChange={(e) => setCommitMessage(e.target.value)}
                    />
                    <p className={cx(s.commitHint, commitError && s.commitHintBad)}>
                      {commitError ??
                        (commitMessage === report.commitMessage
                          ? '使用默认生成的提交说明'
                          : '已修改提交说明，入队时将使用你的版本')}
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* Hook-modified files */}
            {report.hookModifiedFiles && report.hookModifiedFiles.length > 0 && (
              <div className={s.hookBox} data-testid="report-hook-files">
                <p className={s.hookTitle}>被钩子修改的文件（{report.hookModifiedFiles.length}）</p>
                <ul className={s.hookList}>
                  {report.hookModifiedFiles.map((file) => (
                    <li key={file}>
                      <code>{file}</code>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {/* L1 Tags: collapsed as "全部正常" when zero deviations; auto-expanded when deviations exist */}
            {!l1Expanded ? (
              <button
                type="button"
                className={s.allOkBtn}
                data-testid="report-l1-collapsed"
                onClick={() => setL1Expanded(true)}
              >
                <span>✓ 全部正常</span>
                <span className={s.allOkExpand}>展开</span>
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
                    <strong>偏差项（{allDeviations.length}）</strong>
                    <ul className={s.deviationList}>
                      {allDeviations.map((d, i) => (
                        <li key={i}>{d}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {report.coordinatorSummary && (
                  <p className={s.summaryLine} data-testid="report-coordinator-summary">
                    <i className={s.summaryTag}>摘要</i>
                    {report.coordinatorSummary}
                  </p>
                )}
              </div>
            )}
          </article>

          {/* v0.8 Top-level Acceptance Traceability Matrix Coverage */}
          {report.acceptanceTraceability && (
            <section className={s.v08Section} data-testid="report-traceability">
              <h3 className={s.sectionHeading}>
                <span>验收追溯矩阵</span>
                <span
                  className={cx(
                    s.pill,
                    report.acceptanceTraceability.covered === report.acceptanceTraceability.total
                      ? s.pillOk
                      : s.pillWarn,
                  )}
                >
                  覆盖率 {report.acceptanceTraceability.covered}/
                  {report.acceptanceTraceability.total}（
                  {report.acceptanceTraceability.total > 0
                    ? Math.round(
                        (report.acceptanceTraceability.covered /
                          report.acceptanceTraceability.total) *
                          100,
                      )
                    : 0}
                  %）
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
                        ? '已验证'
                        : item.status === 'fail'
                          ? '未通过'
                          : item.status === 'missing'
                            ? '缺少证据'
                            : '未知'}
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
                <span>Waiver 与告警 / 抖动偏差</span>
                <span className={cx(s.pill, s.pillWarn)}>
                  {(report.waivers?.length ?? 0) + (report.gateWarnings?.length ?? 0)} 项
                </span>
              </h3>
              <ul className={s.waiverList}>
                {(report.waivers ?? []).map((w) => (
                  <li key={w.id} className={s.traceItem}>
                    <span className={cx(s.pill, s.pillWarn)}>Waiver</span>
                    <span className={s.traceText}>
                      <code>{w.ruleId}</code> · <code>{w.file}</code>
                      {w.hunkHash ? ` (${w.hunkHash.slice(0, 8)})` : ''}：{w.reason}
                    </span>
                  </li>
                ))}
                {(report.gateWarnings ?? []).map((g, i) => (
                  <li key={`${g.ruleId}-${i}`} className={s.traceItem}>
                    <span className={cx(s.pill, s.pillWarn)}>{g.kind}</span>
                    <span className={s.traceText}>
                      <code>{g.ruleId}</code>：{g.summary}
                      {g.rerunOutcomes?.length ? `（重跑：${g.rerunOutcomes.join(' → ')}）` : ''}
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
                <span>审查 4 条红线</span>
                <span className={s.sectionSub}>防作弊与最小变更核验</span>
              </h3>
              <ul className={s.redlineList}>
                {report.redlines.map((r) => (
                  <li
                    key={r.id}
                    className={cx(s.redlineItem, r.verdict === 'fail' && s.redlineItemFail)}
                  >
                    <div className={s.redlineHead}>
                      <span className={cx(s.pill, r.verdict === 'pass' ? s.pillOk : s.pillDanger)}>
                        {r.verdict === 'pass' ? '通过' : '不通过'}
                      </span>
                      <strong>{REDLINE_LABELS[r.id] ?? r.id}</strong>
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
                <span>压缩提交 Trailer 预览（6 项）</span>
                <span className={s.sectionSub}>供离线 baton verify 核验</span>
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
              过程
              <span className={s.summaryMeta}>
                {report.l2Phases.length} 个阶段
                {report.durationLabel ? ` · 用时 ${report.durationLabel}` : ''}
                {report.usageLabel ? ` · 用量 ${report.usageLabel}` : ''}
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
              证据
              <span className={s.summaryMeta}>
                {report.evidencePurged ? '证据已过期清除' : '点开才加载'}
              </span>
            </summary>

            {report.evidencePurged ? (
              <p className={s.loadingText} data-testid="report-l3-purged">
                证据已过期清除，不再提供原始正文。
              </p>
            ) : (
              <>
                <div className={s.tabs} role="tablist" aria-label="证据类型">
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
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className={s.pane} role="tabpanel" data-testid="report-l3-pane">
                  {evLoading[activeCategory] ? (
                    <div className={s.evLoading}>正在加载证据…</div>
                  ) : evError[activeCategory] ? (
                    <div className={s.errBox} role="alert" data-testid="report-l3-error">
                      <span>加载失败：{evError[activeCategory]}。其他类别证据不受影响。</span>
                      <button
                        type="button"
                        className={s.retryBtn}
                        onClick={() => void loadCategory(activeCategory, true)}
                      >
                        重试
                      </button>
                    </div>
                  ) : evCache[activeCategory] !== undefined ? (
                    <pre className={s.code}>{evCache[activeCategory]}</pre>
                  ) : (
                    <p className={s.loadingText}>选择上方类别以加载详细证据。</p>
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

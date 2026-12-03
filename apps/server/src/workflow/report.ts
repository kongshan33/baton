import type {
  Attempt,
  Candidate,
  CheckRun,
  Gate,
  GateCheckResult,
  GateStatus,
  Phase,
  Review,
  Status,
  Task,
} from '../domain/types.js';
import type { Store } from '../store/store.js';

export interface ReportRoutingDecision {
  id: string;
  phase: Phase | string;
  chosenIntegrationId: string | null;
  deviatedFromUserChoice?: boolean;
  preferredIntegrationId?: string | null;
  preferredModel?: string | null;
  effectiveModel?: string | null;
  createdAt: number;
}

export interface ReportEventRef {
  id: string;
  cursor?: number;
  kind: string;
  body?: Record<string, unknown>;
}

export interface ReportMergePreview {
  id: string;
  result: 'clean' | 'conflict' | 'error';
  conflictFiles: string[];
  againstRevision?: string;
}

export interface ReportContractRevision {
  id: string;
  baseSpecVersion: number;
  appliedSpecVersion: number | null;
  origin: 'manual' | 'scope_violation';
  state: 'pending' | 'applying' | 'applied' | 'cancelled' | 'voided';
  stopPath: 'own_request' | 'recovery' | 'unconfirmed' | null;
  stopStatus: 'requested' | 'confirmed' | 'timed_out' | null;
  stopRequestedAt: number | null;
  appliedAt: number | null;
  cancelledAt: number | null;
  cancelReason?: 'user' | 'stop_timeout' | null;
}

export interface ReportWaiver {
  id: string;
  ruleId: string;
  file: string;
  hunkHash: string;
  reason: string;
  issuedBy?: string;
}

export type ReportTaskInput = Pick<
  Task,
  | 'id'
  | 'projectId'
  | 'goal'
  | 'status'
  | 'phase'
  | 'specVersion'
  | 'spentMs'
  | 'maxMs'
  | 'repairRounds'
  | 'error'
> &
  Partial<
    Pick<
      Task,
      | 'title'
      | 'reassignments'
      | 'acceptance'
      | 'acceptanceIds'
      | 'acceptanceItems'
      | 'developerPreference'
      | 'minReviewerIndependence'
    >
  >;

export interface ReportFacts {
  task: ReportTaskInput;
  gate?: Gate | null;
  gateChecks?: readonly GateCheckResult[];
  checks?: readonly CheckRun[];
  reviews?: readonly Review[];
  attempts?: readonly Attempt[];
  candidates?: readonly (Candidate & { purgedAt?: number | null })[];
  routingDecisions?: readonly ReportRoutingDecision[];
  events?: readonly ReportEventRef[];
  mergePreview?: ReportMergePreview | null;
  contractRevisions?: readonly ReportContractRevision[];
  waivers?: readonly ReportWaiver[];
  trailerPreview?: string | null;
  coordinatorSummary?: string | null;
  evidencePurged?: boolean;
}

export type DeviationKind =
  | 'reassignment'
  | 'developer_preference_deviation'
  | 'repair_rounds'
  | 'scope_expansion'
  | 'conflict_warning'
  | 'budget_warning'
  | 'same_source_review'
  | 'contract_revision'
  | 'missing_item'
  | 'waiver'
  | 'warn_or_flaky'
  | 'redline_fail';

export interface ReportDeviation {
  kind: DeviationKind;
  label: string;
  detail: string;
  sourceRef: string | null;
  /** Structured fields for contract_revision (Property 30). */
  oldSpecVersion?: number;
  newSpecVersion?: number;
  waitSeconds?: number;
  stopOutcome?: '已停止' | '未确认停止' | '等待停止';
}

export interface ReportTag {
  label: string;
  value: string;
  sourceRef: string | null;
  deviation: boolean;
}

export interface ReportPhaseLine {
  phase: Phase;
  executor: string;
  durationMs: number;
  outcome: string;
  sourceRef: string;
}

export interface ReportReference {
  kind: 'check' | 'review' | 'candidate' | 'attempt' | 'event' | 'gate_check' | 'waiver';
  id: string;
  label: string;
  endpoint: string;
}

export interface ReportV08Details {
  acceptanceTraceability: {
    total: number;
    verified: number;
    coverage: number;
    items: { id: string; status: 'pass' | 'fail' | 'unknown'; sourceRef: string | null }[];
  };
  reviewerIndependenceLevel: 'L0' | 'L1' | 'L2' | 'L3' | null;
  waivers: ReportWaiver[];
  warnAndFlaky: {
    ruleId: string;
    status: GateStatus;
    flaky: boolean;
    summary: string;
    sourceRef: string;
  }[];
  redlines: {
    id: string;
    verdict: 'pass' | 'fail';
    evidence: string;
    location: string | null;
    sourceRef: string;
  }[];
  trailerPreview: string | null;
}

export interface ReportCard {
  taskId: string;
  l0: string;
  l0Parts: { result: string; evidence: string; action: string };
  l0SourceRefs: string[];
  l1: ReportTag[];
  l1Summary: string;
  expandedByDefault: boolean;
  deviations: ReportDeviation[];
  l2: ReportPhaseLine[];
  l3: ReportReference[];
  summary: { label: '摘要'; text: string } | null;
  evidencePurged: boolean;
  evidencePurgedNotice: string | null;
  v08: ReportV08Details;
}

export interface DigestEvent {
  kind: 'report.digest';
  taskId: string;
  l0: string;
  expandedByDefault: boolean;
  deviationCount: number;
  source_event_refs: string[];
}

const MAX_L0_CODEPOINTS = 40;
const MAX_L1_TAGS = 5;

function cpLen(s: string): number {
  return [...s].length;
}

function cpSlice(s: string, max: number): string {
  const chars = [...s];
  return chars.length <= max ? s : chars.slice(0, max).join('');
}

function statusResultText(status: Status): string {
  switch (status) {
    case 'DONE':
      return '已完成';
    case 'FAILED':
      return '已失败';
    case 'CANCELLED':
      return '已取消';
    case 'WAITING_INPUT':
      return '待处理';
    case 'PAUSED':
      return '已暂停';
    case 'RECOVERING':
      return '恢复中';
    case 'RUNNING':
      return '进行中';
    case 'QUEUED':
      return '排队中';
    case 'DRAFT':
      return '草稿';
  }
}

function actionText(task: ReportTaskInput, mergePreview?: ReportMergePreview | null): string {
  if (task.status === 'WAITING_INPUT') return '需要处理';
  if (task.status === 'FAILED') return '查看失败';
  if (task.status === 'DONE') {
    if (mergePreview?.result === 'conflict') return '解决冲突';
    return '可合并';
  }
  if (task.status === 'DRAFT') return '确认启动';
  return '无需操作';
}

function buildL0(
  result: string,
  evidenceCandidates: string[],
  action: string,
): { l0: string; evidence: string } {
  for (const ev of evidenceCandidates) {
    const line = `${result}·${ev}·${action}`;
    if (cpLen(line) <= MAX_L0_CODEPOINTS) {
      return { l0: line, evidence: ev };
    }
  }
  const fixedOverhead = cpLen(result) + cpLen(action) + 2; // two '·'
  const availForEv = MAX_L0_CODEPOINTS - fixedOverhead;
  if (availForEv >= 1) {
    const shortest = evidenceCandidates[evidenceCandidates.length - 1] ?? '未知';
    const clipped = cpSlice(shortest, availForEv);
    return { l0: `${result}·${clipped}·${action}`, evidence: clipped };
  }
  const fallback = cpSlice(`${result}·无·${action}`, MAX_L0_CODEPOINTS);
  return { l0: fallback, evidence: '无' };
}

function isEvidencePurged(facts: ReportFacts): boolean {
  if (facts.evidencePurged) return true;
  if (facts.checks?.some((c) => c.purgedAt != null)) return true;
  if (facts.reviews?.some((r) => r.purgedAt != null)) return true;
  if (facts.candidates?.some((c) => c.purgedAt != null)) return true;
  return false;
}

/**
 * Computes all deviations for a task from facts (shared by `buildReport` and `tasks_list`).
 */
export function computeReportDeviations(facts: ReportFacts): {
  deviations: ReportDeviation[];
  missingEvidence: boolean;
} {
  const deviations: ReportDeviation[] = [];
  const { task } = facts;
  const checks = facts.checks ?? [];
  const reviews = facts.reviews ?? [];
  const routingDecisions = facts.routingDecisions ?? [];
  const events = facts.events ?? [];
  const revisions = facts.contractRevisions ?? [];
  const gateChecks = facts.gateChecks ?? [];
  const waivers = facts.waivers ?? [];

  // 1. Reassignment (R4.6)
  const reassignEvent = events.find((e) => e.kind === 'task.reassigned');
  const reassignments = task.reassignments ?? 0;
  if (reassignments > 0 || reassignEvent) {
    const count = Math.max(1, reassignments);
    deviations.push({
      kind: 'reassignment',
      label: '改派',
      detail: `${count}次`,
      sourceRef: reassignEvent ? `event:${reassignEvent.id}` : `task:${task.id}`,
    });
  }

  // 2. Developer preference deviation (R6.16)
  const prefDev = routingDecisions.find((r) => r.deviatedFromUserChoice === true);
  if (prefDev) {
    const wanted =
      prefDev.preferredIntegrationId ?? task.developerPreference?.integrationId ?? '指定工具';
    const actual = prefDev.chosenIntegrationId ?? '其他工具';
    deviations.push({
      kind: 'developer_preference_deviation',
      label: '偏离指定',
      detail: `${wanted}→${actual}`,
      sourceRef: `routing:${prefDev.id}`,
    });
  }

  // 3. Repair rounds > 0 (R8.4)
  if (task.repairRounds > 0) {
    deviations.push({
      kind: 'repair_rounds',
      label: '修复轮数',
      detail: `${task.repairRounds}轮`,
      sourceRef: `task:${task.id}`,
    });
  }

  // 4. Scope expansion (R9.4, R8.4)
  const scopeRev = revisions.find((r) => r.origin === 'scope_violation' && r.state === 'applied');
  const scopeEvent = events.find(
    (e) => e.kind === 'scope.expanded' || e.kind === 'scope_violation',
  );
  if (scopeRev || scopeEvent) {
    deviations.push({
      kind: 'scope_expansion',
      label: '范围扩大',
      detail: '已扩大',
      sourceRef: scopeRev ? `revision:${scopeRev.id}` : `event:${scopeEvent!.id}`,
    });
  }

  // 5. Conflict warning (R10.2, R8.4)
  if (facts.mergePreview?.result === 'conflict') {
    const count = facts.mergePreview.conflictFiles.length;
    deviations.push({
      kind: 'conflict_warning',
      label: '冲突预警',
      detail: count > 0 ? `${count}处冲突` : '存在冲突',
      sourceRef: `merge_preview:${facts.mergePreview.id}`,
    });
  }

  // 6. Budget > 70% (R8.4)
  if (task.maxMs > 0 && task.spentMs / task.maxMs > 0.7) {
    const pct = Math.round((task.spentMs / task.maxMs) * 100);
    deviations.push({
      kind: 'budget_warning',
      label: '预算',
      detail: `${pct}%`,
      sourceRef: `task:${task.id}`,
    });
  }

  // 7. Same-source review (R2.17, Property 30)
  const sameSourceRev = reviews.find((r) => r.reviewKind === 'same_source');
  if (sameSourceRev) {
    deviations.push({
      kind: 'same_source_review',
      label: '同源审查',
      detail: sameSourceRev.integrationId,
      sourceRef: `review:${sameSourceRev.id}`,
    });
  }

  // 8. Contract revision that waited for stop confirmation (R19.15, Property 30)
  const waitedRevs = revisions.filter((r) => r.stopRequestedAt != null || r.stopPath != null);
  for (const rev of waitedRevs) {
    const endAt = rev.appliedAt ?? rev.cancelledAt ?? rev.stopRequestedAt ?? 0;
    const startAt = rev.stopRequestedAt ?? endAt;
    const waitSeconds = Math.max(0, Math.round((endAt - startAt) / 1000));
    const newSpec = rev.appliedSpecVersion ?? rev.baseSpecVersion;
    const stopOutcome: '已停止' | '未确认停止' | '等待停止' =
      rev.stopStatus === 'confirmed'
        ? '已停止'
        : rev.stopStatus === 'timed_out' || rev.stopPath === 'unconfirmed'
          ? '未确认停止'
          : '等待停止';
    deviations.push({
      kind: 'contract_revision',
      label: '契约修改',
      detail: `v${rev.baseSpecVersion}→v${newSpec} 等待${waitSeconds}s(${stopOutcome})`,
      sourceRef: `revision:${rev.id}`,
      oldSpecVersion: rev.baseSpecVersion,
      newSpecVersion: newSpec,
      waitSeconds,
      stopOutcome,
    });
  }

  // 9. v0.8 waivers
  const waivedChecks = gateChecks.filter((c) => c.status === 'WAIVED');
  if (waivers.length > 0 || waivedChecks.length > 0) {
    const first = waivers[0];
    deviations.push({
      kind: 'waiver',
      label: '豁免',
      detail: `${Math.max(waivers.length, waivedChecks.length)}项`,
      sourceRef: first ? `waiver:${first.id}` : `gate_check:${waivedChecks[0].id}`,
    });
  }

  // 10. v0.8 WARN / flaky
  const warnOrFlaky = gateChecks.filter((c) => c.status === 'WARN' || c.flaky === true);
  if (warnOrFlaky.length > 0) {
    deviations.push({
      kind: 'warn_or_flaky',
      label: '告警/抖动',
      detail: `${warnOrFlaky.length}项`,
      sourceRef: `gate_check:${warnOrFlaky[0].id}`,
    });
  }

  // 11. v0.8 review redline failures
  const failedRedlineReview = reviews.find((r) =>
    r.output?.redlines?.some((rl) => rl.verdict === 'fail'),
  );
  if (failedRedlineReview) {
    deviations.push({
      kind: 'redline_fail',
      label: '审查红线',
      detail: '未通过',
      sourceRef: `review:${failedRedlineReview.id}`,
    });
  }

  // 12. Missing evidence source for DONE tasks (R8.3, Property 29)
  let missingEvidence = false;
  if (task.status === 'DONE') {
    const hasChecks = checks.length > 0;
    const hasReviews = reviews.length > 0;
    if (!hasChecks && !hasReviews && !facts.gate) {
      missingEvidence = true;
      deviations.push({
        kind: 'missing_item',
        label: '证据缺失',
        detail: '未知',
        sourceRef: null,
      });
    }
  }

  return { deviations, missingEvidence };
}

/** Convenience predicate for `tasks_list` (design §17). */
export function hasReportDeviation(facts: ReportFacts): boolean {
  return computeReportDeviations(facts).deviations.length > 0;
}

/**
 * Pure report builder (design §9, R8, Properties 29 & 30).
 * Derives L0/L1/L2/L3 strictly from verified facts; never lets Coordinator summary override facts.
 */
export function buildReport(facts: ReportFacts): ReportCard {
  const { task } = facts;
  const checks = facts.checks ?? [];
  const reviews = facts.reviews ?? [];
  const attempts = facts.attempts ?? [];
  const candidates = facts.candidates ?? [];
  const routingDecisions = facts.routingDecisions ?? [];
  const gateChecks = facts.gateChecks ?? [];
  const waivers = facts.waivers ?? [];

  const purged = isEvidencePurged(facts);
  const { deviations, missingEvidence } = computeReportDeviations(facts);

  // Evidence summary for L0 (derived strictly from facts)
  const l0SourceRefs: string[] = [`task:${task.id}`];
  const passedChecks = checks.filter((c) => c.passed && !c.purgedAt);
  const totalChecks = checks.length;
  const validReviews = reviews.filter((r) => r.valid && !r.purgedAt);
  const latestReview = validReviews.at(-1) ?? reviews.at(-1) ?? null;

  for (const c of checks) {
    if (!c.purgedAt) l0SourceRefs.push(`check:${c.id}`);
  }
  if (latestReview && !latestReview.purgedAt) {
    l0SourceRefs.push(`review:${latestReview.id}`);
  }

  const evidenceCandidates: string[] = [];
  if (purged) {
    evidenceCandidates.push('证据已过期清除', '证据已清除', '已清除');
  } else if (missingEvidence) {
    evidenceCandidates.push('证据未知', '未知');
  } else {
    const checkPart = totalChecks > 0 ? `检查${passedChecks.length}/${totalChecks}` : '无检查';
    const reviewPart = latestReview
      ? latestReview.reviewKind === 'same_source'
        ? '同源审查'
        : latestReview.independenceLevel
          ? `${latestReview.independenceLevel}审查`
          : '独立审查'
      : '未审查';
    evidenceCandidates.push(
      `${checkPart}+${reviewPart}`,
      `${checkPart}·${reviewPart}`,
      totalChecks > 0 ? `检${passedChecks.length}/${totalChecks}` : reviewPart,
      latestReview ? reviewPart : '无证据',
    );
  }

  const result = statusResultText(task.status);
  const action = actionText(task, facts.mergePreview);
  const { l0, evidence } = buildL0(result, evidenceCandidates, action);

  // Build L1 tags (≤ 5 tags). Prioritize critical deviation tags first so Property 30 guarantees
  // same_source_review & contract_revision are always surfaced when present.
  const l1: ReportTag[] = [];
  const seenLabels = new Set<string>();
  const pushTag = (tag: ReportTag) => {
    if (l1.length >= MAX_L1_TAGS) return;
    if (seenLabels.has(tag.label)) return;
    seenLabels.add(tag.label);
    l1.push(tag);
  };

  // Priority order for deviations in L1
  const priorityKinds: DeviationKind[] = [
    'same_source_review',
    'contract_revision',
    'reassignment',
    'developer_preference_deviation',
    'repair_rounds',
    'scope_expansion',
    'conflict_warning',
    'budget_warning',
    'missing_item',
    'redline_fail',
    'waiver',
    'warn_or_flaky',
  ];
  for (const kind of priorityKinds) {
    for (const d of deviations) {
      if (d.kind === kind) {
        pushTag({
          label: d.label,
          value: d.detail,
          sourceRef: d.sourceRef,
          deviation: true,
        });
      }
    }
  }

  // Fill remaining slots (up to 5) with factual non-deviation tags
  if (totalChecks > 0 && !purged) {
    pushTag({
      label: '检查',
      value: `${passedChecks.length}/${totalChecks}`,
      sourceRef: `check:${checks[0].id}`,
      deviation: false,
    });
  } else if (task.status === 'DONE' && totalChecks === 0 && !purged) {
    pushTag({
      label: '检查',
      value: '未知',
      sourceRef: null,
      deviation: true,
    });
  }

  if (latestReview && !purged && latestReview.reviewKind !== 'same_source') {
    const level = latestReview.independenceLevel ?? (latestReview.independent ? 'L2' : 'L1');
    pushTag({
      label: '审查',
      value: `${level} ${latestReview.output?.verdict ?? (latestReview.valid ? 'pass' : 'invalid')}`,
      sourceRef: `review:${latestReview.id}`,
      deviation: false,
    });
  }

  if (task.maxMs > 0 && task.spentMs / task.maxMs <= 0.7) {
    const pct = Math.round((task.spentMs / task.maxMs) * 100);
    pushTag({
      label: '预算',
      value: `${pct}%`,
      sourceRef: `task:${task.id}`,
      deviation: false,
    });
  }

  const expandedByDefault = deviations.length > 0;
  const l1Summary = expandedByDefault ? `存在 ${deviations.length} 项偏差` : '全部正常';

  // L2: one line per phase from attempts + routingDecisions
  const routingByPhase = new Map<string, ReportRoutingDecision>();
  for (const rd of routingDecisions) {
    routingByPhase.set(rd.phase, rd);
  }
  const l2: ReportPhaseLine[] = attempts.map((a) => {
    const rd = routingByPhase.get(a.phase);
    const executor = rd?.chosenIntegrationId ?? a.driver.name;
    const durationMs = a.endedAt != null ? Math.max(0, a.endedAt - a.startedAt) : 0;
    const outcome = a.outcome ?? a.status;
    return {
      phase: a.phase,
      executor,
      durationMs,
      outcome,
      sourceRef: `attempt:${a.runId}`,
    };
  });

  // L3: references only; never emit L3 ref for purged evidence (R22.10)
  const l3: ReportReference[] = [];
  for (const c of candidates) {
    if (c.purgedAt != null) continue;
    l3.push({
      kind: 'candidate',
      id: c.id,
      label: `候选 ${c.id.slice(0, 8)}`,
      endpoint: `/api/candidates/${c.id}`,
    });
  }
  for (const c of checks) {
    if (c.purgedAt != null) continue;
    l3.push({
      kind: 'check',
      id: c.id,
      label: `检查 ${c.itemKey ?? c.id.slice(0, 8)}`,
      endpoint: `/api/checks/${c.id}`,
    });
  }
  for (const r of reviews) {
    if (r.purgedAt != null) continue;
    l3.push({
      kind: 'review',
      id: r.id,
      label: `审查 ${r.integrationId}`,
      endpoint: `/api/reviews/${r.id}`,
    });
  }
  for (const gc of gateChecks) {
    l3.push({
      kind: 'gate_check',
      id: gc.id,
      label: `门禁 ${gc.ruleId}`,
      endpoint: `/api/gate-checks/${gc.id}`,
    });
  }
  for (const w of waivers) {
    l3.push({
      kind: 'waiver',
      id: w.id,
      label: `豁免 ${w.ruleId}`,
      endpoint: `/api/waivers/${w.id}`,
    });
  }

  // Coordinator summary labeled '摘要', never overrides L0/L1 facts
  const trimmedSummary = facts.coordinatorSummary?.trim();
  const summary = trimmedSummary ? { label: '摘要' as const, text: trimmedSummary } : null;

  // v0.8 details
  const acIds =
    task.acceptanceItems?.map((a) => a.id) ??
    task.acceptanceIds ??
    (task.acceptance ?? []).map((_, i) => `AC-${i + 1}`);
  const reviewAcMap = new Map<string, { status: 'pass' | 'fail' | 'unknown'; sourceRef: string }>();
  if (latestReview && !latestReview.purgedAt && latestReview.output?.acceptance_results) {
    for (const ar of latestReview.output.acceptance_results) {
      reviewAcMap.set(ar.id, { status: ar.status, sourceRef: `review:${latestReview.id}` });
    }
  }
  const acTraceItems = acIds.map((id) => {
    const found = reviewAcMap.get(id);
    return {
      id,
      status: found?.status ?? ('unknown' as const),
      sourceRef: found?.sourceRef ?? null,
    };
  });
  const verifiedAc = acTraceItems.filter((i) => i.status === 'pass').length;
  const coverage = acTraceItems.length > 0 ? verifiedAc / acTraceItems.length : 0;

  const reviewerIndependenceLevel: 'L0' | 'L1' | 'L2' | 'L3' | null =
    latestReview?.independenceLevel ??
    (latestReview
      ? latestReview.reviewKind === 'same_source'
        ? 'L1'
        : latestReview.independent
          ? 'L2'
          : 'L1'
      : null);

  const warnAndFlaky = gateChecks
    .filter((gc) => gc.status === 'WARN' || gc.flaky === true)
    .map((gc) => ({
      ruleId: gc.ruleId,
      status: gc.status,
      flaky: gc.flaky === true,
      summary: gc.summary,
      sourceRef: `gate_check:${gc.id}`,
    }));

  const redlines: ReportV08Details['redlines'] = [];
  if (latestReview && !latestReview.purgedAt && latestReview.output?.redlines) {
    for (const rl of latestReview.output.redlines) {
      const location =
        rl.file != null ? (rl.line != null ? `${rl.file}:${rl.line}` : rl.file) : null;
      redlines.push({
        id: rl.id,
        verdict: rl.verdict,
        evidence: rl.evidence,
        location,
        sourceRef: `review:${latestReview.id}`,
      });
    }
  }

  return {
    taskId: task.id,
    l0,
    l0Parts: { result, evidence, action },
    l0SourceRefs,
    l1,
    l1Summary,
    expandedByDefault,
    deviations,
    l2,
    l3,
    summary,
    evidencePurged: purged,
    evidencePurgedNotice: purged ? '证据已过期清除' : null,
    v08: {
      acceptanceTraceability: {
        total: acTraceItems.length,
        verified: verifiedAc,
        coverage,
        items: acTraceItems,
      },
      reviewerIndependenceLevel,
      waivers: [...waivers],
      warnAndFlaky,
      redlines,
      trailerPreview: facts.trailerPreview ?? null,
    },
  };
}

/**
 * Builds a digest event referencing existing task events (R8.9, Property 29).
 * Always includes at least 1 existing event ref when `events` is non-empty.
 */
export function buildDigestEvent(
  report: ReportCard,
  events: readonly ReportEventRef[],
): DigestEvent {
  const sourceEventRefs = events.map((e) => e.id).filter((id) => id.length > 0);
  if (sourceEventRefs.length === 0) {
    throw new Error('digest event requires at least one existing source event ref');
  }
  return {
    kind: 'report.digest',
    taskId: report.taskId,
    l0: report.l0,
    expandedByDefault: report.expandedByDefault,
    deviationCount: report.deviations.length,
    source_event_refs: sourceEventRefs,
  };
}

/** Loads ReportFacts for a task from SQLite Store (read-only queries). */
export function collectReportFacts(store: Store, taskId: string): ReportFacts | null {
  const task = store.get<Task>('tasks', taskId);
  if (!task) return null;

  const checks = store.all<CheckRun>('checks').filter((c) => c.taskId === taskId);
  const reviews = store.all<Review>('reviews').filter((r) => r.taskId === taskId);
  const attempts = store
    .all<Attempt>('attempts')
    .filter((a) => a.taskId === taskId)
    .sort((a, b) => a.startedAt - b.startedAt);
  const candidates = store
    .all<Candidate & { purgedAt?: number | null }>('candidates')
    .filter((c) => c.taskId === taskId);

  const routingRows = store.db
    .prepare(
      'SELECT id, phase, chosen_integration_id, doc, created_at FROM routing_decisions WHERE task_id=? ORDER BY created_at',
    )
    .all(taskId) as {
    id: string;
    phase: string;
    chosen_integration_id: string | null;
    doc: string;
    created_at: number;
  }[];
  const routingDecisions: ReportRoutingDecision[] = routingRows.map((r) => {
    const parsed = JSON.parse(String(r.doc)) as Record<string, unknown>;
    return {
      id: r.id,
      phase: r.phase,
      chosenIntegrationId: r.chosen_integration_id,
      deviatedFromUserChoice: parsed.deviatedFromUserChoice === true,
      preferredIntegrationId:
        typeof parsed.preferredIntegrationId === 'string' ? parsed.preferredIntegrationId : null,
      preferredModel: typeof parsed.preferredModel === 'string' ? parsed.preferredModel : null,
      effectiveModel: typeof parsed.effectiveModel === 'string' ? parsed.effectiveModel : null,
      createdAt: Number(r.created_at),
    };
  });

  const eventRows = store.db
    .prepare('SELECT id, cursor, kind, body FROM events WHERE task_id=? ORDER BY cursor')
    .all(taskId) as { id: string; cursor: number; kind: string; body: string }[];
  const events: ReportEventRef[] = eventRows.map((e) => ({
    id: String(e.id),
    cursor: Number(e.cursor),
    kind: String(e.kind),
    body: JSON.parse(String(e.body)) as Record<string, unknown>,
  }));

  const latestCand = candidates.at(-1);
  let mergePreview: ReportMergePreview | null = null;
  if (latestCand) {
    const mpRow = store.db
      .prepare(
        'SELECT id, result, conflict_files, against_revision FROM merge_previews WHERE candidate_id=? ORDER BY created_at DESC LIMIT 1',
      )
      .get(latestCand.id) as
      | {
          id: string;
          result: 'clean' | 'conflict' | 'error';
          conflict_files: string;
          against_revision: string;
        }
      | undefined;
    if (mpRow) {
      mergePreview = {
        id: String(mpRow.id),
        result: mpRow.result,
        conflictFiles: JSON.parse(String(mpRow.conflict_files)) as string[],
        againstRevision: String(mpRow.against_revision),
      };
    }
  }

  const revRows = store.db
    .prepare(
      `SELECT id, base_spec_version, applied_spec_version, origin, state, stop_path, stop_status,
              stop_requested_at, applied_at, cancelled_at, cancel_reason
         FROM contract_revisions WHERE task_id=? ORDER BY created_at`,
    )
    .all(taskId) as {
    id: string;
    base_spec_version: number;
    applied_spec_version: number | null;
    origin: 'manual' | 'scope_violation';
    state: 'pending' | 'applying' | 'applied' | 'cancelled' | 'voided';
    stop_path: 'own_request' | 'recovery' | 'unconfirmed' | null;
    stop_status: 'requested' | 'confirmed' | 'timed_out' | null;
    stop_requested_at: number | null;
    applied_at: number | null;
    cancelled_at: number | null;
    cancel_reason: 'user' | 'stop_timeout' | null;
  }[];
  const contractRevisions: ReportContractRevision[] = revRows.map((r) => ({
    id: String(r.id),
    baseSpecVersion: Number(r.base_spec_version),
    appliedSpecVersion: r.applied_spec_version != null ? Number(r.applied_spec_version) : null,
    origin: r.origin,
    state: r.state,
    stopPath: r.stop_path,
    stopStatus: r.stop_status,
    stopRequestedAt: r.stop_requested_at != null ? Number(r.stop_requested_at) : null,
    appliedAt: r.applied_at != null ? Number(r.applied_at) : null,
    cancelledAt: r.cancelled_at != null ? Number(r.cancelled_at) : null,
    cancelReason: r.cancel_reason,
  }));

  // Optional v0.8 gate_check_results table (may exist in v7+)
  const hasGateChecks = Boolean(
    store.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gate_check_results'")
      .get(),
  );
  const gateChecks: GateCheckResult[] = hasGateChecks
    ? (
        store.db
          .prepare('SELECT doc FROM gate_check_results WHERE task_id=? ORDER BY rowid')
          .all(taskId) as { doc: string }[]
      ).map((r) => JSON.parse(String(r.doc)) as GateCheckResult)
    : [];

  // Waivers from decisions table (kind = 'waiver')
  const waiverRows = store.db
    .prepare("SELECT id, doc FROM decisions WHERE task_id=? AND kind='waiver' ORDER BY created_at")
    .all(taskId) as { id: string; doc: string }[];
  const waivers: ReportWaiver[] = waiverRows.map((w) => {
    const d = JSON.parse(String(w.doc)) as Record<string, unknown>;
    const meta = (d.meta ?? {}) as Record<string, unknown>;
    return {
      id: String(w.id),
      ruleId: String(meta.ruleId ?? d.ruleId ?? ''),
      file: String(meta.file ?? d.file ?? ''),
      hunkHash: String(meta.hunkHash ?? d.hunkHash ?? ''),
      reason: String(meta.reason ?? d.text ?? ''),
      issuedBy: typeof d.decidedBy === 'string' ? d.decidedBy : undefined,
    };
  });

  return {
    task,
    checks,
    reviews,
    attempts,
    candidates,
    routingDecisions,
    events,
    mergePreview,
    contractRevisions,
    gateChecks,
    waivers,
  };
}

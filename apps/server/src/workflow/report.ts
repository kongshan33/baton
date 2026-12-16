import { readRequiredChecks } from '../core/gate.js';
import { resultMatchesCondition, taskAcceptanceIds } from '../domain/acceptance.js';
import { verifyEvidenceChain } from '../domain/evidence-chain.js';
import { hash } from '../domain/hash.js';
import { REQUIRED_CAPABILITIES } from '../domain/integration.js';
import { listTaskWaivers } from '../gate/triage.js';
import { readAcceptanceRuns } from '../store/acceptance-runs.js';
import { latestObservation } from '../store/observations.js';
import { latestPolicySnapshot, listGateCheckResults, listTamperEvents } from '../store/v08.js';
import type {
  Approval,
  Attempt,
  Candidate,
  DeliveryAssurance,
  ReportCheck,
  ReportGate,
  ReportReviewSummary,
  CheckRun,
  Finding,
  Gate,
  GateCheckResult,
  GateStatus,
  Integration,
  Phase,
  Pipeline,
  Review,
  RiskTier,
  Status,
  Task,
} from '../domain/types.js';
import {
  contractTestEvidence,
  type ContractTestEvidence,
} from '../domain/contract-test-evidence.js';
import { deliveryAssurance, reportChecks, reportGates } from './assurance.js';
import type { Store } from '../store/store.js';
import { tr } from '../domain/i18n.js';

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
  gates?: ReportGate[];
  checkResults?: ReportCheck[];
  assurance?: DeliveryAssurance;
  task: ReportTaskInput;
  gate?: Gate | null;
  gateChecks?: readonly GateCheckResult[];
  contractTests?: readonly ContractTestEvidence[];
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
  stopOutcome?: string;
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
  gates?: ReportGate[];
  checkResults?: ReportCheck[];
  assurance?: DeliveryAssurance;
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
  summary: { label: string; text: string } | null;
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
      return tr('已完成', 'Done');
    case 'FAILED':
      return tr('已失败', 'Failed');
    case 'CANCELLED':
      return tr('已取消', 'Cancelled');
    case 'WAITING_INPUT':
      return tr('待处理', 'Needs Input');
    case 'PAUSED':
      return tr('已暂停', 'Paused');
    case 'RECOVERING':
      return tr('恢复中', 'Recovering');
    case 'RUNNING':
      return tr('进行中', 'Running');
    case 'QUEUED':
      return tr('排队中', 'Queued');
    case 'DRAFT':
      return tr('草稿', 'Draft');
  }
}

function actionText(task: ReportTaskInput, mergePreview?: ReportMergePreview | null): string {
  if (task.status === 'WAITING_INPUT') return tr('需要处理', 'Action Needed');
  if (task.status === 'FAILED') return tr('查看失败', 'View Failure');
  if (task.status === 'DONE') {
    if (mergePreview?.result === 'conflict') return tr('解决冲突', 'Resolve Conflict');
    return tr('查看交付', 'View delivery');
  }
  if (task.status === 'DRAFT') return tr('确认启动', 'Confirm & Start');
  return tr('无需操作', 'No Action');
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
    const shortest = evidenceCandidates[evidenceCandidates.length - 1] ?? tr('未知', 'Unknown');
    const clipped = cpSlice(shortest, availForEv);
    return { l0: `${result}·${clipped}·${action}`, evidence: clipped };
  }
  const noneEv = tr('无', 'None');
  const fallback = cpSlice(`${result}·${noneEv}·${action}`, MAX_L0_CODEPOINTS);
  return { l0: fallback, evidence: noneEv };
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
      label: tr('改派', 'Reassigned'),
      detail: tr(`${count}次`, `${count}x`),
      sourceRef: reassignEvent ? `event:${reassignEvent.id}` : `task:${task.id}`,
    });
  }

  // 2. Developer preference deviation (R6.16)
  const prefDev = routingDecisions.find((r) => r.deviatedFromUserChoice === true);
  if (prefDev) {
    const wanted =
      prefDev.preferredIntegrationId ??
      task.developerPreference?.integrationId ??
      tr('指定工具', 'Preferred tool');
    const actual = prefDev.chosenIntegrationId ?? tr('其他工具', 'Other tool');
    deviations.push({
      kind: 'developer_preference_deviation',
      label: tr('偏离指定', 'Preference Deviated'),
      detail: `${wanted}→${actual}`,
      sourceRef: `routing:${prefDev.id}`,
    });
  }

  // 3. Repair rounds > 0 (R8.4)
  if (task.repairRounds > 0) {
    deviations.push({
      kind: 'repair_rounds',
      label: tr('修复轮数', 'Repair Rounds'),
      detail: tr(
        `${task.repairRounds}轮`,
        `${task.repairRounds} round${task.repairRounds === 1 ? '' : 's'}`,
      ),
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
      label: tr('范围扩大', 'Scope Expanded'),
      detail: tr('已扩大', 'Expanded'),
      sourceRef: scopeRev ? `revision:${scopeRev.id}` : `event:${scopeEvent!.id}`,
    });
  }

  // 5. Conflict warning (R10.2, R8.4)
  if (facts.mergePreview?.result === 'conflict') {
    const count = facts.mergePreview.conflictFiles.length;
    deviations.push({
      kind: 'conflict_warning',
      label: tr('冲突预警', 'Conflict Warning'),
      detail:
        count > 0
          ? tr(`${count}处冲突`, `${count} conflict${count === 1 ? '' : 's'}`)
          : tr('存在冲突', 'Conflicts detected'),
      sourceRef: `merge_preview:${facts.mergePreview.id}`,
    });
  }

  // 6. Budget > 70% (R8.4)
  if (task.maxMs > 0 && task.spentMs / task.maxMs > 0.7) {
    const pct = Math.round((task.spentMs / task.maxMs) * 100);
    deviations.push({
      kind: 'budget_warning',
      label: tr('预算', 'Budget'),
      detail: `${pct}%`,
      sourceRef: `task:${task.id}`,
    });
  }

  // 7. Same-source review (R2.17, Property 30)
  const sameSourceRev = reviews.find((r) => r.reviewKind === 'same_source');
  if (sameSourceRev) {
    deviations.push({
      kind: 'same_source_review',
      label: tr('同源审查', 'Same-Source Review'),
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
    const stopOutcome =
      rev.stopStatus === 'confirmed'
        ? tr('已停止', 'Stopped')
        : rev.stopStatus === 'timed_out' || rev.stopPath === 'unconfirmed'
          ? tr('未确认停止', 'Stop Unconfirmed')
          : tr('等待停止', 'Waiting for Stop');
    deviations.push({
      kind: 'contract_revision',
      label: tr('契约修改', 'Contract Revision'),
      detail: tr(
        `v${rev.baseSpecVersion}→v${newSpec} 等待${waitSeconds}s(${stopOutcome})`,
        `v${rev.baseSpecVersion}→v${newSpec} waited ${waitSeconds}s (${stopOutcome})`,
      ),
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
    const waiverCount = Math.max(waivers.length, waivedChecks.length);
    deviations.push({
      kind: 'waiver',
      label: tr('豁免', 'Waivers'),
      detail: tr(`${waiverCount}项`, `${waiverCount} item${waiverCount === 1 ? '' : 's'}`),
      sourceRef: first ? `waiver:${first.id}` : `gate_check:${waivedChecks[0].id}`,
    });
  }

  // 10. v0.8 WARN / flaky
  const warnOrFlaky = gateChecks.filter((c) => c.status === 'WARN' || c.flaky === true);
  if (warnOrFlaky.length > 0) {
    deviations.push({
      kind: 'warn_or_flaky',
      label: tr('告警/抖动', 'Warn/Flaky'),
      detail: tr(
        `${warnOrFlaky.length}项`,
        `${warnOrFlaky.length} item${warnOrFlaky.length === 1 ? '' : 's'}`,
      ),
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
      label: tr('审查红线', 'Review Redline'),
      detail: tr('未通过', 'Failed'),
      sourceRef: `review:${failedRedlineReview.id}`,
    });
  }

  // 12. Missing evidence source for DONE tasks (R8.3, Property 29)
  let missingEvidence = false;
  if (task.status === 'DONE') {
    const hasChecks = checks.length > 0;
    const hasReviews = reviews.length > 0;
    const missingTests = facts.contractTests?.filter((r) => !r.evidence) ?? [];
    if ((!hasChecks && !hasReviews && !facts.gate) || missingTests.length) {
      missingEvidence = true;
      deviations.push({
        kind: 'missing_item',
        label: tr('证据缺失', 'Missing Evidence'),
        detail: missingTests.map((r) => r.label).join(', ') || tr('未知', 'Unknown'),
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
  if (facts.assurance) {
    const ac = facts.assurance.acceptance;
    const n = ac.filter((a) => a.basis === 'execution').length;
    evidenceCandidates.push(tr(`AC 执行证据 ${n}/${ac.length}`, `AC executed ${n}/${ac.length}`));
  } else if (purged) {
    evidenceCandidates.push(
      tr('证据已过期清除', 'Evidence expired & purged'),
      tr('证据已清除', 'Evidence purged'),
      tr('已清除', 'Purged'),
    );
  } else if (missingEvidence) {
    evidenceCandidates.push(tr('证据未知', 'Evidence unknown'), tr('未知', 'Unknown'));
  } else {
    const checkPart =
      totalChecks > 0
        ? tr(
            `检查${passedChecks.length}/${totalChecks}`,
            `Checks ${passedChecks.length}/${totalChecks}`,
          )
        : tr('无检查', 'No checks');
    const reviewPart = latestReview
      ? latestReview.reviewKind === 'same_source'
        ? tr('同源审查', 'Same-source review')
        : latestReview.independenceLevel
          ? tr(`${latestReview.independenceLevel}审查`, `${latestReview.independenceLevel} review`)
          : tr('独立审查', 'Independent review')
      : tr('未审查', 'Unreviewed');
    evidenceCandidates.push(
      `${checkPart}+${reviewPart}`,
      `${checkPart}·${reviewPart}`,
      totalChecks > 0
        ? tr(`检${passedChecks.length}/${totalChecks}`, `Chk ${passedChecks.length}/${totalChecks}`)
        : reviewPart,
      latestReview ? reviewPart : tr('无证据', 'No evidence'),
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
      label: tr('检查', 'Checks'),
      value: `${passedChecks.length}/${totalChecks}`,
      sourceRef: `check:${checks[0].id}`,
      deviation: false,
    });
  } else if (task.status === 'DONE' && totalChecks === 0 && !purged) {
    pushTag({
      label: tr('检查', 'Checks'),
      value: tr('未知', 'Unknown'),
      sourceRef: null,
      deviation: true,
    });
  }

  if (latestReview && !purged && latestReview.reviewKind !== 'same_source') {
    const level = latestReview.independenceLevel ?? (latestReview.independent ? 'L2' : 'L1');
    pushTag({
      label: tr('审查', 'Review'),
      value: `${level} ${latestReview.output?.verdict ?? (latestReview.valid ? 'pass' : 'invalid')}`,
      sourceRef: `review:${latestReview.id}`,
      deviation: false,
    });
  }

  if (task.maxMs > 0 && task.spentMs / task.maxMs <= 0.7) {
    const pct = Math.round((task.spentMs / task.maxMs) * 100);
    pushTag({
      label: tr('预算', 'Budget'),
      value: `${pct}%`,
      sourceRef: `task:${task.id}`,
      deviation: false,
    });
  }

  const expandedByDefault = deviations.length > 0;
  const l1Summary = expandedByDefault
    ? tr(
        `存在 ${deviations.length} 项偏差`,
        `${deviations.length} deviation${deviations.length === 1 ? '' : 's'} detected`,
      )
    : tr('未记录偏差', 'No recorded deviations');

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
      label: tr(`候选 ${c.id.slice(0, 8)}`, `Candidate ${c.id.slice(0, 8)}`),
      endpoint: `/api/candidates/${c.id}`,
    });
  }
  for (const c of checks) {
    if (c.purgedAt != null) continue;
    l3.push({
      kind: 'check',
      id: c.id,
      label: tr(`检查 ${c.itemKey ?? c.id.slice(0, 8)}`, `Check ${c.itemKey ?? c.id.slice(0, 8)}`),
      endpoint: `/api/checks/${c.id}`,
    });
  }
  for (const r of reviews) {
    if (r.purgedAt != null) continue;
    l3.push({
      kind: 'review',
      id: r.id,
      label: tr(`审查 ${r.integrationId}`, `Review ${r.integrationId}`),
      endpoint: `/api/reviews/${r.id}`,
    });
  }
  for (const gc of gateChecks) {
    l3.push({
      kind: 'gate_check',
      id: gc.id,
      label: tr(`门禁 ${gc.ruleId}`, `Gate ${gc.ruleId}`),
      endpoint: `/api/gate-checks/${gc.id}`,
    });
  }
  for (const w of waivers) {
    l3.push({
      kind: 'waiver',
      id: w.id,
      label: tr(`豁免 ${w.ruleId}`, `Waiver ${w.ruleId}`),
      endpoint: `/api/waivers/${w.id}`,
    });
  }

  // Coordinator summary labeled '摘要', never overrides L0/L1 facts
  const trimmedSummary = facts.coordinatorSummary?.trim();
  const summary = trimmedSummary ? { label: tr('摘要', 'Summary'), text: trimmedSummary } : null;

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
  const acTraceItems =
    facts.assurance?.acceptance.map((ac) => ({
      id: ac.id,
      status: ac.basis === 'unknown' ? ('unknown' as const) : ('pass' as const),
      sourceRef: ac.sourceRef,
    })) ??
    acIds.map((id) => {
      const item = task.acceptanceItems?.find((ac) => ac.id === id);
      if (item?.verify.kind === 'acceptance_test') {
        const receipt = facts.contractTests?.find(
          (r) => r.condition === `v08_acceptance:${id}`,
        )?.evidence;
        return {
          id,
          status: receipt ? ('pass' as const) : ('unknown' as const),
          sourceRef: receipt ? `gate_check:${receipt.id}` : null,
        };
      }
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
    ...(facts.assurance ? { assurance: facts.assurance } : {}),
    ...(facts.checkResults ? { checkResults: facts.checkResults } : {}),
    ...(facts.gates ? { gates: facts.gates } : {}),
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
    evidencePurgedNotice: purged ? tr('证据已过期清除', 'Evidence expired and purged') : null,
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
export function collectReportFacts(
  store: Store,
  taskId: string,
  includeAssurance = true,
): ReportFacts | null {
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
  const allGateChecks: GateCheckResult[] = hasGateChecks
    ? (
        store.db
          .prepare('SELECT doc FROM gate_check_results WHERE task_id=? ORDER BY rowid')
          .all(taskId) as { doc: string }[]
      ).map((r) => JSON.parse(String(r.doc)) as GateCheckResult)
    : [];

  const storedPipeline = store.get<Pipeline>('pipelines', taskId);
  const done = task.status === 'DONE';
  const completion = events.findLast((e) => e.kind === 'task.completed')?.body?.gate as
    | Gate
    | undefined;
  const candidate = candidates.find(
    (c) =>
      c.id === (done ? completion?.candidateId : storedPipeline?.candidateId) &&
      c.specVersion === task.specVersion,
  );
  const pipeline =
    !done ||
    (candidate &&
      completion?.specVersion === task.specVersion &&
      storedPipeline?.candidateId === candidate.id &&
      storedPipeline.specVersion === task.specVersion)
      ? storedPipeline
      : undefined;
  const boundChecks = checks.filter(
    (c) =>
      pipeline?.checkIds.includes(c.id) &&
      c.candidateId === candidate?.id &&
      (c.checkSetVersion ?? 0) === (pipeline?.checkSetVersion ?? 0),
  );
  const boundReviews = reviews.filter(
    (r) =>
      (r.id === pipeline?.firstReviewId || r.id === pipeline?.reviewId) &&
      r.candidateId === candidate?.id &&
      r.specVersion === task.specVersion &&
      !r.ineligibleAt,
  );
  const boundReview = boundReviews.find((r) => r.id === pipeline?.reviewId);
  const currentGates = allGateChecks.filter(
    (r) =>
      candidate &&
      pipeline &&
      !r.invalidatedAt &&
      r.taskId === task.id &&
      r.candidateId === candidate.id &&
      r.candidateTreeHash === candidate.tree &&
      r.specVersion === task.specVersion &&
      r.checkSetVersion === (pipeline.checkSetVersion ?? 0),
  );
  const gateChecks = done ? currentGates : allGateChecks;
  let verification: Pick<ReportFacts, 'checkResults' | 'gates'> = {};
  if (
    includeAssurance &&
    candidate &&
    pipeline?.candidateId === candidate.id &&
    pipeline.specVersion === task.specVersion
  ) {
    const checkResults = reportChecks(pipeline, candidate.purgedAt ? [] : boundChecks);
    const gates = reportGates(
      candidate,
      pipeline,
      checkResults,
      candidate.purgedAt
        ? []
        : currentGates.filter((r) => !candidate.risk || candidate.risk.policyHash === r.policyHash),
    );
    verification = { checkResults, gates };
  }
  const contractTests = contractTestEvidence(
    task,
    candidate,
    pipeline?.checkSetVersion ?? 0,
    gateChecks,
    (pipeline?.checkIds ?? []).filter((id) =>
      checks.some((c) => c.id === id && !c.purgedAt && !c.ineligibleAt),
    ),
    readAcceptanceRuns(store, pipeline),
  );

  // Waivers from decisions table (kind = 'waiver')
  const waiverRows = store.db
    .prepare("SELECT id, doc FROM decisions WHERE task_id=? AND kind='waiver' ORDER BY created_at")
    .all(taskId) as { id: string; doc: string }[];
  const usedIds = new Set(
    completion?.waiverDecisionIds ??
      gateChecks
        .filter((g) => g.status === 'WAIVED')
        .flatMap((g) => g.waiverDecisionIds ?? [g.waiverDecisionId]),
  );
  const waivers: ReportWaiver[] = waiverRows
    .filter((w) => !done || usedIds.has(w.id))
    .map((w) => {
      const d = JSON.parse(String(w.doc)) as Record<string, unknown>;
      const meta = (d.meta ?? {}) as Record<string, unknown>;
      return {
        id: String(w.id),
        ruleId: String(meta.ruleId ?? d.ruleId ?? ''),
        file: String(meta.file ?? d.file ?? ''),
        hunkHash: String(meta.hunkHash ?? d.hunkHash ?? ''),
        reason: String(d.reason ?? meta.reason ?? d.text ?? ''),
        issuedBy: typeof d.issuedBy === 'string' ? d.issuedBy : undefined,
      };
    });

  return {
    task,
    ...verification,
    ...(done && includeAssurance
      ? {
          assurance: deliveryAssurance(
            store,
            task,
            candidate,
            pipeline,
            boundChecks,
            boundReview,
            gateChecks,
            contractTests,
            waivers,
            completion?.waiverDecisionIds,
          ),
        }
      : {}),
    checks: done ? boundChecks : checks,
    reviews: done ? boundReviews : reviews,
    attempts,
    candidates,
    routingDecisions,
    events,
    mergePreview,
    contractRevisions,
    gateChecks,
    contractTests,
    waivers,
  };
}

type CompletionGate = Gate & {
  tree?: string | null;
  base?: string | null;
  evidenceHead?: string | null;
  reviewIds?: string[];
  riskTier?: RiskTier | null;
};

type ReportCandidate = Candidate & { purgedAt?: number | null };

export function completionGate(store: Store, taskId: string): CompletionGate | undefined {
  const completion = store.db
    .prepare(
      "SELECT body FROM events WHERE task_id=? AND kind='task.completed' ORDER BY cursor DESC LIMIT 1",
    )
    .get(taskId);
  return completion && JSON.parse(String(completion.body)).gate;
}

/** Explicit human decisions only. A completion or queue entry is not an approval. */
export function reportApproval(
  store: Store,
  task: Task,
  candidateId: string,
  policyVersion: number | undefined,
): Approval[] {
  if (policyVersion == null) return [];
  return store.db
    .prepare(
      `SELECT doc FROM approvals WHERE json_extract(doc,'$.taskId')=?
        AND json_extract(doc,'$.candidateId')=? AND id=json_extract(doc,'$.id')
        ORDER BY json_extract(doc,'$.createdAt'), id`,
    )
    .all(task.id, candidateId)
    .map((row) => JSON.parse(String(row.doc)) as Approval)
    .filter(
      (a) =>
        a.specVersion === task.specVersion &&
        a.inputSeq === task.inputSeq &&
        a.policyVersion === policyVersion &&
        a.ineligibleAt == null &&
        Number.isSafeInteger(a.createdAt) &&
        a.source?.trim(),
    );
}

/** The original baseline and the optional acceptance replay are separate observations. */
export function boundRuns(
  store: Store,
  p: Pipeline,
  candidate: ReportCandidate | undefined,
  ids: string[],
) {
  if (!candidate || candidate.purgedAt != null) return [];
  return ids.flatMap((id) => {
    const run = store.get<CheckRun>('checks', id);
    return run &&
      run.id === id &&
      run.taskId === p.id &&
      run.candidateId === candidate.id &&
      (run.checkSetVersion ?? 0) === (p.checkSetVersion ?? 0)
      ? [run]
      : [];
  });
}

interface ResultFacts {
  store: Store;
  task: Task;
  p: Pipeline;
  candidate: ReportCandidate;
  gate: CompletionGate;
  high: boolean;
  review: ReportReviewSummary;
}

export function reviewRequirement(
  store: Store,
  task: Task,
  p?: Pipeline,
  candidate?: Candidate,
  riskTier?: RiskTier | null,
) {
  const floor = store.db
    .prepare(
      "SELECT json_extract(doc,'$.independentReviewFloor') AS floor FROM authorizations WHERE task_id=? ORDER BY spec_version LIMIT 1",
    )
    .get(task.id)?.floor;
  const high = [riskTier, p?.riskFloor, candidate?.risk?.tier, task.riskLevel].includes('high');
  const floors = [task.minReviewerIndependence, p?.reviewerFloor, floor, high ? 'L2' : null];
  const required = (['L3', 'L2', 'L1'] as const).find((level) => floors.includes(level)) ?? null;
  return { high, floors, required };
}

export function matchesReportReview(
  r: Review | undefined,
  id: string,
  task: Task,
  policyVersion: number,
  candidateId: string,
): r is Review {
  return !(
    !r ||
    r.id !== id ||
    r.taskId !== task.id ||
    r.candidateId !== candidateId ||
    r.specVersion !== task.specVersion ||
    r.inputSeq !== task.inputSeq ||
    r.policyVersion !== policyVersion ||
    r.ineligibleAt != null ||
    r.purgedAt != null ||
    r.placeholder ||
    !r.valid ||
    !r.integrationId ||
    (r.reviewKind === 'same_source' ? !r.sameSourceSettingAtStart : !r.independent) ||
    r.output?.candidate_id !== candidateId ||
    r.output.spec_version !== task.specVersion
  );
}

function reviewEvidence({ store, task, p, candidate, gate, high, review }: ResultFacts) {
  const { required, evidenceRefs, deviations, missingEvidence } = review;
  const candidateId = candidate.id;
  const ids = [p.firstReviewId, p.reviewId].filter((id): id is string => !!id);
  const reviewIds = gate.reviewIds ?? ids;
  const reviews = [...new Set(reviewIds)].map((id) => store.get<Review>('reviews', id));
  if (JSON.stringify(reviewIds) !== JSON.stringify(ids))
    missingEvidence.push(tr('审查记录与完成时不符', 'Review IDs differ from completion'));
  if (reviews.length < (high ? 2 : 1))
    missingEvidence.push(
      high
        ? tr('缺少第二份独立审查', 'Second independent review missing')
        : tr('缺少审查记录', 'Review missing'),
    );
  const valid = reviews.filter((r, i): r is Review => {
    if (!matchesReportReview(r, reviewIds[i], task, p.policyVersion, candidateId)) {
      missingEvidence.push(
        tr('审查记录缺失或失效', 'Missing or invalid review') + ' · ' + reviewIds[i],
      );
      return false;
    }
    return true;
  });
  for (const r of valid) {
    evidenceRefs.push('review:' + r.id);
    const level = r.independenceLevel;
    if (level) {
      (review.actual ??= []).push(level);
      if (required && level < required)
        deviations.push(
          tr(`要求 ${required}，实际 ${level}`, `Required ${required}, observed ${level}`) +
            ' · ' +
            r.id,
        );
    } else missingEvidence.push(tr('缺少独立性记录', 'Independence unknown') + ' · ' + r.id);
    if (r.output?.verdict !== 'pass')
      deviations.push(tr('审查未通过', 'Review did not pass') + ' · ' + r.id);
    for (const [i, id] of taskAcceptanceIds(task).entries()) {
      if (
        !r.output?.acceptance_results?.some(
          (a) => a.status === 'pass' && resultMatchesCondition(task, i, a.id),
        )
      )
        missingEvidence.push(id + ' · review:' + r.id);
    }
  }

  for (const item of computeReportDeviations({ task, reviews: valid }).deviations) {
    if (item.kind !== 'missing_item') deviations.push(item.label + ' · ' + item.detail);
  }

  // Bind only the reviewer role's latest persisted observations. Do not probe
  // launchers, inspect binaries, or invalidate the card on unrelated role tests.
  const reviewers = valid.map((r) => {
    const integration = store.get<Integration>('integrations', r.integrationId);
    const capabilities = REQUIRED_CAPABILITIES.reviewer.map((key) =>
      latestObservation(store, r.integrationId, key),
    );
    if (
      integration &&
      (integration.removed ||
        integration.identityBlocked ||
        integration.fingerprint !== r.fingerprint ||
        capabilities.some(
          (o) =>
            !o ||
            o.result !== 'pass' ||
            o.evidenceLevel !== 'verified' ||
            o.harnessVersion !== integration.version ||
            o.envFingerprint !== integration.fingerprint,
        ))
    )
      missingEvidence.push(
        tr('审查者资格已变化', 'Reviewer eligibility changed') + ' · ' + r.integrationId,
      );
    return [
      integration?.kind,
      integration?.version,
      integration?.fingerprint,
      integration?.removed,
      integration?.identityBlocked,
      capabilities,
    ];
  });
  return { reviews, reviewers };
}

function checkEvidence(
  { store, task, p, candidate, review }: ResultFacts,
  inventoryKnown: boolean,
) {
  const { evidenceRefs, deviations, missingEvidence } = review;
  const checks = boundRuns(store, p, candidate, p.checkIds);
  const checkResults = reportChecks(p, checks);
  const inventory = readRequiredChecks(store, task, p);
  if (!checkResults.length || (inventory && !inventory.length))
    missingEvidence.push(tr('缺少必需检查清单', 'Required checks unavailable'));
  for (const item of inventory ?? []) {
    const definition = p.checks.find((d) => d.itemKey === item.key);
    if (
      !definition ||
      JSON.stringify(item.argv) !== JSON.stringify(definition.argv) ||
      JSON.stringify(item.knownFailures) !== JSON.stringify(p.knownFailures?.[item.key] ?? null)
    )
      missingEvidence.push(tr('检查定义已变化', 'Check definition changed') + ' · ' + item.key);
  }
  const base = p.baselineCandidateId
    ? store.get<ReportCandidate>('candidates', p.baselineCandidateId)
    : undefined;
  const baseline =
    base &&
    base.purpose === 'baseline' &&
    base.id === p.baselineCandidateId &&
    base.taskId === task.id &&
    base.projectId === task.projectId &&
    base.specVersion === task.specVersion &&
    base.base === candidate.base
      ? boundRuns(store, p, base, p.baselineIds)
      : [];
  const original = reportChecks(p, baseline);
  review.baseline = !original.length
    ? inventoryKnown
      ? 'not_required'
      : 'unknown'
    : original.some((c) => c.status === 'fail' || c.status === 'baseline')
      ? 'failed'
      : original.some((c) => c.status === 'unknown')
        ? 'unknown'
        : 'passed';
  for (const [rows, label] of [
    [checkResults, tr('候选', 'Candidate')],
    [original, tr('基线', 'Baseline')],
  ] as const) {
    for (const run of rows) {
      const name = label + ' · ' + run.id;
      if (run.sourceRef) evidenceRefs.push(run.sourceRef);
      if (run.status === 'unknown') missingEvidence.push(name);
      if (run.status === 'baseline')
        deviations.push(name + ' · ' + tr('仅有已知失败', 'Known failures only'));
      if (run.status === 'fail') deviations.push(name + ' · ' + tr('失败', 'Failed'));
    }
  }

  return { checks, checkResults, inventory, base, baseline };
}

function gateEvidence(
  { store, task, p, candidate, gate, high, review }: ResultFacts,
  checkResults: ReportCheck[],
) {
  const { evidenceRefs, deviations, missingEvidence } = review;
  const chain = listGateCheckResults(store, task.id);
  const integrity = verifyEvidenceChain(chain);
  const intact = integrity.ok && (!gate.evidenceHead || integrity.digest === gate.evidenceHead);
  if (!intact) missingEvidence.push(tr('门禁证据链与完成记录不符', 'Gate evidence chain mismatch'));
  const current = chain.filter(
    (r) =>
      r.taskId === task.id &&
      r.candidateId === candidate.id &&
      r.specVersion === task.specVersion &&
      r.candidateTreeHash === candidate.tree &&
      r.checkSetVersion === (p.checkSetVersion ?? 0) &&
      r.invalidatedAt == null &&
      (!candidate.risk || r.policyHash === candidate.risk.policyHash),
  );
  const receipts = intact ? current : [];
  const gates = reportGates(candidate, p, checkResults, receipts);
  if (high) {
    const quality = receipts.findLast((r) => r.ruleId === 'gate3.acceptance_quality');
    if (
      quality?.status !== 'PASS' ||
      JSON.stringify(quality.acceptanceQuality?.checkIds) !== JSON.stringify(p.checkIds)
    )
      missingEvidence.push('gate3.acceptance_quality');
  }
  const waived = new Set<string>();
  for (const g of gates) {
    if (g.status === 'MISSING') missingEvidence.push(g.gateLevel);
    for (const rule of g.rules) {
      evidenceRefs.push(rule.sourceRef);
      if (rule.status === 'WAIVED') waived.add(rule.sourceRef);
      else if (rule.status !== 'PASS' || rule.flaky)
        deviations.push(rule.ruleId + ' · ' + (rule.flaky ? 'FLAKY' : rule.status));
    }
  }
  const used = new Set(gate.waiverDecisionIds);
  for (const receipt of receipts.filter((r) => waived.has('gate_check:' + r.id))) {
    const decisions = receipt.waiverDecisionIds ?? [receipt.waiverDecisionId];
    for (const id of decisions) {
      if (id && (!gate.waiverDecisionIds || used.has(id))) used.add(id);
      else missingEvidence.push('waiver:' + receipt.ruleId);
    }
  }
  const waivers = listTaskWaivers(store, task.id).filter(
    (w) =>
      used.has(w.id) &&
      w.taskId === task.id &&
      w.candidateId === candidate.id &&
      w.specVersion === task.specVersion,
  );
  for (const id of used) {
    const w = waivers.find((w) => w.id === id);
    if (w) {
      evidenceRefs.push('waiver:' + id);
      review.waivers.push([w.ruleId, w.file, w.reason].join(' · '));
    } else missingEvidence.push('waiver:' + id);
  }

  return { receipts, current, integrity, waivers };
}

function acceptanceEvidence(
  { store, task, p, candidate, high, review }: ResultFacts,
  checks: CheckRun[],
  checkResults: ReportCheck[],
  receipts: GateCheckResult[],
) {
  const { evidenceRefs, missingEvidence } = review;
  const runs = task.acceptanceItems?.some((a) => a.verify.kind === 'acceptance_test')
    ? readAcceptanceRuns(store, p)
    : undefined;
  const tests = contractTestEvidence(
    task,
    candidate,
    p.checkSetVersion ?? 0,
    receipts,
    checks.filter((c) => c.purgedAt == null && c.ineligibleAt == null).map((c) => c.id),
    runs,
  );
  for (const test of tests) if (!test.evidence) missingEvidence.push(test.label);
  const approvals = reportApproval(store, task, candidate.id, p.policyVersion);
  if (
    (high || p.humanRequired || task.acceptanceItems?.some((a) => a.verify.kind === 'manual')) &&
    !approvals.length
  )
    missingEvidence.push(tr('缺少人工确认记录', 'Manual approval missing'));
  for (const approval of approvals) evidenceRefs.push('approval:' + approval.id);
  for (const ac of task.acceptanceItems ?? []) {
    const verify = ac.verify;
    if (
      verify.kind === 'command' &&
      !checkResults.some(
        (c, i) =>
          c.status === 'pass' &&
          (c.id === verify.checkId ||
            p.checks[i].id === verify.checkId ||
            c.sourceRef === 'check:' + verify.checkId),
      )
    )
      missingEvidence.push(ac.id + ' · ' + verify.checkId);
  }
  return { approvals, runs: runs ? [...runs.values()] : [] };
}

/**
 * SQLite-only projection of the original completion. The live merge gate separately
 * checks current eligibility, expirations and the candidate archive before writing.
 * Hash persisted inputs, never the translated summary or project-wide statistics.
 */
export function reportEvidence(
  store: Store,
  task: Task,
  candidateId: string | null,
): { review: ReportReviewSummary; digest: string } {
  const gate = completionGate(store, task.id);
  const candidate = candidateId ? store.get<ReportCandidate>('candidates', candidateId) : undefined;
  const stored = store.get<Pipeline>('pipelines', task.id);
  const p = stored && {
    ...stored,
    checks: stored.checks ?? [],
    checkIds: stored.checkIds ?? [],
    baselineIds: stored.baselineIds ?? [],
  };
  const { high, floors, required } = reviewRequirement(store, task, p, candidate, gate?.riskTier);
  const review: ReportReviewSummary = {
    required,
    actual: null,
    missingEvidence: [],
    waivers: [],
    deviations: [],
    baseline: 'unknown',
    evidenceRefs: [],
  };
  const { missingEvidence, deviations, evidenceRefs } = review;
  const binding = [
    task.id,
    task.projectId,
    task.specVersion,
    task.inputSeq,
    candidateId,
    task.acceptance,
    task.acceptanceIds,
    task.acceptanceItems,
    task.blindChecks,
    task.invariants,
    floors,
    gate,
    candidate,
    stored?.checks != null,
    p && [
      p.id,
      p.candidateId,
      p.inputSeq,
      p.specVersion,
      p.policyVersion,
      p.riskFloor,
      p.humanRequired,
      p.firstReviewId,
      p.reviewId,
      p.checkSetVersion,
      p.checks,
      p.knownFailures,
      p.checkIds,
      p.baselineCandidateId,
      p.baselineIds,
      p.acceptanceReplay,
      p.changeAuditVersion,
      p.redTestEvidence,
    ],
  ];
  if (
    task.status !== 'DONE' ||
    !candidate ||
    candidate.id !== candidateId ||
    candidate.taskId !== task.id ||
    candidate.projectId !== task.projectId ||
    candidate.kind === 'replay' ||
    candidate.purpose === 'baseline' ||
    candidate.purgedAt != null ||
    candidate.specVersion !== task.specVersion ||
    (candidate.inputSeq != null && candidate.inputSeq !== task.inputSeq) ||
    !gate ||
    gate.candidateId !== candidate.id ||
    gate.specVersion !== task.specVersion ||
    gate.inputSeq !== task.inputSeq ||
    (gate.tree != null && gate.tree !== candidate.tree) ||
    (gate.base != null && gate.base !== candidate.base) ||
    !p ||
    p.id !== task.id ||
    p.candidateId !== candidate.id ||
    p.specVersion !== task.specVersion ||
    p.inputSeq !== task.inputSeq ||
    (candidate.policyVersion != null && candidate.policyVersion !== p.policyVersion)
  ) {
    missingEvidence.push(
      tr(
        '缺少与本次完成记录匹配的候选或流水线',
        'No matching candidate or pipeline for this completion',
      ),
    );
    return { review, digest: hash(JSON.stringify(binding)) };
  }
  evidenceRefs.push('candidate:' + candidate.id);
  if (!gate.checksPassed || !gate.reviewPassed || gate.unresolvedFindings !== 0)
    missingEvidence.push(tr('完成门禁未通过', 'Completion gate did not pass'));

  const facts = { store, task, candidate, p, gate, high, review };
  const reviews = reviewEvidence(facts);
  const checks = checkEvidence(facts, stored?.checks != null);
  const gates = gateEvidence(facts, checks.checkResults);
  const acceptance = acceptanceEvidence(facts, checks.checks, checks.checkResults, gates.receipts);
  const tamper = listTamperEvents(store, task.id).filter((e) => !e.resolved);
  for (const event of tamper) deviations.push('tamper:' + event.id);
  const findings = store.db
    .prepare("SELECT doc FROM findings WHERE json_extract(doc,'$.taskId')=? ORDER BY id")
    .all(task.id)
    .map((row) => JSON.parse(String(row.doc)) as Finding)
    .filter((f) => f.severity !== 'low' || f.sourceCandidate === candidate.id);
  for (const f of findings) {
    if (f.severity !== 'low' && (f.status !== 'resolved' || f.resolvedCandidate !== candidate.id))
      deviations.push(tr('尚未解决', 'Unresolved') + ' · finding:' + f.id);
  }
  const digest = hash(
    JSON.stringify([
      binding,
      task.reassignments,
      task.repairRounds,
      task.spentMs,
      task.maxMs,
      reviews,
      checks,
      gates.current,
      gates.integrity,
      gates.waivers,
      acceptance,
      tamper,
      findings,
      latestPolicySnapshot(store, task.projectId)?.policyHash,
    ]),
  );
  return { review, digest };
}

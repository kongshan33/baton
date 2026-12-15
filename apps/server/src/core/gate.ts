import { GATE_RULE_PACK_VERSION } from '../domain/evidence-chain.js';
import { requireRepairAuthorization } from '../store/inspections.js';
import { pairFamilyProblem, repairReviewerProblem } from '../domain/review-family.js';
import { changeTrace } from '../domain/change-trace.js';
import { readAcceptanceRuns } from '../store/acceptance-runs.js';
import { coveringWaivers, type WaiverRecord } from '../domain/waiver.js';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { contractTestEvidence } from '../domain/contract-test-evidence.js';
import { hash } from '../domain/hash.js';
import { verifyEvidenceChain } from '../domain/evidence-chain.js';
import { roleVerified } from '../store/observations.js';
import {
  effectiveInvariants,
  latestPolicySnapshot,
  listGateCheckResults,
  listTamperEvents,
} from '../store/v08.js';
import { workspaceAllowed } from '../domain/policy.js';
import { resultMatchesCondition } from '../domain/acceptance.js';
import { checkVerdict } from '../domain/check-verdict.js';
import { Store } from '../store/store.js';
import {
  Conflict,
  type AcceptanceItem,
  type Approval,
  type Candidate,
  type CheckRun,
  type Delivery,
  type Effect,
  type Finding,
  type GateCheckResult,
  type InputRequest,
  type Input,
  type Integration,
  type Invariant,
  type Pipeline,
  type Policy,
  type Review,
  type ReviewerIndependence,
  type TamperEvent,
  type Task,
} from '../domain/types.js';
/** One `required = 1` item of the task's bound check-set version, as stored (task 16.22). */
export interface RequiredCheck {
  key: string;
  argv: string[];
  knownFailures: string[] | null;
}
export type GateCondition =
  | 'candidate_current'
  | 'review_pass'
  | 'human_acceptance'
  | 'open_requests'
  | 'active_writer'
  | 'applying_revision'
  | 'unconsumed_inputs'
  | 'stop_confirmation'
  | 'unresolved_effects'
  | 'v08_evidence_chain'
  | 'v08_policy_trust'
  | 'v08_tamper_unresolved'
  | 'v08_reviewer_independence'
  | `v08_gate:${string}`
  | `v08_blind:${string}`
  | `v08_acceptance:${string}`
  | `v08_invariant:${string}`
  | `evidence_purged:${string}`
  | `check:${string}`
  | `finding:${string}`;
/** Runtime state that must be quiet before a task can finish. */
export interface RuntimeFacts {
  openRequests: string[];
  /** Run ids holding workspace ownership for this task. */
  activeWriters: string[];
  /** Contract revisions currently in `applying` state (pending revisions do not block DONE, R19.3). */
  applyingRevisions?: string[];
  /** Inputs not consumed (and not reconciled) by a delivery. */
  unconsumedInputs: string[];
  /** Cancel effects whose stop has not been confirmed. */
  unconfirmedStops: string[];
  /** Other effects still pending, sending or unknown. */
  unresolvedEffects: string[];
}
export interface GateFailure {
  condition: GateCondition;
  evidenceIds: string[];
  missing?: string;
}
/** v0.8 deterministic gate, traceability matrix, policy trust & invariant facts (R32.10～11, R33.1～3). */
export interface V08GateFacts {
  /** All GateCheckResult rows for the task in append order (checked for SHA-256 chain integrity). */
  gateResults: GateCheckResult[];
  waiverDecisions?: WaiverRecord[];
  evaluatedAt?: number;
  /** All TamperEvents for the task; unresolved events block DONE. */
  tamperEvents: TamperEvent[];
  /** Local trusted PolicySnapshot hash (null when no snapshot recorded). */
  trustedPolicyHash: string | null;
  /** Current `.baton/policy.json` hash on base branch (null when absent on base). */
  currentBasePolicyHash: string | null;
  /** Optional explicit acceptance item evidence map (id -> { passed, candidateId, specVersion, evidenceId? }). */
  acceptanceEvidence?: Record<
    string,
    { passed: boolean; candidateId: string; specVersion: number; evidenceId?: string }
  >;
  /** Optional verifier outcomes for confirmed invariants (invariantId -> passed). */
  invariantResults?: Record<string, boolean>;
  /** Minimum required reviewer independence level (defaults to task.minReviewerIndependence or 'L2'). */
  minReviewerIndependence?: ReviewerIndependence;
  /** Actual reviewer independence level achieved for the current review. */
  actualReviewerIndependence?: 'L0' | ReviewerIndependence | null;
}

/** Everything the gate decision reads. I/O results (file hashes, realpath, fingerprints) are precomputed. */
export interface GateFacts {
  task: Task;
  pipeline: Pipeline;
  policy: Policy | undefined;
  workspaceAllowed: boolean;
  /** Candidate the caller asked to finalize; it must equal the pipeline's current candidate. */
  requestedCandidateId: string;
  candidate: Candidate | undefined;
  /** SHA-256 of the candidate archive as read now; null when it cannot be read. */
  candidateArchiveSha256: string | null;
  latestCandidateId: string | undefined;
  /** Check runs aligned with `pipeline.checkIds`; undefined where the record is missing. */
  checkRuns: (CheckRun | undefined)[];
  acceptanceRuns?: ReadonlyMap<string, CheckRun>;
  /**
   * Required items of the bound version read from `check_set_items`; null when the task has no
   * bound version, in which case `pipeline.checks` is judged as before (P3).
   */
  requiredChecks?: RequiredCheck[] | null;
  review: Review | undefined;
  /** Reviewer integration as registered now; undefined when it is no longer registered. */
  reviewer:
    | { eligible: boolean; fingerprint: string; kind?: string; executable?: string }
    | undefined;
  firstReview?: Review;
  firstReviewer?: GateFacts['reviewer'];
  findings: Finding[];
  approvals: Approval[];
  runtime: RuntimeFacts;
  /** Optional v0.8 gate facts; when present, full v0.8 DONE predicate is enforced. */
  v08?: V08GateFacts;
}
function candidateMissing(f: GateFacts): string | undefined {
  const { task, pipeline: p, policy, candidate: c } = f;
  if (!c || c.purpose === 'baseline' || c.taskId !== task.id) return 'candidate';
  if (f.latestCandidateId !== c.id || c.id !== f.requestedCandidateId) return 'latest_candidate';
  if (
    c.specVersion !== task.specVersion ||
    c.inputSeq !== task.inputSeq ||
    c.policyVersion !== policy?.version ||
    p.specVersion !== task.specVersion ||
    p.policyVersion !== policy?.version ||
    p.inputSeq !== task.inputSeq
  )
    return 'binding';
  if (
    !policy?.actions.includes('launch') ||
    !policy.actions.includes('deliver') ||
    !f.workspaceAllowed
  )
    return 'authorization';
  if (
    task.linkedRepair &&
    (c.base !== task.linkedRepair.base.commit ||
      p.validationBase !== c.base ||
      !!c.scopeViolations?.length ||
      !c.writerRunId ||
      !p.checkSetVersion ||
      !f.requiredChecks?.length)
  )
    return 'repair_binding';
  if (f.candidateArchiveSha256 !== c.sha256) return 'archive_hash';
}
function reviewMissing(f: GateFacts): string | undefined {
  const { task, review: r } = f;
  if (
    !r ||
    r.placeholder ||
    r.ineligibleAt ||
    r.candidateId !== f.candidate?.id ||
    r.taskId !== task.id ||
    r.specVersion !== task.specVersion ||
    r.inputSeq !== task.inputSeq ||
    r.policyVersion !== f.policy?.version
  )
    return r?.ineligibleAt ? 'ineligible' : 'review';
  const kind = r.reviewKind ?? 'independent';
  if (
    task.linkedRepair &&
    (kind !== 'independent' ||
      !r.independent ||
      repairReviewerProblem(task, r.integrationId, r.model))
  )
    return 'repair_reviewer';
  if (kind === 'same_source') {
    if (r.sameSourceSettingAtStart !== true) return 'same_source_setting_off';
  } else if (!r.independent) {
    return 'review';
  }
  if (!r.valid) return 'review';
  if (r.output?.verdict !== 'pass') return 'review_verdict';
  if (!f.reviewer?.eligible || f.reviewer.fingerprint !== r.fingerprint) return 'reviewer_eligible';
  if (
    task.acceptance.some(
      (_, i) =>
        !r.output!.acceptance_results.some(
          (a) => resultMatchesCondition(task, i, a.id) && a.status === 'pass',
        ),
    )
  )
    return 'acceptance';
}
/**
 * Pure gate decision: returns every unmet condition, in the order
 * candidate, checks, review, findings, human acceptance.
 */
export function evaluateGate(f: GateFacts): { ok: boolean; failures: GateFailure[] } {
  const { task, pipeline: p, candidate } = f;
  const failures: GateFailure[] = [...runtimeFailures(f.runtime, 'before')];
  const candidateIds = candidate ? [candidate.id] : [];
  const missing = candidateMissing(f);
  if (missing)
    failures.push({ condition: 'candidate_current', evidenceIds: candidateIds, missing });
  if (f.requiredChecks) failures.push(...requiredCheckFailures(f));
  else if (!p.checks.length)
    failures.push({ condition: 'check:*', evidenceIds: [], missing: 'check_definitions' });
  for (let i = 0; !f.requiredChecks && i < Math.max(p.checks.length, p.checkIds.length); i++) {
    const d = p.checks[i];
    const c = f.checkRuns[i];
    const evidenceIds = c ? [c.id] : [];
    if (!d) {
      failures.push({ condition: 'check:*', evidenceIds, missing: 'check_run_mismatch' });
      continue;
    }
    if (c?.purgedAt) {
      failures.push({
        condition: `evidence_purged:${c.id}`,
        evidenceIds,
        missing: 'purged',
      });
      continue;
    }
    if (
      !c ||
      c.taskId !== task.id ||
      c.candidateId !== candidate?.id ||
      c.definitionHash !== hash(JSON.stringify(d.argv))
    )
      failures.push({ condition: `check:${d.id}`, evidenceIds, missing: 'check_run' });
    else if (c.ineligibleAt)
      failures.push({ condition: `check:${d.id}`, evidenceIds, missing: 'ineligible' });
    else if (!c.passed)
      failures.push({ condition: `check:${d.id}`, evidenceIds, missing: 'check_failed' });
  }
  const reviewGap = f.review?.purgedAt ? undefined : reviewMissing(f);
  if (f.review?.purgedAt)
    failures.push({
      condition: `evidence_purged:${f.review.id}`,
      evidenceIds: [f.review.id],
      missing: 'purged',
    });
  else if (reviewGap)
    failures.push({
      condition: 'review_pass',
      evidenceIds: f.review ? [f.review.id] : [],
      missing: reviewGap,
    });
  const highRisk =
    p.riskFloor === 'high' || candidate?.risk?.tier === 'high' || task.riskLevel === 'high';
  if (highRisk) {
    const quality = f.v08?.gateResults.findLast(
      (r) =>
        r.ruleId === 'gate3.acceptance_quality' &&
        r.taskId === task.id &&
        r.candidateId === candidate?.id &&
        r.candidateTreeHash === candidate?.tree &&
        r.specVersion === task.specVersion &&
        r.checkSetVersion === (p.checkSetVersion ?? 0) &&
        !r.invalidatedAt,
    );
    if (
      quality?.status !== 'PASS' ||
      JSON.stringify(quality.acceptanceQuality?.checkIds) !== JSON.stringify(p.checkIds)
    )
      failures.push({
        condition: 'v08_gate:gate3.acceptance_quality',
        missing: 'quality_evidence_required',
        evidenceIds: quality ? [quality.id] : [],
      });
    const first = f.firstReview,
      last = f.review;
    if (first && last && first.id !== last.id) {
      const problem = pairFamilyProblem(first.model, last.model);
      if (problem)
        failures.push({
          condition: 'review_pass',
          missing: problem,
          evidenceIds: [first.id, last.id],
        });
    }
    const minimum = task.minReviewerIndependence === 'L3' ? 3 : 2;
    if (
      !first ||
      !last ||
      first.purgedAt ||
      reviewMissing({ ...f, review: first, reviewer: f.firstReviewer }) ||
      [first, last].some(
        (r) => !r.independent || V08_INDEPENDENCE_RANK[r.independenceLevel ?? 'L0'] < minimum,
      ) ||
      pairFamilyProblem(first.model, last.model) !== null ||
      first.integrationId === last.integrationId ||
      first.sessionId === last.sessionId ||
      !f.firstReviewer?.kind ||
      f.firstReviewer.kind === f.reviewer?.kind ||
      !f.firstReviewer.executable ||
      f.firstReviewer.executable === f.reviewer?.executable
    )
      failures.push({
        condition: 'review_pass',
        missing: 'two_independent_reviews_required',
        evidenceIds: [first?.id, last?.id].filter((id): id is string => !!id),
      });
  }
  for (const x of f.findings)
    if (
      x.taskId === task.id &&
      x.severity !== 'low' &&
      (x.status !== 'resolved' || x.resolvedCandidate !== candidate?.id)
    )
      failures.push({ condition: `finding:${x.id}`, evidenceIds: [x.id], missing: 'resolution' });
  if (
    (p.humanRequired || highRisk) &&
    !f.approvals.some(
      (a) =>
        !a.ineligibleAt &&
        a.taskId === task.id &&
        a.candidateId === candidate?.id &&
        a.specVersion === task.specVersion &&
        a.inputSeq === task.inputSeq &&
        a.policyVersion === f.policy?.version &&
        a.source.trim(),
    )
  )
    failures.push({
      condition: 'human_acceptance',
      evidenceIds: candidateIds,
      missing: 'approval',
    });
  for (const receipt of contractTestEvidence(
    task,
    candidate,
    p.checkSetVersion ?? 0,
    f.v08?.gateResults ?? [],
    f.checkRuns.filter((c) => c && !c.purgedAt && !c.ineligibleAt).map((c) => c!.id),
    f.acceptanceRuns,
  )) {
    if (!receipt.evidence)
      failures.push({ condition: receipt.condition, evidenceIds: [], missing: receipt.missing });
  }
  if (
    p.changeAuditVersion ||
    f.v08?.gateResults.some(
      (g) => g.candidateId === candidate?.id && g.ruleId.startsWith('gate1.') && candidate?.risk,
    )
  ) {
    const current =
      f.v08?.gateResults.filter(
        (g) =>
          g.taskId === task.id &&
          g.candidateId === candidate?.id &&
          g.candidateTreeHash === candidate?.tree &&
          g.specVersion === task.specVersion &&
          g.checkSetVersion === (p.checkSetVersion ?? 0) &&
          !g.invalidatedAt,
      ) ?? [];
    const inventory = current.findLast((g) => g.ruleId === 'gate1.change_inventory');
    for (const review of highRisk ? [f.firstReview, f.review] : [f.review]) {
      const gap = changeTrace(task, review, inventory).errors[0];
      if (gap)
        failures.push({
          condition: 'v08_gate:change_trace',
          missing: gap,
          evidenceIds: inventory ? [inventory.id] : [],
        });
    }
    for (const id of ['gate1.compatibility', 'gate1.supply_chain', 'gate1.review_size']) {
      const r = current.findLast(
        (g) =>
          g.ruleId === id &&
          (id !== 'gate1.review_size' || g.rulePackVersion === GATE_RULE_PACK_VERSION),
      );
      const expired = r?.supplyEvidence?.some(
        (e) => Date.parse(e.checkedAt) + 86400000 <= (f.v08?.evaluatedAt ?? Date.now()),
      );
      if (r?.status !== 'PASS' || expired)
        failures.push({
          condition: `v08_gate:${id}`,
          missing: expired ? 'supply evidence expired' : (r?.summary ?? 'missing audit receipt'),
          evidenceIds: r ? [r.id] : [],
        });
    }
  }
  if (f.v08) failures.push(...v08GateFailures(f));
  failures.push(...runtimeFailures(f.runtime, 'after'));
  return { ok: failures.length === 0, failures };
}

const V08_INDEPENDENCE_RANK: Record<'L0' | ReviewerIndependence, number> = {
  L0: 0,
  L1: 1,
  L2: 2,
  L3: 3,
};

function acceptanceItemSatisfied(
  id: string,
  verify: Exclude<AcceptanceItem['verify'], { kind: 'acceptance_test' }>,
  f: GateFacts,
  v08: V08GateFacts,
): { ok: boolean; evidenceId?: string; reason?: string } {
  const candidateId = f.candidate?.id;
  if (!candidateId) return { ok: false, reason: 'no_candidate' };
  const explicit = v08.acceptanceEvidence?.[id];
  if (explicit) {
    if (
      explicit.passed &&
      explicit.candidateId === candidateId &&
      explicit.specVersion === f.task.specVersion
    ) {
      return { ok: true, evidenceId: explicit.evidenceId };
    }
    return { ok: false, evidenceId: explicit.evidenceId, reason: 'evidence_mismatch_or_failed' };
  }
  switch (verify.kind) {
    case 'review': {
      const matched = f.review?.output?.acceptance_results.find(
        (a) => a.id === id && a.status === 'pass',
      );
      return matched &&
        f.review?.candidateId === candidateId &&
        f.review.specVersion === f.task.specVersion
        ? { ok: true, evidenceId: f.review.id }
        : { ok: false, reason: 'missing_review_pass' };
    }
    case 'manual': {
      const ok = f.approvals.some(
        (a) =>
          !a.ineligibleAt &&
          a.taskId === f.task.id &&
          a.candidateId === candidateId &&
          a.specVersion === f.task.specVersion &&
          a.source.trim().length > 0,
      );
      return ok ? { ok: true } : { ok: false, reason: 'missing_manual_approval' };
    }
    case 'command': {
      const checkId = verify.checkId;
      const run = f.checkRuns.find(
        (c) =>
          c &&
          !c.purgedAt &&
          !c.ineligibleAt &&
          c.candidateId === candidateId &&
          c.passed &&
          (c.itemKey === checkId || c.id === checkId),
      );
      if (run) return { ok: true, evidenceId: run.id };
      const gateRun = v08.gateResults.find(
        (g) =>
          g.candidateId === candidateId &&
          g.specVersion === f.task.specVersion &&
          g.ruleId === `gate3.check:${checkId}` &&
          g.status === 'PASS',
      );
      return gateRun
        ? { ok: true, evidenceId: gateRun.id }
        : { ok: false, reason: `missing_command_pass:${checkId}` };
    }
  }
}

/**
 * Evaluates v0.8 deterministic gate conditions (Properties 116, 117, 118, 119, 120):
 * 1. Evidence SHA-256 hash chain integrity across task's gate results.
 * 2. Policy trust root consistency (base policy hash matches trusted snapshot and gate runs).
 * 3. Current candidate gate results have no FAIL, SKIPPED, ERROR, or unwaived ESCALATE.
 * 4. No unresolved TamperEvents.
 * 5. Acceptance traceability matrix: every AcceptanceItem has a bound PASS evidence record.
 * 6. Effective invariants (user-authored or confirmed coordinator invariants) all satisfied.
 * 7. Reviewer independence >= project/task floor.
 */
function waiverScope(r: GateCheckResult) {
  return JSON.stringify([
    r.ruleId,
    r.candidateTreeHash,
    r.specVersion,
    r.checkSetVersion,
    r.policyHash,
    (r.offending ?? []).map((h) => [h.file, h.hunkHash]).sort(),
  ]);
}

function waiverReceipts(results: GateCheckResult[]) {
  return new Map(
    results
      .filter((r) => r.status === 'WAIVED' || r.status === 'ESCALATE')
      .map((r) => [waiverScope(r), r]),
  );
}

/** Share retry and supersession handling with the read-only completion report. */
export function selectGateReceipts(currentResults: GateCheckResult[]) {
  // A missing host definition or unavailable sandbox can recover on the same candidate.
  // Keep every receipt in the hash chain, and judge a retried blind check by its latest run.
  const latestBlind = new Map(
    currentResults
      .filter((r) => r.blindContentHash)
      .map((r) => [r.ruleId + ':' + r.blindContentHash, r.id]),
  );
  const latestWaiver = waiverReceipts(currentResults);
  const latestQuality = currentResults.findLast((r) => r.ruleId === 'gate3.acceptance_quality');
  const results = currentResults.filter((r) => {
    if (
      [
        'gate1.change_inventory',
        'gate1.compatibility',
        'gate1.supply_chain',
        'gate1.review_size',
      ].includes(r.ruleId) &&
      (r.status === 'ERROR' || (r.ruleId === 'gate1.supply_chain' && r.status === 'FAIL')) &&
      currentResults.findLast(
        (g) =>
          g.ruleId === r.ruleId &&
          g.candidateTreeHash === r.candidateTreeHash &&
          g.checkSetVersion === r.checkSetVersion &&
          !g.invalidatedAt,
      )?.id !== r.id
    )
      return false;
    if (
      r.ruleId === 'gate3.acceptance_quality' &&
      r.status === 'ERROR' &&
      !r.flaky &&
      latestQuality?.id !== r.id
    )
      return false;
    if (
      r.blindContentHash &&
      r.status === 'ERROR' &&
      latestBlind.get(r.ruleId + ':' + r.blindContentHash) !== r.id
    )
      return false;
    return true;
  });
  return { results, latestForScope: (r: GateCheckResult) => latestWaiver.get(waiverScope(r)) };
}

function v08GateFailures(f: GateFacts): GateFailure[] {
  const out: GateFailure[] = [];
  const v08 = f.v08!;
  const candidateId = f.candidate?.id;

  // 1. Evidence SHA-256 hash chain continuity
  const chain = verifyEvidenceChain(v08.gateResults);
  if (!chain.ok) {
    out.push({
      condition: 'v08_evidence_chain',
      evidenceIds: v08.gateResults.map((r) => r.id),
      missing: chain.reason ?? 'chain_broken',
    });
  }

  // 2. Policy trust root (R33.1, R33.2, Property 118)
  if (v08.currentBasePolicyHash !== null && v08.currentBasePolicyHash !== v08.trustedPolicyHash) {
    out.push({
      condition: 'v08_policy_trust',
      evidenceIds: [],
      missing: 'base_policy_untrusted',
    });
  }

  // 3. Current candidate gate results: reject FAIL, SKIPPED, ERROR, unwaived ESCALATE, or policy drift
  const currentResults = v08.gateResults.filter(
    (r) => r.candidateId === candidateId && r.specVersion === f.task.specVersion,
  );
  if (
    f.candidate &&
    !f.candidate.risk &&
    currentResults.some((r) => r.ruleId.startsWith('gate1.'))
  ) {
    out.push({
      condition: 'candidate_current',
      evidenceIds: [f.candidate.id],
      missing: 'risk_assessment_required',
    });
  }
  const { results, latestForScope } = selectGateReceipts(currentResults);
  for (const r of results) {
    if (
      r.status === 'FAIL' ||
      r.status === 'SKIPPED' ||
      r.status === 'ERROR' ||
      (r.status === 'ESCALATE' && latestForScope(r)?.status !== 'WAIVED')
    ) {
      out.push({
        condition: `v08_gate:${r.ruleId}`,
        evidenceIds: [r.id],
        missing: r.status.toLowerCase(),
      });
    } else if (r.status === 'WAIVED' && latestForScope(r)?.id === r.id) {
      const ids = r.waiverDecisionIds ?? [r.waiverDecisionId];
      const decisions = (v08.waiverDecisions ?? []).filter((w) => ids.includes(w.id));
      if (!coveringWaivers(r, decisions, v08.evaluatedAt ?? Date.now())) {
        out.push({
          condition: `v08_gate:${r.ruleId}`,
          evidenceIds: [r.id],
          missing: 'expired_or_invalid_waiver',
        });
      }
    }
    if (
      v08.trustedPolicyHash !== null &&
      v08.currentBasePolicyHash !== null &&
      r.policyHash !== v08.trustedPolicyHash
    ) {
      out.push({
        condition: 'v08_policy_trust',
        evidenceIds: [r.id],
        missing: 'policy_hash_drift',
      });
    }
  }

  // 4. Unresolved tamper events
  const unresolvedTamper = v08.tamperEvents.filter((e) => !e.resolved);
  if (unresolvedTamper.length > 0) {
    out.push({
      condition: 'v08_tamper_unresolved',
      evidenceIds: unresolvedTamper.map((e) => e.id),
      missing: `${unresolvedTamper.length} unresolved tamper event(s)`,
    });
  }

  // 5. Acceptance traceability matrix (R32.11, Property 117)
  for (const item of f.task.acceptanceItems ?? []) {
    if (item.verify.kind === 'acceptance_test') continue;
    const check = acceptanceItemSatisfied(item.id, item.verify, f, v08);
    if (!check.ok) {
      out.push({
        condition: `v08_acceptance:${item.id}`,
        evidenceIds: check.evidenceId ? [check.evidenceId] : [],
        missing: check.reason ?? 'missing_acceptance_evidence',
      });
    }
  }

  // 6. Effective invariants (R32.10, Property 116: unconfirmed coordinator invariants do NOT block)
  const activeInvariants: Invariant[] = effectiveInvariants(f.task.invariants);
  for (const inv of activeInvariants) {
    const passed = v08.invariantResults?.[inv.id];
    if (passed !== true) {
      out.push({
        condition: `v08_invariant:${inv.id}`,
        evidenceIds: [],
        missing: passed === false ? 'invariant_failed' : 'invariant_unverified',
      });
    }
  }

  // 7. Reviewer independence floor (R34.2, Property 120)
  const minInd = v08.minReviewerIndependence ?? f.task.minReviewerIndependence;
  const actualInd = v08.actualReviewerIndependence ?? f.review?.independenceLevel ?? null;
  if (
    minInd &&
    actualInd !== null &&
    V08_INDEPENDENCE_RANK[actualInd] < V08_INDEPENDENCE_RANK[minInd]
  ) {
    out.push({
      condition: 'v08_reviewer_independence',
      evidenceIds: f.review ? [f.review.id] : [],
      missing: `actual_${actualInd}_below_${minInd}`,
    });
  }

  return out;
}
/**
 * Version-bound checks: each required item needs a current run of its stored command whose
 * `checkVerdict` passes. `missing` is `check_run`, `check_failed`, `new_failures`,
 * `failure_ids_unavailable` or `infra:<reason>` (R1.1, design 15.4).
 */
function requiredCheckFailures(f: GateFacts): GateFailure[] {
  const out: GateFailure[] = [];
  const required = f.requiredChecks!;
  if (!required.length)
    return [{ condition: 'check:*', evidenceIds: [], missing: 'check_definitions' }];
  const runs = f.checkRuns.filter((c): c is CheckRun => !!c);
  for (const item of required) {
    const c = runs.find(
      (r) =>
        r.itemKey === item.key &&
        r.taskId === f.task.id &&
        r.candidateId === f.candidate?.id &&
        r.checkSetVersion === f.pipeline.checkSetVersion &&
        r.definitionHash === hash(JSON.stringify(item.argv)),
    );
    const evidenceIds = c ? [c.id] : [];
    if (!c) {
      out.push({ condition: `check:${item.key}`, evidenceIds, missing: 'check_run' });
      continue;
    }
    if (c.purgedAt) {
      out.push({ condition: `evidence_purged:${c.id}`, evidenceIds, missing: 'purged' });
      continue;
    }
    if (c.ineligibleAt) {
      out.push({ condition: `check:${item.key}`, evidenceIds, missing: 'ineligible' });
      continue;
    }
    const v = checkVerdict(
      { knownFailures: item.knownFailures },
      {
        failureClass: c.failureClass ?? null,
        ...(c.infraReason ? { infraReason: c.infraReason } : {}),
        exitCode: c.exitCode,
        error: c.error,
        quiescent: (c.cleanup as { quiescent?: boolean } | undefined)?.quiescent === true,
        extraction: c.extraction ?? { complete: false, ids: [] },
      },
    );
    if (v.ok) continue;
    out.push({
      condition: `check:${item.key}`,
      evidenceIds,
      missing:
        v.kind === 'infra'
          ? `infra:${c.infraReason ?? 'sandbox_unavailable'}`
          : v.kind === 'fail'
            ? 'check_failed'
            : v.kind,
    });
  }
  // Runs for keys that are not required items of the bound version cannot satisfy anything.
  return out;
}
/** Requests and writers are judged first; input consumption and effects after the evidence. */
export function runtimeFailures(r: RuntimeFacts, part: 'before' | 'after'): GateFailure[] {
  const out: GateFailure[] = [];
  const add = (condition: GateCondition, ids: string[]) =>
    ids.length && out.push({ condition, evidenceIds: ids, missing: ids.length + ' pending' });
  if (part === 'before') {
    add('open_requests', r.openRequests);
    add('active_writer', r.activeWriters);
    add('applying_revision', r.applyingRevisions ?? []);
  } else {
    add('unconsumed_inputs', r.unconsumedInputs);
    add('stop_confirmation', r.unconfirmedStops);
    add('unresolved_effects', r.unresolvedEffects);
  }
  return out;
}
/** Reads the quiet-state facts for any task, with or without a pipeline. */
export function collectRuntimeFacts(store: Store, task: Task): RuntimeFacts {
  const ds = store.all<Delivery>('deliveries');
  const unresolved = store
    .all<Effect>('effects')
    .filter(
      (e) =>
        e.taskId === task.id &&
        e.kind !== 'notify' &&
        ['pending', 'sending', 'unknown'].includes(e.status),
    );
  return {
    openRequests: store
      .all<InputRequest>('requests')
      .filter((r) => r.taskId === task.id && r.status === 'open')
      .map((r) => r.id),
    activeWriters: (
      store.db.prepare('SELECT run_id FROM ownership WHERE task_id=?').all(task.id) as {
        run_id: string;
      }[]
    ).map((r) => r.run_id),
    applyingRevisions: store.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='contract_revisions'")
      .get()
      ? (
          store.db
            .prepare("SELECT id FROM contract_revisions WHERE task_id=? AND state='applying'")
            .all(task.id) as { id: string }[]
        ).map((r) => r.id)
      : [],
    unconsumedInputs: store
      .all<Input>('inputs')
      .filter(
        (i) =>
          i.taskId === task.id &&
          !ds.some((d) => d.inputId === i.id && (d.status === 'consumed' || d.reconciliation)),
      )
      .map((i) => i.id),
    unconfirmedStops: unresolved.filter((e) => e.kind === 'cancel').map((e) => e.key),
    unresolvedEffects: unresolved.filter((e) => e.kind !== 'cancel').map((e) => e.key),
  };
}
/** Reads the gate facts for a pipeline task; returns null for tasks without a pipeline. */
export function collectGateFacts(
  store: Store,
  task: Task,
  requestedCandidateId: string,
): GateFacts | null {
  const pipeline = store.get<Pipeline>('pipelines', task.id);
  if (!pipeline) return null;
  const candidate = store.get<Candidate>('candidates', pipeline.candidateId ?? '');
  const policy = store.get<Policy>('policies', task.projectId);
  const review = store.get<Review>('reviews', pipeline.reviewId ?? '');
  let candidateArchiveSha256: string | null = null;
  if (candidate)
    try {
      candidateArchiveSha256 = hash(readFileSync(candidate.archive));
    } catch {
      candidateArchiveSha256 = null;
    }
  function reviewerState(r: Review | undefined) {
    const integration = r && store.get<Integration>('integrations', r.integrationId);
    if (!integration) return undefined;
    let eligible = false;
    try {
      eligible = roleVerified(store, integration, 'reviewer');
    } catch {
      /* no current fingerprint */
    }
    return {
      eligible,
      fingerprint: integration.fingerprint,
      kind: integration.kind,
      executable: integration.command[0],
    };
  }
  const reviewer = reviewerState(review);
  const firstReview = store.get<Review>('reviews', pipeline.firstReviewId ?? '');
  const v08 = collectV08GateFacts(store, task, review);
  return {
    task,
    pipeline,
    policy,
    workspaceAllowed: policy ? workspaceAllowed(policy, task.workspace) : false,
    requestedCandidateId,
    candidate,
    candidateArchiveSha256,
    latestCandidateId: store
      .all<Candidate>('candidates')
      .filter((c) => c.taskId === task.id && c.purpose !== 'baseline' && c.kind !== 'replay')
      .at(-1)?.id,
    acceptanceRuns: readAcceptanceRuns(store, pipeline),
    checkRuns: pipeline.checkIds.map((id) => store.get<CheckRun>('checks', id)),
    requiredChecks: readRequiredChecks(store, task, pipeline),
    review,
    reviewer,
    firstReview,
    firstReviewer: reviewerState(firstReview),
    findings: store.all<Finding>('findings').filter((f) => f.taskId === task.id),
    approvals: store.all<Approval>('approvals').filter((a) => a.taskId === task.id),
    runtime: collectRuntimeFacts(store, task),
    ...(v08 ? { v08 } : {}),
  };
}

function readCurrentBasePolicyHash(store: Store, projectId: string): string | null {
  try {
    const row = store.db
      .prepare('SELECT repo_path, target_branch FROM projects WHERE id=?')
      .get(projectId) as { repo_path: string | null; target_branch: string | null } | undefined;
    if (!row?.repo_path) return null;
    const ref = row.target_branch?.trim() || 'HEAD';
    const rev = spawnSync('git', ['-C', row.repo_path, 'rev-parse', '--verify', ref], {
      encoding: 'utf8',
      timeout: 3000,
    });
    if (rev.status !== 0) return null;
    const show = spawnSync(
      'git',
      ['-C', row.repo_path, 'show', `${rev.stdout.trim()}:.baton/policy.json`],
      { encoding: 'utf8', timeout: 3000 },
    );
    if (show.status !== 0) return null;
    return hash(show.stdout);
  } catch {
    return null;
  }
}

/**
 * Collects persisted v0.8 gate facts from SQLite + base `.baton/policy.json` so `Core.finish`
 * enforces the full v0.8 DONE predicate whenever v0.8 records or contract fields exist (R32.11, R33.3).
 */
export function collectV08GateFacts(
  store: Store,
  task: Task,
  review: Review | undefined,
): V08GateFacts | undefined {
  const hasV08Tables = Boolean(
    store.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='gate_check_results'")
      .get(),
  );
  if (!hasV08Tables) return undefined;
  const gateResults = listGateCheckResults(store, task.id);
  const tamperEvents = listTamperEvents(store, task.id);
  const trustedSnap = latestPolicySnapshot(store, task.projectId);
  const currentBasePolicyHash = readCurrentBasePolicyHash(store, task.projectId);
  const hasV08Contract = Boolean(
    task.acceptanceItems?.length ||
      task.blindChecks?.length ||
      task.invariants?.length ||
      task.minReviewerIndependence ||
      gateResults.length ||
      tamperEvents.length ||
      trustedSnap ||
      currentBasePolicyHash,
  );
  if (!hasV08Contract) return undefined;
  return {
    gateResults,
    waiverDecisions: (
      store.db
        .prepare("SELECT doc FROM decisions WHERE task_id=? AND kind='waiver'")
        .all(task.id) as { doc: string }[]
    ).map((row) => JSON.parse(row.doc) as WaiverRecord),
    evaluatedAt: Date.now(),
    tamperEvents,
    trustedPolicyHash: trustedSnap?.policyHash ?? null,
    currentBasePolicyHash,
    ...(task.minReviewerIndependence
      ? { minReviewerIndependence: task.minReviewerIndependence }
      : {}),
    ...(review?.independenceLevel ? { actualReviewerIndependence: review.independenceLevel } : {}),
  };
}
/** Reads the bound version's required items; null for tasks without a bound version. */
export function readRequiredChecks(
  store: Store,
  task: Task,
  pipeline: Pipeline,
): RequiredCheck[] | null {
  const row = store.db
    .prepare('SELECT check_set_version AS v FROM tasks WHERE id=?')
    .get(task.id) as { v: number | null } | undefined;
  const version = row?.v ?? null;
  if (version == null && pipeline.checkSetVersion == null) return null;
  // A pipeline that claims a version the task row does not carry is judged against nothing.
  if (version == null || version !== pipeline.checkSetVersion) return [];
  return (
    store.db
      .prepare(
        `SELECT id, resolved_command, known_failures_json FROM check_set_items
          WHERE project_id=? AND version=? AND required=1 ORDER BY id`,
      )
      .all(task.projectId, version) as {
      id: string;
      resolved_command: string;
      known_failures_json: string | null;
    }[]
  ).map((r) => ({
    key: r.id,
    argv: ['/bin/sh', '-c', r.resolved_command],
    knownFailures: r.known_failures_json ? (JSON.parse(r.known_failures_json) as string[]) : null,
  }));
}
const messages: [prefix: string, message: string][] = [
  ['candidate_current', 'current candidate, authorization and input evidence required'],
  ['check:', 'required candidate checks missing'],
  ['review_pass', 'independent current review required'],
  ['finding:', 'unresolved candidate findings'],
  ['human_acceptance', 'current human acceptance required'],
  ['open_requests', 'unanswered request'],
  ['active_writer', 'active writer'],
  ['unconsumed_inputs', 'unresolved inputs'],
  ['stop_confirmation', 'unresolved effects'],
  ['unresolved_effects', 'unresolved effects'],
  ['evidence_purged:', 'evidence was purged and cannot satisfy the gate'],
  ['v08_evidence_chain', 'gate evidence hash chain is broken'],
  ['v08_policy_trust', 'base .baton/policy.json hash is untrusted or drifted'],
  ['v08_tamper_unresolved', 'unresolved tamper event blocks completion'],
  ['v08_reviewer_independence', 'reviewer independence level below required minimum'],
  ['v08_gate:', 'v0.8 deterministic gate check not satisfied'],
  ['v08_blind:', 'required blind check missing a current passing result'],
  ['v08_acceptance:', 'acceptance traceability matrix item missing passing evidence'],
  ['v08_invariant:', 'confirmed contract invariant not verified'],
];
/** The gate refused; carries every unmet condition. Thrown before any state change commits. */
export class GateRejected extends Conflict {
  constructor(readonly failures: GateFailure[]) {
    super(messages.find(([prefix]) => failures[0].condition.startsWith(prefix))![1]);
  }
}
/**
 * Runs inside Core.finish's transaction; no caller-supplied boolean can approve a pipeline.
 * Tasks without a pipeline (P1's simulated fixtures) are held only to the quiet-state conditions.
 */
export function validatePipelineGate(
  store: Store,
  task: Task,
  requestedCandidateId: string,
  now = Date.now(),
) {
  requireRepairAuthorization(store, task);
  const facts = collectGateFacts(store, task, requestedCandidateId);
  if (facts?.v08) facts.v08.evaluatedAt = now;
  const failures = facts
    ? evaluateGate(facts).failures
    : [
        ...contractTestEvidence(task, undefined, 0, [], []).map((r) => ({
          condition: r.condition,
          evidenceIds: [],
          missing: r.missing,
        })),
        ...runtimeFailures(collectRuntimeFacts(store, task), 'before'),
        ...runtimeFailures(collectRuntimeFacts(store, task), 'after'),
      ];
  if (failures.length) throw new GateRejected(failures);
  const current =
    facts?.v08?.gateResults.filter(
      (r) => r.candidateId === requestedCandidateId && r.specVersion === task.specVersion,
    ) ?? [];
  return [
    ...new Set(
      [...waiverReceipts(current).values()]
        .filter((r) => r.status === 'WAIVED')
        .flatMap((r) => r.waiverDecisionIds ?? [r.waiverDecisionId!]),
    ),
  ];
}

import { readFileSync } from 'node:fs';
import { hash } from '../domain/hash.js';
import { roleVerified } from '../store/observations.js';
import { workspaceAllowed } from '../domain/policy.js';
import { resultMatchesCondition } from '../domain/acceptance.js';
import { checkVerdict } from '../domain/check-verdict.js';
import { Store } from '../store/store.js';
import {
  Conflict,
  type Approval,
  type Candidate,
  type CheckRun,
  type Delivery,
  type Effect,
  type Finding,
  type InputRequest,
  type Input,
  type Integration,
  type Pipeline,
  type Policy,
  type Review,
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
  /**
   * Required items of the bound version read from `check_set_items`; null when the task has no
   * bound version, in which case `pipeline.checks` is judged as before (P3).
   */
  requiredChecks?: RequiredCheck[] | null;
  review: Review | undefined;
  /** Reviewer integration as registered now; undefined when it is no longer registered. */
  reviewer: { eligible: boolean; fingerprint: string } | undefined;
  findings: Finding[];
  approvals: Approval[];
  runtime: RuntimeFacts;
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
  for (const x of f.findings)
    if (
      x.taskId === task.id &&
      x.severity !== 'low' &&
      (x.status !== 'resolved' || x.resolvedCandidate !== candidate?.id)
    )
      failures.push({ condition: `finding:${x.id}`, evidenceIds: [x.id], missing: 'resolution' });
  if (
    p.humanRequired &&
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
  failures.push(...runtimeFailures(f.runtime, 'after'));
  return { ok: failures.length === 0, failures };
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
  const integration = review && store.get<Integration>('integrations', review.integrationId);
  let candidateArchiveSha256: string | null = null;
  if (candidate)
    try {
      candidateArchiveSha256 = hash(readFileSync(candidate.archive));
    } catch {
      candidateArchiveSha256 = null;
    }
  let reviewer: GateFacts['reviewer'];
  if (integration) {
    let eligible = false;
    try {
      eligible = roleVerified(store, integration, 'reviewer');
    } catch {
      // An unreadable binary or runtime file means the fingerprint cannot be confirmed.
    }
    reviewer = { eligible, fingerprint: integration.fingerprint };
  }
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
      .filter((c) => c.taskId === task.id && c.purpose !== 'baseline')
      .at(-1)?.id,
    checkRuns: pipeline.checkIds.map((id) => store.get<CheckRun>('checks', id)),
    requiredChecks: readRequiredChecks(store, task, pipeline),
    review,
    reviewer,
    findings: store.all<Finding>('findings').filter((f) => f.taskId === task.id),
    approvals: store.all<Approval>('approvals').filter((a) => a.taskId === task.id),
    runtime: collectRuntimeFacts(store, task),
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
export function validatePipelineGate(store: Store, task: Task, requestedCandidateId: string) {
  const facts = collectGateFacts(store, task, requestedCandidateId);
  const failures = facts
    ? evaluateGate(facts).failures
    : [
        ...runtimeFailures(collectRuntimeFacts(store, task), 'before'),
        ...runtimeFailures(collectRuntimeFacts(store, task), 'after'),
      ];
  if (failures.length) throw new GateRejected(failures);
}

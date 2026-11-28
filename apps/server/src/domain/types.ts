export type Status =
  | 'DRAFT'
  | 'QUEUED'
  | 'RUNNING'
  | 'WAITING_INPUT'
  | 'PAUSED'
  | 'RECOVERING'
  | 'DONE'
  | 'FAILED'
  | 'CANCELLED';
export type Phase = 'PLAN' | 'IMPLEMENT' | 'VERIFY' | 'REVIEW' | 'REPAIR' | 'FINALIZE';
export const terminal = new Set<Status>(['DONE', 'FAILED', 'CANCELLED']);
export interface Policy {
  version: number;
  source: string;
  workspaces: string[];
  workspaceRoots?: string[];
  actions: ('launch' | 'deliver')[];
}
export interface Task {
  id: string;
  projectId: string;
  goal: string;
  scope: string;
  acceptance: string[];
  workspace: string;
  status: Status;
  phase: Phase;
  version: number;
  specVersion: number;
  authorization: Policy;
  activeRun: string | null;
  stopRequested: null | 'cancel' | 'pause' | 'wait' | 'revision' | 'policy' | 'budget' | 'reassign';
  inputSeq: number;
  spentMs: number;
  accountedAt: number;
  maxMs: number;
  phaseMs: number;
  maxAttempts: number;
  repairRounds: number;
  maxRepairs: number;
  maxUnits: number | null;
  units: number;
  error: string | null;
  // v5 fields: backfilled by the v5 migration; new tasks get them with R2.18 and R4 (tasks 3, 7).
  acceptanceIds?: string[];
  stopConfirmTimeoutMs?: number;
  reassignments?: number;
  maxReassignments?: number;
  /** When the current stop confirmation was requested (R4.3). */
  stopRequestedAt?: number | null;
  /** Set when a quota or auth failure waits for stop confirmation and a new executor (R4.1). */
  /** Creation time; absent on tasks created before v5. */
  createdAt?: number;
  /** Last status transition time; backfilled by v6 migration (R22). */
  statusChangedAt?: number;
  /** Optional developer tool/model preference set in DRAFT (R6.14～18, decision 0021). */
  developerPreference?: { integrationId: string; model?: string | null } | null;
  pendingReassign?: { failedIntegrationId: string; failureKind: FailureKind; runId: string } | null;
}
export type AuthorRole =
  | 'user'
  | 'developer'
  | 'reviewer'
  | 'discussion'
  | 'coordinator'
  | 'external_agent'
  | 'program';
export type Stance = 'fact' | 'assessment';
export interface MemorySource {
  type: string;
  ref: string;
  spanHash?: string;
  at: number;
  authorRole: AuthorRole;
  stance: Stance;
}
export type FailureKind =
  | 'quota'
  | 'auth'
  | 'invalid_model'
  | 'timeout'
  | 'contract_invalid'
  | 'infra'
  | 'conflict'
  | 'unknown';
export interface Attempt {
  driver: { name: string; version: string; provider: string | null; model: string | null };
  runId: string;
  taskId: string;
  phase: Phase;
  specVersion: number;
  policyVersion: number;
  status: 'starting' | 'running' | 'stopped';
  startedAt: number;
  endedAt: number | null;
  outcome: string | null;
  deadline: number;
  units: number;
  sessionId: string | null;
  failureKind?: FailureKind;
  /** Inputs the executor was chosen from (R4.2); routingDecisionId arrives with P6-c. */
  routing?: unknown;
}
export type Kind = 'launch' | 'deliver' | 'cancel' | 'notify';
export interface Effect {
  key: string;
  generation: number;
  taskId: string;
  runId: string | null;
  kind: Kind;
  expectedVersion: number;
  specVersion: number;
  policyVersion: number;
  payload: Record<string, unknown>;
  status: 'pending' | 'sending' | 'done' | 'unknown' | 'failed' | 'superseded';
  tries: number;
  maxTries: number;
  nextAt: number;
  deadline: number;
  error: string | null;
}
export interface Receipt {
  stopped?: boolean;
  sessionId?: string;
  received?: boolean;
  consumed?: boolean;
  noticeId?: string;
  proof: string;
}
export type Query =
  | { status: 'found'; receipt: Receipt }
  | { status: 'not_applied' }
  | { status: 'unknown' };
export interface Driver {
  readonly identity: Attempt['driver'];
  readonly launchConfig?: Record<string, unknown>;
  context?: string;
  execution?: { workspace: string; role: 'developer' | 'reviewer' };
  completion?(runId: string):
    | {
        success: boolean;
        specVersion: number;
        proof: string;
        identity?: Attempt['driver'];
        failureKind?: FailureKind;
      }
    | undefined;
  execute(effect: Effect): Receipt;
  query(effect: Effect): Query;
  inspect(runId: string): 'running' | 'stopped' | 'unknown';
}
export class NotApplied extends Error {}
export class Conflict extends Error {}
export interface Input {
  id: string;
  projectId: string;
  sourceId: string;
  sourceInputId: string;
  taskId: string;
  seq: number;
  text: string;
}
export interface Delivery {
  id: string;
  inputId: string;
  taskId: string;
  runId: string;
  seq: number;
  status: 'pending' | 'delivered' | 'consumed' | 'unknown' | 'failed';
  receipt: Receipt | null;
  reconciliation: null | { outcome: 'satisfied' | 'superseded'; evidence: string };
}
export interface InputRequest {
  id: string;
  taskId: string;
  question: string;
  answer: string | null;
  status: 'open' | 'answered' | 'superseded';
  specVersion: number;
  /** What answering it counts as: an answer, unblocking, or human acceptance (R11.1). */
  kind?: 'question' | 'blocker' | 'acceptance' | 'dependency_cache_missing';
  /** Set for `dependency_cache_missing`: the lockfile hash a cache build would satisfy (R20.24). */
  lockfileHash?: string | null;
}
export interface Notice {
  id: string;
  taskId: string;
  reason: string;
  status: 'pending' | 'sent' | 'dropped' | 'unknown';
  receipt: Receipt | null;
}
export interface Gate {
  candidateId: string;
  specVersion: number;
  inputSeq: number;
  taskVersion: number;
  acceptanceIds: string[];
  checksPassed: boolean;
  reviewPassed: boolean;
  unresolvedFindings: number;
}
export type CrashPoint = 'before_commit' | 'after_commit' | 'after_claim' | 'after_external';
// Persisted evidence records shared by the workflow, workspace and gate layers.
export type Integration = {
  id: string;
  kind: 'codex' | 'claude' | 'dsh' | 'acp';
  command: string[];
  version: string;
  environment: 'builtin' | 'dsh' | 'minimal';
  envRefs?: string[];
  declared: string[];
  fingerprint: string;
};
/** Integration configuration before the fingerprint is computed. */
export type IntegrationConfig = Omit<Integration, 'fingerprint'>;
export type EvidenceLevel = 'declared' | 'verified' | 'unknown';
export type ObservationResult = 'pass' | 'fail' | 'inconclusive';
/** One append-only row of `capability_observations`; a newer row supersedes, never edits, an older one. */
export interface CapabilityObservation {
  id: string;
  integrationId: string;
  capability: string;
  evidenceLevel: EvidenceLevel;
  result: ObservationResult;
  harness: string;
  provider: string | null;
  model: string | null;
  harnessVersion: string;
  envFingerprint: string;
  evidenceRef: string;
  observedAt: number;
}
export interface Candidate {
  id: string;
  taskId: string;
  projectId: string;
  specVersion: number;
  tree: string;
  base: string;
  archive: string;
  sha256: string;
  createdAt: number;
  inputSeq?: number;
  policyVersion?: number;
  writerRunId?: string;
  /** Absent on candidates frozen before generated paths were recorded. */
  excluded_generated?: string[];
  purpose?: 'baseline' | 'implementation';
}
export interface CheckRun {
  id: string;
  taskId: string;
  candidateId: string;
  definitionHash: string;
  argv: string[];
  exitCode: number | null;
  passed: boolean;
  error: string | null;
  stdout: string;
  stderr: string;
  startedAt: number;
  cleanup?: unknown;
  logs?: Record<string, { path: string; sha256: string; bytes: number }>;
  /** Set when retention removed the evidence body; purged evidence cannot satisfy the gate. */
  purgedAt?: number | null;
  // R20 fields (task 16). Absent on runs recorded before v6.
  /** 'infra' when the check command never ran (sandbox or dependency cache); not a candidate failure. */
  failureClass?: 'infra' | null;
  infraReason?: InfraReason | null;
  lockfileHash?: string | null;
  /** Check-set item key and bound version this run evaluated, when the task is version-bound. */
  itemKey?: string | null;
  checkSetVersion?: number | null;
  /** Failure identifiers extracted from the run's report (design 15.4). */
  extraction?: { complete: boolean; ids: string[] } | null;
  /** The candidate's manifest scripts differ from the confirmed resolved command (DD-14). */
  manifestDrift?: boolean;
}
export type InfraReason =
  | 'worktree_failed'
  | 'dependency_cache_missing'
  | 'lockfile_missing'
  | 'lockfile_unsupported'
  | 'sandbox_unavailable';
export type ReportFormat = 'tap' | 'junit' | 'pytest' | 'eslint' | 'ruff' | 'none';
export type CheckDefinition = {
  id: string;
  argv: string[];
  timeoutMs: number;
  /** Version-bound R20 items carry their report format and key (task 16.22). */
  reportFormat?: ReportFormat;
  junitPath?: string | null;
  itemKey?: string;
};
export interface Pipeline {
  id: string;
  developer: string;
  reviewers: string[];
  checks: CheckDefinition[];
  /**
   * Bound check-set version (task 16.22). When set, `checks` was generated from that version's
   * required items and the gate recomputes verdicts with `checkVerdict`; null for pre-v6 tasks.
   */
  checkSetVersion?: number | null;
  /** Known failure ids per item key, copied from the bound version (design 15.4). */
  knownFailures?: Record<string, string[] | null>;
  humanRequired: boolean;
  specVersion: number;
  policyVersion: number;
  inputSeq: number;
  stage: 'develop' | 'check' | 'review' | 'finalize' | 'done';
  candidateId: string | null;
  runId: string | null;
  reviewId: string | null;
  checkIds: string[];
  baselineIds: string[];
  baselineCandidateId: string | null;
  reviewWorkspace: string | null;
  snapshotHash: string | null;
  /** HEAD of the task workspace when the review started; a change during review invalidates it. */
  reviewRevision?: string | null;
  maxInfraRetries: number;
  infraFailures: Record<string, number>;
  /** Format corrections requested per candidate (0..2); separate from infraFailures. */
  formatRetries: Record<string, number>;
  /** Executors replaced after quota or auth failures, oldest first. */
  developerHistory?: {
    integrationId: string;
    runId: string;
    failureKind: FailureKind;
    replacedBy: string;
    at: number;
  }[];
  /** Structured handoff for the next developer launch after a reassignment. */
  handoff?: { header: unknown; content: string; routing: unknown } | null;
  /** The review of the current candidate: one series may span a session and a fallback session. */
  series?: ReviewSeries | null;
  failures: { at: number; stage: string; reason: string; runId: string | null }[];
  createdAt: number;
}
export type RoundPath = 'initial' | 'same_session' | 'new_session_fallback';
export interface ReviewRoundError {
  field: string;
  kind: 'missing' | 'mismatch' | 'type' | 'invalid';
  expected?: unknown;
  actual?: unknown;
}
export interface SameSourceSettingRef {
  scope: 'project' | 'task';
  scopeId: string;
  updatedBy: string;
  via: 'command_center' | 'cli';
  updatedAt: number;
  eventSource?: string | null;
}
export interface ReviewSeries {
  id: string;
  candidateId: string;
  integrationId: string;
  runId: string | null;
  /** Rounds of the current run already judged. */
  runRounds: number;
  /** Rounds judged across every run of the series; also the next round's index. */
  rounds: number;
  corrections: number;
  nextPath: RoundPath;
  paths: RoundPath[];
  firstRoundValid: boolean | null;
  /** A correction waiting to be queued into the live session (queued at most once). */
  outbox: { id: string; text: string } | null;
  /** Correction text for a new session of the same integration. */
  relaunch: string | null;
  lastErrors: ReviewRoundError[];
  /** The newest report was accepted or corrections ran out; the run may now end and be recorded. */
  final: boolean;
  reviewKind?: 'independent' | 'same_source';
  sameSourceSettingAtStart?: boolean;
  sameSourceSettingRef?: SameSourceSettingRef | null;
  placeholderId?: string | null;
}
export interface Finding {
  id: string;
  taskId: string;
  origin: 'check' | 'review';
  severity: 'critical' | 'high' | 'medium' | 'low';
  path: string;
  line: number;
  trigger: string;
  impact: string;
  validation: string;
  status: 'open' | 'resolved';
  sourceCandidate: string;
  sourceEvidence: string;
  resolvedCandidate: string | null;
  resolvedEvidence: string | null;
}
export interface ReviewOutput {
  candidate_id: string;
  spec_version: number;
  verdict: 'pass' | 'changes_requested' | 'inconclusive';
  acceptance_results: { id: string; status: 'pass' | 'fail' | 'unknown'; evidence: string }[];
  findings: {
    id: string;
    severity: Finding['severity'];
    path: string;
    line: number;
    trigger: string;
    impact: string;
    validation: string;
  }[];
  rechecks: { finding_id: string; status: 'resolved' | 'open'; evidence: string }[];
}
export interface Review {
  id: string;
  taskId: string;
  candidateId: string;
  specVersion: number;
  inputSeq: number;
  policyVersion: number;
  runId: string;
  integrationId: string;
  fingerprint: string;
  model: string | null;
  sessionId: string;
  authorRunId: string;
  independent: boolean;
  snapshotHash: string;
  valid: boolean;
  error: string | null;
  rawHash: string;
  output: ReviewOutput | null;
  createdAt: number;
  // v5 fields: backfilled by the v5 migration; recorded for new reviews by task 3.
  reviewKind?: 'independent' | 'same_source';
  sameSourceSettingAtStart?: boolean;
  sameSourceSettingRef?: SameSourceSettingRef | null;
  placeholder?: boolean;
  real?: boolean;
  correctionPath?: 'none' | 'same_session' | 'new_session_fallback';
  seriesId?: string;
  firstRoundValid?: boolean;
  corrections?: number;
  finalValid?: boolean;
  /** Rounds judged invalid because the reviewer changed the read-only snapshot. */
  readonlyViolation?: string[];
  formatErrors?: ReviewRoundError[];
  harness?: string;
  purgedAt?: number | null;
}
export interface Approval {
  id: string;
  taskId: string;
  candidateId: string;
  specVersion: number;
  inputSeq: number;
  policyVersion: number;
  source: string;
  requestId: string;
  createdAt: number;
}

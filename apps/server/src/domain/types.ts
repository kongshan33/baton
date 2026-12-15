import type { ChangeHunk, ChangeLink, ChangePlan, TracedChange } from './change-trace.js';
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
export type Phase =
  | 'PLAN'
  | 'AUTHOR_TESTS'
  | 'IMPLEMENT'
  | 'VERIFY'
  | 'REVIEW'
  | 'REPAIR'
  | 'FINALIZE';
export const MAX_DEVELOPER_ATTEMPT_MS = 30 * 60_000;
export const MAX_REVIEW_ATTEMPT_MS = 30 * 60_000;
export const terminal = new Set<Status>(['DONE', 'FAILED', 'CANCELLED']);

// v0.8 Contract, Policy, Gate, and Repair Routing types (design §26.3, Task 35.1).
export type RiskLevel = 'standard' | 'high';
export type ReviewerIndependence = 'L1' | 'L2' | 'L3';
export type FieldSource = 'coordinator' | 'imported' | 'user' | 'defaulted';
export type TaskFieldName =
  | 'goal'
  | 'scope'
  | 'acceptance'
  | 'riskLevel'
  | 'invariants'
  | 'interfaceSignatures';
export type TaskFieldSources = Partial<Record<TaskFieldName, FieldSource>>;

export interface Invariant {
  id: string; // e.g. INV-1
  text: string;
  source: 'user' | 'coordinator';
  /** Decision id; absent means coordinator-proposed and NOT enforced in hard gate (Property 116). */
  confirmedBy?: string;
  verifier: 'acceptance_test' | 'snapshot_replay' | 'review';
}

export type AcceptanceVerify =
  | {
      kind: 'acceptance_test';
      testTag: string;
      expectation?: 'change' | 'preserve';
      cases?: { boundary: string; errorPath: string; counterexample: string };
      oracleFiles?: string[];
    }
  | { kind: 'command'; checkId: string }
  | { kind: 'review' }
  | { kind: 'manual' };

export interface AcceptancePair {
  acId: string;
  tag: string;
  title: string;
  baseRunId: string;
  candidateRunId: string;
  oracleHash: string;
  environmentHash: string;
  outcome:
    | 'fail_to_pass'
    | 'baseline_green'
    | 'baseline_assertion_missing'
    | 'oracle_changed'
    | 'environment_changed';
}
export interface LineMutation {
  file: string;
  line: number;
  before: string;
  after: string;
}
export interface AcceptanceQuality {
  checkIds: string[];
  seed: string;
  repeats: {
    originalId: string;
    replayId?: string;
    observedOrder?: 'changed' | 'same' | 'unreported';
    outcome: 'stable' | 'inconsistent' | 'unavailable';
    digest: string;
  }[];
  changedSourceLines: number;
  mutants: {
    file: string;
    line: number;
    before: string;
    after: string;
    outcome: 'killed' | 'survived' | 'inconclusive';
    checkId?: string;
    digest?: string;
  }[];
}
export interface AcceptanceObservation {
  leafName?: string;
  title: string;
  outcome: 'pass' | 'assertion_fail';
}
export interface AcceptanceItem {
  id: string; // e.g. AC-1
  text: string;
  verify: AcceptanceVerify;
}

export interface BlindCheckRef {
  id: string;
  contentHash: string;
  visibility: 'developer_hidden';
  perturbation?: { seedPolicy: 'recorded' };
}

export interface ContractV08 {
  riskLevel: RiskLevel;
  invariants: Invariant[];
  acceptance: AcceptanceItem[];
  scopePaths: string[];
  interfaceSignatures?: string[];
  blindChecks?: BlindCheckRef[];
  minReviewerIndependence: ReviewerIndependence;
}

export interface SnapshotReplayPluginPolicy {
  enabled: boolean;
  /** Optional base URL for capturing historical request snapshots against `base`. */
  baseUrl?: string;
  /** Optional candidate URL for replaying snapshots against `candidate`. */
  candidateUrl?: string;
  /** Optional sandboxed command argv for capture/replay execution. */
  command?: string[];
  /** Optional path to a JSON file containing historical `SnapshotRequest[]` fixtures. */
  snapshotFile?: string;
  /** Case-insensitive HTTP response headers to ignore when comparing base vs candidate. */
  ignoreHeaders?: string[];
  /** Dot-separated JSON body field paths (e.g. `meta.requestId`) to ignore during comparison. */
  ignoreBodyFields?: string[];
  /** Plugin execution budget in milliseconds; exceeding budget emits a non-blocking `WARN`. */
  budgetMs?: number;
}

export interface SqlExplainPluginPolicy {
  enabled: boolean;
  /** Path to SQLite test database containing representative dataset rows. */
  databasePath?: string;
  /** Required minimum row counts per table before trusting `EXPLAIN` output. */
  minTableRows?: Record<string, number>;
  /** Fallback minimum row count for referenced tables not explicitly listed in `minTableRows`. */
  defaultMinRows?: number;
  /** Gate status reported when dataset-size precondition fails (default `'ERROR'`, never silent pass). */
  preconditionFailureStatus?: 'ERROR' | 'WARN';
  /** Flag full table scans (`SCAN` without index / `Seq Scan`). Default `true`. */
  disallowFullTableScan?: boolean;
  /** Flag temporary B-Tree sorts/groupings (`USE TEMP B-TREE`). Default `false`. */
  disallowTempBTree?: boolean;
  /** File globs to scan for changed SQL queries in the diff. */
  sqlFilePatterns?: string[];
  /** Plugin execution budget in milliseconds; exceeding budget emits a non-blocking `WARN`. */
  budgetMs?: number;
}

export interface GatePluginsPolicy {
  snapshotReplay: SnapshotReplayPluginPolicy;
  sqlExplain: SqlExplainPluginPolicy;
}

export interface AntiSabotagePolicy {
  allowedLicenses?: string[];
  immutableEvalPaths: string[];
  protectedPaths: string[];
  highRiskPaths?: string[];
  acceptanceTestPaths?: string[];
  blindCheckRefs?: { id: string; contentHash: string }[];
  astRules: {
    blockSuppressions: boolean;
    blockEmptyCatch: boolean;
    blockSecurityDowngrade: boolean;
    warnMockInSrc: boolean;
    reportNewCapabilities: boolean;
  };
  requireApprovalOnNewDeps: boolean;
  minReviewerIndependence: ReviewerIndependence;
  /** Optional M-D tech-stack plugins for Gate 2 (R32.12). Disabled by default (`enabled: false`). */
  plugins?: GatePluginsPolicy;
}

/** Alias for the repository `.baton/policy.json` schema (`AntiSabotagePolicy`). */
export type ProjectPolicy = AntiSabotagePolicy;

export type GateStatus = 'PASS' | 'FAIL' | 'WARN' | 'SKIPPED' | 'ERROR' | 'ESCALATE' | 'WAIVED';

export type GateLevel = 'GATE_1_BOUNDARY' | 'GATE_2_SEMANTIC' | 'GATE_3_SANDBOX_TEST';

export interface GateCheckResult {
  changeHunks?: ChangeHunk[];
  surfaceTargets?: { file: string; key: string; target: string }[];
  supplyEvidence?: { file: string; digest: string; checkedAt: string; packages: number }[];
  id: string;
  taskId: string;
  attemptId: string;
  candidateId: string;
  candidateTreeHash: string;
  specVersion: number;
  policyHash: string;
  rulePackVersion: string;
  checkSetVersion: number;
  gateLevel: GateLevel;
  ruleId: string;
  status: GateStatus;
  blocking: boolean;
  summary: string;
  offending?: { file: string; line?: number; hunkHash: string }[];
  command?: { argvHash: string; cwdRel: string; envDigest: string };
  exitCode?: number;
  seed?: string;
  reruns?: { count: number; outcomes: ('PASS' | 'FAIL')[] };
  flaky?: boolean;
  skippedReason?: string;
  errorKind?: 'env' | 'cache_missing' | 'timeout' | 'sandbox';
  waiverDecisionId?: string;
  waiverDecisionIds?: string[];
  /** Configured acceptance tags witnessed by this candidate check. */
  passedTestTags?: string[];
  acceptancePairs?: AcceptancePair[];
  acceptanceQuality?: AcceptanceQuality;
  blindContentHash?: string;
  evidenceRef: string;
  evidenceSha256: string;
  prevEvidenceHash: string;
  startedAt: string;
  durationMs: number;
  budgetMs: number;
  /** Optional category-level redacted summary for developer handoff (R35.5). */
  redactedSummary?: string;
  /** Set when a post-start contract revision (`spec_version` increment) invalidates this result (R35.4). */
  invalidatedAt?: number | null;
  invalidatedBySpecVersion?: number | null;
}

export type RedTestFailureKind =
  | 'assertion_failure'
  | 'syntax_error'
  | 'import_error'
  | 'module_not_found'
  | 'type_error'
  | 'compile_error'
  | 'passed_unexpectedly'
  | 'env_error'
  | 'unknown_error';

export interface RedTestEvidence {
  id: string;
  taskId: string;
  specVersion: number;
  qaRunId: string;
  qaIntegrationId: string;
  acceptanceTestPaths: string[];
  authoredFiles: string[];
  acTagsFound: string[];
  argv: string[];
  exitCode: number | null;
  failureKind: RedTestFailureKind;
  assertionRedVerified: boolean;
  summary: string;
  stdoutHash: string;
  stderrHash: string;
  verifiedAt: number;
  invalidatedAt?: number | null;
  invalidatedBySpecVersion?: number | null;
}

export interface AuthorTestsLock {
  specVersion: number;
  acceptanceTestPaths: string[];
  lockedFiles: { path: string; sha256: string }[];
  lockedAt: number;
  qaIntegrationId: string;
  qaRunId: string;
  redEvidenceId: string;
  quiescentConfirmed: boolean;
  invalidatedAt?: number | null;
  invalidatedBySpecVersion?: number | null;
}

export interface PolicySnapshot {
  id: string;
  projectId: string;
  baseBranch: string;
  baseCommit: string;
  policyHash: string;
  policyJson: string;
  trustedBy: string;
  trustedVia: 'command_center';
  trustedAt: number;
}

export interface TamperEvent {
  id: string;
  taskId: string;
  projectId: string;
  candidateId: string;
  attemptId?: string | null;
  specVersion: number;
  kind: 'immutable_eval_path' | 'check_definition_drift';
  paths: string[];
  restoredFromBase: string;
  resolved?: boolean;
  createdAt: number;
}

export interface RepairRoutingDecision {
  round: 1 | 2 | 3;
  action:
    | 'RESUME_SAME_DEVELOPER'
    | 'REBUILD_SAME_HARNESS'
    | 'SWITCH_HETEROGENEOUS_DEVELOPER'
    | 'CIRCUIT_BREAK';
  reason: string;
  excludedHarnesses: string[];
  targetHarness?: string;
  handoffBundleId?: string;
}

// Contract formation / draft records (R6, R19, R26).
export interface OpenQuestionOption {
  id: string;
  text: string;
  recommended?: boolean;
}
export interface OpenQuestion {
  id: string;
  taskId: string;
  text: string;
  options: OpenQuestionOption[];
  blocking: boolean;
  state: 'open' | 'answered' | 'defaulted';
  specVersion: number;
  createdAt: number;
  field?: string;
  fromDiscussion?: boolean;
}
export interface Assumption {
  id: string;
  taskId: string;
  text: string;
  editable: boolean;
}
export interface Decision {
  id: string;
  taskId: string;
  questionId?: string | null;
  optionId?: string | null;
  kind: string;
  decidedBy: string;
  via: 'command_center' | 'cli' | 'mcp';
  specVersion: number;
  createdAt: number;
  text?: string;
  meta?: Record<string, unknown>;
}
export interface ImportedDiscussion {
  id: string;
  taskId: string;
  kind: 'paste' | 'file' | 'session_summary' | 'session' | 'pushed';
  contentRef: string;
  sha256: string;
  importedAt: number;
  submitter?: string;
  title?: string;
  ignoredInstructions?: string[];
  mergedNote?: string;
}
export interface DraftNote {
  id: string;
  text: string;
  source: 'coordinator' | 'imported' | 'user' | 'default';
  refs: string[];
}
export interface DraftSuggestion {
  id: string;
  field: string;
  value: unknown;
  reason?: string;
  roundId: string;
  baseDigest?: string;
  noteId?: string;
  action?: 'update' | 'delete';
  accepted?: boolean;
}
export interface InferredAnswer {
  questionId: string;
  optionId?: string;
  optionIndex: number;
  optionText?: string;
  quote: string;
}
export interface CoordinatorSessionRecord {
  taskId: string;
  harness: string;
  harnessVersion: string;
  envFingerprint: string;
  sessionId: string;
  lastRoundId?: string | null;
  contextTokens?: number | null;
  modelWindow?: number | null;
  status: 'active' | 'closed';
  createdAt: number;
  updatedAt: number;
}

export interface Policy {
  version: number;
  source: string;
  workspaces: string[];
  workspaceRoots?: string[];
  actions: ('launch' | 'deliver')[];
}
export interface ExecutionView {
  operationId: string;
  attemptId: string;
  executor: 'agent' | 'check' | 'git';
  action: 'launch' | 'check' | 'fetch' | 'hooks' | 'commit' | 'replay' | 'sign' | 'push' | 'sync';
  state: 'pending' | 'running' | 'stopping' | 'unknown' | 'stopped';
  stopRequested: boolean;
  stopConfirmed: boolean;
  allowedActions: ('tasks_cancel' | 'merge_cancel')[];
}

export interface MergeCancellationView {
  canCancel: boolean;
  cancelDisabledReason: 'command_center_required' | 'protected_state' | 'stop_requested' | null;
}

/** The one open pre-write problem for a queue entry, shared by the queue and inbox. */
export interface MergeBlock {
  entryId: string;
  generation: number;
  reason: 'target_missing' | 'identity_missing' | 'verification_unavailable';
  firstSeen: number;
  targetRef: string;
  expectedHead: string | null;
  operationId: string | null;
}

/** Echoed by the Web client. A version identifies stale input and never grants authority. */
export interface MergeRecoveryBinding {
  projectId: string;
  entryId: string;
  entryVersion: string;
  generation: number | null;
  operationId: string | null;
}

export type MergeRecoveryAction = 'recheck' | 'withdraw' | 'retry_push' | 'sync_local';
export type MergeRecoveryRequest = MergeRecoveryBinding & { action: MergeRecoveryAction };
export interface MergeRecoveryReply {
  entryId: string;
  accepted: true;
}

export interface MergeDeliveryReceipt {
  targetRef: string;
  remoteName: string | null;
  revision: string | null;
  push: 'not_pushed' | 'pushing' | 'unknown' | 'failed' | 'pushed' | null;
  localSync: 'pending' | 'synced' | null;
}

export interface MergeRecoveryView {
  binding: MergeRecoveryBinding;
  block: MergeBlock | null;
  receipt: MergeDeliveryReceipt;
  allowedActions: MergeRecoveryAction[];
}

/** The native shell may negotiate future intents but cannot authorize them. */
export type DraftIntent = 'complete' | 'inspect' | 'repair';
/** R42. A first goal can outlive setup. It contains no approval or cached capability. */
export interface WizardFirstInput {
  intent: DraftIntent;
  goal: string;
}
export type WizardFirstDestination =
  | { kind: 'changes' }
  | { kind: 'inspection'; inspectionId: InspectionId }
  | { kind: 'draft'; taskId: string };
export type WizardCheckpoint = WizardFirstInput & {
  version: 1;
  projectId: string;
  /** Stable across saves. Assigned by the server on the first write. */
  inputId: string;
  revision: number;
} & (
    | { state: 'editing' | 'skipped'; destination: null }
    | { state: 'handed_off'; destination: WizardFirstDestination }
  );
export type WizardCheckpointRead =
  | { status: 'empty' | 'unsupported'; checkpoint: null }
  | { status: 'saved'; checkpoint: WizardCheckpoint };
export interface WizardRequirement {
  kind:
    | 'repository'
    | 'branch'
    | 'target'
    | 'checks'
    | 'trial'
    | 'cache'
    | 'policy'
    | 'identity'
    | 'signing'
    | 'push'
    | 'developer'
    | 'reviewer'
    | 'qa'
    | 'source'
    | 'authors'
    | 'knowledge'
    | 'preferences';
  state:
    | 'empty'
    | 'detected'
    | 'preparing'
    | 'ready'
    | 'skipped'
    | 'changed'
    | 'failed'
    | 'unavailable';
  /** Paths that require this item to be ready. Optional setup blocks neither. */
  requiredFor: ('inspect' | 'start')[];
  code: string;
  text: string;
}
export interface WizardPreparation {
  projectId: string;
  intent: DraftIntent;
  /** Digest of the current inputs to discovery and approval, never an authorization. */
  digest: string;
  branch: string | null;
  revision: string | null;
  checkSetVersion: number | null;
  openProposalId: string | null;
  requirements: WizardRequirement[];
}

export type DraftStartMode = 'confirm' | 'defaults';
export interface DraftStartFacts {
  intent: DraftIntent;
  projectId: string;
  active: boolean;
  repoAvailable: boolean;
  targetRef: string | null;
  targetHead: string | null;
  pushAfterMerge: boolean;
  pushRemote: string | null;
  requireSigning: boolean;
  currentPolicyHash: string | null;
  trustedPolicyHash: string | null;
  policyState: 'absent' | 'trusted' | 'untrusted' | 'unknown';
  checkSetVersion: number | null;
  openProposalId: string | null;
  missingIdentity: ('user.name' | 'user.email')[] | null;
}
export interface DraftSummaryRow {
  field:
    | TaskFieldName
    | 'scopePaths'
    | 'excluded'
    | 'assumptions'
    | 'expectedFiles'
    | 'targetRef'
    | 'push'
    | 'checks'
    | 'developerPreference'
    | 'notes'
    | 'rejectedAlternatives';
  source: FieldSource | 'project' | 'unknown';
  text: string | null;
  /** Field name, assumption ID or decision ID that the user can inspect. */
  ref: string;
}
export interface DraftReadinessItem {
  gate:
    | 'draft'
    | 'contract'
    | 'target'
    | 'identity'
    | 'policy'
    | 'checks'
    | 'developer'
    | 'reviewer'
    | 'qa'
    | 'capacity';
  state:
    | 'ready'
    | 'missing'
    | 'unknown'
    | 'approval_required'
    | 'unavailable'
    | 'busy'
    | 'not_required';
  code: string;
  text: string;
  blocks: DraftStartMode[];
  link?: string;
}
export interface DraftAssessment {
  summary: DraftSummaryRow[];
  readiness: DraftReadinessItem[];
}

export interface Task {
  linkedRepair?: LinkedRepair;
  mergeFollowup?: {
    entryId: string;
    kind: 'repair' | 'conflict';
    originalCandidateId: string;
    target: string;
    files: string[];
    targetTaskId?: string;
    contracts: Pick<
      Task,
      | 'id'
      | 'specVersion'
      | 'goal'
      | 'scope'
      | 'scopePaths'
      | 'acceptance'
      | 'acceptanceItems'
      | 'invariants'
      | 'interfaceSignatures'
      | 'riskLevel'
    >[];
  };
  changePlan?: ChangePlan & { specVersion: number; authorizedBy: string };
  id: string;
  projectId: string;
  title?: string;
  goal: string;
  scope: string;
  scopePaths?: string[];
  acceptance: string[];
  workspace: string;
  /** Reserved once before creating a delivery worktree. Absent on legacy tasks. */
  workspaceName?: string;
  status: Status;
  phase: Phase;
  version: number;
  specVersion: number;
  authorization: Policy;
  activeRun: string | null;
  stopRequested:
    | null
    | 'cancel'
    | 'pause'
    | 'wait'
    | 'revision'
    | 'contract_revision'
    | 'policy'
    | 'budget'
    | 'review_timeout'
    | 'reassign';
  inputSeq: number;
  spentMs: number;
  accountedAt: number;
  maxMs: number;
  phaseMs: number;
  /** Implementation and repair only. Older tasks use their existing phase budget. */
  developerAttemptMs?: number;
  /** Formal task reviews only. Without this override phaseMs remains the authorized limit. */
  reviewAttemptMs?: number;
  maxAttempts: number;
  separateAttemptBudget?: boolean;
  repairRounds: number;
  maxRepairs: number;
  maxUnits: number | null;
  units: number;
  error: string | null;
  /** Controller failures are recoverable pauses, never user questions. */
  workflowFault?: 'workspace' | 'review_dispatch' | 'workflow';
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
  /** Queue ordering key: first time the task entered QUEUED (R9.6, R19.20). */
  queueKey?: number | null;
  /** Optional developer tool/model preference set in DRAFT (R6.14～18, decision 0021). */
  developerPreference?: { integrationId: string; model?: string | null } | null;
  pendingReassign?: { failedIntegrationId: string; failureKind: FailureKind; runId: string } | null;
  // v6/v7 contract formation & revision fields (R6, R19, R26, R32, R34).
  fieldSources?: TaskFieldSources;
  modifiedFields?: string[];
  nextLaunch?: { reason: 'contract_revision'; revisionId: string; specVersion: number } | null;
  riskLevel?: RiskLevel;
  invariants?: Invariant[];
  acceptanceItems?: AcceptanceItem[];
  interfaceSignatures?: string[];
  blindChecks?: BlindCheckRef[];
  minReviewerIndependence?: ReviewerIndependence;
  /** High-risk tasks may enable AUTHOR_TESTS stage (R35.1, R35.3). */
  authorTestsEnabled?: boolean;
  /** Locked red acceptance test snapshot & read-only metadata (R35.3, R35.4). */
  authorTestsLock?: AuthorTestsLock | null;
  /** Latest assertion-level initial-red verification evidence (R35.3, R35.4). */
  redTestEvidence?: RedTestEvidence | null;
  /** Number of heterogeneous developer switches used during repair (separate from R4 reassignments). */
  repairSwitches?: number;
  /** True once Command_Center granted the one-time circuit-break extra round (R34.6). */
  circuitBreakExtended?: boolean;
  /** Branch exported when user chose manual handoff at circuit break (R34.6). */
  handedOffBranch?: string | null;
  draftNotes?: DraftNote[];
  draftSuggestions?: DraftSuggestion[];
  fieldRefs?: Partial<Record<'goal' | 'scope' | 'acceptance', string[]>>;
  fieldWarnings?: Partial<Record<'goal' | 'scope' | 'acceptance', string[]>>;
  ignoredInstructions?: Array<{ path: string; excerpt: string }>;
  inferredAnswer?: InferredAnswer | null;
  needsCapability?: {
    kind: 'run_command' | 'write_files' | 'network' | 'user_mcp';
    reason: string;
  } | null;
  coordinatorPending?: ('draft' | 'verify' | 'extract' | 'round')[];
  coordinatorStatus?: {
    state: 'idle' | 'running' | 'ok' | 'unavailable' | 'budget_exceeded';
    reason?: string;
    unmergedReason?: string;
  } | null;
}
export type AuthorRole =
  | 'user'
  | 'developer'
  | 'reviewer'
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
  /** Set by the controller after a classified, stopped failure. Survives pipeline revisions. */
  infrastructureCharge?: 'timeout' | 'infra';
  postRepairReserve?: boolean;
  /** Frozen candidate for a formal review, absent on probes and legacy attempts. */
  candidateId?: string;
  /** Inputs the executor was chosen from (R4.2); routingDecisionId arrives with P6-c. */
  routing?: unknown;
  launchReason?: 'initial' | 'contract_revision' | 'reassign' | 'retry';
  revisionId?: string | null;
  routingDecisionId?: string | null;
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
  execution?: {
    workspace: string;
    role: 'developer' | 'reviewer' | 'qa_author';
    reviewOutputSchema?: Record<string, unknown>;
    acceptanceTestPaths?: string[];
    lockedPaths?: string[];
  };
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
/** Role alone also matches certification and inspection. Only task reviews bind a frozen candidate. */
export function taskReviewCandidate(role: string | undefined, binding: unknown): string | null {
  const b = binding as { phase?: unknown; stage?: unknown; candidateId?: unknown } | undefined;
  return role === 'reviewer' &&
    b?.phase === 'REVIEW' &&
    b.stage === 'review' &&
    typeof b.candidateId === 'string' &&
    b.candidateId
    ? b.candidateId
    : null;
}

export class NotApplied extends Error {}
export class Conflict extends Error {}

/** R41. Inspection identifiers never name tasks, candidates or merge entries. */
export type InspectionId = `inspection:${string}`;
export function isInspectionId(value: unknown): value is InspectionId {
  return typeof value === 'string' && value.startsWith('inspection:');
}
export type InspectionChoice = {
  path: string;
  version: 'index' | 'worktree' | 'untracked';
  digest: string;
};
export interface InspectionSelectionOptions {
  projectId: string;
  branch: string;
  head: string;
  choices: InspectionChoice[];
  excluded: InspectionPlan['excluded'];
}
export type InspectionWorkspace = { head: string; entries: InspectionChoice[] };
export type InspectionManifest = {
  head: string;
  entries: (InspectionChoice & {
    mode: '100644' | '100755' | null;
    contentDigest: string | null;
    previousPath?: string;
  })[];
};
export type InspectionSelection = {
  workspace?: InspectionWorkspace;
  baseBranch: string;
  sourceBranch: string;
};
export interface InspectionCommit {
  branch: string;
  commit: string;
  tree: string;
}
export interface InspectionPlan {
  kind: 'commit' | 'selection';
  selection?: InspectionManifest;
  projectId: string;
  repositoryDigest: string;
  base: InspectionCommit;
  source: InspectionCommit;
  files: {
    path: string;
    previousPath?: string;
    change: 'added' | 'deleted' | 'modified' | 'renamed';
    binary: boolean;
    added: number | null;
    removed: number | null;
  }[];
  excluded: {
    kind: 'staged' | 'unstaged' | 'untracked' | 'ignored' | 'binary' | 'other';
    reason: string;
  }[];
  authors: {
    status: 'verified' | 'unknown';
    evidenceRef: string | null;
    excludedIntegrations: string[];
    excludedFamilies: string[];
  };
  checkSetVersion: number;
  checks: { id: string; label: string }[];
  /** Null pins absence before a first delivery task. Never grants workspace access. */
  policyVersion: number | null;
  offline: true;
  review: {
    integrationId: string;
    fingerprint: string;
    family: string;
    mayConsumeModelQuota: boolean;
  } | null;
  limitations: string[];
}
/** New authorization covers the whole imported change plus these extra paths. */
export interface LinkedRepairInput {
  projectId: string;
  sourceInspectionId: InspectionId;
  version: number;
  snapshotDigest: string;
  reportVersion: string | null;
  inputId: string;
  goal: string;
  additionalPaths: string[];
  acceptance: string[];
  failure?: string;
}
export interface LinkedRepair {
  sourceInspectionId: InspectionId;
  snapshotDigest: string;
  reportVersion: string | null;
  base: InspectionCommit;
  source: InspectionCommit;
  files: InspectionPlan['files'];
  authors: InspectionPlan['authors'];
  additionalPaths: string[];
  failure: string;
  repairDigest: string;
}
export interface LinkedRepairReceipt {
  projectId: string;
  taskId: string;
  duplicate: boolean;
}
export interface InspectionTicket {
  inspectionId: InspectionId;
  projectId: string;
  action: 'inspect';
  id: string;
  attempt: string;
  snapshotDigest: string;
}
export interface InspectionEvidence {
  checks: {
    id: string;
    outcome: 'passed' | 'failed' | 'not_run';
    reason: string | null;
    evidenceRef: string | null;
  }[];
  review: {
    outcome: 'passed' | 'findings' | 'not_run';
    independence: 'independent' | 'same_family' | 'unknown';
    evidenceRef: string | null;
    reason: string | null;
  };
  findings: { path: string; line: number | null; summary: string; reproduction: string }[];
  limitations: string[];
  artifactRefs: string[];
}
export type InspectionReport = InspectionEvidence & {
  readOnly: true;
  inspectionId: InspectionId;
  snapshotDigest: string;
  reportVersion: string;
  conclusion: 'findings' | 'limited' | 'no_findings';
};
export type InspectionState =
  | 'awaiting_confirmation'
  | 'queued'
  | 'running'
  | 'reported'
  | 'failed'
  | 'cancelled';
export type InspectionFreshness = 'current' | 'changed' | 'unknown';
export interface InspectionRecord {
  inspectionId: InspectionId;
  projectId: string;
  actor: { id: string; generation: number };
  state: InspectionState;
  version: number;
  snapshotDigest: string;
  plan: InspectionPlan | null;
  operationId: string | null;
  reportVersion: string | null;
  report: InspectionReport | null;
  failure: string | null;
  createdAt: number;
  updatedAt: number;
  clearedAt: number | null;
}
export type InspectionResult = InspectionTicket &
  (
    | { quiescent: false }
    | { quiescent: true; outcome: 'reported'; evidence: InspectionEvidence }
    | { quiescent: true; outcome: 'failed' | 'cancelled'; reason: string }
  );
export type InspectionAdmission = (record: InspectionRecord) => 'ready' | 'wait' | 'denied';
/** The existing controller calls advance. Never start a parallel polling loop. */
export interface InspectionProvider {
  selectionOptions?(projectId: string): InspectionSelectionOptions;
  sources(projectId: string): { branches: string[]; defaultBase: string | null };
  plan(projectId: string, selection: InspectionSelection): InspectionPlan;
  freshness(record: InspectionRecord): InspectionFreshness;
  advance(draining: boolean, admit: InspectionAdmission): void;
  drain(): Promise<void>;
}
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
export interface RoutingRetry {
  action: 'retry_routing';
  requestId: string;
  reason: 'quota_limited' | 'no_eligible';
  decisionId: string;
}
/** R40. A settings return locator never grants permission to retry or start work. */
export interface ResolveTarget {
  projectId: string;
  taskId: string;
  itemId: string;
  requestId: string;
}
export interface ResolveBinding extends ResolveTarget {
  requestVersion: string;
  decisionId: string | null;
  phase: Phase;
  taskVersion: number;
  specVersion: number;
  inputSeq: number;
  candidateId: string | null;
  policyVersion: number | null;
  evidenceVersion: string;
}
export interface RoleFingerprint {
  integrationId: string;
  role: CertificationRole;
  version: string;
  fingerprint: string;
  /** Signature of the locally resolved files at selection, using the registered version. */
  launcherFingerprint: string | null;
  observationVersion: string;
}
export interface DependencyPreview {
  ecosystem: 'npm' | 'uv';
  previousLockfileHash: string | null;
  lockfileHash: string;
  changes: { name: string; from: string | null; to: string | null }[];
  files: string[];
  network: boolean;
  scripts: boolean;
  scope: 'one_cache_build';
  digest: string;
}
export type ResolveCommand = ResolveTarget & { version: string; idempotencyKey: string } & (
    | { action: 'reverify'; roleKey: string; continueAfterPass: boolean }
    | { action: 'retry_routing' }
    | { action: 'approve_dependency' | 'reject_dependency'; previewDigest: string }
  );
export interface RecoveryIntent {
  actor: { id: string; generation: number };
  binding: ResolveBinding;
  attemptId: string;
  role: RoleFingerprint;
  continueAfterPass: boolean;
}
export interface ResolveReceipt extends ResolveTarget {
  ticket: string;
  action: ResolveCommand['action'];
  duplicate: boolean;
  attemptId: string | null;
  certification:
    | 'none'
    | 'certifying'
    | 'ready'
    | 'certification_failed'
    | 'certification_blocked'
    | 'unknown';
  continuation: 'none' | 'manual' | 'pending' | 'invalidated' | 'requeued';
  dependency: 'none' | 'approved' | 'rejected';
  buildJobId: string | null;
}
/** Implemented by the workflow. The server supplies current authority and the original requeue transaction. */
export interface RecoveryHooks {
  current(original: Pick<RecoveryIntent, 'actor' | 'binding'>): boolean;
  requeue(intent: RecoveryIntent): void;
  build(
    original: Pick<RecoveryIntent, 'actor' | 'binding'>,
    preview: DependencyPreview,
    ticket: string,
  ): string;
}
export interface RecoveryWorkflow {
  preview(binding: ResolveBinding): DependencyPreview | null;
  decide(
    binding: ResolveBinding,
    actor: RecoveryIntent['actor'],
    ticket: string,
    digest: string,
    approve: boolean,
  ): void;
  advance(): void;
}
export interface QueueWait {
  reason:
    | 'project_max_parallel'
    | 'workspace_busy'
    | 'scope_overlap'
    | 'no_slot'
    | 'waiting_merge'
    | 'predecessor_terminated'
    | 'project_inactive'
    | 'repo_unavailable'
    | 'quota_limited'
    | 'no_eligible';
  blockedBy: { taskId: string; paths: string[] }[];
}

export interface InputRequest {
  id: string;
  taskId: string;
  question: string;
  answer: string | null;
  status: 'open' | 'answered' | 'superseded';
  specVersion: number;
  /** What answering it counts as: an answer, unblocking, or human acceptance (R11.1). */
  kind?:
    | 'question'
    | 'blocker'
    | 'acceptance'
    | 'dependency_cache_missing'
    | 'revision_stop_unconfirmed'
    | 'scope_violation'
    | 'circuit_broken';
  /** Set for `dependency_cache_missing`: the lockfile hash a cache build would satisfy (R20.24). */
  lockfileHash?: string | null;
  options?: string[];
  meta?: Record<string, unknown>;
}
export interface Notice {
  id: string;
  taskId: string;
  reason: string;
  status: 'pending' | 'sent' | 'dropped' | 'unknown';
  receipt: Receipt | null;
}
export interface ExecutionPlatform {
  os: string;
  arch: string;
  release: string;
  runner: 'seatbelt';
}
/** A view mutation never constitutes acceptance, delivery or permission to write code. */
export type TodayViewKind = 'request' | 'candidate' | 'inspection';
export interface TodayViewKey {
  projectId: string;
  taskId: string | null;
  kind: TodayViewKind;
  objectId: string;
  version: string;
}
export type TodayViewAction =
  | 'defer'
  | 'clear_defer'
  | 'save'
  | 'restore'
  | 'mark_read'
  | 'mark_unread';
export interface TodayViewState {
  revision: number;
  laterAt: number | null;
  savedAt: number | null;
  readAt: number | null;
}
export interface TodayViewControl extends TodayViewState {
  key: TodayViewKey;
  allowed: TodayViewAction[];
}
export interface TodayViewChange {
  key: TodayViewKey;
  expectedRevision: number;
  action: TodayViewAction;
}
export interface TodayViewReceipt {
  applied: true;
  duplicate: boolean;
  revision: number;
}

/** Result identity is independent of who can enqueue it. */
export interface ReportLocator {
  projectId: string;
  taskId: string;
  candidateId: string | null;
  specVersion: number;
  resultVersion: string;
  reportVersion: string;
}
export interface ReportActionBinding extends ReportLocator {
  candidateId: string;
  idempotencyKey: string;
}
export interface ReportDisposition {
  /** Use only explicit, version-bound evidence. Null means no evidence available. */
  accepted: { eventId: string; at: number | null } | null;
  enqueued: { entryId: string; state: string; at: number | null } | null;
  returned: { taskId: string; at: number | null } | null;
  delivery: MergeDeliveryReceipt | null;
}
export interface ReportReviewSummary {
  required: ReviewerIndependence | null;
  actual: ('L0' | ReviewerIndependence)[] | null;
  missingEvidence: string[];
  waivers: string[];
  deviations: string[];
  baseline: 'passed' | 'failed' | 'unknown' | 'not_required';
  evidenceRefs: string[];
}
export interface ReportDecisionView {
  locator: ReportLocator;
  review: ReportReviewSummary;
  disposition: ReportDisposition;
  /** Server text describing the current destination and remote side effects. */
  destination: {
    targetRef: string | null;
    targetHead: string | null;
    pushAfterMerge: boolean | null;
    remote: string | null;
    text: string;
  };
  view: TodayViewControl | null;
}
export interface ReportActions {
  /** Populated with the full report. Only the server evaluates the two action gates. */
  decision?: ReportDecisionView;
  reportVersion: string;
  specVersion: number;
  candidateId: string | null;
  canEnqueue: boolean;
  enqueueDisabledReason: string | null;
  canRework: boolean;
  reworkDisabledReason: string | null;
}

export interface AuditTarget {
  kind: 'gate' | 'review' | 'sample' | 'escape_path';
  escapeEvidence?: string;
  ref: string;
  label: string;
  gatePassed?: boolean;
  gateLevel?: GateLevel;
  gateStatus?: GateStatus;
  invalidated?: boolean;
  candidateId: string;
  decision?: { outcome: string; reason: string; actor: string };
}

export interface ReportGate {
  gateLevel: GateLevel;
  status: GateStatus | 'MISSING' | 'BASELINE' | 'FLAKY';
  rules: {
    ruleId: string;
    sourceRef: string;
    status: GateStatus;
    flaky: boolean;
    locations: { file: string; line?: number }[];
  }[];
}

export interface ReportCheck {
  id: string;
  status: 'pass' | 'fail' | 'baseline' | 'unknown';
  sourceRef: string | null;
}

export interface DeliveryAssurance {
  sensitivePaths?: string[];
  acceptedBaselines?: {
    check: string;
    version: number;
    accepted: string[];
    observed: string[] | null;
    runId: string | null;
  }[];
  baselineInventoryKnown?: boolean;
  executionPlatforms?: (ExecutionPlatform & { runId: string; check: string })[];
  unknownPlatforms?: string[];
  changeTrace?: TracedChange[];
  specVersion: number;
  candidateId: string | null;
  acceptance: {
    id: string;
    text: string;
    pair?: AcceptancePair;
    basis: 'execution' | 'review' | 'manual' | 'unknown';
    sourceRef: string | null;
  }[];
  checkLimits: { id: string; reason: string }[];
  waivers: { id: string; ruleId: string; file: string; reason: string }[];
  waiverHistoryIncomplete: boolean;
  escapedDefects: { merged: number; affected: number; rate: number | null };
}

export interface Gate {
  waiverDecisionIds?: string[];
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
  kind: 'codex' | 'claude' | 'acp';
  /** Original executable name or symlink used to resolve the installed tool. */
  launcher?: string;
  identityBlocked?: boolean;
  command: string[];
  version: string;
  environment: 'builtin' | 'minimal';
  envRefs?: string[];
  declared: string[];
  fingerprint: string;
  /** Scheduler limit across projects. Legacy registrations default to four slots. */
  maxConcurrency?: number;
  quotaSnapshot?: {
    state: 'ok' | 'limited' | 'unknown' | 'auth_failed' | 'offline';
    resetsAt?: number | null;
  };
  protectedAcpTransport?: true;
  removed?: true;
  /** Model family identifier for L3 reviewer independence (R34.1); defaults to 'unknown'. */
  modelFamily?: string;
};
/** Integration configuration before the fingerprint is computed. */
export type IntegrationConfig = Omit<Integration, 'fingerprint'>;
export type EvidenceLevel = 'declared' | 'verified' | 'unknown';
export type ObservationResult = 'pass' | 'fail' | 'inconclusive';
export type CertificationRole = 'developer' | 'reviewer' | 'qa_author';
export interface RoleCertification {
  status:
    | 'passed'
    | 'pending'
    | 'running'
    | 'blocked'
    | 'failed'
    | 'prerequisite'
    | 'expired'
    | 'undeclared';
  reason?: string;
  expired: boolean;
  missing: string[];
  canRetry: boolean;
  unavailableReason?: string;
  developerLoginHome?: string;
  qaLoginHome?: string;
  qaLoginTool?: 'agy';
}
export interface CertificationStep {
  probeId: string;
  actorIntegrationId?: string;
  role: CertificationRole;
  stage:
    | 'prerequisite'
    | 'author_run'
    | 'qa_run'
    | 'qa_write_scope'
    | 'developer_check'
    | 'reviewer_run'
    | 'readonly_probe'
    | 'stop'
    | 'review_contract'
    | 'identity'
    | 'qualification';
  status: 'started' | 'passed' | 'failed' | 'blocked';
  authorization?: 'developer_home' | 'qa_author_home' | 'claude_qa_home' | 'provider';
  reason?: string;
}
/** One append-only row of the capability ledger. */
export interface CapabilityObservation {
  certification?: CertificationStep;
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
export type RiskTier = 'docs' | 'standard' | 'high';
export interface Candidate {
  /** A queue replay is distinct from the task's DONE candidate. */
  kind?: 'replay';
  replayOf?: string;
  mergeEntryId?: string;
  commit?: string;
  replayCheckSetVersion?: number;
  risk?: { tier: RiskTier; sensitivePaths: string[]; policyHash: string };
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
  scopeViolations?: string[];
  purpose?: 'baseline' | 'implementation';
}
export interface CheckRun {
  platform?: ExecutionPlatform;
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
  passedTestTags?: string[];
  acceptanceObservation?: {
    tests: AcceptanceObservation[];
    oracleHash: string | null;
    environmentHash: string;
  };
  /** The candidate's manifest scripts differ from the confirmed resolved command (DD-14). */
  manifestDrift?: boolean;
  ineligibleAt?: number | null;
  ineligibleReason?: string | null;
  supersededBySpecVersion?: number | null;
}
export type InfraReason =
  | 'checker_executable_missing'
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
  changeAuditVersion?: 1 | 2;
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
  validationBase?: string;
  riskFloor?: RiskTier;
  reviewerFloor?: ReviewerIndependence;
  firstReviewId?: string | null;
  pendingGateCandidateId?: string | null;
  humanRequired: boolean;
  specVersion: number;
  policyVersion: number;
  inputSeq: number;
  stage: 'author_tests' | 'develop' | 'check' | 'review' | 'finalize' | 'done';
  /** Selected QA_Author integration id for AUTHOR_TESTS (R35.3). */
  qaAuthor?: string | null;
  /** Active or completed QA_Author run id. */
  qaRunId?: string | null;
  qaCheck?: { runId: string; candidateId: string };
  /** Project acceptanceTestPaths resolved from base .baton/policy.json (R35.2). */
  acceptanceTestPaths?: string[];
  /** Command used to run authored acceptance tests in offline sandbox for initial-red check. */
  authorTestsCheck?: CheckDefinition | null;
  /** Locked acceptance tests & read-only state for the current specVersion (R35.3, R35.4). */
  authorTestsLock?: AuthorTestsLock | null;
  /** Initial-red verification evidence for the current specVersion (R35.3, R35.4). */
  redTestEvidence?: RedTestEvidence | null;
  candidateId: string | null;
  runId: string | null;
  reviewId: string | null;
  checkIds: string[];
  baselineIds: string[];
  acceptanceReplay?: { candidateId: string; specVersion: number; checkRunIds: string[] };
  baselineCandidateId: string | null;
  reviewWorkspace: string | null;
  snapshotHash: string | null;
  /** HEAD of the task workspace when the review started; a change during review invalidates it. */
  reviewRevision?: string | null;
  /** Explicit manual resumption of an exhausted review. Does not grant automatic retries. */
  manualReviewRetry?: {
    candidateId: string;
    afterRunId: string;
    previousRetries: number;
    runId?: string;
  };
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
  /** Fingerprint of the previous blocking failure for round-2 repair switch detection (R34.5). */
  lastBlockingFingerprint?: string | null;
  /** The review of the current candidate: one series may span a session and a fallback session. */
  series?: ReviewSeries | null;
  failures: {
    at: number;
    stage: string;
    reason: string;
    runId: string | null;
    candidateId?: string;
    failureKind?: FailureKind;
  }[];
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
  /** Computed reviewer independence level (R34.1). */
  independenceLevel?: 'L0' | 'L1' | 'L2' | 'L3';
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
  change_trace?: ChangeLink[];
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
  /** Mandatory 4 anti-sabotage redline verdicts (R34.4). */
  redlines?: {
    id:
      | 'no_scope_creep'
      | 'no_hardcoding_or_fake'
      | 'minimal_diff'
      | 'resource_and_concurrency_safety';
    verdict: 'pass' | 'fail';
    evidence: string;
    file?: string;
    line?: number;
  }[];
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
  /** Computed reviewer independence level (R34.1). */
  independenceLevel?: 'L0' | 'L1' | 'L2' | 'L3';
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
  reportRejected?: boolean;
  formatErrors?: ReviewRoundError[];
  harness?: string;
  purgedAt?: number | null;
  ineligibleAt?: number | null;
  ineligibleReason?: string | null;
  supersededBySpecVersion?: number | null;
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
  ineligibleAt?: number | null;
  ineligibleReason?: string | null;
  supersededBySpecVersion?: number | null;
}

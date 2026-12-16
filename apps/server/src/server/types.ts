import type {
  AcceptanceItem,
  CertificationRole,
  RoleCertification,
  ResolveTarget,
  DependencyPreview,
  RoutingRetry,
  QueueWait,
  Assumption,
  BlindCheckRef,
  Decision,
  DraftAssessment,
  DraftIntent,
  WizardCheckpointRead,
  WizardFirstInput,
  WizardPreparation,
  DraftStartFacts,
  DraftNote,
  DraftSuggestion,
  ImportedDiscussion,
  InferredAnswer,
  Invariant,
  MergeBlock,
  OpenQuestion,
  Phase,
  Pipeline,
  ReviewerIndependence,
  RiskLevel,
  ReportCheck,
  ReportGate,
  ReportReviewSummary,
  ReviewOutput,
  ReportLocator,
  TodayViewControl,
  InspectionFreshness,
  InspectionRecord,
  InspectionId,
  InspectionSelection,
  LinkedRepairInput,
  Status,
  Task,
  TaskFieldSources,
} from '../domain/types.js';
export type Role = 'owner' | 'coordinator' | 'developer' | 'reviewer' | 'memory_reader';
/** Who the credential speaks for (design 1.2, R32.4). */
export type Identity = 'user' | 'coordinator' | 'developer' | 'reviewer' | 'memory_reader';
/** The channel a credential is issued for; fixed at issue time. */
export type ChannelClass = 'local' | 'mcp' | 'agent';
/** The channel of one request, derived by the server from credential and transport, never from params. */
export type Via = 'command_center' | 'cli' | 'mcp' | 'agent';
export interface Principal {
  id: string;
  role: Role;
  projects: string[];
  taskIds?: string[];
  tokenHash: string;
  /**
   * Written by `provision` and the v6 migration. Absent only on in-memory principals built by
   * older callers; `identityOf` and `channelOf` then derive them from `role`.
   */
  identity?: Identity;
  channelClass?: ChannelClass;
  /** Incremented by `credential_reset` (R15.5). */
  generation?: number;
}
/** One authenticated request. */
export interface CallContext {
  principal: Principal;
  via: Via;
}
export interface Project {
  id: string;
  name: string;
  repo: string;
  workflow: Pick<Pipeline, 'developer' | 'reviewers' | 'checks' | 'humanRequired'> & {
    maxInfraRetries?: number;
  };
}
export interface Message {
  id: string;
  projectId: string;
  principalId: string;
  inputId: string;
  text: string;
  hash: string;
  taskId: string | null;
  status: 'pending' | 'delivered' | 'followup';
  reason: string | null;
  reference?: string;
  createdAt: number;
}
export interface ReviewSplitView {
  requestId: string;
  limits: { lines: number; bytes: number };
  revision?: string;
  reason?: 'conditions' | 'protected' | 'busy' | 'owner';
  children?: { id: string; title: string; status: string }[];
}

export interface Relation {
  id: string;
  parentId: string;
  needsDefinition: boolean;
  rework?: { candidateId: string; specVersion: number; resultVersion: string; at: number };
}
export interface MemoryJob {
  id: string;
  projectId: string;
  entryId: string;
  table: 'knowledge' | 'experiences';
  operation: 'correct' | 'deprecate' | 'retire' | 'verify' | 'delete' | 'activate';
  content?: string;
  status: 'pending' | 'done';
  affected: string[];
  createdAt: number;
}
export interface ToolGrant {
  id: string;
  projectId: string;
  roles: Role[];
  command: string[];
  tools: string[];
  envRefs?: string[];
  timeoutMs: number;
}
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
  }
}
/** Response shapes of the HTTP API that the Web console reads (imported as types by `web/`). */
export interface IdentityView {
  id: string;
  role: Role;
  projects: string[];
  identity: Identity;
  channelClass: ChannelClass;
  via: Via;
}
export type ProjectLifecycle = 'importing' | 'active' | 'removing' | 'removed';
export type RepoStatus = 'ok' | 'unavailable';
export interface ProjectView {
  id: string;
  name: string;
  workflow: Project['workflow'];
  lifecycle?: Exclude<ProjectLifecycle, 'removed'>;
  repoStatus?: RepoStatus;
  repoPath?: string | null;
  targetBranch?: string | null;
  addedAt?: number | null;
  inProgressCount?: number;
  needsYouCount?: number;
  notices?: NeedsYouItem[];
  lastSelected?: boolean;
}
export interface NeedsYouItem {
  mergeBlock?: MergeBlock;
  requestId?: string;
  retry?: RoutingRetry;
  itemId: string;
  projectId: string;
  projectName: string;
  taskId: string | null;
  kind: string;
  taskTitle?: string;
  summary: string;
  noticeSummary: string;
  createdAt: number;
  link: string;
}
export interface ResolveRole {
  roleKey: string;
  integrationId: string;
  role: CertificationRole;
  version: string;
  status: RoleCertification['status'];
  reason:
    | 'login'
    | 'quota'
    | 'offline'
    | 'cleanup_unconfirmed'
    | 'busy'
    | 'identity_changed'
    | 'ineligible'
    | 'certification'
    | 'passed';
  canRetry: boolean;
  expectedCertificationRuns: 1;
  mayConsumeModelQuota: true;
}
export interface ResolveAction extends ResolveTarget {
  kind: 'routing' | 'dependency';
  returnId: string;
  version: string;
  path: string;
  candidateId: string | null;
  blockedBy:
    | 'owner_required'
    | 'stop_pending'
    | 'service_draining'
    | 'preview_unavailable'
    | 'certifying'
    | null;
  roles: ResolveRole[];
  canContinueAfterPass: boolean;
  canRetryRouting: boolean;
  queueOnly: boolean;
  dependency: DependencyPreview | null;
}
export interface TaskStopReceipt {
  projectId: string;
  taskId: string;
  version: string;
  operationId: string | null;
  attemptId: string | null;
  status: Status;
  accepted: boolean;
  stopConfirmed: boolean;
  executionHeld: boolean;
  state: 'active' | 'requested' | 'unknown' | 'stopped' | 'inactive';
  canCancel: boolean;
  duplicate: boolean;
}
export interface NeedsYouListView {
  /** Account-wide totals only on the authorized, unfiltered first page. */
  today?: TodayMenuCounts;
  items: NeedsYouItem[];
  nextCursor: string | null;
}
export interface LocalAgentView {
  kind: 'claude' | 'codex' | 'agy';
  path: string;
  binding: string;
}
export interface AgentView {
  activeRuns?: number;
  maxConcurrency?: number;
  routing?: {
    taskId: string;
    phase: Phase;
    rejected: string[];
    missing: string[];
    selected: boolean;
    queueWait?: QueueWait | null;
    quotaResetsAt?: number;
  };
  id: string;
  kind: string;
  version?: string;
  runtimeStatus: 'idle' | 'busy' | 'blocked' | 'quota_limited' | 'offline';
  modelFamily?: string;
  qaWriteScopeCertified: boolean;
  qaAuthor: { status: 'pending' | 'available' | 'quota_limited'; missing: string[] };
  filesystemSandboxCertified: boolean;
  roles: CertificationRole[];
  setupId?: string;
  name?: string;
  status?:
    | 'checking'
    | 'certifying'
    | 'ready'
    | 'connection_failed'
    | 'certification_failed'
    | 'certification_blocked';
  certifications?: Record<Exclude<CertificationRole, 'qa_author'>, RoleCertification> & {
    qa_author?: RoleCertification;
  };
  identity?: {
    changedFrom?: { version: string; fingerprint: string };
    registered: { version: string; fingerprint: string };
    previous?: { version: string; fingerprint: string };
    probed?: { version: string; fingerprint: string };
    observed?: { version: string; fingerprint: string };
    canCheck: boolean;
  };
  canRetryConnection?: boolean;
  reviewCallStoppedReadOnly?: boolean;
  failedStep?: string;
  developer: boolean;
  reviewer: boolean;
  coordinator?: {
    status: 'ready' | 'pending' | 'unavailable';
    reason?: string;
  };
}
export interface TodayTask {
  id: string;
  goal: string;
  phase: Phase;
  status: Status;
  spentMs: number;
  error: string | null;
}
export interface TodayRequest {
  id: string;
  taskId: string;
  question: string;
}
export type TodaySection = 'decisions' | 'acceptance' | 'processing' | 'drafts' | 'saved';
export interface TodayQuery {
  projectId: string;
  section?: TodaySection;
  cursor?: string;
  limit?: number;
}
export interface TodayCounts {
  /** Number of open items, not the number of grouped cards. */
  decisions: number;
  decisionCards: number;
  acceptance: number;
  /** Subset of acceptance. */
  inspections: number;
  processing: number;
  drafts: number;
  saved: number;
}
export interface TodayNeed extends NeedsYouItem {
  view: TodayViewControl;
}
interface TodayRow {
  /** Stable across section changes, scoped to one project. */
  key: string;
  projectId: string;
  title: string;
  summary: string;
  updatedAt: number;
  path: string;
}
export interface TodayDecision extends TodayRow {
  kind: 'decision';
  taskId: string | null;
  requests: TodayNeed[];
}
export interface TodayCandidate extends TodayRow {
  kind: 'candidate';
  taskId: string;
  locator: ReportLocator;
  /** A stale result remains discoverable with an explanation. */
  invalidReason: string | null;
  view: TodayViewControl | null;
}
/** Local owner Web session only. Revision zero denotes an absent first-goal checkpoint. */
export interface WizardFirstBinding {
  expectedRevision: number;
  preparationDigest: string;
}
/** First-run trials bind the exact detected commands and proposal the owner reviewed. */
export interface WizardFirstTrial {
  projectId: string;
  wizard: WizardFirstBinding & { proposalId: string };
  items: { key: string; command: string }[];
}
export type WizardFirstCommand = {
  projectId: string;
  idempotencyKey: string;
} & (
  | { action: 'save' | 'skip'; expectedRevision: number; input: WizardFirstInput }
  | ({ action: 'activate' | 'continue' } & WizardFirstBinding)
);
export interface WizardFirstReceipt {
  projectId: string;
  revision: number;
  duplicate: boolean;
}
export interface WizardFirstCapabilities {
  canFill: boolean;
  canChooseChanges: boolean;
  canInspect: boolean;
  canStart: boolean;
}
export interface WizardFirstView extends WizardFirstCapabilities {
  version: 1;
  projectId: string;
  saved: WizardCheckpointRead;
  preparation: WizardPreparation | null;
  /** Only present after the server resolves the original target with current access. */
  handoff: DraftHandoff | null;
}

export type InspectionSources = {
  projectId: string;
  available: boolean;
  reason: string | null;
  branches: string[];
  defaultBase: string | null;
  selectionEnabled: boolean;
  repairEnabled: boolean;
};
export type PrepareInspection = InspectionSelection & { projectId: string; idempotencyKey: string };
/** Optional continuation for a goal already handed to the changes picker. */
export type WizardFirstInspection = PrepareInspection & { wizard: WizardFirstBinding };
export type WizardFirstRepair = LinkedRepairInput & { wizard: WizardFirstBinding };
export type ConfirmInspection = {
  projectId: string;
  inspectionId: InspectionId;
  version: number;
  snapshotDigest: string;
  idempotencyKey: string;
};
export type InspectionView = Omit<InspectionRecord, 'actor'> & {
  readOnly: true;
  freshness: InspectionFreshness;
  execution: 'pending' | 'running' | 'unknown' | null;
  stopRequested: boolean;
  canStart: boolean;
  canCancel: boolean;
  canRepair: boolean;
  repairReason?: string | null;
  canDeliver: false;
};
export interface InspectionReceipt {
  command: 'prepare' | 'start' | 'cancel';
  inspectionId: InspectionId;
  projectId: string;
  version: number;
  operationId: string | null;
  duplicate: boolean;
}
export interface TodayInspection extends TodayRow {
  kind: 'inspection';
  taskId: string | null;
  inspectionId: string;
  reportVersion: string;
  view: TodayViewControl;
}
export interface TaskStageProgress {
  summary: string;
  /** Set when this step is more specific than the controller phase. */
  phase?: TaskJournalEntry['phase'];
  startedAt?: number;
  deadline?: number;
  failure?: boolean;
}
/** Localized, display-only facts. Never includes raw agent messages or command lines. */
export interface TaskJournalEntry {
  id: string;
  phase: Phase | 'DRAFT' | 'QUEUE' | 'BASELINE' | 'ACCEPTANCE' | 'DELIVERY';
  at: number;
  actor: string;
  source:
    | 'system'
    | 'decision'
    | 'execution'
    | 'tool'
    | 'check'
    | 'review'
    | 'checkpoint'
    | 'delivery';
  tone: 'neutral' | 'info' | 'ok' | 'warn' | 'danger';
  label: string;
  details?: string[];
  target?:
    | 'contract'
    | 'routing'
    | 'checkpoints'
    | 'workspace'
    | 'checks'
    | 'review'
    | 'acceptance'
    | 'delivery'
    | 'diff';
  candidateId?: string;
  specVersion: number;
}
export interface TaskVerification {
  candidateId: string | null;
  specVersion: number;
  gates?: Pick<ReportGate, 'gateLevel' | 'status'>[];
  checks: { label: string; status: ReportCheck['status'] }[];
  baseline: { label: string; status: ReportCheck['status'] }[];
  review: Pick<ReportReviewSummary, 'required' | 'actual'> & {
    expected: number;
    reports: {
      id: string;
      independent: boolean;
      level: 'L0' | ReviewerIndependence | null;
      verdict: ReviewOutput['verdict'];
    }[];
  };
  acceptance: {
    id: string;
    basis: 'execution' | 'review' | 'manual' | 'unknown';
    status: 'pass' | 'fail' | 'unknown';
  }[];
}
/** Current execution policy only. No grant, answer, or permission to resume. */
export interface TaskAuthorizationCheck {
  requestId: string;
  policyVersion: number | null;
  launch: boolean;
  deliver: boolean;
  workspace: boolean;
  allowed: boolean;
}
export interface TodayProcessing extends TodayRow {
  kind: 'processing';
  taskId: string;
  status: Status;
  phase: Phase;
  stopPending: boolean;
  canCancel: boolean;
  mergeEntryId: string | null;
}
export interface TodayDraft extends TodayRow {
  kind: 'draft';
  taskId: string;
}
export type TodayResult = TodayCandidate | TodayInspection;
export interface TodayRows {
  decisions: TodayDecision[];
  acceptance: TodayResult[];
  processing: TodayProcessing[];
  drafts: TodayDraft[];
  saved: TodayResult[];
}
export type TodayItem = TodayRows[TodaySection][number];
export interface TodayPage<T extends TodayItem> {
  items: T[];
  nextCursor: string | null;
}
export interface TodayProjection {
  projectId: string;
  snapshotId: string;
  counts: TodayCounts;
  sections: { [K in TodaySection]?: TodayPage<TodayRows[K][number]> };
}
export interface TodayProjectCounts {
  projectId: string;
  counts: TodayCounts;
  snapshotId: string;
}
export interface TodayMenuCounts {
  scope: 'account';
  projects: TodayProjectCounts[];
  decisions: number;
  acceptance: number;
}
export interface TodayMenubarStatus {
  running: boolean;
  activeRuns: number;
  draining: boolean;
  needsYou: number | null;
  awaitingAcceptance: number | null;
  today: TodayMenuCounts | null;
}
export interface TodayNoticeTarget {
  kind: 'candidate' | 'inspection';
  projectId: string;
  taskId: string | null;
  itemId: string;
  resultVersion: string;
  reportVersion: string;
  path: string;
}
export interface TodayView {
  /** Absent on older servers. Missing data must not be reported as an empty inbox. */
  projection?: TodayProjection;
  /** Local calendar day, scoped to the tasks visible to the caller. */
  summary?: { delivered: number; interventions: number };
  mergeQueue?: { taskId: string; state: string }[];
  tasks: TodayTask[];
  requests: TodayRequest[];
}
export interface SubmitParams {
  projectId: string;
  goal: string;
  scope: string;
  acceptance: string[];
  start: boolean;
  inputId: string;
}

// v0.8 Policy Banner API types (Task 37.1, R33.1～R33.2).
export interface PolicyStatusView {
  projectId: string;
  mismatch: boolean;
  trustedHash: string | null;
  currentHash: string | null;
  baseBranch: string | null;
  baseCommit: string | null;
  diff: string | null;
  currentPolicy: Record<string, unknown> | null;
  trustedPolicy: Record<string, unknown> | null;
  updatedAt: number | null;
  error?: string | null;
}
export interface PolicyTrustParams {
  projectId: string;
  policyHash: string;
}
export interface PolicyTrustResult {
  trusted: true;
  snapshotId: string;
  projectId: string;
  policyHash: string;
  baseBranch: string;
  baseCommit: string;
  trustedAt: number;
}

// Step 3 Draft View & Contract Formation API types (Tasks 18.1, 23, 29.2, 37.4).
export interface StartAvailabilityReason {
  code: string;
  text: string;
  link?: string;
}
export interface StartAvailabilityMode {
  available: boolean;
  reasons: StartAvailabilityReason[];
}
export interface StartAvailabilityView {
  confirm: StartAvailabilityMode;
  defaults: StartAvailabilityMode;
}
export interface CoordinatorToolCallView {
  tool: string;
  target?: string;
  status?: 'running' | 'ok' | 'error';
  at?: number;
}
export interface CoordinatorProgressView {
  status: 'idle' | 'running' | 'ok' | 'unavailable' | 'budget_exceeded';
  toolCalls: CoordinatorToolCallView[];
  thinkingSummary?: string | null;
  unavailableReason?: string | null;
  budgetExceeded?: boolean;
}
export interface DraftMessageView {
  seq: number;
  author: string;
  text: string;
  at: number;
}
export interface IntegrationModelOption {
  id: string;
  label?: string;
  source?: string;
}
export interface IntegrationModelsView {
  integrationId: string;
  kind: string;
  version: string;
  modelFamily: string;
  certifiedDeveloper: boolean;
  quotaState: 'ok' | 'limited' | 'unknown';
  models: IntegrationModelOption[];
  customModelAllowed: boolean;
}
export interface DraftHandoff {
  projectId: string;
  taskId: string;
  state: Status;
  revision: string;
  shortId: string;
  path: string;
}
export interface DraftCard {
  handoff: DraftHandoff;
  projectName: string;
  title: string;
  acceptance: string[];
}
export interface DraftProgress {
  progress?: TaskStageProgress;
  handoff: DraftHandoff;
  needsYou: boolean;
  summary: { acceptanceCount: number; scopePathCount: number | null };
}
export type DraftStatusRequest = { projectId: string } & (
  | { taskId: string }
  | { inputId: string; source: 'proposal' | 'quick' }
);
export type DraftStatusReply =
  | ({ found: true } & DraftProgress)
  | { found: false; pending: boolean };
export interface DraftWriteBinding {
  projectId: string;
  taskId: string;
  expectedRevision: string;
  idempotencyKey: string;
}
export interface DraftWriteReceipt {
  taskId: string;
  accepted: true;
  duplicate: boolean;
}
export interface DraftPrefillTakeRequest {
  projectId: string;
  marker: string;
}
export interface DraftResolveRequest {
  projectId: string;
  taskId: string;
  revision: string;
}
export interface DraftLookupRequest {
  projectId: string;
  shortId: string;
}
export interface DraftLookupReply {
  matches: DraftProgress[];
}
export interface DraftPrefill {
  projectId: string;
  inputId: string;
  intent: 'complete';
  goal: string;
  attachments?: { name: string; text: string }[];
}
export interface DraftExchangeRequest {
  protocolVersion: 2;
  draftPrefillVersion: 1;
  prefill: DraftPrefill;
}
export interface DraftCapabilities {
  draftPrefillVersion: 1;
  draftIntents: DraftIntent[];
}
export type AttemptBudgetView = ReturnType<
  typeof import('../domain/attempt-budget.js').attemptBudget
>;
export interface DraftView extends Partial<DraftAssessment> {
  attemptBudget?: AttemptBudgetView;
  /** Present only for linked drafts. A null reason allows explicit confirmation. */
  repairReason?: string | null;
  revision?: string;
  handoff?: DraftHandoff;
  startFacts?: DraftStartFacts;
  task: Task;
  fieldSources: TaskFieldSources;
  modifiedFields: string[];
  suggestions: DraftSuggestion[];
  openQuestion: OpenQuestion | null;
  openQuestions: OpenQuestion[];
  inferredAnswer: InferredAnswer | null;
  assumptions: Assumption[];
  notes: DraftNote[];
  decisions: Decision[];
  rejectedAlternatives: Decision[];
  importedDiscussion: ImportedDiscussion | null;
  importedDiscussions: ImportedDiscussion[];
  coordinatorProgress: CoordinatorProgressView;
  developerPreference: { integrationId: string; model?: string | null } | null;
  startAvailability: StartAvailabilityView;
  messages: DraftMessageView[];
  riskLevel: RiskLevel;
  invariants: Invariant[];
  acceptanceItems: AcceptanceItem[];
  interfaceSignatures: string[];
  blindChecks?: BlindCheckRef[];
  minReviewerIndependence: ReviewerIndependence;
}
export interface LocalSessionSummary {
  sessionRef: string;
  harness: string;
  title: string;
  cwd: string;
  updatedAt: number;
  sizeBytes?: number;
}
export interface TasksEventsView {
  events: Array<{ cursor: number; kind: string; [key: string]: unknown }>;
  nextCursor: number;
}

// v0.8 M-C Host-external Blind Check API types (Task 39.3, R35.1, R35.5, R35.6).
export interface BlindCheckEligibilityView {
  projectId: string;
  allowed: boolean;
  code?:
    | 'risk_level_not_high'
    | 'no_candidate_developer_harnesses'
    | 'uncertified_developer_sandbox'
    | 'invalid_blind_check_ref';
  error?: string;
  certifiedHarnesses: string[];
  uncertifiedHarnesses: Array<{ id: string; kind?: string; version?: string; missing: string[] }>;
}
export interface BlindCheckListView {
  projectId: string;
  refs: BlindCheckRef[];
}
export interface BlindCheckRegisterResult {
  projectId: string;
  ref: BlindCheckRef;
}
export interface BlindCheckValidateResult extends BlindCheckEligibilityView {
  valid: boolean;
  refs: BlindCheckRef[];
  missingRefs?: string[];
  hashMismatchRefs?: string[];
}
export interface BlindCheckBindResult {
  bound: true;
  taskId: string;
  blindChecks: BlindCheckRef[];
}

import { harnessPython } from '../domain/harness-python.js';
import { adjudicate, auditTargets } from '../store/delivery-audits.js';
import {
  affectedCompletions,
  reassessCompletion,
  upgradeHistory,
} from '../workflow/gate-upgrade.js';
import { deliveryPacket } from './delivery-observe.js';
import { receiveDelivery, deliveryStream } from '../store/delivery-signals.js';
import { addProject, ImportError, readRepoSetup } from '../projects/repo.js';
import { defaultGitProbeRunner } from '../projects/projects.js';
import { refreshRules } from '../projects/rules.js';
import { ImportWizard, WizardError, type CertifyFn } from '../projects/wizard.js';
import { RecentSessions } from '../projects/recent-sessions.js';
import { markImported } from '../projects/recent.js';
import { FolderPicker } from '../projects/picker.js';
import {
  agentGate,
  discover,
  readHarnessVersion,
  type DiscoveredHarness,
} from '../projects/discover.js';
import { runEventsPath } from '../coordinator/progress.js';
import { DraftInvestigations } from '../coordinator/queue.js';
import { writeImportRecord } from '../coordinator/records.js';
import { killGroup } from '../coordinator/invoke.js';
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { Store } from '../store/store.js';
import { listGateCheckResults } from '../store/v08.js';
import { taskExecution } from '../core/execution-view.js';
import {
  enableOperations,
  outstanding,
  intentOf,
  reconcileOperations,
} from '../core/operations.js';
import { Core } from '../core/core.js';
import {
  Conflict,
  type InspectionProvider,
  terminal,
  type Approval,
  type Attempt,
  type Task,
  type Candidate,
  type CheckRun,
  type Decision,
  type InputRequest,
  type Policy,
  type Pipeline,
  type Review,
  type Finding,
} from '../domain/types.js';
import { Integrations, IntegrationError } from '../agents/integrations.js';
import { certifyAcp } from '../workflow/acp-certification.js';
import { Registry } from '../agents/registry.js';
import { CheckSets, checkSetState, checkSetGate } from '../checks/sets.js';
import { CheckTrials, type TrialOptions } from '../checks/trial.js';
import { DependencyCaches, type DependencyCachesOptions } from '../checks/deps.js';
import type { Integration } from '../domain/types.js';
import { fleetAgents, discoverLocalAgents, registerBuiltin } from './fleet.js';
import { recoveryHandlers } from './resolve-action.js';
import { bindRecovery } from './recovery-bridge.js';
import { bindInspections, guardInspectionTarget } from './inspections.js';
import { withFirstGoal } from './wizard-first-handlers.js';
import { createInspectionProvider } from '../workflow/inspection.js';
import { cancelInspection } from '../store/inspections.js';
import { recoveryInFlight } from '../store/recovery.js';
import { taskStopReceipt } from './task-stop.js';
import { checkHandlers } from './check-handlers.js';
import { hash } from '../domain/hash.js';
import { sameReport } from '../domain/report-version.js';
import { projectToday, todayNotice } from './today.js';
import { applyTodayChange, paginateToday, todayMenuCounts } from './today-shared.js';
import { tr } from '../domain/i18n.js';
import { prepareRepairWorkspace } from '../workspace/repair-workspace.js';
import { sandboxSelftestHandoff } from '../workspace/selftest.js';
import { prepareDeveloperWorkspace, reserveTaskWorkspace } from '../workspace/task-workspace.js';
import { taskBranch } from '../domain/task-names.js';
import { Workspaces, changedTreePaths, git } from '../workspace/workspace.js';
import {
  draftHandoff,
  readDraftImport,
  draftShortId,
  draftRevision,
  requireDraftReadiness,
  type DraftAvailability,
  draftStartFacts,
  staleDraft,
  writeDraftOnce,
} from './draft-handoff.js';
import { DraftPrefills, isQuickInput } from './draft-prefill.js';
import { Contexts } from '../knowledge/context.js';
import { Workflow } from '../workflow/workflow.js';
import { ContractBuilder, ContractError, nextBlockingQuestion } from '../workflow/contract.js';
import { Revisions, RevisionError, applyRevision } from '../workflow/revision.js';
import { ProposeError, proposeTask, redactText } from '../workflow/propose.js';
import {
  SuggestionError,
  acceptSuggestion,
  appendDraftMessage,
  closeDraftSession,
  confirmInferredAnswer,
  listDraftMessages,
} from '../coordinator/index.js';
import type { DriverFactory } from '../agents/types.js';
import {
  ApiError,
  type Principal,
  type DraftCard,
  type DraftProgress,
  type DraftStatusReply,
  type Project,
  type Message,
  type Relation,
  type ToolGrant,
  type MemoryJob,
  type TodayView,
  type Via,
} from './types.js';
import {
  hasProjectAccess,
  projectAccess,
  manage,
  owner,
  issueProjectMcpCredentials,
  revokeProjectCredentials,
} from './auth.js';
import { resetLocalCredential, type KeychainBackend } from './access.js';
import { redact } from './redact.js';
import { expiredNeedTarget, handleNeedsYouList, resolveNeed, visibleNeeds } from './needs-you.js';
import { tasksList, type StatusFilter } from './task-list.js';
import {
  Notifier,
  getNotificationRules,
  listNotices,
  setNotificationRule,
  type NotificationCategory,
  type NotifyEventInput,
} from './notify.js';
import { buildReport, collectReportFacts } from '../workflow/report.js';
import {
  ProjectBusyError,
  checkRepoAvailability,
  readAllProjectRows,
  finalizeRemovingProject,
  isProjectSchedulable,
  listProjects,
  previewProjectRemove,
  readProjectRow,
  removeProject,
  selectProject,
  type GitProbeRunner,
} from '../projects/projects.js';
import {
  ANSWER_METHODS,
  MEMORY_READER_ALLOWED,
  channelOf,
  defaultVia,
  identityOf,
  isCommandCenterUser,
  isLocal,
  requireAnswerer,
  requireHighRisk,
  requireMemoryReader,
  requireProposeAllowed,
} from './permissions.js';
import { getPolicyStatus, trustBasePolicy } from './policy.js';
import {
  checkBlindCheckHardGate,
  deleteBlindCheck,
  listBlindChecks,
  registerBlindCheck,
  validateBlindCheckBinding,
  type BlindCheckDefinition,
} from '../checks/blind.js';
import { issueWaiverDecision } from '../gate/triage.js';
import {
  circuitBreakAbandon,
  circuitBreakExtend,
  circuitBreakHandoff,
} from '../workflow/circuit-breaker.js';
import { rejectScopeViolation } from '../workflow/contract.js';
import { createSequentialMission } from '../workflow/mission.js';
import {
  cancelMergeEntry,
  enqueueMerge,
  listMergeQueue,
  processMergeEntry,
  recoverMergeEntry,
  redirectMergeBranch,
  revertMergeEntry,
  tickProjectMergeQueue,
} from '../workflow/merge.js';
import { reportActions, requireReportAction } from '../workflow/report-actions.js';
import { attemptBudget } from '../domain/attempt-budget.js';
import { extendAttempt, extensionOffer } from './attempt-extension.js';
import { retryReview, reviewRetryView } from './review-retry.js';
import { taskProgress, taskActivity } from './task-progress.js';
import { taskJournal } from './task-journal.js';
import { taskAuthorizationCheck, taskEvidence } from './task-verification.js';
import { reviewTimeoutRetries } from './review-timeout.js';
import { reviewSplitView, sizeBlock, splitReview } from './review-split.js';
import { prepareTaskRework } from '../workflow/rework.js';
import { MessageEdits } from './message-edits.js';
import { checkpointRollback, diffCheckpoints, listCheckpoints } from '../workspace/checkpoints.js';
import { Scheduler } from '../workflow/scheduler.js';
import { routeBlock } from '../workflow/router.js';
import { previewRouting } from '../workflow/routing-facts.js';
import { blockRouting, DispatchCommitError } from '../workflow/dispatch.js';
import { decodeFeedEvent, parseMergeRecovery } from './schemas.js';
import { MemoryAdmin, retention } from './memory.js';
import { parseStatsRange, statsExport } from '../workflow/metrics.js';
import {
  effectiveSameSourceSetting,
  setReviewSetting,
  type LocalReviewVia,
} from '../workflow/review-settings.js';
import { prepareMigrationRollback } from '../store/rollback.js';
import {
  createPurgeJob,
  retentionDays,
  retentionDue,
  retentionState,
  runPurge,
  runRetention,
  setRetention,
  type PurgeJob,
  type RetentionCategory,
} from '../store/retention.js';

const MAX_EVIDENCE_CHARS = 16384;
const MAX_CHECK_STREAM_BYTES = 4096;

function readTailSafe(filePath: string | undefined, fallback: string, maxBytes: number): string {
  if (filePath && filePath.trim()) {
    try {
      const fd = openSync(filePath, 'r');
      try {
        const st = fstatSync(fd);
        if (st.isFile()) {
          const size = st.size;
          if (size === 0) return '';
          const readLen = Math.min(size, maxBytes);
          const offset = Math.max(0, size - readLen);
          const buf = Buffer.alloc(readLen);
          const n = readSync(fd, buf, 0, readLen, offset);
          const chunk = buf.subarray(0, n).toString('utf8');
          return offset > 0 ? `... (showing last ${n} of ${size} bytes)\n${chunk}` : chunk;
        }
      } finally {
        closeSync(fd);
      }
    } catch {
      // Fall back to inline check stdout/stderr when log file is missing or unreadable.
    }
  }
  if (!fallback) return '';
  if (fallback.length <= maxBytes) return fallback;
  return `... (showing last ${maxBytes} of ${fallback.length} chars)\n${fallback.slice(-maxBytes)}`;
}

function latestDisplaySummary(directory: string, taskId: string, round: number): string | null {
  const tail = readTailSafe(runEventsPath(directory, taskId, round), '', 65536);
  for (const line of tail.split('\n').reverse()) {
    if (!line.includes('"thinking_summary"')) continue;
    try {
      const entry = JSON.parse(line);
      if (
        entry.kind === 'thinking_summary' &&
        entry.taskId === taskId &&
        entry.round === round &&
        entry.displayable === true &&
        typeof entry.text === 'string'
      )
        return entry.text.slice(0, 4000);
    } catch {
      // A bounded tail can start or end in the middle of a record.
    }
  }
  return null;
}

function sanitizeEvidence(raw: string, maxChars = MAX_EVIDENCE_CHARS): string {
  const clean = redact(redactText(raw));
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 20)}\n... [truncated]`;
}

const text = (value: unknown, label: string, max = 100000) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    throw new ApiError(400, label + ' required');
  return value;
};
export const mcpMethods = [
  'projects_list',
  'agents_list',
  'tasks_submit',
  'tasks_list',
  'tasks_get',
  'tasks_events',
  'tasks_cancel',
  'tasks_answer',
  'baton_propose_task',
  'baton_task_status',
  'baton_draft_card',
  'messages_send',
  'messages_list',
  'messages_route',
  'context_bind',
  'context_get',
  'memory_search',
  'memory_get',
  'decisions_search',
  'tasks_history',
  'memory_propose',
  'external_tools_list',
  'external_tools_call',
] as const;

const boundDraftWrites = new Set([
  'draft_edit',
  'tasks_define',
  'draft_answer',
  'draft_inferred_confirm',
  'draft_suggestion_accept',
  'draft_invariant_confirm',
  'draft_developer_preference_set',
  'draft_message_send',
  'tasks_draft_start',
]);

function requireCookieSession(key?: string) {
  if (!key) throw new ApiError(403, 'command center session required', 'channel_not_allowed');
  return key;
}
export interface RpcContext {
  cookieSession?: string;
  principal: Principal;
  via: Via;
  method: string;
}
export type RpcHandler = (ctx: RpcContext, args: Record<string, any>) => unknown;
export type RpcHandlerMap = Record<string, RpcHandler>;

export interface AppOptions {
  /** Defaults to the fixed-commit workflow. Explicit null keeps admission closed. */
  inspections?: InspectionProvider | null;
  observationClock?: () => number;
  auditDraw?: () => number;
  workflowClock?: () => number;
  recentSessions?: RecentSessions;
  folderPicker?: FolderPicker;
  /** Optional keychain adapter for local credential reset (injectable in tests). */
  keychain?: KeychainBackend;
  /** Optional read-only git probe runner for repo availability and removal previews (injectable in tests). */
  gitRunner?: GitProbeRunner;
  /** Trial runner options, including the confirm-on-pass completion hook (injectable in tests). */
  trialOptions?: TrialOptions;
  /** Dependency build options, including the fake build runner (injectable in tests). */
  cacheOptions?: DependencyCachesOptions;
  /** Harness certification runner; defaults to the isolated ACP/builtin probe. */
  certify?: CertifyFn;
  /** Harness discovery; defaults to PATH plus homebrew dirs with `--version` probes. */
  discover?: (registry: Registry) => Promise<DiscoveredHarness[]>;
  /** Per-project MCP credential issuer; defaults to writing coordinator/user token files. */
  issueCredentials?: (directory: string, projectId: string) => void;
}

export const SERVICE_FEED_SCOPE = '__service__';

const AUTO_NOTIFY_EVENT_KINDS = new Set([
  'input.requested',
  'scope_violation',
  'merge_blocked',
  'merge_conflict',
  'merge_waiting_clean_worktree',
  'commit_message.wait',
  'circuit_broken',
  'predecessor_terminated',
  'acceptance.required',
  'project.repo_unavailable',
  'task.done',
  'task.completed',
  'task.failed',
  'merge.merged',
  'merge.failed',
  'push.failed',
]);

export class App {
  readonly investigations: DraftInvestigations;
  readonly flow: Workflow;
  private readonly edits: MessageEdits;
  readonly contracts: ContractBuilder;
  readonly revisions: Revisions;
  readonly memories: MemoryAdmin;
  readonly recentSessions: RecentSessions;
  readonly draftPrefills = new DraftPrefills();
  readonly folderPicker: FolderPicker;
  readonly integrations: Integrations;
  readonly checks: CheckSets;
  readonly trials: CheckTrials;
  readonly caches: DependencyCaches;
  private readonly recovery: ReturnType<typeof bindRecovery>;
  private readonly inspections: ReturnType<typeof bindInspections>;
  readonly wizard: ImportWizard;
  readonly notifier: Notifier;
  private readonly observationClock: () => number;
  private nextManifestCheck = Date.now() + 60_000;
  private nextRevisionTimeoutCheck = Date.now() + 10_000;
  private nextNoticeTimeoutCheck = Date.now() + 5_000;
  private nextMergeRecheck = 0;
  private watching: Promise<void> | null = null;
  private readonly handlers = new Map<string, RpcHandler>();
  private readonly credentialResetListeners = new Set<(principalId: string) => void>();
  private readonly stopListeners = new Set<() => void>();
  private readonly keychain?: KeychainBackend;
  private readonly gitRunner?: GitProbeRunner;
  /** While draining, the scheduler only advances runs that already exist; nothing new is launched. */
  draining = false;
  constructor(
    readonly store: Store,
    readonly directory: string,
    readonly drivers: DriverFactory,
    options: AppOptions = {},
  ) {
    this.edits = new MessageEdits(store, () => this.collectReceipts());
    enableOperations(store, new URL('../workflow/operation-worker.js', import.meta.url), (ticket) =>
      sandboxSelftestHandoff(directory, ticket),
    );
    this.investigations = new DraftInvestigations(store, directory);
    this.recentSessions = options.recentSessions ?? new RecentSessions();
    this.folderPicker = options.folderPicker ?? new FolderPicker(killGroup, redact);
    this.integrations = new Integrations(
      new Registry(store),
      directory,
      certifyAcp,
      () => this.draining,
      (binary) => readHarnessVersion(binary, killGroup),
    );
    this.keychain = options.keychain;
    this.observationClock = options.observationClock ?? Date.now;
    this.gitRunner = options.gitRunner;
    this.flow = new Workflow(
      store,
      drivers,
      resolve(directory, 'artifacts'),
      options.workflowClock,
      options.auditDraw,
      true,
      this.revisionStopped,
    );
    this.contracts = new ContractBuilder(store, resolve(directory, 'artifacts'));
    this.revisions = new Revisions(store);
    this.memories = new MemoryAdmin(store, directory, drivers);
    this.checks = new CheckSets(store, {
      trialTimeoutFile: resolve(directory, 'trial-timeouts.json'),
      harnessExecutables: () =>
        store
          .all<Integration>('integrations')
          .flatMap((i) => [i.command[0], basename(i.command[0])]),
    });
    this.trials = new CheckTrials(store, {
      ...options.trialOptions,
      onItemCompleted: (job) => {
        this.wizard.onTrialProgress(job);
        options.trialOptions?.onItemCompleted?.(job);
      },
      onJobCompleted: (job) => {
        this.wizard.onTrialCompleted(job);
        options.trialOptions?.onJobCompleted?.(job);
      },
    });
    this.caches = new DependencyCaches(store, directory, options.cacheOptions);
    this.wizard = new ImportWizard(store, {
      checks: this.checks,
      trials: this.trials,
      caches: this.caches,
      directory,
      gitRunner: options.gitRunner,
      draining: () => this.draining,
      discover: options.discover ?? ((registry) => discover(registry, killGroup)),
      certify: options.certify ?? certifyAcp,
      issueCredentials:
        options.issueCredentials ??
        ((dir, projectId) => issueProjectMcpCredentials(dir, projectId)),
    });
    this.notifier = new Notifier(store, () => this.flow.now(), todayNotice);
    this.recovery = bindRecovery(this, (user, taskId, requestId) =>
      this.resumeTask(user, taskId, requestId),
    );
    this.caches.onReady(({ projectId, lockfileHash, jobId }) =>
      this.recovery.ready(projectId, lockfileHash, jobId),
    );
    const { inspections = createInspectionProvider(store, directory, drivers) } = options;
    this.inspections = bindInspections(this, inspections ?? undefined);
    this.registerAll(
      withFirstGoal(this, this.inspections.handlers, (task, principal) => {
        const gates = this.startGates(task.projectId, task, principal);
        return {
          task,
          handoff: draftHandoff(this.store, task, gates.facts),
          facts: gates.facts,
          repairReason: gates.repairReason,
          availability: this.contracts.availability(task.id, gates),
        };
      }),
    );
    this.registerAll(checkHandlers(this));
    this.registerAll(this.systemHandlers());
    this.registerAll(this.projectHandlers());
    this.registerAll(this.taskHandlers());
    this.registerAll(recoveryHandlers(this, this.recovery.workflow));
    this.registerAll(this.contractRevisionHandlers());
    this.registerAll(this.messageHandlers());
    this.registerAll(this.contextHandlers());
    this.registerAll(this.memoryHandlers());
    this.registerAll(this.externalToolHandlers());
  }
  /** Registers one RPC handler; duplicate names throw to surface domain registration conflicts early. */
  register(method: string, handler: RpcHandler) {
    if (this.handlers.has(method)) throw new Error(`duplicate RPC handler: ${method}`);
    this.handlers.set(method, handler);
    return this;
  }
  /** Registers a domain map of RPC handlers. */
  registerAll(handlers: RpcHandlerMap) {
    for (const [method, handler] of Object.entries(handlers)) this.register(method, handler);
    return this;
  }
  /** Registered RPC method names. */
  registeredMethods(): string[] {
    return [...this.handlers.keys()];
  }
  /** Subscribes to credential resets so HTTP sessions and open codes are cleared immediately (R15.5). */
  onCredentialReset(listener: (principalId: string) => void): () => void {
    this.credentialResetListeners.add(listener);
    return () => this.credentialResetListeners.delete(listener);
  }
  /** Subscribes to in-band stop requests (e.g. `migration_rollback_prepare` after issuing a ticket). */
  onStopRequested(listener: () => void): () => void {
    this.stopListeners.add(listener);
    return () => this.stopListeners.delete(listener);
  }
  task(p: Principal, id: string) {
    const t = this.store.get<Task>('tasks', id);
    if (!t || !hasProjectAccess(p, t.projectId) || (p.taskIds && !p.taskIds.includes(id)))
      throw new ApiError(403, 'task access denied');
    return t;
  }
  private projectRow(p: Principal, id: string) {
    projectAccess(p, id);
    const row = readProjectRow(this.store, id);
    if (!row || row.lifecycle === 'removed') throw new ApiError(404, 'project missing');
    return row;
  }
  project(p: Principal, id: string) {
    this.projectRow(p, id);
    return this.store.get<Project>('projects', id)!;
  }
  /** Tasks and background project jobs whose execution has not been confirmed stopped. */
  private activeTaskExecutions() {
    const owned = new Set(
      (this.store.db.prepare('SELECT task_id FROM ownership').all() as { task_id: string }[]).map(
        (r) => r.task_id,
      ),
    );
    return this.store
      .all<Task>('tasks')
      .filter((t) => t.activeRun || owned.has(t.id))
      .map((t) => ({ id: t.id, projectId: t.projectId, runId: t.activeRun }));
  }
  activeExecutions() {
    return [
      ...this.activeTaskExecutions(),
      ...outstanding(this.store).map((row) => ({
        id: row.owner,
        projectId: intentOf(row).projectId,
        runId: row.id,
      })),
      ...this.investigations.activeExecutions(),
      ...this.integrations
        .activeJobs()
        .map((id) => ({ id: 'acp:' + id, projectId: '', runId: null })),
      ...this.trials.activeJobs().map((j) => ({
        id: 'trial:' + j.id,
        projectId: j.projectId,
        runId: null,
      })),
      ...this.caches.activeBuilds().map((b) => ({
        id: 'deps:' + b.jobId,
        projectId: b.projectId,
        runId: null,
      })),
      ...this.wizard.activeJobs(),
    ];
  }
  /** Requests cancellation of every active execution; failures leave the execution counted as active. */
  cancelActiveExecutions() {
    const failures: { taskId: string; reason: string }[] = [];
    for (const e of this.activeTaskExecutions())
      try {
        this.withCore(
          e.projectId,
          (c) => {
            c.cancel(e.id);
            if (e.runId) c.step(e.runId);
          },
          e.runId,
        );
      } catch (error) {
        failures.push({
          taskId: e.id,
          reason: error instanceof Error ? error.message : 'cancel failed',
        });
      }
    for (const row of outstanding(this.store)) {
      if (row.inspection_id) {
        try {
          cancelInspection(this.store, row.inspection_id, 'service_stop');
        } catch {
          failures.push({ taskId: row.owner, reason: 'inspection stop not confirmed' });
        }
        continue;
      }
      const i = intentOf(row);
      if (!i.entryId) this.withCore(i.projectId, (c) => c.cancel(i.taskId));
    }
    this.investigations.cancelAll();
    this.integrations.cancelAll();
    this.wizard.cancelAll();
    failures.push(...this.trials.cancelAll(), ...this.caches.cancelAll());
    return failures;
  }
  /** Counts for `baton status`, limited to the principal's projects. */
  summary(p: Principal) {
    const tasks = this.store
      .all<Task>('tasks')
      .filter((t) => hasProjectAccess(p, t.projectId) && !terminal.has(t.status));
    const open = new Set(tasks.map((t) => t.id));
    return {
      projects: this.store.all<Project>('projects').filter((r) => hasProjectAccess(p, r.id)).length,
      openTasks: tasks.length,
      waitingQuestions: this.store
        .all<InputRequest>('requests')
        .filter((r) => open.has(r.taskId) && r.status === 'open').length,
      activeExecutions: this.activeExecutions().filter((e) => hasProjectAccess(p, e.projectId))
        .length,
    };
  }
  private readonly revisionStopped: NonNullable<Core['onRevisionStopConfirmed']> = (
    t,
    revId,
    path,
  ) => {
    const rev = this.revisions.openForTask(t.id);
    if (rev) {
      applyRevision(
        this.store,
        revId,
        {
          by: rev.confirmedBy ?? 'user',
          via: rev.confirmedVia ?? 'command_center',
        },
        path,
        Date.now(),
      );
    }
  };
  withCore<T>(projectId: string, fn: (c: Core) => T, runId?: string | null) {
    const project = this.store.get<Project>('projects', projectId);
    if (!project) throw new ApiError(404, 'project missing');
    // Imported projects have no default developer. Preparing the worktree, recording a
    // routing blocker and reading/pausing a task must all work before dispatch. Workflow
    // binds new launches to the scheduler allocation. Stop operations use the actual run.
    let d: ReturnType<DriverFactory> | undefined;
    const driver = () => {
      if (d) return d;
      const id =
        runId === undefined
          ? project.workflow.developer
          : runId && this.store.get<Attempt>('attempts', runId)?.driver.name;
      if (!id) throw new Conflict('execution driver required');
      return (d = this.drivers(id));
    };
    try {
      return fn(new Core(this.store, driver, Date.now, this.revisionStopped));
    } finally {
      d?.close();
    }
  }
  /**
   * Start-availability gates shared by `draft_get` and `tasks_draft_start` (R24.14): a missing
   * verified developer integration or missing Git identity disables both start buttons, and the
   * authorization transaction applies the same predicate.
   */
  private startGates(projectId: string, task: Task, principal: Principal) {
    const facts = draftStartFacts(this.store, projectId, task);
    const agent = agentGate(new Registry(this.store), task);
    const missing = facts.missingIdentity;
    return {
      facts,
      ...(task.linkedRepair && {
        repairReason: this.inspections.draftRepairReason(task, principal),
      }),
      agent: agent.ok
        ? undefined
        : { ...agent, link: '/?' + new URLSearchParams({ project: projectId, view: 'agents' }) },
      gitIdentity:
        missing === null || missing.length > 0
          ? {
              ok: false as const,
              reason:
                missing === null
                  ? tr(
                      '仓库不可用，无法核对 Git 身份',
                      'Repository unavailable, cannot verify Git identity',
                    )
                  : tr(
                      `缺少 Git 身份：${missing.join('、')}`,
                      `Missing Git identity: ${missing.join(', ')}`,
                    ),
              link:
                '/?' +
                new URLSearchParams({
                  project: projectId,
                  view: 'settings',
                  section: 'git',
                }).toString(),
            }
          : undefined,
    };
  }
  emit(
    projectId: string,
    kind: string,
    data: unknown,
    taskId: string | null = null,
    source: string = randomUUID(),
  ) {
    this.store.sql(
      'INSERT OR IGNORE INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      source,
      projectId,
      taskId,
      kind,
      JSON.stringify(data),
    );
  }
  emitServiceEvent(
    kind: 'service.status' | 'notice.deliver',
    data: unknown = {},
    source: string = randomUUID(),
  ) {
    this.store.sql(
      'INSERT OR IGNORE INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      source,
      SERVICE_FEED_SCOPE,
      null,
      kind,
      JSON.stringify(data),
    );
  }
  /**
   * Routes a notable event through Notifier (R14) and emits SSE `notice.deliver` for desktop
   * deliveries to the macOS menu bar shell (R31.16).
   */
  dispatchNotice(input: NotifyEventInput) {
    const deliveries = this.notifier.notify(input);
    for (const d of deliveries) {
      if (d.state !== 'pending') continue;
      if (d.channel === 'in_app') {
        this.notifier.deliver(d.noticeId, d.channel, () => ({
          ok: true,
          receipt: { proof: 'in_app:' + d.noticeId },
        }));
        continue;
      }
      const prepared = this.notifier.prepareDesktopDelivery(d.noticeId);
      if (prepared?.ok) {
        this.emitServiceEvent('notice.deliver', prepared.payload, 'notice.deliver:' + d.noticeId);
      }
    }
    if (deliveries.length > 0) {
      this.emitServiceEvent('service.status', {}, 'service.status:notice:' + input.sourceEventId);
    }
    return deliveries;
  }
  /**
   * Resolves a safe same-origin redirect path and project switch for `/exchange` (R31.17, R23.8).
   */
  resolveExchangeTarget(
    p: Principal,
    input: { projectId?: string; taskId?: string; itemId?: string; target?: string } = {},
  ): { redirectTo: string; selectProjectId?: string } {
    const projectId =
      typeof input.projectId === 'string' && input.projectId.trim() ? input.projectId.trim() : '';
    const taskId =
      typeof input.taskId === 'string' && input.taskId.trim() ? input.taskId.trim() : '';
    const itemId =
      typeof input.itemId === 'string' && input.itemId.trim() ? input.itemId.trim() : '';
    const rawTarget =
      typeof input.target === 'string' && input.target.trim() ? input.target.trim() : '';

    if (rawTarget && (!rawTarget.startsWith('/?') || /[\\\r\n]/.test(rawTarget)))
      return { redirectTo: '/' };
    const query = new URLSearchParams(rawTarget.slice(2));
    if (!projectId && !taskId && !itemId && rawTarget === '/?view=needs') {
      const first = visibleNeeds(this.store, p)[0];
      return first
        ? {
            redirectTo: '/?' + new URLSearchParams({ project: first.projectId, view: 'needs' }),
            selectProjectId: first.projectId,
          }
        : { redirectTo: '/?view=needs' };
    }
    if (!projectId) return { redirectTo: '/' };
    projectAccess(p, projectId);
    if (
      (query.has('project') && query.get('project') !== projectId) ||
      (query.has('itemId') && query.get('itemId') !== itemId) ||
      ['task', 'draft', 'running', 'report'].some((k) => query.has(k) && query.get(k) !== taskId)
    )
      throw new ApiError(409, 'notification target changed');
    if (taskId && query.has('report') && !query.has('needKind')) {
      return {
        redirectTo: this.notifier.resolveResultNotice(p, {
          projectId,
          taskId,
          itemId: itemId || undefined,
          target: rawTarget,
        }),
        selectProjectId: projectId,
      };
    }
    const task = taskId ? this.task(p, taskId) : null;
    if (task && task.projectId !== projectId) throw new ApiError(403, 'task access denied');
    if (itemId && (itemId !== taskId || query.has('needKind')))
      return {
        redirectTo: resolveNeed(this.store, p, projectId, taskId, itemId, query),
        selectProjectId: projectId,
      };
    if (task?.status === 'DONE' && itemId)
      return { redirectTo: expiredNeedTarget(projectId, itemId), selectProjectId: projectId };
    const params = new URLSearchParams({ project: projectId });
    if (task)
      params.set(
        task.status === 'DRAFT'
          ? 'draft'
          : ['DONE', 'FAILED', 'CANCELLED'].includes(task.status)
            ? 'report'
            : 'running',
        task.id,
      );
    return { redirectTo: '/?' + params, selectProjectId: projectId };
  }
  syncEvents() {
    const prior = this.store.get<{ cursor: number }>('service_meta', 'events')?.cursor ?? 0;
    const rows = this.store.db
      .prepare('SELECT * FROM events WHERE cursor>? ORDER BY cursor LIMIT 1000')
      .all(prior);
    this.store.tx(() => {
      for (const e of rows) {
        const t = this.store.get<Task>('tasks', String(e.task_id));
        if (t) {
          const kind = String(e.kind);
          this.emit(
            t.projectId,
            kind,
            { taskId: t.id, coreCursor: Number(e.cursor), status: t.status },
            t.id,
            'core:' + e.cursor,
          );
          if (AUTO_NOTIFY_EVENT_KINDS.has(kind)) {
            const proj = this.store.get<Project>('projects', t.projectId);
            let todoId: string | null = null;
            let summary = t.goal;
            try {
              const payload = JSON.parse(String(e.body ?? '{}')) as Record<string, unknown>;
              if (typeof payload.requestId === 'string') todoId = payload.requestId;
              else if (typeof payload.todoId === 'string') todoId = payload.todoId;
              if (typeof payload.question === 'string' && payload.question.trim()) {
                summary = payload.question.trim();
              } else if (typeof payload.reason === 'string' && payload.reason.trim()) {
                const reasonText = payload.reason.trim();
                summary = tr(`${t.goal}：${reasonText}`, `${t.goal}: ${reasonText}`);
              }
            } catch {
              // ignore non-JSON payload
            }
            this.dispatchNotice({
              sourceEventId: 'core:' + e.cursor,
              eventKind: kind,
              projectId: t.projectId,
              projectName: proj?.name ?? t.projectId,
              taskId: t.id,
              summary,
              todoId,
              taskVersion: t.version,
            });
          }
        }
      }
      if (rows.length) {
        const lastCursor = Number(rows.at(-1)!.cursor);
        this.store.put('service_meta', 'events', { cursor: lastCursor });
        this.emitServiceEvent('service.status', {}, 'service.status:core:' + lastCursor);
      }
    });
  }
  private checkFeedCursor(after: number) {
    if (after <= 0) return;
    const row = this.store.db
      .prepare('SELECT MIN(cursor) AS minCursor, MAX(cursor) AS maxCursor FROM feed')
      .get() as { minCursor: number | null; maxCursor: number | null };
    const seqRow = this.store.db
      .prepare("SELECT seq FROM sqlite_sequence WHERE name='feed'")
      .get() as { seq?: number } | undefined;
    const metaFloor = this.store.get<{ cursor: number }>('service_meta', 'feed_floor')?.cursor ?? 0;
    const seq = Number(seqRow?.seq ?? 0);
    const maxCursor = row.maxCursor != null ? Number(row.maxCursor) : 0;
    const currentCursor = Math.max(maxCursor, seq, metaFloor);
    const floor = Math.max(metaFloor, row.minCursor != null ? Number(row.minCursor) - 1 : seq);
    if (after < floor || after > currentCursor)
      throw new ApiError(410, 'event cursor out of retention range', 'cursor_expired', {
        cursor: currentCursor,
      });
  }
  serviceEvents(p: Principal, after = 0, options: { strictCursor?: boolean } = {}) {
    owner(p);
    if (identityOf(p) !== 'user') throw new ApiError(403, 'local user required');
    if (!Number.isSafeInteger(after) || after < 0) throw new ApiError(400, 'invalid cursor');
    this.syncEvents();
    if (options.strictCursor) this.checkFeedCursor(after);
    // Private deliveries can occupy an entire page. A filtered page cannot
    // strand the client at its previous cursor or replay an expired banner.
    const service = this.store.db.prepare(
      'SELECT cursor,kind,doc FROM feed WHERE project_id=? AND cursor>? ORDER BY cursor LIMIT 500',
    );
    const events: { cursor: number; kind: string; [key: string]: unknown }[] = [];
    let scanned = after;
    do {
      const page = service.all(SERVICE_FEED_SCOPE, scanned);
      for (const row of page) {
        scanned = Number(row.cursor);
        const payload = JSON.parse(String(row.doc));
        if (row.kind === 'notice.deliver' && !this.notifier.canStreamDesktopNotice(p, payload))
          continue;
        events.push({ ...payload, cursor: scanned, kind: String(row.kind) });
      }
      if (page.length < 500) break;
    } while (!events.length);
    // Queue, project and view changes can be committed without a core event.
    // Refresh once for the latest visible change without sending project data.
    if (!events.length) {
      const scope = p.projects.includes('*') ? [] : p.projects;
      const change = this.store.db
        .prepare(
          "SELECT cursor FROM feed WHERE cursor>? AND project_id<>? AND project_id<>''" +
            (scope.length || !p.projects.includes('*')
              ? ' AND project_id IN (' + scope.map(() => '?').join(',') + ')'
              : '') +
            (p.taskIds ? ' AND task_id IN (' + p.taskIds.map(() => '?').join(',') + ')' : '') +
            ' ORDER BY cursor DESC LIMIT 1',
        )
        .get(after, SERVICE_FEED_SCOPE, ...scope, ...(p.taskIds ?? []));
      if (change) events.push({ cursor: Number(change.cursor), kind: 'service.status' });
    }
    return events;
  }
  events(p: Principal, projectId: string, after = 0, options: { strictCursor?: boolean } = {}) {
    projectAccess(p, projectId);
    if (!Number.isSafeInteger(after) || after < 0) throw new ApiError(400, 'invalid cursor');
    this.syncEvents();
    if (options.strictCursor) this.checkFeedCursor(after);
    return this.store.db
      .prepare(
        'SELECT * FROM feed WHERE project_id=? AND cursor>?' +
          (p.taskIds ? ' AND task_id IN (' + p.taskIds.map(() => '?').join(',') + ')' : '') +
          ' ORDER BY cursor LIMIT 500',
      )
      .all(projectId, after, ...(p.taskIds ?? []))
      .map((e) => {
        const decoded = decodeFeedEvent(String(e.source), String(e.kind), String(e.doc));
        const payload = decoded.ok ? decoded.payload : JSON.parse(String(e.doc));
        return {
          cursor: Number(e.cursor),
          kind: String(e.kind),
          ...payload,
        };
      });
  }
  /** Submitting can only create a draft. Starting requires a reviewed revision (R38). */
  submit(p: Principal, a: Record<string, any>, parent?: Task, via: Via = defaultVia(p)) {
    manage(p);
    const startRequested = a.start === true;
    const project = this.project(p, text(a.projectId, 'projectId'));
    if (startRequested && via === 'command_center' && identityOf(p) === 'user' && !parent) {
      this.requiredVersion(project.id);
      throw new ApiError(409, 'review the draft before starting', 'draft_binding_required');
    }
    if (!startRequested && !parent && a.scope === undefined && a.acceptance === undefined) {
      return this.store.tx(() => {
        const task = this.contracts.submitDraft({
          projectId: project.id,
          inputId: text(a.inputId, 'inputId', 200),
          sourceId: p.id,
          goal: a.manual === true && a.goal === '' ? '' : text(a.goal, 'goal'),
          manual: a.manual === true,
        });
        if (a.manual === true) {
          this.emit(
            project.id,
            'task.submitted',
            { taskId: task.id, parentId: null },
            task.id,
            'manual-draft:' + task.id,
          );
        } else if (task.status === 'DRAFT' && !task.coordinatorStatus) {
          this.investigations.enqueue(task.id, 'draft');
          this.emit(project.id, 'task.submitted', { taskId: task.id, parentId: null }, task.id);
        }
        return this.task(p, task.id);
      });
    }
    const goal = text(a.goal, 'goal'),
      scope = text(a.scope, 'scope');
    if (
      !Array.isArray(a.acceptance) ||
      !a.acceptance.length ||
      a.acceptance.some((s: unknown) => typeof s !== 'string' || !s.trim())
    )
      throw new ApiError(400, 'acceptance required');
    const inputId = text(a.inputId, 'inputId', 200),
      key = hash(p.id + ':' + project.id + ':' + inputId),
      payloadHash = hash(
        JSON.stringify({
          goal,
          scope,
          acceptance: a.acceptance,
          start: startRequested,
          parent: parent?.id ?? null,
        }),
      );
    const old = this.store.get<{ taskId?: string; hash: string }>('submissions', key);
    if (old && old.hash !== payloadHash)
      throw new ApiError(409, 'submission identity reused with different content');
    const warn = <T extends object>(t: T) =>
      startRequested && !parent
        ? {
            ...t,
            warnings: [
              {
                field: 'start',
                message: 'ignored: only Command Center can start a task; it stays DRAFT',
              },
            ],
          }
        : t;
    if (old?.taskId) return warn(this.task(p, old.taskId));
    return this.withCore(project.id, (core) => {
      return this.store.tx(() => {
        const existing = this.store.get<{ taskId?: string; hash: string }>('submissions', key);
        if (existing && existing.hash !== payloadHash)
          throw new ApiError(409, 'submission identity reused with different content');
        if (existing?.taskId) return warn(core.task(existing.taskId));
        const t = core.create({
          projectId: project.id,
          goal,
          scope,
          acceptance: a.acceptance,
          workspace: '',
        });
        if (!startRequested && !parent) {
          this.store.put('tasks', t.id, {
            ...t,
            fieldSources: { goal: 'user', scope: 'user', acceptance: 'user' },
          });
          this.investigations.enqueue(t.id, 'draft');
        }
        this.store.put('submissions', key, { hash: payloadHash, taskId: t.id });
        if (parent)
          this.store.put('relations', t.id, {
            id: t.id,
            parentId: parent.id,
            needsDefinition: true,
          } satisfies Relation);
        this.emit(
          project.id,
          'task.submitted',
          { taskId: t.id, parentId: parent?.id ?? null },
          t.id,
        );
        return warn(core.task(t.id));
      });
    });
  }
  /** Keep check-set diagnostics on retired start routes, without authorizing a launch. */
  private requiredVersion(projectId: string): number {
    const state = checkSetState(this.store, projectId);
    const gate = checkSetGate(state);
    if (!gate.ok)
      throw new ApiError(409, 'check_set_unconfirmed', 'check_set_unconfirmed', {
        reason: gate.reason,
        ...('proposalId' in gate ? { proposalId: gate.proposalId } : {}),
        settingsLink: '/?project=' + encodeURIComponent(projectId) + '&panel=checks',
      });
    return state.currentVersion!;
  }
  private authorizeWorkspaces(
    core: Core,
    projectId: string,
    workspace: string,
    p: Pick<Principal, 'id'>,
  ) {
    const policy = core.store.get<Policy>('policies', projectId),
      base = realpathSync(resolve(workspace, '..'));
    if (!policy?.workspaceRoots?.includes(base))
      core.policy(
        projectId,
        'registered project execution authorized by ' + p.id,
        policy?.workspaces ?? [],
        ['launch', 'deliver'],
        [...(policy?.workspaceRoots ?? []), base],
      );
  }
  private deliver(p: Principal, m: Message, taskId: string) {
    const t = this.task(p, taskId);
    if (t.projectId !== m.projectId) throw new ApiError(403, 'message project mismatch');
    if (terminal.has(t.status)) {
      const follow = this.submit(
        p,
        {
          projectId: t.projectId,
          inputId: 'followup:' + m.id,
          goal: m.text,
          scope: tr('待确认新工作的范围', 'Scope of follow-up work to be confirmed'),
          acceptance: [
            tr('用户确认新任务验收条件', 'User confirms acceptance criteria for follow-up task'),
          ],
          start: false,
        },
        t,
      );
      m.taskId = follow.id;
      m.status = 'followup';
      m.reason = tr(
        '已创建关联草稿，请定义范围与验收后启动',
        'Follow-up draft created; define scope and acceptance criteria before starting',
      );
    } else {
      return this.store.tx(() => {
        this.withCore(t.projectId, (core) =>
          core.input(t.id, 'principal:' + m.principalId, m.inputId, m.text),
        );
        m.taskId = t.id;
        m.status = 'delivered';
        m.reason = null;
        this.store.put('messages', m.id, m);
        this.emit(
          m.projectId,
          'message.routed',
          { messageId: m.id, taskId: m.taskId, status: m.status },
          m.taskId,
        );
        return m;
      });
    }
    this.store.tx(() => {
      this.store.put('messages', m.id, m);
      this.emit(
        m.projectId,
        'message.routed',
        { messageId: m.id, taskId: m.taskId, status: m.status },
        m.taskId,
      );
    });
    return m;
  }
  message(p: Principal, a: Record<string, any>) {
    manage(p);
    const projectId = text(a.projectId, 'projectId');
    this.project(p, projectId);
    const inputId = text(a.inputId, 'inputId', 200),
      body = text(a.text, 'text');
    const id = hash(p.id + ':' + projectId + ':' + inputId),
      payloadHash = hash(
        JSON.stringify({
          body,
          taskId: a.taskId ?? null,
          contextId: a.contextId ?? null,
          reference: a.reference ?? null,
        }),
      );
    const old = this.store.get<Message>('messages', id);
    if (old) {
      if (old.hash !== payloadHash) throw new ApiError(409, 'message identity reused');
      return old;
    }
    const targets: string[] = [];
    if (a.taskId) {
      this.task(p, a.taskId);
      targets.push(a.taskId);
    }
    if (a.contextId) {
      const b = this.store.get<{ taskId: string; projectId: string }>(
        'bindings',
        p.id + ':' + a.contextId,
      );
      if (b && b.projectId === projectId) targets.push(b.taskId);
    }
    if (a.reference) {
      const ref = this.store.get<Message>('messages', a.reference);
      if (ref?.projectId === projectId && ref.taskId) {
        this.task(p, ref.taskId);
        targets.push(ref.taskId);
      }
    }
    const m: Message = {
      id,
      projectId,
      principalId: p.id,
      inputId,
      text: body,
      hash: payloadHash,
      taskId: null,
      status: 'pending',
      reason: tr(
        '请选择归属任务；不按语义相似度自动分配',
        'Select the target task; messages are not auto-assigned by semantic similarity',
      ),
      reference: a.reference,
      createdAt: Date.now(),
    };
    if (new Set(targets).size === 1) return this.deliver(p, m, targets[0]);
    if (new Set(targets).size > 1)
      m.reason = tr(
        '显式任务、当前上下文或引用发生冲突，请明确归属',
        'Explicit task, current context, or reference conflicts; please specify the target task',
      );
    this.store.tx(() => {
      this.store.put('messages', id, m);
      this.emit(projectId, 'message.pending', { messageId: id, status: 'pending' });
    });
    return m;
  }
  allowedMethods(p: Principal) {
    if (identityOf(p) === 'memory_reader')
      return MEMORY_READER_ALLOWED.filter(
        (m): m is Exclude<(typeof MEMORY_READER_ALLOWED)[number], 'identity' | 'capabilities'> =>
          m !== 'identity' && m !== 'capabilities',
      );
    const restricted = new Set([
      'tasks_submit',
      'tasks_cancel',
      'tasks_answer',
      'messages_send',
      'messages_list',
      'messages_route',
      'context_bind',
    ]);
    const id = identityOf(p);
    return mcpMethods.filter((m) => {
      if (m === 'baton_draft_card') return id === 'user' && channelOf(p) === 'mcp';
      if (m === 'baton_propose_task' || m === 'baton_task_status') return id === 'user';
      return ['owner', 'coordinator'].includes(p.role) || !restricted.has(m);
    });
  }
  dispatch(
    p: Principal,
    method: string,
    a: Record<string, any> = {},
    via: Via = defaultVia(p),
    cookieSession?: string,
  ): any {
    if (
      !a ||
      typeof a !== 'object' ||
      Array.isArray(a) ||
      'role' in a ||
      'principalId' in a ||
      'via' in a ||
      'identity' in a
    )
      throw new ApiError(400, 'identity is resolved from credentials');
    const ctx = { principal: p, via };
    if (
      via === 'mcp' &&
      channelOf(p) === 'mcp' &&
      method !== 'identity' &&
      method !== 'capabilities' &&
      (p.projects.length !== 1 || p.projects.includes('*'))
    ) {
      throw new ApiError(403, 'MCP credentials must be scoped to a single project');
    }
    let relaxation = false;
    if (
      method === 'checks_confirm' &&
      hasProjectAccess(p, a.projectId) &&
      via !== 'command_center'
    ) {
      try {
        relaxation = this.checks.preview(a.projectId, a.baseVersion, a.items).relaxation;
      } catch {
        /* Invalid or stale previews still require Command Center confirmation. */
      }
    }
    requireHighRisk(this.store, ctx, method, a, relaxation);
    if (
      this.draining &&
      [
        'integrations_add',
        'integrations_register_builtin',
        'integrations_retry',
        'integrations_certify',
        'repo_pick_folder',
        'wizard_session_open',
        'wizard_first_set',
        'repo_scan_recent',
        'projects_add',
        'import_setup_confirm',
        'wizard_agents_confirm',
        'wizard_detect',
        'wizard_agents_discover',
        'wizard_certify_retry',
        'wizard_trial_retry',
        'wizard_advance',
        'merge_recover',
        'task_review_split',
        'task_review_retry',
        'task_attempt_extend',
      ].includes(method)
    )
      throw new ApiError(409, 'service is draining');
    if (method === 'baton_propose_task') requireProposeAllowed(this.store, ctx, a);
    if ((ANSWER_METHODS as readonly string[]).includes(method))
      requireAnswerer(this.store, ctx, method, a);
    requireMemoryReader(this.store, ctx, method, a);
    if (
      (mcpMethods as readonly string[]).includes(method) &&
      !this.allowedMethods(p).includes(method as any)
    )
      throw new ApiError(403, 'method not permitted for this role');
    guardInspectionTarget(method, a);
    const handler = this.handlers.get(method);
    if (!handler) throw new ApiError(404, 'unknown operation');
    try {
      const invoke = () => handler({ principal: p, via, method, cookieSession }, a);
      if (
        (method === 'tasks_submit' || boundDraftWrites.has(method)) &&
        a.intent !== undefined &&
        a.intent !== 'complete' &&
        !(method === 'tasks_draft_start' && a.intent === 'repair')
      )
        throw new ApiError(409, 'unsupported draft intent', 'intent_unavailable');
      if (boundDraftWrites.has(method) || (method === 'draft_import' && a.taskId !== undefined)) {
        if (!isCommandCenterUser(ctx)) throw new ApiError(403, 'command center user required');
        requireCookieSession(cookieSession);
        if (this.draining) throw new ApiError(409, 'service is draining');
        if (!Object.hasOwn(a, 'expectedRevision') || !Object.hasOwn(a, 'idempotencyKey'))
          throw new ApiError(
            409,
            'review the current draft before writing',
            'draft_binding_required',
          );
        if (
          method === 'draft_edit' &&
          (!a.patch || Array.isArray(a.patch) || typeof a.patch !== 'object')
        )
          throw new ApiError(400, 'draft patch required');
        return writeDraftOnce(
          this.store,
          p.id,
          method,
          a,
          () => {
            const task = this.task(p, text(a.taskId, 'taskId', 200));
            this.requireDraftProject(p, task.projectId);
            if (task.linkedRepair) {
              if (
                method !== 'tasks_draft_start' ||
                a.intent !== 'repair' ||
                a.mode !== 'confirm' ||
                a.repairDigest !== task.linkedRepair.repairDigest ||
                p.role !== 'owner' ||
                p.taskIds ||
                channelOf(p) !== 'local'
              )
                throw new ApiError(
                  409,
                  'review the linked repair before starting',
                  'repair_confirmation_required',
                );
            } else if (a.intent === 'repair' || a.repairDigest !== undefined) {
              throw new ApiError(409, 'not a linked repair draft', 'intent_unavailable');
            }
            return task;
          },
          invoke,
        );
      }
      const result = invoke();
      if (result instanceof Promise)
        return result.catch((error) => {
          if (error instanceof WizardError)
            throw new ApiError(error.status, error.message, error.code, error.details);
          throw error;
        });
      return result;
    } catch (err) {
      if (err instanceof ImportError)
        throw new ApiError(err.status, err.message, err.code, err.details);
      if (err instanceof WizardError)
        throw new ApiError(err.status, err.message, err.code, err.details);
      if (err instanceof IntegrationError) throw new ApiError(err.status, err.message);
      if (
        err instanceof ContractError ||
        err instanceof RevisionError ||
        err instanceof ProposeError ||
        err instanceof SuggestionError
      ) {
        const details =
          'details' in err ? (err.details as Record<string, unknown> | undefined) : undefined;
        throw new ApiError(err.status, err.message, err.code, details);
      }
      throw err;
    }
  }
  private systemHandlers(): RpcHandlerMap {
    return {
      identity: ({ principal: p, via }) => ({
        id: p.id,
        role: p.role,
        projects: p.projects,
        identity: identityOf(p),
        channelClass: channelOf(p),
        via,
        retention,
      }),
      capabilities: ({ principal: p }) => this.allowedMethods(p),
      credential_reset: ({ principal: p }) => {
        // Resets the caller's own local credential; requireHighRisk already limited it to the user.
        const result = resetLocalCredential(this.directory, p.id, {
          keychain: this.keychain,
          onReset: (id) => {
            for (const listener of this.credentialResetListeners) listener(id);
          },
        });
        this.store.tx(() =>
          this.emit('', 'credential.reset', {
            principalId: result.id,
            generation: result.generation,
          }),
        );
        return result;
      },
      migration_rollback_prepare: (_ctx, a) => {
        if (this.activeExecutions().length)
          throw new ApiError(409, 'active executions must stop before rollback');
        const backupPath = text(a.backupPath ?? a.backup, 'backupPath', 2000);
        const confirm = typeof a.confirm === 'string' ? a.confirm : undefined;
        try {
          return prepareMigrationRollback(this.store, resolve(this.directory, 'control.sqlite'), {
            backupPath,
            confirm,
            onStop: () => {
              this.draining = true;
              for (const listener of this.stopListeners) listener();
            },
          });
        } catch (e) {
          if (e instanceof Conflict) throw new ApiError(409, e.message);
          throw e;
        }
      },
    };
  }
  private requireCommandCenterUser(
    p: Principal,
    via: Via,
    method: string,
    projectId: string,
    taskId: string | null = null,
  ) {
    if (identityOf(p) === 'user' && via === 'command_center') return;
    this.store.tx(() =>
      this.store.sql(
        'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
        `permission.denied:${randomUUID()}`,
        projectId,
        taskId,
        'permission.denied',
        JSON.stringify({
          via,
          identity: identityOf(p),
          principalId: p.id,
          operation: method,
          method,
        }),
      ),
    );
    throw new ApiError(
      403,
      `channel_not_allowed: ${method} requires Command Center (identity=user, channel=command_center); please confirm in the Command Center`,
    );
  }
  private requireNonAgentPrincipal(p: Principal, method: string) {
    if (p.role === 'developer' || p.role === 'reviewer') {
      throw new ApiError(403, `${method} is not permitted for execution agents`);
    }
  }
  /** Match a retry to the exact Web decision, even after the report changes. */
  private reportCommand(ctx: RpcContext, a: Record<string, any>, action: 'enqueue' | 'rework') {
    const p = ctx.principal;
    owner(p);
    requireCookieSession(ctx.cookieSession);
    if (!isCommandCenterUser(ctx)) throw new ApiError(403, 'command center user required');
    if (this.draining) throw new ApiError(409, 'service is draining');
    const task = this.task(p, text(a.taskId, 'taskId', 200));
    const { projectId, id: taskId } = task;
    if (projectId !== a.projectId) throw new ApiError(403, 'task access denied');
    this.projectRow(p, projectId);
    const idempotencyKey = text(a.idempotencyKey, 'idempotencyKey', 200);
    const key = 'report-write:' + hash(JSON.stringify([p.id, idempotencyKey]));
    const digest = hash(
      JSON.stringify([
        action,
        projectId,
        taskId,
        a.candidateId,
        a.specVersion,
        a.resultVersion,
        a.reportVersion,
        action === 'enqueue' ? a.commitMessage : a.reason,
      ]),
    );
    const prior = this.store.get<{ digest: string; id: string }>('submissions', key);
    if (prior) {
      if (prior.digest !== digest) throw new Conflict('report command key reused');
    } else {
      requireReportAction(this.store, task, true, a, action, this.flow.now());
    }
    return {
      prior,
      record: (id: string) => {
        this.store.put('submissions', key, { taskId, digest, id });
        this.emit(projectId, 'today.changed', {}, taskId);
        this.emitServiceEvent('service.status');
      },
    };
  }

  private projectHandlers(): RpcHandlerMap {
    return {
      policy_status: ({ principal: p }, a) => {
        const projectId = text(a.projectId, 'projectId', 200);
        this.project(p, projectId);
        return getPolicyStatus(this.store, projectId);
      },
      policy_trust: ({ principal: p }, a) => {
        const projectId = text(a.projectId, 'projectId', 200);
        const policyHash = text(a.policyHash, 'policyHash', 200);
        this.project(p, projectId);
        return trustBasePolicy(this.store, projectId, policyHash, p.id);
      },
      blind_checks_eligibility: ({ principal: p }, a) => {
        this.requireNonAgentPrincipal(p, 'blind_checks_eligibility');
        const projectId = text(a.projectId, 'projectId', 200);
        this.project(p, projectId);
        const riskLevel =
          a.riskLevel === 'standard' || a.riskLevel === 'high' ? a.riskLevel : 'high';
        const candidateDeveloperIds = Array.isArray(a.candidateDeveloperIds)
          ? a.candidateDeveloperIds.filter((x): x is string => typeof x === 'string')
          : undefined;
        const gate = checkBlindCheckHardGate(this.store, {
          projectId,
          riskLevel,
          candidateDeveloperIds,
        });
        return { projectId, ...gate };
      },
      blind_checks_list: ({ principal: p }, a) => {
        this.requireNonAgentPrincipal(p, 'blind_checks_list');
        const projectId = text(a.projectId, 'projectId', 200);
        const proj = this.project(p, projectId);
        const row = readProjectRow(this.store, projectId);
        const repoPath = row?.repoPath ?? proj.repo;
        return {
          projectId,
          refs: listBlindChecks(this.directory, projectId, { repoPath }),
        };
      },
      blind_checks_register: ({ principal: p, via }, a) => {
        const projectId = text(a.projectId, 'projectId', 200);
        this.requireCommandCenterUser(p, via, 'blind_checks_register', projectId);
        const proj = this.project(p, projectId);
        const candidateDeveloperIds = Array.isArray(a.candidateDeveloperIds)
          ? a.candidateDeveloperIds.filter((x): x is string => typeof x === 'string')
          : undefined;
        const gate = checkBlindCheckHardGate(this.store, {
          projectId,
          riskLevel: 'high',
          candidateDeveloperIds,
        });
        if (!gate.allowed) {
          throw new ApiError(
            409,
            gate.error ?? 'blind checks blocked by sandbox certification hard gate',
            gate.code,
            {
              certifiedHarnesses: gate.certifiedHarnesses,
              uncertifiedHarnesses: gate.uncertifiedHarnesses,
            },
          );
        }
        const row = readProjectRow(this.store, projectId);
        const repoPath = row?.repoPath ?? proj.repo;
        const def: BlindCheckDefinition = {
          id: text(a.id, 'id', 128),
          argv: Array.isArray(a.argv) ? a.argv : [],
          ...(typeof a.script === 'string' ? { script: a.script } : {}),
          ...(Array.isArray(a.cases) ? { cases: a.cases } : {}),
          ...(Array.isArray(a.secretLiterals) ? { secretLiterals: a.secretLiterals } : {}),
          ...(typeof a.defaultCategory === 'string' ? { defaultCategory: a.defaultCategory } : {}),
          ...(typeof a.timeoutMs === 'number' ? { timeoutMs: a.timeoutMs } : {}),
          ...(a.perturbation && typeof a.perturbation === 'object'
            ? { perturbation: a.perturbation }
            : {}),
        };
        try {
          const res = registerBlindCheck(this.directory, projectId, def, { repoPath });
          return { projectId, ref: res.ref };
        } catch (e) {
          throw new ApiError(400, e instanceof Error ? e.message : 'invalid blind check');
        }
      },
      blind_checks_delete: ({ principal: p, via }, a) => {
        const projectId = text(a.projectId, 'projectId', 200);
        this.requireCommandCenterUser(p, via, 'blind_checks_delete', projectId);
        const proj = this.project(p, projectId);
        const row = readProjectRow(this.store, projectId);
        const repoPath = row?.repoPath ?? proj.repo;
        const id = text(a.id, 'id', 128);
        try {
          const deleted = deleteBlindCheck(this.directory, projectId, id, { repoPath });
          return { projectId, id, deleted };
        } catch (e) {
          throw new ApiError(400, e instanceof Error ? e.message : 'invalid blind check id');
        }
      },
      blind_checks_validate: ({ principal: p }, a) => {
        this.requireNonAgentPrincipal(p, 'blind_checks_validate');
        const taskId = typeof a.taskId === 'string' && a.taskId.trim() ? a.taskId.trim() : null;
        const t = taskId ? this.task(p, taskId) : null;
        const projectId = t ? t.projectId : text(a.projectId, 'projectId', 200);
        const proj = this.project(p, projectId);
        const row = readProjectRow(this.store, projectId);
        const repoPath = row?.repoPath ?? proj.repo;
        const riskLevel =
          a.riskLevel === 'standard' || a.riskLevel === 'high'
            ? a.riskLevel
            : (t?.riskLevel ?? 'standard');
        const blindChecks = Array.isArray(a.blindChecks) ? a.blindChecks : (t?.blindChecks ?? []);
        const candidateDeveloperIds = Array.isArray(a.candidateDeveloperIds)
          ? a.candidateDeveloperIds.filter((x): x is string => typeof x === 'string')
          : undefined;
        const validation = validateBlindCheckBinding(this.store, this.directory, {
          projectId,
          repoPath,
          riskLevel,
          blindChecks,
          candidateDeveloperIds,
        });
        return { projectId, ...validation };
      },
      blind_checks_bind: ({ principal: p, via }, a) => {
        const taskId = text(a.taskId, 'taskId', 200);
        const t = this.task(p, taskId);
        this.requireCommandCenterUser(p, via, 'blind_checks_bind', t.projectId, t.id);
        const proj = this.project(p, t.projectId);
        const row = readProjectRow(this.store, t.projectId);
        const repoPath = row?.repoPath ?? proj.repo;
        if (!Array.isArray(a.blindChecks)) {
          throw new ApiError(400, 'blindChecks must be an array of BlindCheckRef');
        }
        const candidateDeveloperIds = Array.isArray(a.candidateDeveloperIds)
          ? a.candidateDeveloperIds.filter((x): x is string => typeof x === 'string')
          : undefined;
        if (a.blindChecks.length > 0) {
          const validation = validateBlindCheckBinding(this.store, this.directory, {
            projectId: t.projectId,
            repoPath,
            riskLevel: t.riskLevel ?? 'standard',
            blindChecks: a.blindChecks,
            candidateDeveloperIds,
          });
          if (!validation.valid) {
            throw new ApiError(
              409,
              validation.error ?? 'blind check binding rejected',
              validation.code,
              {
                certifiedHarnesses: validation.certifiedHarnesses,
                uncertifiedHarnesses: validation.uncertifiedHarnesses,
                ...(validation.missingRefs ? { missingRefs: validation.missingRefs } : {}),
                ...(validation.hashMismatchRefs
                  ? { hashMismatchRefs: validation.hashMismatchRefs }
                  : {}),
              },
            );
          }
          this.contracts.updateDraftFields({
            taskId: t.id,
            patch: { blindChecks: validation.refs },
            source: 'user',
          });
          return { bound: true, taskId: t.id, blindChecks: validation.refs };
        }
        this.contracts.updateDraftFields({
          taskId: t.id,
          patch: { blindChecks: [] },
          source: 'user',
        });
        return { bound: true, taskId: t.id, blindChecks: [] };
      },
      waiver_issue: ({ principal: p }, a) => {
        const taskId = text(a.taskId, 'taskId', 200);
        const t = this.task(p, taskId);
        const ruleId = text(a.ruleId, 'ruleId', 200);
        const file = text(a.file, 'file', 500);
        const hunkHash = text(a.hunkHash, 'hunkHash', 200);
        const reason = text(a.reason, 'reason', 2000);
        const gateResultId = text(a.gateResultId, 'gateResultId', 200);
        return this.store.tx(() => {
          const pipeline = this.store.get<Pipeline>('pipelines', taskId);
          const receipt =
            pipeline?.candidateId &&
            listGateCheckResults(this.store, taskId, pipeline.candidateId)
              .filter(
                (r) => r.ruleId === ruleId && !r.invalidatedAt && r.specVersion === t.specVersion,
              )
              .at(-1);
          if (
            t.status !== 'WAITING_INPUT' ||
            !receipt ||
            receipt.id !== gateResultId ||
            receipt.status !== 'ESCALATE' ||
            !receipt.offending?.some((h) => h.file === file && h.hunkHash === hunkHash)
          )
            throw new ApiError(
              409,
              'Waiver requires the current candidate and matching escalation receipt',
            );
          return issueWaiverDecision(this.store, {
            taskId,
            projectId: t.projectId,
            candidateId: receipt.candidateId,
            specVersion: t.specVersion,
            ruleId,
            file,
            hunkHash,
            reason,
            issuedBy: p.id,
            now: this.flow.now(),
            ...(a.expiresAt !== undefined ? { expiresAt: Number(a.expiresAt) } : {}),
          });
        });
      },
      circuit_break_extend: ({ principal: p }, a) => {
        const taskId = text(a.taskId, 'taskId', 200);
        this.task(p, taskId);
        const idempotencyKey =
          typeof a.idempotencyKey === 'string' && a.idempotencyKey.trim()
            ? a.idempotencyKey.trim()
            : undefined;
        try {
          return circuitBreakExtend(this.store, taskId, p.id, idempotencyKey);
        } catch (e) {
          if (e instanceof Conflict) throw new ApiError(409, e.message);
          throw e;
        }
      },
      circuit_break_handoff: ({ principal: p }, a) => {
        const taskId = text(a.taskId, 'taskId', 200);
        this.task(p, taskId);
        const branch = typeof a.branch === 'string' ? a.branch : '';
        try {
          return circuitBreakHandoff(this.store, taskId, branch, p.id);
        } catch (e) {
          if (e instanceof Conflict) throw new ApiError(409, e.message);
          throw e;
        }
      },
      circuit_break_abandon: ({ principal: p }, a) => {
        const taskId = text(a.taskId, 'taskId', 200);
        this.task(p, taskId);
        try {
          return circuitBreakAbandon(this.store, taskId, p.id);
        } catch (e) {
          if (e instanceof Conflict) throw new ApiError(409, e.message);
          throw e;
        }
      },
      mission_create: ({ principal: p }, a) => {
        const projectId = text(a.projectId, 'projectId', 200);
        this.project(p, projectId);
        if (!Array.isArray(a.taskIds) || !a.taskIds.every((x) => typeof x === 'string')) {
          throw new ApiError(400, 'taskIds must be an array of task id strings');
        }
        try {
          return createSequentialMission(this.store, {
            projectId,
            taskIds: a.taskIds,
            promptEnqueue: a.promptEnqueue === true,
            createdBy: p.id,
          });
        } catch (e) {
          if (e instanceof Conflict) throw new ApiError(409, e.message);
          throw e;
        }
      },
      scope_violation_reject: ({ principal: p, via }, a) => {
        const taskId = text(a.taskId, 'taskId', 200);
        this.task(p, taskId);
        const reason = typeof a.reason === 'string' ? a.reason : undefined;
        return rejectScopeViolation(this.store, {
          taskId,
          decidedBy: p.id,
          via: via === 'command_center' || via === 'cli' || via === 'mcp' ? via : 'command_center',
          reason,
        });
      },
      merge_enqueue: (ctx, a) => {
        const p = ctx.principal;
        const projectId = text(a.projectId, 'projectId', 200);
        this.project(p, projectId);
        const taskId = text(a.taskId, 'taskId', 200);
        const candidateId = text(a.candidateId, 'candidateId', 200);
        const idempotencyKey = text(a.idempotencyKey, 'idempotencyKey', 200);
        try {
          return this.store.tx(() => {
            const { prior, record } = this.reportCommand(ctx, a, 'enqueue');
            const row = this.store.db
              .prepare(
                'SELECT id,task_id,project_id,candidate_id FROM merge_entries WHERE idempotency_key=?',
              )
              .get(idempotencyKey);
            if (
              (prior || row) &&
              (!prior ||
                !row ||
                row.id !== prior.id ||
                row.task_id !== taskId ||
                row.project_id !== projectId ||
                row.candidate_id !== candidateId)
            )
              throw new Conflict('merge idempotency key reused or receipt unavailable');
            const entry = enqueueMerge(this.store, {
              projectId,
              taskId,
              candidateId,
              idempotencyKey,
              commitMessage:
                a.commitMessage === undefined
                  ? undefined
                  : text(a.commitMessage, 'commitMessage', 20000),
            });
            if (!prior) record(entry.id);
            return entry;
          });
        } catch (e) {
          if (e instanceof Conflict) throw new ApiError(409, e.message);
          throw e;
        }
      },
      merge_queue_list: (ctx, a) => {
        const projectId = text(a.projectId, 'projectId', 200);
        const row = this.projectRow(ctx.principal, projectId);
        return listMergeQueue(this.store, {
          canCancel: isCommandCenterUser(ctx) && !this.draining && row.lifecycle === 'active',
          taskIds: ctx.principal.taskIds,
          projectId,
          repoPath: row.repoPath,
        });
      },
      merge_recover: (ctx, a) => {
        const request = parseMergeRecovery(a);
        const p = ctx.principal;
        projectAccess(p, request.projectId);
        try {
          return recoverMergeEntry(
            this.store,
            request,
            (projectId, taskId) => {
              requireHighRisk(this.store, ctx, 'merge_recover', a);
              if (this.task(p, taskId).projectId !== projectId)
                throw new ApiError(403, 'task access denied');
              this.projectRow(p, projectId);
              return p.id;
            },
            this.flow.now(),
          );
        } catch (e) {
          if (e instanceof Conflict) throw new ApiError(409, e.message);
          throw e;
        }
      },
      merge_cancel: ({ principal: p }, a) => {
        const entryId = text(a.entryId, 'entryId', 200);
        const row = this.store.db
          .prepare('SELECT project_id,task_id FROM merge_entries WHERE id=?')
          .get(entryId) as { project_id: string; task_id: string } | undefined;
        if (!row) throw new ApiError(404, 'merge entry not found');
        if (this.task(p, row.task_id).projectId !== row.project_id)
          throw new ApiError(403, 'task access denied');
        this.projectRow(p, row.project_id);
        try {
          return cancelMergeEntry(this.store, { entryId, actor: p.id });
        } catch (e) {
          if (e instanceof Conflict) throw new ApiError(409, e.message);
          throw e;
        }
      },
      merge_revert: ({ principal: p }, a) => {
        const entryId = text(a.entryId, 'entryId', 200);
        const idempotencyKey =
          typeof a.idempotencyKey === 'string' && a.idempotencyKey.trim()
            ? a.idempotencyKey.trim()
            : `revert:${entryId}:${randomUUID()}`;
        const row = this.store.db
          .prepare('SELECT project_id,task_id FROM merge_entries WHERE id=?')
          .get(entryId) as { project_id: string; task_id: string } | undefined;
        if (!row) throw new ApiError(404, 'merge entry not found');
        if (this.task(p, row.task_id).projectId !== row.project_id)
          throw new ApiError(403, 'task access denied');
        const proj = this.project(p, row.project_id);
        const projRow = readProjectRow(this.store, row.project_id);
        try {
          return revertMergeEntry(this.store, {
            entryId,
            repoPath: projRow?.repoPath ?? proj.repo,
            actor: p.id,
            idempotencyKey,
          });
        } catch (e) {
          if (e instanceof Conflict) throw new ApiError(409, e.message);
          throw e;
        }
      },
      merge_redirect_branch: ({ principal: p }, a) => {
        const entryId = text(a.entryId, 'entryId', 200);
        const newBranch = text(a.newBranch, 'newBranch', 200);
        const row = this.store.db
          .prepare('SELECT project_id,task_id FROM merge_entries WHERE id=?')
          .get(entryId) as { project_id: string; task_id: string } | undefined;
        if (!row) throw new ApiError(404, 'merge entry not found');
        if (this.task(p, row.task_id).projectId !== row.project_id)
          throw new ApiError(403, 'task access denied');
        const proj = this.project(p, row.project_id);
        try {
          return redirectMergeBranch(this.store, { entryId, repoPath: proj.repo, newBranch });
        } catch (e) {
          if (e instanceof Conflict) throw new ApiError(409, e.message);
          throw e;
        }
      },
      merge_process_next: ({ principal: p }, a) => {
        const entryId = text(a.entryId, 'entryId', 200);
        const row = this.store.db
          .prepare('SELECT project_id,task_id FROM merge_entries WHERE id=?')
          .get(entryId) as { project_id: string; task_id: string } | undefined;
        if (!row) throw new ApiError(404, 'merge entry not found');
        if (this.task(p, row.task_id).projectId !== row.project_id)
          throw new ApiError(403, 'task access denied');
        const proj = this.project(p, row.project_id);
        try {
          const settings = readProjectRow(this.store, row.project_id)!;
          const retry = this.store.db
            .prepare("SELECT 1 FROM merge_entries WHERE id=? AND state IN ('merged','reverted')")
            .get(entryId);
          return processMergeEntry(this.store, {
            entryId,
            now: this.flow.now(),
            repoPath: settings.repoPath ?? proj.repo,
            remoteName: settings.pushRemote,
            autoPush: retry ? a.autoPush === true : settings.pushAfterMerge,
            requireSigning: settings.requireSigning,
            signRetrySeconds: settings.signRetrySeconds,
          });
        } catch (e) {
          if (e instanceof Conflict) throw new ApiError(409, e.message);
          throw e;
        }
      },
      commit_message_resolve: ({ principal: p }, a) => {
        const msgText = text(a.text, 'text', 20_000);
        const idempotencyKey = text(a.idempotencyKey, 'idempotencyKey', 200);
        let ref: { taskId: string } | { entryId: string };
        let repoPath: string;
        if (typeof a.taskId === 'string' && a.taskId.trim()) {
          const t = this.task(p, a.taskId.trim());
          repoPath = this.project(p, t.projectId).repo;
          ref = { taskId: t.id };
        } else if (typeof a.entryId === 'string' && a.entryId.trim()) {
          const eid = a.entryId.trim();
          const row = this.store.db
            .prepare('SELECT project_id FROM merge_entries WHERE id=?')
            .get(eid) as { project_id: string } | undefined;
          if (!row) throw new ApiError(404, 'merge entry not found');
          repoPath = this.project(p, row.project_id).repo;
          ref = { entryId: eid };
        } else {
          throw new ApiError(400, 'taskId or entryId is required');
        }
        return this.edits.submit({
          ref,
          repoPath,
          text: msgText,
          idempotencyKey,
        });
      },
      checkpoint_list: ({ principal: p }, a) => {
        const taskId = text(a.taskId, 'taskId', 200);
        this.task(p, taskId);
        return listCheckpoints(this.store, taskId);
      },
      checkpoint_diff: ({ principal: p }, a) => {
        const taskId = text(a.taskId, 'taskId', 200);
        const t = this.task(p, taskId);
        const fromCommit = text(a.fromCommit, 'fromCommit', 100);
        const toCommit = text(a.toCommit, 'toCommit', 100);
        return { diff: diffCheckpoints(t.workspace, fromCommit, toCommit) };
      },
      checkpoint_rollback: ({ principal: p }, a) => {
        const taskId = text(a.taskId, 'taskId', 200);
        this.task(p, taskId);
        const targetN = Number(a.targetN);
        if (!Number.isInteger(targetN) || targetN < 1) {
          throw new ApiError(400, 'targetN must be a positive integer');
        }
        const idempotencyKey =
          typeof a.idempotencyKey === 'string' && a.idempotencyKey.trim()
            ? a.idempotencyKey.trim()
            : undefined;
        try {
          return checkpointRollback(this.store, {
            taskId,
            targetN,
            actor: p.id,
            idempotencyKey,
          });
        } catch (e) {
          if (e instanceof Conflict) throw new ApiError(409, e.message);
          throw e;
        }
      },
      review_settings_get: ({ principal: p }, a) => {
        const projectId = text(a.projectId, 'projectId', 200);
        this.project(p, projectId);
        const taskId = typeof a.taskId === 'string' && a.taskId.trim() ? a.taskId.trim() : null;
        if (taskId) {
          const t = this.task(p, taskId);
          if (t.projectId !== projectId) throw new ApiError(403, 'task project mismatch');
        }
        return effectiveSameSourceSetting(this.store, projectId, taskId);
      },
      review_settings_set: ({ principal: p, via }, a) => {
        if (a.scope !== 'project' && a.scope !== 'task')
          throw new ApiError(400, 'scope must be project or task');
        if (typeof a.allowed !== 'boolean') throw new ApiError(400, 'allowed must be boolean');
        const scopeId = text(a.scopeId, 'scopeId', 200);
        let projectId: string;
        if (a.scope === 'project') {
          projectId = scopeId;
          this.project(p, projectId);
        } else {
          const t = this.task(p, scopeId);
          projectId = t.projectId;
        }
        try {
          return setReviewSetting(this.store, {
            scope: a.scope,
            scopeId,
            projectId,
            allowed: a.allowed,
            updatedBy: p.id,
            via: via as LocalReviewVia,
          });
        } catch (e) {
          if (e instanceof Conflict) throw new ApiError(409, e.message);
          throw e;
        }
      },
      projects_list: ({ principal: p }) =>
        listProjects(this.store, (id) => hasProjectAccess(p, id)),
      project_select: ({ principal: p, via }, a) => {
        if (identityOf(p) !== 'user' || !isLocal(via))
          throw new ApiError(403, 'local user required');
        const projectId = text(a.projectId, 'projectId', 200);
        this.project(p, projectId);
        return selectProject(this.store, projectId);
      },
      needs_you_list: ({ principal: p }, a) => {
        const page = handleNeedsYouList(this.store, p, a);
        return a.projectId === undefined && !a.cursor
          ? { ...page, today: todayMenuCounts(this.store, p, projectToday, this.flow.now()) }
          : page;
      },
      project_remove_preview: ({ principal: p }, a) => {
        const projectId = text(a.projectId, 'projectId', 200);
        this.project(p, projectId);
        try {
          return previewProjectRemove(this.store, this.directory, projectId, {
            gitRunner: this.gitRunner,
          });
        } catch (e) {
          if (e instanceof Conflict) throw new ApiError(404, e.message);
          throw e;
        }
      },
      project_remove: ({ principal: p, via }, a) => {
        const projectId = text(a.projectId, 'projectId', 200);
        const previewDigest = text(a.previewDigest, 'previewDigest', 200);
        const idempotencyKey = text(a.idempotencyKey, 'idempotencyKey', 200);
        this.project(p, projectId);
        try {
          return removeProject(
            this.store,
            this.directory,
            {
              projectId,
              previewDigest,
              idempotencyKey,
              by: p.id,
              via: via as 'command_center' | 'cli',
            },
            {
              gitRunner: this.gitRunner,
              revokeCredentials: (id) => revokeProjectCredentials(this.directory, id),
            },
          );
        } catch (e) {
          if (e instanceof ProjectBusyError)
            throw new ApiError(409, 'project_busy', 'project_busy', {
              nonTerminalTasks: e.nonTerminalTasks,
              activeMergeEntries: e.activeMergeEntries,
            });
          if (e instanceof Conflict) throw new ApiError(409, e.message);
          throw e;
        }
      },
      wizard_session_open: ({ cookieSession }) => ({
        wizardSessionId: this.recentSessions.open(requireCookieSession(cookieSession)),
        pickerAvailable: this.folderPicker.available(),
        macOS: process.platform === 'darwin',
      }),
      wizard_session_close: ({ cookieSession }, a) => {
        this.recentSessions.get(requireCookieSession(cookieSession), a.wizardSessionId);
        this.recentSessions.close(a.wizardSessionId);
        return { closed: true };
      },
      repo_scan_recent: async ({ cookieSession }, a) => {
        try {
          const result = await this.recentSessions.recent(
            requireCookieSession(cookieSession),
            a.wizardSessionId,
            a.rescan === true,
          );
          return { ...result, items: markImported(result.items, readAllProjectRows(this.store)) };
        } catch (e) {
          if (e instanceof ImportError) throw new ApiError(e.status, e.code, e.code);
          throw e;
        }
      },
      repo_pick_folder: async ({ cookieSession }) => {
        requireCookieSession(cookieSession);
        try {
          return await this.folderPicker.pick();
        } catch (e) {
          if (e instanceof ImportError) throw new ApiError(e.status, e.code, e.code);
          throw e;
        }
      },
      projects_add: ({ cookieSession }, a) => {
        const owner = requireCookieSession(cookieSession);
        if (a.wizardSessionId !== undefined) this.recentSessions.get(owner, a.wizardSessionId);
        const result = addProject(this.store, a.path);
        if (result.setup.branch) void this.wizard.detect(result.projectId, result.setup.branch);
        if (a.wizardSessionId) this.recentSessions.close(a.wizardSessionId);
        return result;
      },
      wizard_get: ({ principal: p }, a) => {
        this.project(p, a.projectId);
        const review = this.wizard.review(a.projectId);
        const row = readProjectRow(this.store, a.projectId)!;
        return {
          ...review,
          projectId: row.id,
          name: row.name,
          root: row.repoPath,
          setup: readRepoSetup(row.repoPath!, row.targetBranch ?? undefined),
        };
      },
      wizard_detect: async ({ principal: p }, a) => {
        this.project(p, a.projectId);
        const preview = await this.wizard.preview(a.projectId, a.branch);
        return {
          ...preview,
          setup: readRepoSetup(readProjectRow(this.store, a.projectId)!.repoPath!, preview.branch),
        };
      },
      wizard_trial_retry: ({ principal: p }, a) => {
        this.project(p, a.projectId);
        return this.wizard.retryTrial(a.projectId, a.jobId);
      },
      wizard_agents_discover: ({ principal: p }, a) => {
        this.project(p, a.projectId);
        return this.wizard.discoverAgents(a.projectId);
      },
      wizard_certify_retry: ({ principal: p }, a) => {
        this.project(p, a.projectId);
        return this.wizard.retryCertify(a.projectId, a.jobId);
      },
      wizard_knowledge_options: ({ principal: p }, a) => {
        this.project(p, a.projectId);
        return this.wizard.knowledge(a.projectId);
      },
      wizard_pending: ({ principal: p }) =>
        this.wizard.pending().filter((w) => hasProjectAccess(p, w.projectId)),
      wizard_advance: ({ principal: p, via }, a) => {
        this.project(p, a.projectId);
        return this.wizard.advance(
          a.projectId,
          a.from,
          a.action,
          a.idempotencyKey,
          {
            by: p.id,
            via,
            identity: identityOf(p),
          },
          a.paths,
        );
      },
      import_setup_confirm: ({ principal: p, via }, a) => {
        this.project(p, a.projectId);
        return this.wizard.confirmSetup(
          a.projectId,
          {
            branch: a.branch,
            items: a.items,
            ecosystems: a.ecosystems,
            proposalId: a.proposalId,
            pushRemote: a.pushRemote,
            pushAfterMerge: a.pushAfterMerge,
            requireSigning: a.requireSigning,
            signRetrySeconds: a.signRetrySeconds,
            idempotencyKey: a.idempotencyKey,
          },
          { by: p.id, via, identity: identityOf(p) },
        );
      },
      wizard_agents_confirm: ({ principal: p, via }, a) => {
        this.project(p, a.projectId);
        return this.wizard.confirmAgents(
          a.projectId,
          {
            kinds: a.kinds,
            idempotencyKey: a.idempotencyKey,
          },
          { by: p.id, via, identity: identityOf(p) },
        );
      },
      wizard_cancel: ({ principal: p, via }, a) => {
        this.project(p, a.projectId);
        return this.wizard.cancel(a.projectId, { by: p.id, via, identity: identityOf(p) });
      },
      project_jobs_list: ({ principal: p }, a) => {
        const projectId = text(a.projectId, 'projectId', 200);
        this.project(p, projectId);
        return this.wizard.jobs(projectId);
      },
      git_settings_set: ({ principal: p, via }, a) => {
        const projectId = text(a.projectId, 'projectId', 200);
        this.project(p, projectId);
        return this.wizard.setGitSettings(
          projectId,
          {
            pushRemote: a.pushRemote,
            pushAfterMerge: a.pushAfterMerge,
            requireSigning: a.requireSigning,
            signRetrySeconds: a.signRetrySeconds,
          },
          { by: p.id, via, identity: identityOf(p) },
        );
      },
      integrations_discover: ({ principal, cookieSession }) => {
        owner(principal);
        requireCookieSession(cookieSession);
        return discoverLocalAgents(this.integrations);
      },
      integrations_register_builtin: ({ principal, cookieSession }, a) => {
        owner(principal);
        requireCookieSession(cookieSession);
        return registerBuiltin(this.integrations, a);
      },
      integrations_add: ({ via }, a) => this.integrations.add(a, via),
      integrations_retry: (_ctx, a) => this.integrations.retry(a.integrationId),
      integrations_certify: ({ principal }, a) => {
        owner(principal);
        return this.integrations.recertify(a.integrationId, a.roles, a.identityOnly === true);
      },
      integrations_remove: async (_ctx, a) => {
        try {
          return await this.integrations.remove(a.integrationId);
        } catch (error) {
          if (error instanceof IntegrationError) throw new ApiError(error.status, error.message);
          throw error;
        }
      },
      agents_list: (ctx, a) => {
        const p = ctx.principal;
        const canManage = p.role === 'owner' && isCommandCenterUser(ctx);
        const allowed =
          p.role === 'owner'
            ? undefined
            : new Set(
                this.store
                  .all<Project>('projects')
                  .filter((r) => hasProjectAccess(p, r.id))
                  .flatMap((r) => [r.workflow.developer, ...r.workflow.reviewers]),
              );
        const setups = canManage ? this.integrations.list() : [];
        const certStates = canManage ? this.integrations.certifyStates() : [];
        const task = a.taskId ? this.task(p, text(a.taskId, 'taskId', 200)) : undefined;
        const agents = fleetAgents(
          this.store,
          this.integrations,
          setups,
          allowed,
          certStates,
          canManage,
        );
        if (!task || !['DRAFT', 'QUEUED', 'WAITING_INPUT'].includes(task.status)) return agents;
        const preview = previewRouting(this.store, task);
        const queueWait =
          task.status === 'QUEUED' ? new Scheduler(this.store).queueWait(task, p.taskIds) : null;
        return agents.map((agent) => {
          const candidate = preview.candidates.find((c) => c.id === agent.id);
          if (!candidate) return agent;
          return {
            ...agent,
            routing: {
              taskId: task.id,
              phase: task.phase,
              rejected: candidate.rejected,
              missing: candidate.missing,
              queueWait,
              quotaResetsAt: candidate.quotaResetsAt,
              selected: !queueWait && preview.chosen === agent.id,
            },
          };
        });
      },
      project_purge: ({ principal: p }, a) => {
        owner(p);
        const projectId = text(a.projectId, 'projectId', 200);
        projectAccess(p, projectId);
        if (!this.store.get<Project>('projects', projectId))
          throw new ApiError(404, 'projectId missing');
        const job = createPurgeJob(this.store, projectId, Date.now());
        this.drainPurges();
        return this.store.get<PurgeJob>('purge_jobs', job.id);
      },
      retention_get: ({ principal: p }) => {
        owner(p);
        return { days: retentionDays(this.store), ...retentionState(this.store) };
      },
      retention_run: ({ principal: p }) => {
        owner(p);
        return {
          runs: runRetention(this.store, {
            now: Date.now(),
            reason: 'manual',
            directory: this.directory,
          }),
          state: retentionState(this.store),
        };
      },
      retention_set: ({ principal: p }, a) => {
        owner(p);
        try {
          setRetention(this.store, a.category as RetentionCategory, a.days ?? null);
        } catch (e) {
          throw new ApiError(400, e instanceof Error ? e.message : 'invalid retention');
        }
        return retentionState(this.store);
      },
      delivery_observe: ({ principal: p, via }, a) => {
        owner(p);
        if (via !== 'cli' && via !== 'command_center')
          throw new ApiError(403, 'local observation bridge required');
        const projectId = text(a.projectId, 'projectId', 200);
        this.project(p, projectId);
        const now = this.observationClock();
        const packet = deliveryPacket(a.event, a.payload, a.sequence, now);
        return receiveDelivery(
          this.store,
          projectId,
          packet,
          (originalId, revision, entryId) => {
            const original = this.task(p, originalId);
            return this.submit(
              p,
              {
                projectId,
                inputId: 'delivery-repair:' + entryId,
                goal: '调查并修复交付 ' + revision + ' 的逃逸缺陷',
                scope: original.scope,
                acceptance: ['复现该交付的失败，并以回归检查证明修复有效。'],
              },
              original,
              via,
            ).id;
          },
          now,
        );
      },
      delivery_quality_get: ({ principal: p }, a) => {
        owner(p);
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        const { waiverUsage, falseBlockRate, reviewMissRate, greenSampling, interventions } =
          statsExport(this.store, t.projectId, 0, Number.MAX_SAFE_INTEGER);
        return {
          waiverUsage,
          falseBlockRate,
          reviewMissRate,
          greenSampling,
          interventions,
          stream: deliveryStream(this.store, t.projectId, this.observationClock()),
          targets: auditTargets(this.store, t.id, (base, sha) =>
            changedTreePaths(this.project(p, t.projectId).repo, base, sha),
          ),
          repairs: this.store.db
            .prepare(
              `SELECT r.repair_task_id AS taskId,m.merged_revision AS revision
            FROM delivery_repairs r JOIN merge_entries m ON m.id=r.entry_id WHERE m.task_id=? ORDER BY m.merged_at`,
            )
            .all(t.id),
        };
      },
      delivery_audit: ({ principal: p }, a) => {
        owner(p);
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        if (typeof a.defect !== 'boolean') throw new ApiError(400, 'human conclusion required');
        return adjudicate(
          this.store,
          t,
          text(a.kind, 'kind', 20),
          text(a.ref, 'ref', 8192),
          a.defect,
          text(a.reason, 'reason', 2000).trim(),
          p.id,
          Date.now(),
          a.identified,
          (base, sha) => changedTreePaths(this.project(p, t.projectId).repo, base, sha),
        );
      },
      delivery_stream_get: ({ principal: p }, a) => {
        const project = this.project(p, text(a.projectId, 'projectId', 200));
        return deliveryStream(this.store, project.id, this.observationClock());
      },
      stats_export: ({ principal: p }, a) => {
        const projectId = text(a.projectId, 'projectId', 200);
        projectAccess(p, projectId);
        if (!this.store.get<Project>('projects', projectId))
          throw new ApiError(404, 'projectId missing');
        const range = parseStatsRange(a.from, a.to);
        if ('error' in range) throw new ApiError(400, range.error);
        return statsExport(this.store, projectId, range.from, range.to);
      },
    };
  }
  private resumeTask(p: Principal, taskId: string, requestId?: string) {
    manage(p);
    const t = this.task(p, taskId);
    const resume = () => {
      if (
        this.store
          .all<InputRequest>('requests')
          .some((r) => r.taskId === t.id && sizeBlock(this.store, t, r))
      )
        throw new ApiError(409, 'review split required', 'dedicated_action_required');
      if (!this.store.get('pipelines', t.id))
        this.withCore(t.projectId, (core) => core.resumeBeforeDispatch(t.id));
      else this.flow.resume(t.id);
      return { resumed: true };
    };
    if (requestId === undefined) return resume();
    // Closing a routing request and requeueing it is a single owner action.

    owner(p);
    return this.store.tx(() => {
      const request = this.store.get<InputRequest>('requests', text(requestId, 'requestId', 200));
      if (!request || request.taskId !== t.id || request.meta?.action !== 'retry_routing')
        throw new ApiError(409, 'routing request not found');
      if (request.status === 'answered' && request.answer === 'retry_routing')
        return { resumed: true, duplicate: true };
      const task = this.task(p, t.id);
      const pipeline = this.store.get<Pipeline>('pipelines', t.id);
      if (
        request.status !== 'open' ||
        this.draining ||
        !isProjectSchedulable(this.store, task.projectId) ||
        this.store.db
          .prepare('SELECT id FROM routing_decisions WHERE task_id=? ORDER BY rowid DESC LIMIT 1')
          .get(task.id)?.id !== request.meta.decisionId ||
        task.status !== 'WAITING_INPUT' ||
        task.activeRun ||
        task.stopRequested ||
        task.specVersion !== request.specVersion ||
        task.phase !== request.meta.phase ||
        task.inputSeq !== request.meta.inputSeq ||
        (pipeline?.candidateId ?? null) !== request.meta.candidateId ||
        pipeline?.policyVersion !== request.meta.policyVersion ||
        taskStopReceipt(this.store, task, false).executionHeld ||
        recoveryInFlight(this.store, task.id, request.id)
      )
        throw new ApiError(409, 'routing request is stale or execution is still active');
      const reason = routeBlock(previewRouting(this.store, task));
      if (reason && reason !== 'no_slot')
        throw new ApiError(
          409,
          tr(
            '仍无合格的 Agent，请检查认证和额度。',
            'No qualified agent. Check certification and quota.',
          ),
          reason,
        );
      this.withCore(t.projectId, (core) => core.answer(request.id, 'retry_routing'));
      return resume();
    });
  }

  private taskHandlers(): RpcHandlerMap {
    const denyDone: RpcHandler = ({ principal: p, via, method }, a) => {
      // Only the workflow's gate can finish a task; a request to mark it DONE is recorded and refused.
      const t = this.task(p, text(a.taskId, 'taskId', 200));
      this.emit(t.projectId, 'task.done_denied', { taskId: t.id, via, method }, t.id);
      throw new ApiError(403, 'tasks reach DONE only through the evidence gate');
    };
    return {
      tasks_submit: (ctx, a) => {
        if (typeof a.inputId === 'string' && /^quick:/i.test(a.inputId)) {
          if (!isCommandCenterUser(ctx)) throw new ApiError(403, 'command center user required');
          const session = requireCookieSession(ctx.cookieSession);
          if (
            !isQuickInput(a.inputId) ||
            Object.keys(a).some((k) => !['inputId', 'projectId', 'goal'].includes(k))
          )
            throw new ApiError(400, 'invalid quick draft');
          this.requireDraftProject(ctx.principal, text(a.projectId, 'projectId', 200));
          this.draftPrefills.requireTaken(ctx.principal, a.projectId, a.inputId, session);
        }
        return this.submit(ctx.principal, a, undefined, ctx.via);
      },
      today_view_set: (ctx, a) => {
        if (this.draining) throw new ApiError(409, 'service is draining');
        return this.store.tx(() => {
          const receipt = applyTodayChange(
            this.store,
            ctx,
            ctx.cookieSession,
            a,
            projectToday,
            this.flow.now(),
          );
          if (!receipt.duplicate) {
            this.emit(a.key.projectId, 'today.changed', {}, a.key.taskId);
            this.emitServiceEvent('service.status');
          }
          return receipt;
        });
      },
      today_get: (ctx, a) => {
        const p = ctx.principal;
        const projectId = text(a.projectId, 'projectId', 200);
        this.projectRow(p, projectId);
        const rows = projectToday(this.store, p, projectId, {
          now: this.flow.now(),
          canWrite: !!ctx.cookieSession && isCommandCenterUser(ctx) && !this.draining,
        });
        const projection = paginateToday(p, rows, {
          projectId,
          section: a.section,
          cursor: a.cursor,
          limit: a.limit,
        });
        const tasks: Task[] = this.store
          .all<Task>('tasks')
          .filter((t) => t.projectId === a.projectId && (!p.taskIds || p.taskIds.includes(t.id)));
        const active = tasks.filter((t) => !terminal.has(t.status));
        const ids = new Set(active.map((t) => t.id));
        const visible = new Set(tasks.map((t) => t.id));
        const midnight = new Date();
        midnight.setHours(0, 0, 0, 0);
        const since = midnight.getTime();
        const delivered = this.store
          .all<{ id: string; status: string; finishedAt: number }>('task_metrics')
          .filter((m) => visible.has(m.id) && m.status === 'DONE' && m.finishedAt >= since).length;
        const interventions = this.store.db
          .prepare('SELECT task_id FROM interventions WHERE project_id=? AND at>=?')
          .all(a.projectId, since)
          .filter((r) => visible.has(String(r.task_id))).length;
        const mergeQueue = this.store.db
          .prepare(
            "SELECT task_id,state FROM merge_entries WHERE project_id=? AND state NOT IN ('merged','reverted','cancelled','failed') ORDER BY position,id",
          )
          .all(a.projectId)
          .filter((r) => visible.has(String(r.task_id)))
          .map((r) => ({ taskId: String(r.task_id), state: String(r.state) }));
        const view: TodayView = {
          projection,
          summary: { delivered, interventions },
          mergeQueue,
          tasks: active.map(({ id, goal, phase, status, spentMs, error }) => ({
            id,
            goal,
            phase,
            status,
            spentMs,
            error,
          })),
          requests: this.store
            .all<InputRequest>('requests')
            .filter((r) => ids.has(r.taskId) && r.status === 'open')
            .map(({ id, taskId, question }) => ({ id, taskId, question })),
        };
        return view;
      },
      tasks_list: ({ principal: p }, a) =>
        tasksList(this.store, p, {
          projectId: a.projectId,
          query: typeof a.query === 'string' ? a.query : undefined,
          statusFilter: a.statusFilter as StatusFilter | undefined,
          cursor: typeof a.cursor === 'string' ? a.cursor : undefined,
          limit: typeof a.limit === 'number' ? a.limit : undefined,
          timeZone: typeof a.timeZone === 'string' ? a.timeZone : undefined,
        }),
      gate_upgrade_list: ({ principal: p }, a) => {
        const projectId = text(a.projectId, 'projectId', 200);
        projectAccess(p, projectId);
        return { affected: affectedCompletions(this.store, projectId) };
      },
      gate_upgrade_reassess: ({ principal: p }, a) => {
        owner(p);
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        return reassessCompletion(
          this.store,
          t,
          text(a.completionId, 'completionId', 200),
          Date.now(),
        );
      },
      task_report_get: (ctx, a) => {
        const p = ctx.principal;
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        this.projectRow(p, t.projectId);
        const canWrite =
          isCommandCenterUser(ctx) && p.role === 'owner' && !!ctx.cookieSession && !this.draining;
        const actions = reportActions(this.store, t, canWrite, this.flow.now(), p.id);
        const locator = actions.decision!.locator;
        if (
          Object.keys(a).some((key) => key !== 'taskId') &&
          !sameReport(a as typeof locator, locator)
        )
          throw new ApiError(409, 'report changed', 'report_expired');
        const facts = collectReportFacts(this.store, t.id);
        if (!facts) throw new ApiError(404, 'task missing');
        return {
          ...buildReport(facts),
          ...actions,
          gateReassessments: upgradeHistory(this.store, t.id),
        };
      },
      task_evidence_get: ({ principal: p }, a) => {
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        const category = text(a.category, 'category', 64).trim().toLowerCase();
        return this.buildTaskEvidence(t, category);
      },
      notices_list: ({ principal: p }, a) => {
        const projectId =
          typeof a.projectId === 'string' && a.projectId.trim() ? a.projectId.trim() : null;
        if (projectId) projectAccess(p, projectId);
        const limit = typeof a.limit === 'number' ? a.limit : undefined;
        return {
          notices: listNotices(this.store, {
            projectId,
            principal: p,
            limit,
          }),
        };
      },
      notification_rules_get: ({ principal: p }) => {
        owner(p);
        return getNotificationRules(this.store);
      },
      notification_rules_set: ({ principal: p }, a) => {
        owner(p);
        const category = text(a.category, 'category', 64) as NotificationCategory;
        if (!a.channels || typeof a.channels !== 'object' || Array.isArray(a.channels)) {
          throw new ApiError(400, 'channels object required');
        }
        try {
          return setNotificationRule(this.store, category, a.channels);
        } catch (e) {
          if (e instanceof Conflict) throw new ApiError(400, e.message);
          throw e;
        }
      },
      tasks_get: (ctx, a) => {
        const p = ctx.principal;
        const t = this.task(p, a.taskId);
        return this.withCore(t.projectId, (c) => {
          const f = c.facts(t.id);
          const pipeline = this.store.get<Pipeline>('pipelines', t.id);
          const currentGateChecks = pipeline?.candidateId
            ? listGateCheckResults(this.store, t.id, pipeline.candidateId).filter(
                (r) => r.specVersion === t.specVersion && !r.invalidatedAt,
              )
            : [];
          const allCandidates = this.store
            .all<Candidate>('candidates')
            .filter((candidate) => candidate.taskId === t.id)
            .sort((x, y) => x.createdAt - y.createdAt);
          const latestNonBaseline = [...allCandidates]
            .reverse()
            .find((candidate) => candidate.purpose !== 'baseline' && candidate.kind !== 'replay');
          const baselineCandidate = [...allCandidates]
            .reverse()
            .find((candidate) => candidate.purpose === 'baseline' && !candidate.mergeEntryId);
          const baseCommit = latestNonBaseline?.base ?? baselineCandidate?.tree ?? null;
          const routingRows = this.store.db
            .prepare(
              'SELECT id, phase, chosen_integration_id, doc, created_at FROM routing_decisions WHERE task_id=? ORDER BY created_at, rowid',
            )
            .all(t.id) as {
            id: string;
            phase: string;
            chosen_integration_id: string | null;
            doc: string;
            created_at: number;
          }[];
          const routingDecisions = routingRows.map((r) => {
            let parsed: Record<string, unknown> = {};
            try {
              parsed = JSON.parse(String(r.doc)) as Record<string, unknown>;
            } catch {
              parsed = {};
            }
            const reqPref =
              parsed.requestedPreference &&
              typeof parsed.requestedPreference === 'object' &&
              typeof (parsed.requestedPreference as { integrationId?: unknown }).integrationId ===
                'string'
                ? {
                    integrationId: String(
                      (parsed.requestedPreference as { integrationId: string }).integrationId,
                    ),
                    model:
                      typeof (parsed.requestedPreference as { model?: unknown }).model === 'string'
                        ? (parsed.requestedPreference as { model: string }).model
                        : null,
                  }
                : typeof parsed.preferredIntegrationId === 'string'
                  ? {
                      integrationId: parsed.preferredIntegrationId,
                      model:
                        typeof parsed.preferredModel === 'string' ? parsed.preferredModel : null,
                    }
                  : null;
            const rawCandidates = Array.isArray(parsed.candidates) ? parsed.candidates : undefined;
            const candidates = rawCandidates?.map((entry) => {
              const rec = (entry ?? {}) as Record<string, unknown>;
              const integrationId = String(rec.integrationId ?? rec.id ?? '');
              const selected =
                typeof rec.selected === 'boolean'
                  ? rec.selected
                  : integrationId !== '' && integrationId === r.chosen_integration_id;
              const reason =
                typeof rec.reason === 'string'
                  ? rec.reason
                  : Array.isArray(rec.rejected) && rec.rejected.length > 0
                    ? rec.rejected.join(', ')
                    : null;
              return {
                integrationId,
                selected,
                reason,
                ...(Array.isArray(rec.rejected) ? { rejected: rec.rejected } : {}),
                ...(Array.isArray(rec.missing) ? { missing: rec.missing } : {}),
                ...(typeof rec.quotaResetsAt === 'number'
                  ? { quotaResetsAt: rec.quotaResetsAt }
                  : {}),
                ...(typeof rec.independenceLevel === 'string'
                  ? { independenceLevel: rec.independenceLevel }
                  : {}),
              };
            });
            return {
              id: r.id,
              phase: r.phase,
              chosen: r.chosen_integration_id ?? null,
              ...(typeof parsed.runId === 'string' ? { runId: parsed.runId } : {}),
              effectiveModel:
                typeof parsed.effectiveModel === 'string' ? parsed.effectiveModel : null,
              requestedPreference: reqPref,
              deviatedFromUserChoice: parsed.deviatedFromUserChoice === true,
              deviationReason:
                typeof parsed.deviationReason === 'string' ? parsed.deviationReason : null,
              ...(candidates ? { candidates } : {}),
              createdAt: Number(r.created_at),
            };
          });
          const activeLock =
            (t.authorTestsLock &&
            !t.authorTestsLock.invalidatedAt &&
            t.authorTestsLock.specVersion === t.specVersion
              ? t.authorTestsLock
              : null) ??
            (pipeline?.authorTestsLock &&
            !pipeline.authorTestsLock.invalidatedAt &&
            pipeline.authorTestsLock.specVersion === t.specVersion
              ? pipeline.authorTestsLock
              : null);
          const activeRed =
            (t.redTestEvidence &&
            !t.redTestEvidence.invalidatedAt &&
            t.redTestEvidence.specVersion === t.specVersion
              ? t.redTestEvidence
              : null) ??
            (pipeline?.redTestEvidence &&
            !pipeline.redTestEvidence.invalidatedAt &&
            pipeline.redTestEvidence.specVersion === t.specVersion
              ? pipeline.redTestEvidence
              : null);
          const authorTests =
            t.authorTestsEnabled ||
            t.riskLevel === 'high' ||
            activeLock ||
            activeRed ||
            pipeline?.stage === 'author_tests'
              ? {
                  enabled: Boolean(t.authorTestsEnabled),
                  status: activeLock
                    ? ('locked' as const)
                    : activeRed
                      ? activeRed.assertionRedVerified
                        ? ('red_verified' as const)
                        : ('failed' as const)
                      : pipeline?.stage === 'author_tests' && (pipeline.qaRunId || t.activeRun)
                        ? ('running' as const)
                        : ('pending' as const),
                  ...(activeRed?.summary ? { summary: activeRed.summary } : {}),
                }
              : null;
          const openRev = this.revisions.openForTask(t.id);
          const activeRevision = openRev ? this.revisions.get(openRev.id) : null;
          const hasOpenAcceptanceRequest = f.requests.some(
            (r) => r.status === 'open' && r.kind === 'acceptance',
          );
          const humanAcceptanceCandidateId = pipeline?.candidateId ?? latestNonBaseline?.id ?? null;
          const humanAcceptanceRequired = Boolean(
            (pipeline && (pipeline.humanRequired || pipeline.riskFloor === 'high')) ||
              hasOpenAcceptanceRequest,
          );
          const humanAcceptanceApproved = Boolean(
            humanAcceptanceCandidateId &&
              this.store
                .all<Approval>('approvals')
                .some(
                  (ap) =>
                    !ap.ineligibleAt &&
                    ap.taskId === t.id &&
                    ap.candidateId === humanAcceptanceCandidateId &&
                    ap.specVersion === t.specVersion &&
                    ap.inputSeq === t.inputSeq &&
                    (pipeline ? ap.policyVersion === pipeline.policyVersion : true),
                ),
          );
          const { linkedRepair, ...summary } = t;
          const canReadEvidence =
            ctx.cookieSession &&
            isCommandCenterUser(ctx) &&
            p.role === 'owner' &&
            !p.taskIds &&
            channelOf(p) === 'local';
          const budget = attemptBudget(t, f.attempts, pipeline);
          const reviews = this.store.all<Review>('reviews').filter((r) => r.taskId === t.id);
          const evidence = canReadEvidence
            ? taskEvidence(this.store, t, pipeline, allCandidates, reviews, currentGateChecks)
            : undefined;
          const retries = reviewTimeoutRetries(this.directory, t, pipeline, f.attempts);
          return {
            task: linkedRepair && !canReadEvidence ? summary : t,
            attemptBudget: budget,
            attemptExtension: canReadEvidence
              ? extensionOffer(this.store, t, pipeline, f.attempts)
              : undefined,
            reviewTimeoutRetries: retries,
            reviewRetry: canReadEvidence
              ? reviewRetryView(this.store, t, pipeline, retries, budget.exhausted)
              : undefined,
            reviewSplit: reviewSplitView(
              this.store,
              t,
              f.requests,
              Boolean(canReadEvidence),
              !!openRev,
            ),
            execution: taskExecution(this.store, t, ['owner', 'coordinator'].includes(p.role)),
            branch: (pipeline as { branch?: string } | undefined)?.branch ?? taskBranch(t),
            baseCommit,
            candidateRisk: pipeline?.candidateId
              ? this.store.get<Candidate>('candidates', pipeline.candidateId)?.risk
              : undefined,
            gateChecks: Array.from(
              evidence?.visibleGates ??
                new Map(currentGateChecks.map((r) => [r.ruleId, r])).values(),
              ({ id, ruleId, gateLevel, status, blocking, summary, errorKind, offending }) => ({
                id,
                ruleId,
                gateLevel,
                status,
                blocking,
                summary,
                errorKind,
                offending,
              }),
            ),
            requests: f.requests,
            attempts: f.attempts.map((x) => ({
              runId: x.runId,
              routingDecisionId: x.routingDecisionId,
              phase: x.phase,
              status: x.status,
              driver: x.driver,
              failureKind: x.failureKind,
              error: (x as { error?: string | null }).error ?? null,
            })),
            notices: f.notices,
            // Events repeated while the task waited in RECOVERING are counted, not repeated in the feed.
            repeatedEvents: (
              this.store.db
                .prepare(
                  'SELECT cursor, kind, repeat_count, last_seen_at FROM events WHERE task_id=? AND repeat_count>0 ORDER BY cursor',
                )
                .all(t.id) as {
                cursor: number;
                kind: string;
                repeat_count: number;
                last_seen_at: number | null;
              }[]
            ).map((e) => ({
              cursor: e.cursor,
              kind: e.kind,
              repeatCount: e.repeat_count,
              lastSeenAt: e.last_seen_at,
            })),
            candidates: allCandidates.map(
              ({
                id,
                tree,
                base,
                specVersion,
                purpose,
                kind,
                createdAt,
                excluded_generated,
                scopeViolations,
              }) => ({
                id,
                tree,
                base,
                specVersion,
                purpose,
                ...(kind === 'replay' ? { kind } : {}),
                createdAt,
                excluded_generated,
                scopeViolations,
              }),
            ),
            routingDecisions,
            ...(t.status === 'QUEUED'
              ? { queueWait: new Scheduler(this.store).queueWait(t, p.taskIds) }
              : {}),
            repairRouting:
              (pipeline as { repairRouting?: unknown[] } | undefined)?.repairRouting ?? [],
            developerHistory: pipeline?.developerHistory ?? [],
            authorTests,
            activeRevision,
            humanAcceptance: {
              required: humanAcceptanceRequired,
              candidateId: humanAcceptanceCandidateId,
              approved: humanAcceptanceApproved,
            },
            relation: this.store.get<Relation>('relations', t.id) ?? null,
            reviews,
            ...(evidence
              ? {
                  ...taskJournal(
                    this.store,
                    t,
                    evidence,
                    f.attempts,
                    f.requests,
                    f.effects,
                    routingDecisions,
                  ),
                  verification: evidence.verification,
                  authorizationCheck: taskAuthorizationCheck(t, f.requests, f.currentPolicy),
                }
              : { progress: taskProgress(this.store, t, undefined, f.attempts) }),
            activity: taskActivity(this.store, t, pipeline, f.attempts, reviews, currentGateChecks),
            findings: this.store.all<Finding>('findings').filter((r) => r.taskId === t.id),
          };
        });
      },
      tasks_events: ({ principal: p }, a) => {
        const projectId = text(a.projectId, 'projectId', 200);
        projectAccess(p, projectId);
        const after = a.after ?? 0;
        if (!Number.isSafeInteger(after) || after < 0)
          throw new ApiError(400, 'invalid cursor', 'invalid_cursor');
        const rawLimit = a.limit ?? 100;
        if (!Number.isSafeInteger(rawLimit) || rawLimit < 1)
          throw new ApiError(400, 'invalid limit');
        const limit = Math.min(100, rawLimit);
        this.syncEvents();
        if (after > 0) {
          const cursorRow = this.store.db
            .prepare('SELECT project_id FROM feed WHERE cursor=?')
            .get(after) as { project_id: string } | undefined;
          if (!cursorRow || cursorRow.project_id !== projectId) {
            throw new ApiError(
              400,
              'invalid cursor: cursor does not exist or does not belong to project',
              'invalid_cursor',
            );
          }
        }
        const events = this.store.db
          .prepare(
            'SELECT * FROM feed WHERE project_id=? AND cursor>?' +
              (p.taskIds ? ' AND task_id IN (' + p.taskIds.map(() => '?').join(',') + ')' : '') +
              ' ORDER BY cursor LIMIT ?',
          )
          .all(projectId, after, ...(p.taskIds ?? []), limit)
          .map((e) => {
            const decoded = decodeFeedEvent(String(e.source), String(e.kind), String(e.doc));
            const payload = decoded.ok ? decoded.payload : JSON.parse(String(e.doc));
            return {
              cursor: Number(e.cursor),
              kind: String(e.kind),
              ...payload,
            };
          });
        const nextCursor = events.length ? events[events.length - 1].cursor : after;
        return { events, nextCursor };
      },
      tasks_cancel: ({ principal: p }, a) => {
        manage(p);
        const t = this.task(p, a.taskId);
        return this.withCore(t.projectId, (c) => {
          // Persist cancel request and return immediately without calling core.step() (R12.7).
          if (a.expectedStatus && t.status !== a.expectedStatus && t.status !== 'CANCELLED')
            throw new ApiError(409, 'task status changed');
          if (!terminal.has(t.status) && t.stopRequested !== 'cancel') {
            if (t.status === 'DRAFT') {
              this.investigations.stop(t.id);
              closeDraftSession(this.store, t.id);
            }
            c.cancel(t.id);
          }
          return c.task(t.id);
        });
      },
      tasks_answer: ({ principal: p }, a) => {
        const t = this.task(p, a.taskId);
        return this.withCore(t.projectId, (c) => {
          const request = c.facts(t.id).requests.find((r) => r.id === a.requestId);
          if (!request) throw new ApiError(403, 'request access denied');
          if (
            request.kind === 'dependency_cache_missing' ||
            sizeBlock(this.store, t, request) ||
            request.meta?.action === 'retry_routing'
          )
            throw new ApiError(
              409,
              'use the original request decision',
              'dedicated_action_required',
            );
          c.answer(a.requestId, text(a.text, 'text'));
          return { answered: true };
        });
      },
      tasks_start: ({ principal: p }, a) => {
        manage(p);
        const t = this.task(p, a.taskId);
        return this.store.tx(() => {
          this.requiredVersion(t.projectId);
          if (this.store.get<Relation>('relations', t.id)?.needsDefinition)
            throw new ApiError(409, 'define follow-up acceptance first');
          const missingField = this.contracts
            .availability(t.id)
            .confirm.reasons.find((reason) => reason.code === 'missing_field');
          if (missingField) throw new ApiError(409, missingField.message, 'incomplete_contract');

          throw new ApiError(409, 'review the draft before starting', 'draft_binding_required');
        });
      },
      tasks_define: ({ principal: p }, a) => {
        manage(p);
        const t = this.task(p, a.taskId);
        if (t.status !== 'DRAFT' || this.store.get('pipelines', t.id))
          throw new ApiError(409, 'only unstarted drafts can be defined');
        text(a.scope, 'scope');
        if (
          !Array.isArray(a.acceptance) ||
          !a.acceptance.length ||
          a.acceptance.some((x: unknown) => !text(x, 'acceptance'))
        )
          throw new ApiError(400, 'acceptance required');
        return this.store.tx(() => {
          t.fieldSources = { ...t.fieldSources, scope: 'user', acceptance: 'user' };
          t.scopePaths = undefined;
          t.scope = a.scope;
          t.acceptance = a.acceptance;
          t.acceptanceIds = (a.acceptance as string[]).map((_, idx) => `AC-${idx + 1}`);
          t.specVersion += 1;
          t.version += 1;
          this.store.put('tasks', t.id, t);
          const relation = this.store.get<Relation>('relations', t.id);
          if (relation) this.store.put('relations', t.id, { ...relation, needsDefinition: false });
          return this.store.get<Task>('tasks', t.id)!;
        });
      },
      tasks_pause: ({ principal: p }, a) => {
        manage(p);
        const t = this.task(p, a.taskId);
        return this.withCore(t.projectId, (core) => {
          core.pause(t.id);
          return core.task(t.id);
        });
      },
      tasks_resume: (ctx, a) => {
        if (a.requestId !== undefined) {
          if (!isCommandCenterUser(ctx)) throw new ApiError(403, 'Command Center user required');
          requireCookieSession(ctx.cookieSession);
        }
        return this.resumeTask(ctx.principal, a.taskId, a.requestId);
      },
      tasks_approve: ({ principal: p }, a) => {
        owner(p);
        this.task(p, a.taskId);
        if (a.requestId !== undefined) {
          const req = this.store.get<InputRequest>('requests', text(a.requestId, 'requestId', 200));
          if (
            !req ||
            req.taskId !== a.taskId ||
            req.status !== 'open' ||
            req.kind !== 'acceptance' ||
            req.question !== 'Human acceptance required for candidate ' + a.candidateId
          )
            throw new ApiError(409, 'Acceptance request changed. Refresh before retrying.');
        }
        this.flow.approve(a.taskId, a.candidateId, text(a.source, 'source'));
        return { approved: true };
      },
      task_attempt_extend: (ctx, a) => {
        owner(ctx.principal);
        requireCookieSession(ctx.cookieSession);
        if (
          !isCommandCenterUser(ctx) ||
          ctx.principal.taskIds ||
          channelOf(ctx.principal) !== 'local'
        )
          throw new ApiError(403, 'local project owner required');
        return this.store.tx(() => {
          const task = this.task(ctx.principal, text(a.taskId, 'taskId', 200));
          return this.withCore(task.projectId, (core) =>
            extendAttempt(core, task, ctx.principal.id, a.revision),
          );
        });
      },
      task_review_retry: (ctx, a) => {
        owner(ctx.principal);
        requireCookieSession(ctx.cookieSession);
        if (
          !isCommandCenterUser(ctx) ||
          ctx.principal.taskIds ||
          channelOf(ctx.principal) !== 'local'
        )
          throw new ApiError(403, 'local project owner required');
        return this.store.tx(() => {
          const task = this.task(ctx.principal, a.taskId);
          return this.withCore(task.projectId, (core) =>
            retryReview(core, this.directory, task, ctx.principal.id, a.revision),
          );
        });
      },
      task_review_split: (ctx, a) => {
        owner(ctx.principal);
        requireCookieSession(ctx.cookieSession);
        if (
          !isCommandCenterUser(ctx) ||
          ctx.principal.taskIds ||
          channelOf(ctx.principal) !== 'local'
        )
          throw new ApiError(403, 'local project owner required');
        return this.store.tx(() => {
          const task = this.task(ctx.principal, text(a.taskId, 'taskId', 200));
          return this.withCore(task.projectId, (core) =>
            splitReview(
              this.store,
              core,
              this.contracts,
              task,
              ctx.principal.id,
              a,
              !!this.revisions.openForTask(task.id),
              (taskId) =>
                this.emit(task.projectId, 'task.submitted', { taskId, parentId: task.id }, taskId),
            ),
          );
        });
      },
      task_rework: (ctx, a) => {
        const { principal: p, via } = ctx;
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        const reason = redactText(text(a.reason, 'reason', 4000));
        try {
          return this.store.tx(() => {
            const { prior, record } = this.reportCommand(ctx, a, 'rework');
            if (prior) {
              const child = this.task(p, prior.id);
              if (
                child.projectId !== t.projectId ||
                this.store.get<Relation>('relations', child.id)?.parentId !== t.id
              )
                throw new Conflict('rework receipt unavailable');
              return { taskId: child.id, status: child.status, parentTaskId: t.id };
            }
            const inputId = 'rework:' + hash(JSON.stringify([p.id, t.id, a.idempotencyKey]));
            const prepared = prepareTaskRework(this.store, {
              taskId: t.id,
              reason,
              actor: p.id,
            });
            const draft = this.contracts.submitDraft({
              projectId: t.projectId,
              inputId,
              sourceId: p.id,
              goal: prepared.goal,
              fieldSource: 'user',
            });
            const updated = this.contracts.updateDraftFields({
              taskId: draft.id,
              patch: {
                title: prepared.title,
                goal: prepared.goal,
                ...(prepared.scope ? { scope: prepared.scope } : {}),
                ...(prepared.scopePaths?.length ? { scopePaths: prepared.scopePaths } : {}),
                ...(prepared.acceptance.length ? { acceptance: prepared.acceptance } : {}),
                ...(prepared.acceptanceItems?.length
                  ? { acceptanceItems: prepared.acceptanceItems }
                  : {}),
                ...(prepared.riskLevel ? { riskLevel: prepared.riskLevel } : {}),
                ...(prepared.invariants?.length ? { invariants: prepared.invariants } : {}),
                ...(prepared.interfaceSignatures?.length
                  ? { interfaceSignatures: prepared.interfaceSignatures }
                  : {}),
                ...(prepared.minReviewerIndependence
                  ? { minReviewerIndependence: prepared.minReviewerIndependence }
                  : {}),
              },
              source: 'user',
              authorizingUser: p.id,
            });
            if (prepared.developerPreference) {
              this.contracts.setDeveloperPreference({
                taskId: draft.id,
                integrationId: prepared.developerPreference.integrationId,
                model: prepared.developerPreference.model ?? null,
              });
            }
            const storedDraft = this.store.get<Task>('tasks', draft.id) ?? updated.task;
            const nextNotes = [
              ...(storedDraft.draftNotes ?? []),
              {
                id: randomUUID(),
                text: prepared.reworkNote,
                source: 'user' as const,
                refs: [t.id],
              },
            ];
            this.store.put('tasks', draft.id, { ...storedDraft, draftNotes: nextNotes });
            this.store.put('relations', draft.id, {
              id: draft.id,
              parentId: t.id,
              needsDefinition: false,
              rework: {
                candidateId: a.candidateId,
                specVersion: a.specVersion,
                resultVersion: a.resultVersion,
                at: this.flow.now(),
              },
            } satisfies Relation);
            const gates = this.startGates(t.projectId, draft, p);
            const avail = this.contracts.availability(draft.id, gates);
            let finalTask = this.store.get<Task>('tasks', draft.id)!;
            if (avail.confirm.available) {
              const started = this.contracts.startDraft({
                taskId: draft.id,
                mode: 'confirm',
                decidedBy: p.id,
                via: via as 'command_center',
                extraGates: gates,
              });
              finalTask = started.task;
            }
            this.emit(
              t.projectId,
              'task.reworked',
              {
                parentTaskId: t.id,
                taskId: finalTask.id,
                status: finalTask.status,
                cancelledMergeEntryIds: prepared.cancelledMergeEntryIds,
              },
              finalTask.id,
            );
            record(finalTask.id);
            return {
              taskId: finalTask.id,
              status: finalTask.status,
              parentTaskId: t.id,
            };
          });
        } catch (e) {
          if (e instanceof Conflict) throw new ApiError(409, e.message);
          throw e;
        }
      },
      finish: denyDone,
      tasks_finish: denyDone,
      tasks_complete: denyDone,
      tasks_done: denyDone,
    };
  }
  requireDraftProject(p: Principal, projectId: string) {
    const row = this.projectRow(p, projectId);
    if (this.draining || row.lifecycle !== 'active') throw new ApiError(409, 'project unavailable');
    return row;
  }
  quickDraftId(p: Principal, projectId: string, inputId: string) {
    projectAccess(p, projectId);
    if (!isQuickInput(inputId)) throw new ApiError(400, 'invalid quick input');
    const key = hash(p.id + ':' + projectId + ':' + inputId);
    return this.store.get<{ taskId?: string }>('submissions', key)?.taskId;
  }
  private draftProgress(p: Principal, projectId: string, taskId: string): DraftProgress {
    const task = this.task(p, taskId);
    if (task.projectId !== projectId) throw new ApiError(403, 'task access denied');
    this.projectRow(p, projectId);
    const handoff = draftHandoff(this.store, task);
    return {
      handoff,
      progress: taskProgress(this.store, task),
      summary: {
        acceptanceCount: task.acceptance?.length ?? 0,
        scopePathCount: task.scopePaths?.length ?? null,
      },
      needsYou:
        handleNeedsYouList(this.store, { ...p, taskIds: [task.id] }, { projectId, limit: 1 }).items
          .length > 0,
    };
  }
  private contractRevisionHandlers(): RpcHandlerMap {
    return {
      draft_import_read: ({ principal: p, cookieSession }, a) => {
        requireCookieSession(cookieSession);
        const task = this.task(p, text(a.taskId, 'taskId', 200));
        if (task.projectId !== a.projectId) throw new ApiError(403, 'task access denied');
        this.requireDraftProject(p, task.projectId);
        if (task.status !== 'DRAFT' || draftRevision(this.store, task) !== a.expectedRevision)
          staleDraft();
        return readDraftImport(
          this.store,
          this.directory,
          task.id,
          text(a.importId, 'importId', 200),
        );
      },
      draft_prefill_take: ({ principal: p, cookieSession }, a) => {
        const projectId = text(a.projectId, 'projectId', 200);
        this.requireDraftProject(p, projectId);
        return this.draftPrefills.take(
          p,
          projectId,
          requireCookieSession(cookieSession),
          text(a.marker, 'marker', 64),
        );
      },
      draft_resolve: ({ principal: p, cookieSession }, a) => {
        requireCookieSession(cookieSession);
        const projectId = text(a.projectId, 'projectId', 200);
        this.requireDraftProject(p, projectId);
        if (Object.keys(a).length !== 3) throw new ApiError(400, 'invalid handoff');
        const progress = this.draftProgress(p, projectId, text(a.taskId, 'taskId', 200));
        if (progress.handoff.revision !== a.revision) staleDraft();
        return progress;
      },
      draft_lookup: ({ principal: p, cookieSession }, a) => {
        requireCookieSession(cookieSession);
        const projectId = text(a.projectId, 'projectId', 200);
        this.requireDraftProject(p, projectId);
        const shortId = text(a.shortId, 'shortId', 4).toUpperCase();
        if (!/^[0-9A-F]{4}$/.test(shortId)) throw new ApiError(400, 'invalid short id');
        const entries = this.store.db
          .prepare("SELECT id FROM tasks WHERE project_id=? AND status='DRAFT' ORDER BY id")
          .all(projectId);
        const matches = entries
          .map((e) => String(e.id))
          .filter(
            (id) =>
              (!p.taskIds || p.taskIds.includes(id)) && draftShortId(projectId, id) === shortId,
          )
          .map((id) => this.draftProgress(p, projectId, id));
        return { matches };
      },
      baton_draft_card: ({ principal: p, via }, a): DraftCard => {
        if (via !== 'mcp' || p.projects.length !== 1 || p.projects[0] === '*')
          throw new ApiError(403, 'project MCP session required');
        if (
          Object.keys(a).length !== 3 ||
          typeof a.revision !== 'string' ||
          !/^[a-f0-9]{64}$/.test(a.revision)
        )
          throw new ApiError(400, 'expected a versioned draft receipt');
        const projectId = text(a.projectId, 'projectId', 200);
        const project = this.requireDraftProject(p, projectId);
        const task = this.task(p, text(a.taskId, 'taskId', 200));
        if (task.projectId !== projectId || task.linkedRepair)
          throw new ApiError(403, 'task access denied');
        if (task.status !== 'DRAFT') staleDraft();
        const handoff = draftHandoff(this.store, task);
        if (handoff.revision !== a.revision) staleDraft();
        return {
          handoff,
          projectName: project.name,
          title: task.title?.trim() || task.goal,
          acceptance: [...task.acceptance],
        };
      },
      baton_task_status: ({ principal: p, via }, a): DraftStatusReply => {
        const projectId = text(a.projectId, 'projectId', 200);
        this.projectRow(p, projectId);
        let taskId: string | undefined;
        if (a.taskId !== undefined && Object.keys(a).length === 2)
          taskId = text(a.taskId, 'taskId', 200);
        else if (a.taskId === undefined && Object.keys(a).length === 3) {
          const inputId = text(a.inputId, 'inputId', 200);
          if (a.source === 'proposal') {
            taskId = this.store.get<{ taskId: string }>(
              'submissions',
              'propose:' + projectId + ':' + inputId,
            )?.taskId;
          } else if (a.source === 'quick') {
            if (via !== 'cli' && via !== 'command_center')
              throw new ApiError(403, 'local user required');
            taskId = this.quickDraftId(p, projectId, inputId);
            if (!taskId)
              return { found: false, pending: this.draftPrefills.has(p, projectId, inputId) };
          } else throw new ApiError(400, 'unknown draft source');
        } else throw new ApiError(400, 'expected one draft locator');
        return taskId
          ? { found: true, ...this.draftProgress(p, projectId, taskId) }
          : { found: false, pending: false };
      },
      draft_get: (ctx, a) => {
        const p = ctx.principal;
        if (a.expectedRevision !== undefined) {
          if (!isCommandCenterUser(ctx)) throw new ApiError(403, 'command center user required');
          requireCookieSession(ctx.cookieSession);
          if (!a.projectId) throw new ApiError(400, 'projectId required');
        }
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        if (
          t.linkedRepair &&
          (!ctx.cookieSession ||
            !isCommandCenterUser(ctx) ||
            p.role !== 'owner' ||
            p.taskIds ||
            channelOf(p) !== 'local')
        )
          throw new ApiError(403, 'repair requires a project owner Web session');
        const openQuestions = this.contracts.listOpenQuestions(t.id);
        const openQuestion = nextBlockingQuestion(openQuestions);
        const assumptions = this.contracts.listAssumptions(t.id);
        const decisions = this.contracts.listDecisions(t.id);
        const importedDiscussions = this.contracts.listImportedDiscussions(t.id);
        const messages = this.store.db
          .prepare('SELECT seq, author, text, at FROM draft_messages WHERE task_id=? ORDER BY seq')
          .all(t.id)
          .map((r) => ({
            seq: Number(r.seq),
            author: String(r.author),
            text: String(r.text),
            at: Number(r.at),
          }));
        const latestRound = this.store.db
          .prepare('SELECT round FROM coordinator_runs WHERE task_id=? ORDER BY round DESC LIMIT 1')
          .get(t.id);
        const gates = this.startGates(t.projectId, t, p);
        const handoff = draftHandoff(this.store, t, gates.facts);
        if (a.projectId !== undefined && a.projectId !== t.projectId)
          throw new ApiError(403, 'task access denied');
        if (a.expectedRevision !== undefined && a.expectedRevision !== handoff.revision)
          staleDraft();
        const avail: DraftAvailability = this.contracts.availability(t.id, gates);
        const { assessment } = avail;
        return {
          ...(isCommandCenterUser(ctx)
            ? {
                handoff,
                revision: handoff.revision,
                startFacts: gates.facts,
                attemptBudget: attemptBudget(t, []),
                ...(t.linkedRepair && { repairReason: gates.repairReason }),
                ...(assessment
                  ? { summary: assessment.summary, readiness: assessment.readiness }
                  : {}),
              }
            : {}),
          task: t,
          fieldSources: t.fieldSources ?? {},
          modifiedFields: t.modifiedFields ?? [],
          suggestions: t.draftSuggestions ?? [],
          openQuestion,
          openQuestions,
          inferredAnswer: t.inferredAnswer ?? null,
          assumptions,
          notes: t.draftNotes ?? [],
          decisions,
          rejectedAlternatives: decisions.filter(
            (d: { kind?: string }) => d.kind === 'rejected_alternative',
          ),
          importedDiscussion: importedDiscussions.at(-1) ?? null,
          importedDiscussions,
          coordinatorProgress: {
            status: t.coordinatorPending?.length
              ? 'running'
              : (t.coordinatorStatus?.state ?? 'idle'),
            toolCalls: this.store.db
              .prepare(
                "SELECT json_extract(doc,'$.tool') AS tool,coalesce(json_extract(doc,'$.path'),json_extract(doc,'$.pattern')) AS target,json_extract(doc,'$.at') AS at FROM feed WHERE task_id=? AND kind='coordinator.progress' AND json_extract(doc,'$.roundId')=(SELECT id FROM coordinator_runs WHERE task_id=? ORDER BY round DESC LIMIT 1) ORDER BY cursor DESC LIMIT 30",
              )
              .all(t.id, t.id)
              .reverse(),
            thinkingSummary: latestRound
              ? latestDisplaySummary(this.directory, t.id, Number(latestRound.round))
              : null,
            unavailableReason: t.coordinatorStatus?.reason ?? null,
            budgetExceeded: t.coordinatorStatus?.state === 'budget_exceeded',
          },
          developerPreference: t.developerPreference ?? null,
          startAvailability: {
            confirm: {
              available: avail.confirm.available,
              reasons: avail.confirm.reasons.map((r) => ({
                code: r.code,
                text: r.message,
                link: r.settingsLink,
              })),
            },
            defaults: {
              available: avail.defaults.available,
              reasons: avail.defaults.reasons.map((r) => ({
                code: r.code,
                text: r.message,
                link: r.settingsLink,
              })),
            },
          },
          messages,
          riskLevel: t.riskLevel ?? 'standard',
          invariants: t.invariants ?? [],
          acceptanceItems: t.acceptanceItems ?? [],
          interfaceSignatures: t.interfaceSignatures ?? [],
          blindChecks: t.blindChecks ?? [],
          minReviewerIndependence: t.minReviewerIndependence ?? 'L2',
        };
      },
      draft_import: ({ principal: p }, a) =>
        this.store.tx(() => {
          manage(p);
          const content = redactText(text(a.content, 'content', 500_000));
          const task =
            typeof a.taskId === 'string' && a.taskId.trim()
              ? this.task(p, a.taskId.trim())
              : this.contracts.submitDraft({
                  projectId: this.project(p, text(a.projectId, 'projectId', 200)).id,
                  inputId: 'draft-import:' + randomUUID(),
                  goal: tr('导入讨论草稿', 'Imported discussion draft'),
                  fieldSource: 'coordinator',
                });
          if (task.status !== 'DRAFT') throw new ApiError(409, 'task_not_draft');
          const record = writeImportRecord(this.directory, task.id, content);
          const imported = this.contracts.importDiscussion({
            taskId: task.id,
            kind: a.kind ?? 'paste',
            content,
            contentRef: record.relPath,
            submitter: typeof a.submitter === 'string' ? a.submitter : p.id,
          });
          this.investigations.enqueue(task.id, 'extract');
          return { ...imported, taskId: task.id };
        }),
      draft_answer: ({ principal: p, via }, a) => {
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        return this.contracts.answerQuestion({
          taskId: t.id,
          questionId: text(a.questionId, 'questionId', 200),
          optionId: text(a.optionId, 'optionId', 200),
          customText: typeof a.customText === 'string' ? a.customText : undefined,
          decidedBy: p.id,
          identity: identityOf(p),
          via: via as 'command_center' | 'cli' | 'mcp',
        });
      },
      draft_edit: ({ principal: p, via }, a) => {
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        const patch = a.patch as Record<string, unknown>;
        if (Array.isArray(patch.blindChecks) && patch.blindChecks.length > 0) {
          const effectiveRisk =
            patch.riskLevel === 'standard' || patch.riskLevel === 'high'
              ? patch.riskLevel
              : (t.riskLevel ?? 'standard');
          const gate = checkBlindCheckHardGate(this.store, {
            projectId: t.projectId,
            riskLevel: effectiveRisk,
            blindChecks: patch.blindChecks,
          });
          if (!gate.allowed) {
            throw new ApiError(409, gate.error ?? 'blind checks rejected by hard gate', gate.code, {
              certifiedHarnesses: gate.certifiedHarnesses,
              uncertifiedHarnesses: gate.uncertifiedHarnesses,
            });
          }
        }
        const result = this.contracts.updateDraftFields({
          taskId: t.id,
          patch,
          ...(via === 'command_center' && p.role === 'owner' ? { authorizingUser: p.id } : {}),
          source: 'user',
        });
        const relation = this.store.get<Relation>('relations', t.id);
        if (
          relation?.needsDefinition &&
          Array.isArray(patch.acceptance) &&
          patch.acceptance.length &&
          (result.task.scope?.trim() || result.task.scopePaths?.length)
        )
          this.store.put('relations', t.id, { ...relation, needsDefinition: false });
        return result;
      },
      draft_invariant_confirm: ({ principal: p, via }, a) => {
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        return this.contracts.confirmInvariant({
          taskId: t.id,
          invariantId: text(a.invariantId, 'invariantId', 200),
          decidedBy: p.id,
          via: via as 'command_center' | 'cli' | 'mcp',
        });
      },
      draft_developer_preference_set: ({ principal: p }, a) => {
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        return this.contracts.setDeveloperPreference({
          taskId: t.id,
          integrationId: a.integrationId ?? null,
          model: a.model ?? null,
        });
      },
      integration_models_list: () => {
        const byId = new Map(
          this.store.all<Integration>('integrations').map((i) => [i.id, i] as const),
        );
        return this.contracts.listIntegrationModels().map((entry) => {
          const rec = byId.get(entry.id);
          return {
            integrationId: entry.id,
            kind: entry.kind,
            version: rec?.version ?? '',
            modelFamily: rec?.modelFamily ?? 'unknown',
            certifiedDeveloper: entry.developerVerified,
            quotaState: entry.quota.state,
            models: entry.models
              .filter((m): m is typeof m & { id: string } => typeof m.id === 'string')
              .map((m) => ({
                id: m.id,
                label: m.label,
                source: m.source,
              })),
            customModelAllowed: true,
          };
        });
      },
      developer_model_recover: ({ principal: p, via }, a) => {
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        return this.contracts.recoverDeveloperModel({
          taskId: t.id,
          action: a.action,
          integrationId: a.integrationId,
          model: a.model,
          decidedBy: p.id,
          via: via as 'command_center' | 'cli',
        });
      },
      tasks_draft_start: ({ principal: p, via }, a) => {
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        if (t.blindChecks && t.blindChecks.length > 0) {
          const gate = checkBlindCheckHardGate(this.store, {
            projectId: t.projectId,
            riskLevel: t.riskLevel ?? 'standard',
            blindChecks: t.blindChecks,
          });
          if (!gate.allowed) {
            throw new ApiError(409, gate.error ?? 'blind checks rejected by hard gate', gate.code, {
              certifiedHarnesses: gate.certifiedHarnesses,
              uncertifiedHarnesses: gate.uncertifiedHarnesses,
            });
          }
        }
        const extraGates = this.startGates(t.projectId, t, p);
        if (draftRevision(this.store, t, extraGates.facts) !== a.expectedRevision) staleDraft();
        if (this.store.get<Relation>('relations', t.id)?.needsDefinition)
          throw new ApiError(409, 'define follow-up acceptance first');
        requireDraftReadiness(this.contracts.availability(t.id, extraGates), a.mode);
        const res = this.contracts.startDraft({
          taskId: t.id,
          mode: a.mode,
          ...(t.linkedRepair && { repairDigest: a.repairDigest }),
          decidedBy: p.id,
          via: via as 'command_center' | 'cli',
          idempotencyKey: typeof a.idempotencyKey === 'string' ? a.idempotencyKey : undefined,
          extraGates,
        });
        closeDraftSession(this.store, t.id);
        return res;
      },
      baton_propose_task: ({ principal: p, via }, a) => {
        const projectId =
          typeof a.projectId === 'string' && a.projectId.trim()
            ? a.projectId.trim()
            : p.projects.length === 1 && p.projects[0] !== '*'
              ? p.projects[0]
              : text(a.projectId, 'projectId', 200);
        const project = this.project(p, projectId);
        const row = readProjectRow(this.store, project.id);
        const { projectId: _projectId, ...proposal } = a;
        if (row?.lifecycle !== 'active' || this.draining)
          throw new ApiError(409, 'project unavailable');
        if (p.taskIds) {
          const prior =
            typeof a.inputId === 'string'
              ? this.store.get<{ taskId: string }>(
                  'submissions',
                  'propose:' + project.id + ':' + a.inputId,
                )
              : undefined;
          if (!prior && typeof a.draftRef !== 'string')
            throw new ApiError(403, 'draft access denied');
          const id =
            prior?.taskId ??
            text(a.draftRef, 'draftRef', 206)
              .trim()
              .replace(/^draft:/, '');
          const original = this.task(p, id);
          if (original.projectId !== project.id || (!prior && original.status !== 'DRAFT'))
            throw new ApiError(403, 'draft access denied');
        }
        const result = proposeTask(this.store, {
          stateDir: this.directory,
          repoRoot: row?.repoPath ?? project.repo,
          rawInput: proposal,
          onProposed: (id) => this.investigations.enqueue(id, 'verify'),
          actor: {
            id: p.id,
            identity: identityOf(p) as 'user',
            via: via as 'command_center' | 'cli' | 'mcp',
            projectId: project.id,
            taskIds: p.taskIds,
          },
        });
        const progress = this.draftProgress(p, project.id, result.taskId);
        return { ...result, ...progress, status: progress.handoff.state };
      },
      draft_suggestion_accept: ({ principal: p, via }, a) => {
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        return acceptSuggestion(this.store, {
          taskId: t.id,
          suggestionId: text(a.suggestionId, 'suggestionId', 200),
          actor: { id: p.id, via: via as 'command_center' | 'cli' },
        });
      },
      draft_inferred_confirm: ({ principal: p, via }, a) => {
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        if (
          !t.inferredAnswer ||
          t.inferredAnswer.questionId !== a.questionId ||
          t.inferredAnswer.optionIndex !== a.optionIndex
        )
          throw new ApiError(409, 'inferred answer changed');
        return confirmInferredAnswer(this.store, {
          taskId: t.id,
          questionId: text(a.questionId, 'questionId', 200),
          optionIndex: Number(a.optionIndex),
          via: via as 'command_center' | 'cli' | 'mcp',
          answerFn: (input) =>
            this.contracts.answerQuestion({
              taskId: input.taskId,
              questionId: input.questionId,
              optionId: input.optionId,
              decidedBy: p.id,
              identity: identityOf(p),
              via: input.via,
            }),
        });
      },
      draft_message_send: ({ principal: p }, a) =>
        this.store.tx(() => {
          manage(p);
          const t = this.task(p, text(a.taskId, 'taskId', 200));
          if (t.status !== 'DRAFT') throw new ApiError(409, 'draft messages only allowed in DRAFT');
          const message = appendDraftMessage(this.store, t.id, p.id, text(a.text, 'text', 20000));
          this.investigations.enqueue(t.id, 'round');
          return { message, messages: listDraftMessages(this.store, t.id) };
        }),
      draft_investigate_stop: ({ principal: p }, a) => {
        manage(p);
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        if (t.status !== 'DRAFT') throw new ApiError(409, 'task_not_draft');
        this.investigations.stop(t.id);
        return { taskId: t.id };
      },
      draft_investigate_retry: ({ principal: p }, a) => {
        manage(p);
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        if (t.status !== 'DRAFT') throw new ApiError(409, 'task_not_draft');
        const res = this.investigations.retry(t.id);
        return { taskId: t.id, status: res.status };
      },
      contract_revision_create: ({ principal: p, via }, a) => {
        const t = this.task(p, text(a.taskId, 'taskId', 200));
        return this.revisions.create({
          taskId: t.id,
          diff: a.diff,
          origin: a.origin ?? 'manual',
          originRef: typeof a.originRef === 'string' ? a.originRef : undefined,
          createdBy: p.id,
          channel: via as 'command_center' | 'cli',
        });
      },
      contract_revision_update: ({ principal: p }, a) => {
        const revId = text(a.revisionId, 'revisionId', 200);
        const current = this.revisions.get(revId);
        this.task(p, current.revision.taskId);
        return this.revisions.update({ revisionId: revId, diff: a.diff });
      },
      contract_revision_get: ({ principal: p }, a) => {
        const revId = text(a.revisionId, 'revisionId', 200);
        const current = this.revisions.get(revId);
        this.task(p, current.revision.taskId);
        return current;
      },
      contract_revision_confirm: ({ principal: p, via }, a) => {
        const revId = text(a.revisionId, 'revisionId', 200);
        const current = this.revisions.get(revId);
        const t = this.task(p, current.revision.taskId);
        return this.withCore(t.projectId, (core) =>
          this.revisions.confirm({
            revisionId: revId,
            previewDigest: text(a.previewDigest, 'previewDigest', 200),
            idempotencyKey: text(a.idempotencyKey, 'idempotencyKey', 200),
            confirmedBy: p.id,
            confirmedVia: via as 'command_center' | 'cli',
            requestStop: (task, reuse) => core.requestRevisionStop(task.id, reuse),
          }),
        );
      },
      contract_revision_cancel: ({ principal: p }, a) => {
        const revId = text(a.revisionId, 'revisionId', 200);
        const current = this.revisions.get(revId);
        this.task(p, current.revision.taskId);
        return this.revisions.cancel({
          revisionId: revId,
          idempotencyKey: typeof a.idempotencyKey === 'string' ? a.idempotencyKey : undefined,
        });
      },
      contract_revision_retry_stop: ({ principal: p, via }, a) => {
        const revId = text(a.revisionId, 'revisionId', 200);
        const current = this.revisions.get(revId);
        this.task(p, current.revision.taskId);
        return this.revisions.retryStop({
          revisionId: revId,
          actor: { by: p.id, via: via as 'command_center' | 'cli' },
          idempotencyKey: typeof a.idempotencyKey === 'string' ? a.idempotencyKey : undefined,
        });
      },
    };
  }
  private messageHandlers(): RpcHandlerMap {
    return {
      messages_send: ({ principal: p }, a) => this.message(p, a),
      messages_list: ({ principal: p }, a) => {
        manage(p);
        projectAccess(p, a.projectId);
        return this.store.all<Message>('messages').filter((m) => m.projectId === a.projectId);
      },
      messages_route: ({ principal: p }, a) => {
        manage(p);
        const m = this.store.get<Message>('messages', a.messageId);
        if (!m) throw new ApiError(404, 'message missing');
        projectAccess(p, m.projectId);
        if (m.status !== 'pending') throw new ApiError(409, 'message already routed');
        return this.deliver(p, m, a.taskId);
      },
    };
  }
  private contextHandlers(): RpcHandlerMap {
    return {
      context_bind: ({ principal: p }, a) => {
        manage(p);
        const t = this.task(p, a.taskId),
          key = p.id + ':' + text(a.contextId, 'contextId', 200);
        this.store.tx(() =>
          this.store.put('bindings', key, { taskId: t.id, projectId: t.projectId }),
        );
        return { bound: t.id };
      },
      context_get: ({ principal: p }, a) => {
        const t = this.task(p, a.taskId);
        return this.withCore(t.projectId, (c) => {
          const ctx = new Contexts(c),
            access = {
              projectId: t.projectId,
              taskId: t.id,
              role:
                p.role === 'owner' || p.role === 'memory_reader'
                  ? ('coordinator' as const)
                  : p.role,
            };
          if (a.snapshotId) return ctx.readPage(access, a.snapshotId, Number(a.page ?? 0));
          const { pages, ...s } = ctx.assemble(access);
          return { ...s, pageCount: pages.length };
        });
      },
    };
  }
  private memoryHandlers(): RpcHandlerMap {
    return {
      memory_search: ({ principal: p }, a) => {
        const t = this.task(p, a.taskId);
        return this.memories.search(p, t, String(a.query ?? ''));
      },
      memory_get: ({ principal: p }, a) => this.memories.get(p, a.id),
      memory_list: ({ principal: p }, a) => this.memories.list(p, a.projectId),
      memory_create: ({ principal: p }, a) =>
        this.memories.create(
          p,
          a.projectId,
          a.content,
          a.roles ?? ['coordinator', 'developer'],
          false,
          { validDays: a.validDays },
        ),
      memory_propose: ({ principal: p }, a) =>
        this.memories.create(p, a.projectId, a.content, ['coordinator'], true, {
          sourceRefs: a.sourceRefs,
        }),
      memory_verify: ({ principal: p }, a) => this.memories.change(p, a.id, 'verify'),
      memory_retire: ({ principal: p }, a) => this.memories.change(p, a.id, 'retire'),
      memory_change: ({ principal: p }, a) => this.memories.change(p, a.id, a.operation, a.content),
    };
  }
  private externalToolHandlers(): RpcHandlerMap {
    return {
      external_tools_list: ({ principal: p }, a) => {
        projectAccess(p, a.projectId);
        return this.store
          .all<ToolGrant>('tool_grants')
          .filter((g) => g.projectId === a.projectId && g.roles.includes(p.role))
          .map((g) => ({ id: g.id, tools: g.tools }));
      },
      external_tools_call: ({ principal: p }, a) => {
        const g = this.store.get<ToolGrant>('tool_grants', a.id);
        if (
          !g ||
          !hasProjectAccess(p, g.projectId) ||
          !g.roles.includes(p.role) ||
          !g.tools.includes(a.tool)
        )
          throw new ApiError(403, 'external tool not granted');
        if (p.taskIds) {
          const t = this.task(p, a.taskId);
          if (t.projectId !== g.projectId) throw new ApiError(403, 'tool task mismatch');
        }
        const r = spawnSync(harnessPython(), [resolve('packages/harness/runtime/mcp_client.py')], {
          input: JSON.stringify({
            grant: g,
            tool: a.tool,
            arguments: a.arguments ?? {},
            cwd: resolve(this.directory),
          }),
          encoding: 'utf8',
          timeout: g.timeoutMs + 10000,
          maxBuffer: 2000000,
        });
        let result;
        try {
          result = JSON.parse(r.stdout);
        } catch {
          throw new ApiError(502, 'external tool protocol failure');
        }
        if (!result.cleanup?.quiescent || result.error)
          throw new ApiError(502, 'external tool failed or stop unconfirmed');
        this.emit(
          g.projectId,
          'external_tool.called',
          { id: g.id, tool: a.tool },
          a.taskId ?? null,
        );
        return result.result;
      },
    };
  }
  /** Pauses a purged project's executions; once all are confirmed stopped, runs the purge parts. */
  drainPurges() {
    for (const j of this.store.all<PurgeJob>('purge_jobs').filter((j) => j.status !== 'done')) {
      const live = this.store
        .all<Task>('tasks')
        .filter((t) => t.projectId === j.projectId && t.activeRun);
      if (live.length) {
        for (const t of live)
          this.withCore(
            j.projectId,
            (c) => {
              if (c.task(t.id).status === 'RUNNING') c.pause(t.id);
              if (t.activeRun) c.step(t.activeRun);
            },
            t.activeRun,
          );
        if (this.store.all<Task>('tasks').some((t) => t.projectId === j.projectId && t.activeRun))
          continue;
      }
      const finished = runPurge(this.store, this.directory, j.id, Date.now());
      if (finished.status === 'done') {
        const pending = this.store.get<{ jobId: string; by: string; via: string }>(
          'service_meta',
          `project_remove_pending:${j.projectId}`,
        );
        if (pending?.jobId === finished.id) {
          finalizeRemovingProject(this.store, this.directory, j.projectId, {
            by: pending.by,
            via: pending.via,
            counts: finished.counts,
            revokeCredentials: (id) => revokeProjectCredentials(this.directory, id),
          });
          this.store.tx(() => {
            this.store.db
              .prepare('DELETE FROM service_meta WHERE id = ?')
              .run(`project_remove_pending:${j.projectId}`);
          });
        }
      }
    }
  }
  async recoverChecks() {
    this.trials.recover();
    await this.caches.recover();
    await this.wizard.recoverJobs();
    for (const row of this.store.db
      .prepare(
        "SELECT DISTINCT p.id AS projectId, d.lockfile_hash AS lockfileHash,d.job_id AS jobId FROM requests r JOIN tasks t ON t.id=json_extract(r.doc,'$.taskId') JOIN projects p ON p.id=json_extract(t.doc,'$.projectId') JOIN dependency_caches d ON d.project_id=p.id AND d.lockfile_hash=json_extract(r.doc,'$.lockfileHash') WHERE json_extract(r.doc,'$.status')='open' AND json_extract(r.doc,'$.kind')='dependency_cache_missing' AND d.state='ready'",
      )
      .all()) {
      this.recovery.ready(String(row.projectId), String(row.lockfileHash), String(row.jobId));
    }
  }
  async finishManifestWatch() {
    await this.watching;
  }
  async finishBackgroundWork() {
    await Promise.allSettled([
      this.inspections.drain(),
      this.watching,
      this.investigations.drain(),
      this.trials.drain(),
      this.caches.drain(),
      this.integrations.drain(),
      this.wizard.drain(),
    ]);
    await this.trials.drain();
  }
  private collectReceipts() {
    reconcileOperations(this.store, (intent, actor) => {
      if (intent.entryId) cancelMergeEntry(this.store, { entryId: intent.entryId, actor });
      else this.withCore(intent.projectId, (c) => c.confirmCheckStop(intent.taskId));
    });
  }
  tick() {
    this.collectReceipts();
    if (!this.draining) this.edits.resume();
    this.investigations.tick(this.draining);
    if (!this.draining) {
      if (!this.watching && Date.now() >= this.nextManifestCheck) {
        this.nextManifestCheck = Date.now() + 60_000;
        const projects = this.store.db
          .prepare("SELECT id FROM projects WHERE lifecycle='active' AND target_branch IS NOT NULL")
          .all();
        this.watching = (async () => {
          for (const { id } of projects) {
            if (this.draining) break;
            try {
              await this.checks.watch(String(id));
              const imported = this.store.db
                .prepare(
                  "SELECT p.repo_path AS repo, p.target_branch AS branch FROM projects p JOIN import_wizards w ON w.project_id=p.id WHERE p.id=? AND p.lifecycle='active'",
                )
                .get(id);
              if (imported?.repo && imported.branch) {
                const git = defaultGitProbeRunner(String(imported.repo), [
                  'rev-parse',
                  '--verify',
                  `refs/heads/${imported.branch}^{commit}`,
                ]);
                if (git.status === 0)
                  refreshRules(this.store, String(id), String(imported.repo), git.stdout.trim());
              }
            } catch (error) {
              this.store.put('service_meta', 'manifest_watch_error:' + id, {
                at: Date.now(),
                reason: error instanceof Error ? error.message : 'manifest_unavailable',
              });
            }
          }
        })().finally(() => {
          this.watching = null;
        });
      }
      checkRepoAvailability(this.store, { gitRunner: this.gitRunner });
      if (Date.now() >= this.nextRevisionTimeoutCheck) {
        this.nextRevisionTimeoutCheck = Date.now() + 10_000;
        this.revisions.checkStopTimeouts();
      }
      if (Date.now() >= this.nextNoticeTimeoutCheck) {
        this.nextNoticeTimeoutCheck = Date.now() + 5_000;
        this.notifier.reconcileTimeouts(Date.now());
      }
      this.memories.drain();
      this.drainPurges();
      if (retentionDue(this.store, Date.now()))
        runRetention(this.store, {
          now: Date.now(),
          reason: 'scheduled',
          directory: this.directory,
        });
    }
    const blocked = new Set(
      [
        ...this.store.all<MemoryJob>('memory_jobs').filter((j) => j.status === 'pending'),
        ...this.store.all<PurgeJob>('purge_jobs').filter((j) => j.status !== 'done'),
      ].map((j) => j.projectId),
    );
    // Run cross-project Scheduler.evaluate() to update blocked_by(scope_overlap) and determine
    // which QUEUED tasks may be dispatched this tick without violating caps or overlaps (R9.1～9.8, R23.4).
    const activeProjectIds = new Set(
      (
        this.store.db.prepare("SELECT id FROM projects WHERE lifecycle='active'").all() as Array<{
          id: string;
        }>
      ).map((r) => r.id),
    );
    this.inspections.advance(blocked);
    if (!this.draining) this.recovery.workflow.advance();
    const scheduler = new Scheduler(this.store);
    const schedulePlan = this.draining ? null : scheduler.evaluate();
    const allowedQueued = new Map(schedulePlan?.dispatches.map((d) => [d.taskId, d]));
    for (const skip of schedulePlan?.skipped ?? []) {
      if (skip.reason !== 'no_eligible' && skip.reason !== 'quota_limited') continue;
      const task = this.store.get<Task>('tasks', skip.taskId)!;
      if (blocked.has(task.projectId)) continue;
      this.withCore(task.projectId, (core) => blockRouting(core, task, scheduler));
    }

    // Lazily materialize worktree + Pipeline for QUEUED tasks started via tasks_draft_start.
    if (!this.draining) {
      for (const t of this.store.all<Task>('tasks')) {
        if (t.status !== 'QUEUED' || t.activeRun) continue;
        if (this.store.get<Pipeline>('pipelines', t.id)) continue;
        if (blocked.has(t.projectId)) continue;
        if (!isProjectSchedulable(this.store, t.projectId)) continue;
        if (!allowedQueued.has(t.id)) continue;
        try {
          const project = this.store.get<Project>('projects', t.projectId);
          if (!project) throw new Error(`Project missing: ${t.projectId}`);
          const projectRow = readProjectRow(this.store, t.projectId);
          const repo = projectRow?.repoPath || project.repo;
          let ref = 'HEAD';
          if (projectRow?.targetBranch) {
            try {
              git(repo, ['rev-parse', '--verify', projectRow.targetBranch]);
              ref = projectRow.targetBranch;
            } catch {
              ref = 'HEAD';
            }
          }
          if (t.mergeFollowup?.kind === 'conflict') ref = t.mergeFollowup.target;
          this.withCore(t.projectId, (c) => {
            const workspacesDir = resolve(this.directory, 'workspaces');
            let ws: string;
            if (t.linkedRepair) {
              const plan = this.inspections.repairSource(t);
              const binding = reserveTaskWorkspace(this.store, t, workspacesDir, repo);
              ws = binding.workspace;
              prepareRepairWorkspace(this.store, binding.task, plan, repo, ws);
              this.inspections.repairSource(t);
            } else {
              ws = prepareDeveloperWorkspace(
                new Workspaces(c, resolve(this.directory, 'artifacts')),
                t,
                workspacesDir,
                repo,
                ref,
              );
            }
            const fresh = c.task(t.id);
            fresh.workspace = ws;
            this.store.put('tasks', t.id, fresh);
            this.authorizeWorkspaces(c, t.projectId, ws, { id: 'scheduler' });
          });
          const developer = allowedQueued.get(t.id)!.integrationId;
          const reviewers = (project.workflow?.reviewers ?? []).filter((id) => id !== developer);
          this.flow.configure(t.id, {
            developer,
            reviewers,
            checks: project.workflow?.checks ?? [],
            humanRequired: project.workflow?.humanRequired ?? false,
          });
        } catch (err) {
          this.withCore(t.projectId, (core) => core.pauseForFault(t.id, 'workspace', err));
        }
      }
    }

    for (const p of this.store.all<Pipeline>('pipelines')) {
      const t = this.store.get<Task>('tasks', p.id)!;
      if (blocked.has(t.projectId)) continue;
      if (this.draining && !t.activeRun) continue;
      if (!t.activeRun && !isProjectSchedulable(this.store, t.projectId)) continue;
      if (t.status === 'QUEUED' && !t.activeRun && !allowedQueued.has(t.id)) {
        continue;
      }
      if (
        t.status === 'WAITING_INPUT' &&
        p.stage === 'review' &&
        !t.activeRun &&
        this.withCore(t.projectId, (core) => core.retireReviewFault(t.id))
      )
        continue;
      if (t.status === 'PAUSED' && t.workflowFault && !t.activeRun) continue;
      if (!terminal.has(t.status) || t.activeRun) {
        try {
          if (
            t.linkedRepair &&
            t.status === 'QUEUED' &&
            p.stage === 'develop' &&
            !p.runId &&
            p.baselineIds.length >= p.checks.length
          )
            this.inspections.repairSource(t);
          this.flow.tick(t.id);
        } catch (error) {
          if (error instanceof DispatchCommitError) throw error;
          this.withCore(t.projectId, (core) => {
            const current = this.store.get<Pipeline>('pipelines', t.id);
            core.pauseForFault(
              t.id,
              current?.stage === 'review' && !current.runId && !core.task(t.id).activeRun
                ? 'review_dispatch'
                : 'workflow',
              error,
            );
          });
        }
      }
    }
    if (!this.draining) {
      const nowMs = Date.now();
      const recheckDue = nowMs >= this.nextMergeRecheck;
      if (recheckDue) this.nextMergeRecheck = nowMs + 10_000;
      for (const projectId of activeProjectIds) {
        if (blocked.has(projectId)) continue;
        if (!isProjectSchedulable(this.store, projectId)) continue;
        const row = readProjectRow(this.store, projectId);
        if (!row?.repoPath) continue;
        try {
          tickProjectMergeQueue(this.store, {
            projectId,
            repoPath: row.repoPath,
            remoteName: row.pushRemote,
            autoPush: row.pushAfterMerge,
            requireSigning: row.requireSigning,
            signRetrySeconds: row.signRetrySeconds,
            now: this.flow.now(),
            recheckDue,
          });
        } catch {
          // Isolate per-project git/merge errors so one project never stalls the service tick loop.
        }
      }
    }
    this.syncEvents();
  }

  private buildTaskEvidence(t: Task, category: string): { content: string; purged?: boolean } {
    const supported = new Set(['diff', 'checks', 'review', 'routing', 'turns', 'events', 'audit']);
    if (!supported.has(category)) {
      throw new ApiError(400, `unknown evidence category: ${category}`);
    }

    const projectPurged = Boolean(
      this.store.db.prepare('SELECT 1 FROM purge_markers WHERE project_id=?').get(t.projectId),
    );
    const facts = collectReportFacts(this.store, t.id);
    if (!facts) throw new ApiError(404, 'task missing');
    const itemPurged =
      Boolean(facts.checks?.some((c) => c.purgedAt != null)) ||
      Boolean(facts.reviews?.some((r) => r.purgedAt != null)) ||
      Boolean(facts.candidates?.some((c) => c.purgedAt != null));
    if (projectPurged || itemPurged) {
      return {
        content: tr('证据已过期清除。', 'Evidence has expired and been purged.'),
        purged: true,
      };
    }

    let raw = '';
    if (category === 'diff') {
      const candidates = [...(facts.candidates ?? [])].sort((a, b) => a.createdAt - b.createdAt);
      if (candidates.length === 0) {
        raw = tr(
          `暂无候选快照（状态：${t.status}，阶段：${t.phase}）。`,
          `No candidate snapshot yet (status: ${t.status}, phase: ${t.phase}).`,
        );
      } else {
        const cand = candidates.at(-1)!;
        const lines: string[] = [
          `Candidate: ${cand.id} (spec v${cand.specVersion}${cand.purpose ? `, ${cand.purpose}` : ''})`,
          `Tree: ${cand.tree}`,
          `Base: ${cand.base}`,
        ];
        if (cand.excluded_generated?.length) {
          lines.push(`Excluded generated: ${cand.excluded_generated.join(', ')}`);
        }
        if (cand.scopeViolations?.length) {
          lines.push(`Scope violations: ${cand.scopeViolations.join(', ')}`);
        }
        const project = this.store.get<Project>('projects', t.projectId);
        const cwd =
          t.workspace && existsSync(t.workspace)
            ? t.workspace
            : project?.repo && existsSync(project.repo)
              ? project.repo
              : null;
        if (cwd && cand.base && cand.tree) {
          try {
            const stat = git(cwd, ['diff', '--stat', cand.base, cand.tree]);
            if (stat) lines.push('', '--- diffstat ---', stat);
            const patch = git(cwd, ['diff', '--unified=3', cand.base, cand.tree]);
            if (patch) lines.push('', '--- diff ---', patch);
          } catch {
            // Git objects may be unavailable for synthetic or cleaned-up worktrees.
          }
        }
        if (candidates.length > 1) {
          lines.push(
            '',
            `All candidates (${candidates.length}): ${candidates.map((c) => `${c.id.slice(0, 8)}@${c.tree.slice(0, 8)}`).join(', ')}`,
          );
        }
        raw = lines.join('\n');
      }
    } else if (category === 'checks') {
      const checks = [...(facts.checks ?? [])].sort((a, b) => a.startedAt - b.startedAt);
      if (checks.length === 0) {
        raw = tr('暂无检查记录。', 'No check records yet.');
      } else {
        const sections: string[] = [];
        const perStreamLimit = Math.max(
          512,
          Math.min(MAX_CHECK_STREAM_BYTES, Math.floor(MAX_EVIDENCE_CHARS / (checks.length * 2))),
        );
        for (const c of checks as CheckRun[]) {
          const lines: string[] = [
            `[${c.passed ? 'PASS' : 'FAIL'}] ${c.itemKey ?? c.id} (id=${c.id}, exit=${c.exitCode ?? 'null'}${c.failureClass ? `, failureClass=${c.failureClass}` : ''}${c.infraReason ? `, infraReason=${c.infraReason}` : ''})`,
          ];
          if (c.argv?.length) lines.push(`cmd: ${c.argv.join(' ')}`);
          if (c.error) lines.push(`error: ${c.error}`);
          const stdout = readTailSafe(c.logs?.stdout?.path, c.stdout ?? '', perStreamLimit).trim();
          const stderr = readTailSafe(c.logs?.stderr?.path, c.stderr ?? '', perStreamLimit).trim();
          if (stdout) lines.push('--- stdout ---', stdout);
          if (stderr) lines.push('--- stderr ---', stderr);
          sections.push(lines.join('\n'));
        }
        raw = sections.join('\n\n');
      }
    } else if (category === 'review') {
      const reviews = [...(facts.reviews ?? [])].sort((a, b) => a.createdAt - b.createdAt);
      if (reviews.length === 0) {
        raw = tr('暂无审查记录。', 'No review records yet.');
      } else {
        const sections: string[] = [];
        for (const r of reviews) {
          const level =
            r.independenceLevel ??
            (r.reviewKind === 'same_source' ? 'L1' : r.independent ? 'L2' : 'L1');
          const lines: string[] = [
            `Review ${r.id} · integration=${r.integrationId}${r.model ? ` (${r.model})` : ''} · kind=${r.reviewKind ?? (r.independent ? 'independent' : 'same_source')} · independence=${level} · valid=${r.valid}`,
          ];
          if (r.output?.verdict) lines.push(`Verdict: ${r.output.verdict}`);
          if (r.error) lines.push(`Error: ${r.error}`);
          if (r.output?.redlines?.length) {
            lines.push('Redlines:');
            for (const rl of r.output.redlines) {
              const loc = rl.file ? ` (${rl.file}${rl.line != null ? `:${rl.line}` : ''})` : '';
              lines.push(`  [${rl.verdict}] ${rl.id}${loc}: ${rl.evidence}`);
            }
          }
          if (r.output?.findings?.length) {
            lines.push('Findings:');
            for (const f of r.output.findings) {
              lines.push(
                `  [${f.severity}] ${f.id} ${f.path}:${f.line} — ${f.trigger} | ${f.impact}`,
              );
            }
          }
          if (r.output?.acceptance_results?.length) {
            lines.push('Acceptance:');
            for (const ar of r.output.acceptance_results) {
              lines.push(`  [${ar.status}] ${ar.id}: ${ar.evidence}`);
            }
          }
          if (r.output?.rechecks?.length) {
            lines.push('Rechecks:');
            for (const rc of r.output.rechecks) {
              lines.push(`  [${rc.status}] ${rc.finding_id}: ${rc.evidence}`);
            }
          }
          sections.push(lines.join('\n'));
        }
        raw = sections.join('\n\n');
      }
    } else if (category === 'routing' || category === 'turns') {
      const pipeline = this.store.get<Pipeline>('pipelines', t.id);
      const routing = facts.routingDecisions ?? [];
      const attempts = facts.attempts ?? [];
      const sections: string[] = [];

      if (category === 'turns' && attempts.length > 0) {
        const lines = ['--- attempts ---'];
        for (const a of attempts) {
          const dur = a.endedAt != null ? `${Math.max(0, a.endedAt - a.startedAt)}ms` : 'running';
          lines.push(
            `[${a.phase}] run=${a.runId} driver=${a.driver.name}${a.driver.model ? `/${a.driver.model}` : ''} status=${a.status}${a.outcome ? ` outcome=${a.outcome}` : ''} dur=${dur}${a.failureKind ? ` failure=${a.failureKind}` : ''}${a.launchReason ? ` reason=${a.launchReason}` : ''}`,
          );
        }
        sections.push(lines.join('\n'));
      }

      if (routing.length > 0) {
        const lines = ['--- routing_decisions ---'];
        for (const rd of routing) {
          const parts = [`[${rd.phase}] id=${rd.id}`, `chosen=${rd.chosenIntegrationId ?? 'none'}`];
          if (rd.preferredIntegrationId) parts.push(`preferred=${rd.preferredIntegrationId}`);
          if (rd.deviatedFromUserChoice) parts.push('deviated=true');
          if (rd.preferredModel) parts.push(`preferredModel=${rd.preferredModel}`);
          if (rd.effectiveModel) parts.push(`effectiveModel=${rd.effectiveModel}`);
          lines.push(parts.join(' · '));
        }
        sections.push(lines.join('\n'));
      }

      if (pipeline?.developerHistory?.length) {
        const lines = ['--- developer_history ---'];
        for (const h of pipeline.developerHistory) {
          lines.push(
            `${h.integrationId} (run=${h.runId}, failure=${h.failureKind}) -> ${h.replacedBy}`,
          );
        }
        sections.push(lines.join('\n'));
      }

      if (pipeline?.failures?.length) {
        const lines = ['--- pipeline_failures ---'];
        for (const f of pipeline.failures) {
          lines.push(`[${f.stage}]${f.runId ? ` run=${f.runId}` : ''} ${f.reason}`);
        }
        sections.push(lines.join('\n'));
      }

      raw =
        sections.length > 0
          ? sections.join('\n\n')
          : category === 'turns'
            ? tr('暂无执行回合记录。', 'No execution turn records yet.')
            : tr('暂无路由与改派记录。', 'No routing or reassignment records yet.');
    } else {
      // 'events' | 'audit'
      const sections: string[] = [];
      const events = (facts.events ?? []).slice(-50);
      if (events.length > 0) {
        const lines = ['--- events ---'];
        for (const e of events) {
          const bodyStr = e.body ? JSON.stringify(e.body) : '';
          const clipped = bodyStr.length > 240 ? `${bodyStr.slice(0, 237)}...` : bodyStr;
          lines.push(`#${e.cursor ?? e.id} [${e.kind}] ${clipped}`);
        }
        sections.push(lines.join('\n'));
      }

      const decisionRows = this.store.db
        .prepare('SELECT doc FROM decisions WHERE task_id=? ORDER BY created_at')
        .all(t.id) as { doc: string }[];
      if (decisionRows.length > 0) {
        const lines = ['--- decisions ---'];
        for (const row of decisionRows) {
          const d = JSON.parse(String(row.doc)) as Decision;
          lines.push(
            `[${d.kind}] by=${d.decidedBy} via=${d.via} v${d.specVersion}${d.text ? `: ${d.text}` : ''}`,
          );
        }
        sections.push(lines.join('\n'));
      }

      const gateChecks = facts.gateChecks ?? [];
      if (gateChecks.length > 0) {
        const lines = ['--- gate_check_results ---'];
        for (const gc of gateChecks) {
          lines.push(
            `[${gc.status}] ${gc.gateLevel} ${gc.ruleId}${gc.flaky ? ' (flaky)' : ''} · ${gc.summary} · sha256=${gc.evidenceSha256.slice(0, 12)} prev=${gc.prevEvidenceHash.slice(0, 12)}`,
          );
        }
        sections.push(lines.join('\n'));
      }

      raw =
        sections.length > 0
          ? sections.join('\n\n')
          : tr('暂无事件与审计记录。', 'No event or audit records yet.');
    }

    return { content: sanitizeEvidence(raw) };
  }
}

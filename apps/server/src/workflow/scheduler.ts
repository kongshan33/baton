import { randomUUID } from 'node:crypto';
import { Registry } from '../agents/registry.js';
import { recoveryDispatchCurrent } from './recovery.js';
import { routingTask } from './routing-facts.js';
import type { Phase, Pipeline, Task, QueueWait } from '../domain/types.js';
import type { Store } from '../store/store.js';
import {
  routeFull,
  routeBlock,
  type FullRouteInput,
  type DeveloperPreference,
  type FullRoutingDecision,
  type IntegrationSnapshot,
} from './router.js';
import { inspectionHolders } from '../store/inspections.js';
import { overlap } from './scope.js';

export const DEFAULT_PROJECT_MAX_PARALLEL = 2;

export interface SchedulerProjectState {
  id: string;
  lifecycle: 'importing' | 'active' | 'removing' | 'removed';
  repoStatus: 'ok' | 'unavailable';
  maxParallel: number | null;
  inspections?: number;
  defaultDeveloper?: string | null;
}

export interface SchedulerHolderTask {
  id: string;
  projectId: string;
  scopePaths: string[];
  workspace?: string | null;
}

export interface SchedulerQueuedTask {
  id: string;
  projectId: string;
  phase: Phase;
  queueKey: number;
  routing?: FullRouteInput['task'];
  scopePaths: string[];
  workspace?: string | null;
  developerPreference?: DeveloperPreference | null;
  failedIntegrationId?: string | null;
  workspaceReserved?: boolean;
  recoveryExpired?: boolean;
  /** Active non-overlap blocking reasons (`waiting_merge` or `predecessor_terminated`). */
  blockedReasons: Array<'waiting_merge' | 'predecessor_terminated'>;
}

export interface SchedulerSnapshot {
  projects: Record<string, SchedulerProjectState>;
  integrations: IntegrationSnapshot[];
  runningTasks: SchedulerHolderTask[];
  queuedTasks: SchedulerQueuedTask[];
  ruleVersion?: string;
}

export interface ScopeOverlapBlock {
  taskId: string;
  projectId: string;
  refTaskId: string;
  paths: string[];
}

export interface PlannedDispatch {
  taskId: string;
  projectId: string;
  integrationId: string;
  decision: FullRoutingDecision;
}

export interface SchedulePlan {
  dispatches: PlannedDispatch[];
  scopeOverlapBlocks: ScopeOverlapBlock[];
  skipped: Array<{
    taskId: string;
    reason: QueueWait['reason'];
    decision?: FullRoutingDecision;
  }>;
}

/**
 * Pure cross-project scheduler (design §10 & §18, R9.1～9.8, R19.20, R23.4～23.5, R23.16;
 * Properties 32, 51, 69).
 *
 * - Traverses QUEUED tasks globally in ascending `(queueKey, id)` order.
 * - Shares Integration concurrency slots across all active projects.
 * - Enforces per-project `maxParallel ?? 2`.
 * - Checks `scope_paths` overlap ONLY against active holders in the SAME `projectId`.
 * - Never provides a force-parallel bypass.
 */
export function planSchedule(snapshot: SchedulerSnapshot): SchedulePlan {
  const dispatches: PlannedDispatch[] = [];
  const scopeOverlapBlocks: ScopeOverlapBlock[] = [];
  const skipped: SchedulePlan['skipped'] = [];

  // Mutable copies of per-project holders and per-integration slot usage.
  const holdersByProject = new Map<string, SchedulerHolderTask[]>();
  const busyWorkspaces = new Set<string>();
  for (const r of snapshot.runningTasks) {
    // Workspace ownership survives project removal and stop timeouts.
    const list = holdersByProject.get(r.projectId) ?? [];
    list.push({ ...r });
    holdersByProject.set(r.projectId, list);
    if (r.workspace) busyWorkspaces.add(r.workspace);
  }

  const integrations: IntegrationSnapshot[] = snapshot.integrations.map((i) => ({ ...i }));

  const ordered = [...snapshot.queuedTasks].sort((a, b) => {
    if (a.queueKey !== b.queueKey) return a.queueKey - b.queueKey;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  for (const task of ordered) {
    const proj = snapshot.projects[task.projectId];
    if (!proj || proj.lifecycle !== 'active') {
      skipped.push({ taskId: task.id, reason: 'project_inactive' });
      continue;
    }
    if (proj.repoStatus !== 'ok') {
      skipped.push({ taskId: task.id, reason: 'repo_unavailable' });
      continue;
    }
    if (task.blockedReasons.includes('predecessor_terminated')) {
      skipped.push({ taskId: task.id, reason: 'predecessor_terminated' });
      continue;
    }
    if (task.blockedReasons.includes('waiting_merge')) {
      skipped.push({ taskId: task.id, reason: 'waiting_merge' });
      continue;
    }

    const projectHolders = holdersByProject.get(task.projectId) ?? [];
    const projectCap = proj.maxParallel ?? DEFAULT_PROJECT_MAX_PARALLEL;

    // Always detect same-project scope overlap before checking caps so blocked_by is accurate.
    const overlaps: ScopeOverlapBlock[] = [];
    if (task.scopePaths.length > 0) {
      for (const h of projectHolders) {
        if (h.scopePaths.length === 0) continue;
        const ov = overlap(task.scopePaths, h.scopePaths);
        if (ov.overlap) {
          overlaps.push({
            taskId: task.id,
            projectId: task.projectId,
            refTaskId: h.id,
            paths: ov.paths,
          });
        }
      }
    }
    if (overlaps.length > 0) {
      scopeOverlapBlocks.push(...overlaps);
      skipped.push({ taskId: task.id, reason: 'scope_overlap' });
      continue;
    }

    const projectPreference =
      !task.developerPreference && task.phase !== 'REVIEW' && proj.defaultDeveloper
        ? [proj.defaultDeveloper]
        : undefined;

    const decision = routeFull({
      task: task.routing ?? {
        id: task.id,
        phase: task.phase,
        preference: projectPreference,
        developerPreference: task.developerPreference ?? null,
        failedIntegrationId: task.failedIntegrationId ?? null,
      },
      integrations,
      ruleVersion: snapshot.ruleVersion,
    });

    // An expired continuation requires a new user decision, even if a different
    // agent now qualifies. Preserve genuine routing failures for retry.
    if (task.recoveryExpired && (decision.chosen || routeBlock(decision) === 'no_slot')) {
      skipped.push({ taskId: task.id, reason: 'no_eligible' });
      continue;
    }
    if (!decision.chosen) {
      skipped.push({ taskId: task.id, reason: routeBlock(decision)!, decision });
      continue;
    }

    if (projectHolders.length + (proj.inspections ?? 0) >= projectCap) {
      skipped.push({ taskId: task.id, reason: 'project_max_parallel' });
      continue;
    }

    if (task.workspaceReserved || (task.workspace && busyWorkspaces.has(task.workspace))) {
      skipped.push({ taskId: task.id, reason: 'workspace_busy' });
      continue;
    }

    // Reserve slot & project holder for remaining queued tasks in this pass.
    const chosenInt = integrations.find((i) => i.id === decision.chosen)!;
    chosenInt.activeRuns += 1;
    chosenInt.runtimeStatus = 'busy';
    projectHolders.push({
      id: task.id,
      projectId: task.projectId,
      scopePaths: [...task.scopePaths],
      workspace: task.workspace ?? null,
    });
    holdersByProject.set(task.projectId, projectHolders);
    if (task.workspace) busyWorkspaces.add(task.workspace);

    dispatches.push({
      taskId: task.id,
      projectId: task.projectId,
      integrationId: decision.chosen,
      decision,
    });
  }

  return { dispatches, scopeOverlapBlocks, skipped };
}

/**
 * Syncs `blocked_by(reason_type = 'scope_overlap')` rows in SQLite to match the latest
 * `SchedulePlan` (clears resolved overlaps, inserts newly detected ones).
 */
export function syncScopeOverlapBlocks(
  store: Store,
  blocks: readonly ScopeOverlapBlock[],
  now = Date.now(),
) {
  const activeKey = new Map(
    blocks.map((b) => [`${b.taskId}::${b.refTaskId}`, JSON.stringify(b.paths)]),
  );
  const existing = store.db
    .prepare(
      "SELECT id, task_id, ref_task_id, paths FROM blocked_by WHERE reason_type='scope_overlap' AND cleared_at IS NULL",
    )
    .all() as Array<{ id: string; task_id: string; ref_task_id: string; paths: string }>;

  const existingKeys = new Set<string>();
  for (const row of existing) {
    const k = `${row.task_id}::${row.ref_task_id}`;
    if (activeKey.get(k) !== row.paths) {
      store.sql('UPDATE blocked_by SET cleared_at=? WHERE id=?', now, row.id);
    } else {
      existingKeys.add(k);
    }
  }
  for (const b of blocks) {
    const k = `${b.taskId}::${b.refTaskId}`;
    if (existingKeys.has(k)) continue;
    store.sql(
      `INSERT INTO blocked_by(id,task_id,reason_type,ref_task_id,paths,ref_terminal_status,created_at,cleared_at)
       VALUES (?,?,?,?,?,?,?,NULL)`,
      randomUUID(),
      b.taskId,
      'scope_overlap',
      b.refTaskId,
      JSON.stringify(b.paths),
      null,
      now,
    );
  }
}

/** Only stages that enter operationTurn may reclaim a pending check after a restart. */
function canResumeCheck(store: Store, id: string, workspace: string) {
  const task = store.get<Task>('tasks', id);
  if (task?.status !== 'QUEUED' || task.stopRequested || task.workspace !== workspace) return false;
  const p = store.get<Pipeline>('pipelines', id);
  return (
    p?.stage === 'check' ||
    (p?.stage === 'author_tests' && !!p.qaRunId) ||
    (p?.stage === 'develop' && !p.runId && p.baselineIds.length < p.checks.length)
  );
}

/** Reserve every durable workspace, even if a task lost its activeRun projection. */
function executionHolds(store: Store) {
  const owners = new Map<string, string | null>();
  // A reservation can permit resuming a check. launchPlanned still refuses the operation.
  const reservations = new Map<string, string | null>();
  const hold = (taskId: string, workspace: string | null) => {
    if (!owners.has(taskId)) owners.set(taskId, workspace);
    if (workspace) reservations.set(workspace, null);
  };
  for (const row of store.db
    .prepare(
      `SELECT task_id, workspace FROM ownership
       UNION ALL
       SELECT json_extract(a.doc,'$.taskId'), json_extract(e.doc,'$.payload.workspace')
       FROM attempts a LEFT JOIN effects e ON e.id='launch:' || a.id
       WHERE json_extract(a.doc,'$.status') IN ('starting','running')
         AND NOT EXISTS (SELECT 1 FROM ownership WHERE run_id=a.id)`,
    )
    .all())
    hold(String(row.task_id), row.workspace ? String(row.workspace) : null);
  if (store.hasOperations) {
    for (const op of store.db
      .prepare(
        `SELECT task_id, owner, resource, state, cancel_by, json_extract(doc,'$.action') AS action,
                json_extract(doc,'$.binding.workspace') AS bound
         FROM operations WHERE state IN ('pending','running','unknown')`,
      )
      .all()) {
      const id = String(op.task_id);
      const resource = String(op.resource);
      const workspace = resource.startsWith('workspace:')
        ? resource.slice('workspace:'.length)
        : null;
      if (op.owner !== 'task:' + id) {
        if (workspace) reservations.set(workspace, null);
      } else if (
        workspace &&
        workspace === op.bound &&
        op.state === 'pending' &&
        op.action === 'check' &&
        !op.cancel_by &&
        canResumeCheck(store, id, workspace)
      ) {
        if (!reservations.has(workspace)) reservations.set(workspace, id);
      } else {
        if (op.bound && op.bound !== workspace) hold(id, String(op.bound));
        hold(id, workspace);
      }
    }
  }
  return { owners, reservations };
}

/**
 * Builds a `SchedulerSnapshot` from the SQLite store + live integration snapshots, then runs
 * `planSchedule` and persists updated `blocked_by(scope_overlap)` rows inside a single transaction.
 */
export class Scheduler {
  constructor(
    readonly store: Store,
    readonly now: () => number = Date.now,
  ) {}

  queueWait(task: Task, visibleTasks?: string[]): QueueWait | null {
    const plan = this.plan();
    const reason = plan.skipped.find((s) => s.taskId === task.id)?.reason;
    if (!reason) return null;
    const blockedBy = plan.scopeOverlapBlocks
      .filter((b) => b.taskId === task.id && (!visibleTasks || visibleTasks.includes(b.refTaskId)))
      .map(({ refTaskId, paths }) => ({ taskId: refTaskId, paths }));
    return { reason, blockedBy };
  }

  /** Read-only planning. Standalone workflows predate project import and have a pipeline and local policy. */
  plan(standalone?: Task): SchedulePlan {
    return planSchedule(
      this.snapshot(new Registry(this.store).routingSnapshot(this.now()), standalone),
    );
  }

  /** Keep the global turn order, but never persist the speculative slots of earlier plans. */
  allocation(task: Task): PlannedDispatch | undefined {
    const snapshot = this.snapshot(new Registry(this.store).routingSnapshot(this.now()), task);
    const turn = planSchedule(snapshot).dispatches.find((d) => d.taskId === task.id);
    if (!turn) return;
    const actual = planSchedule({
      ...snapshot,
      queuedTasks: snapshot.queuedTasks.filter((t) => t.id === task.id),
    }).dispatches[0];
    return actual?.integrationId === turn.integrationId ? actual : undefined;
  }

  snapshot(integrations: IntegrationSnapshot[], standalone?: Task): SchedulerSnapshot {
    const projects: Record<string, SchedulerProjectState> = {};
    const projectRows = this.store.db
      .prepare('SELECT id, lifecycle, repo_status, max_parallel, doc FROM projects')
      .all() as Array<{
      id: string;
      lifecycle: SchedulerProjectState['lifecycle'];
      repo_status: SchedulerProjectState['repoStatus'];
      max_parallel: number | null;
      doc: string | null;
    }>;
    for (const r of projectRows) {
      let defaultDeveloper: string | null = null;
      if (r.doc) {
        try {
          const parsed = JSON.parse(r.doc) as { workflow?: { developer?: unknown } };
          if (typeof parsed?.workflow?.developer === 'string' && parsed.workflow.developer.trim()) {
            defaultDeveloper = parsed.workflow.developer.trim();
          }
        } catch {
          // Ignore malformed project doc; treat as no default developer.
        }
      }
      projects[r.id] = {
        id: r.id,
        lifecycle: r.lifecycle ?? 'active',
        repoStatus: r.repo_status ?? 'ok',
        maxParallel: r.max_parallel ?? null,
        defaultDeveloper,
      };
    }

    if (
      !projectRows.length &&
      standalone &&
      this.store.get('pipelines', standalone.id) &&
      this.store.get('policies', standalone.projectId)
    ) {
      projects[standalone.projectId] = {
        id: standalone.projectId,
        lifecycle: 'active',
        repoStatus: 'ok',
        maxParallel: null,
      };
    }

    const activeBlocks = this.store.db
      .prepare(
        "SELECT task_id, reason_type FROM blocked_by WHERE cleared_at IS NULL AND reason_type IN ('waiting_merge','predecessor_terminated')",
      )
      .all() as Array<{ task_id: string; reason_type: 'waiting_merge' | 'predecessor_terminated' }>;
    const blocksByTask = new Map<string, Array<'waiting_merge' | 'predecessor_terminated'>>();
    for (const b of activeBlocks) {
      const list = blocksByTask.get(b.task_id) ?? [];
      list.push(b.reason_type);
      blocksByTask.set(b.task_id, list);
    }

    const qKeyRows = this.store.db.prepare('SELECT id, queue_key FROM tasks').all() as Array<{
      id: string;
      queue_key: number | null;
    }>;
    const queueKeys = new Map(qKeyRows.map((r) => [r.id, r.queue_key]));

    const { owners, reservations } = executionHolds(this.store);
    for (const { projectId } of inspectionHolders(this.store)) {
      const project = projects[projectId];
      if (project) project.inspections = (project.inspections ?? 0) + 1;
    }
    const runningTasks: SchedulerHolderTask[] = [];
    const queuedTasks: SchedulerQueuedTask[] = [];

    for (const t of this.store.all<Task>('tasks')) {
      const proj = projects[t.projectId];
      // Certification fixtures may leave orphan task rows. A durable owner, however, still blocks its workspace.
      if (t.status !== 'QUEUED' && proj?.lifecycle !== 'active' && !owners.has(t.id)) continue;
      const scopePaths = t.scopePaths ?? [];
      if (t.status === 'RUNNING' || t.activeRun || owners.has(t.id)) {
        runningTasks.push({
          id: t.id,
          projectId: t.projectId,
          scopePaths,
          workspace: owners.get(t.id) ?? (t.workspace || null),
        });
      } else if (t.status === 'QUEUED' && proj && !t.stopRequested) {
        queuedTasks.push({
          id: t.id,
          projectId: t.projectId,
          phase: t.phase,
          routing: routingTask(this.store, t, integrations),
          queueKey: queueKeys.get(t.id) ?? t.queueKey ?? t.createdAt ?? 0,
          scopePaths,
          workspace: t.workspace || null,
          workspaceReserved:
            reservations.has(t.workspace) && reservations.get(t.workspace) !== t.id,
          recoveryExpired: !recoveryDispatchCurrent(this.store, t),
          developerPreference: t.developerPreference ?? null,
          failedIntegrationId: t.pendingReassign?.failedIntegrationId ?? null,
          blockedReasons: blocksByTask.get(t.id) ?? [],
        });
      }
    }

    return { projects, integrations, runningTasks, queuedTasks };
  }

  evaluate(
    integrations?: IntegrationSnapshot[],
    onDispatch?: (dispatch: PlannedDispatch) => void,
  ): SchedulePlan {
    let plan!: SchedulePlan;
    this.store.tx(() => {
      const snap = this.snapshot(
        integrations ?? new Registry(this.store).routingSnapshot(this.now()),
      );
      plan = planSchedule(snap);
      syncScopeOverlapBlocks(this.store, plan.scopeOverlapBlocks, this.now());
      if (onDispatch) {
        for (const d of plan.dispatches) onDispatch(d);
      }
    });
    return plan;
  }

  tick(
    integrations: IntegrationSnapshot[],
    onDispatch?: (dispatch: PlannedDispatch) => void,
  ): SchedulePlan {
    return this.evaluate(integrations, onDispatch);
  }
}

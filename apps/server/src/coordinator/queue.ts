import { randomUUID } from 'node:crypto';
import { fingerprintMatches } from '../domain/integration.js';
import { tr } from '../domain/i18n.js';
import type { Integration, Task } from '../domain/types.js';
import { latestObservations } from '../store/observations.js';
import type { Store } from '../store/store.js';
import { runCoordinatorRound } from './invoke.js';
import type { CoordinatorQuotaState } from './select.js';
import type { PromptTemplateKind } from './templates/index.js';

type ProcessRecord = { pgid: number };
type Installed = Integration & { quotaSnapshot?: CoordinatorQuotaState };

/** Requests are committed with the draft mutation, then claimed by the service tick. */
export class DraftInvestigations {
  private readonly active = new Map<string, Promise<void>>();

  private readonly controllers = new Map<string, AbortController>();

  stop(taskId: string) {
    const task = this.store.get<Task>('tasks', taskId)!;
    const controller = this.controllers.get(taskId);
    const running = this.supported && this.running(taskId);
    this.store.put('tasks', taskId, {
      ...task,
      coordinatorPending: [],
      coordinatorStatus: running ? task.coordinatorStatus : { state: 'idle' },
    });
    controller?.abort();
  }

  cancelAll() {
    for (const controller of this.controllers.values()) controller.abort();
  }

  private readonly supported: boolean;

  constructor(
    private readonly store: Store,
    private readonly stateDir: string,
  ) {
    this.supported = Boolean(
      store.db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='coordinator_runs'")
        .get(),
    );
  }

  enqueue(taskId: string, template: PromptTemplateKind) {
    const task = this.store.get<Task>('tasks', taskId)!;
    const pending = task.coordinatorPending ?? [];
    if (pending.at(-1) !== template) pending.push(template);
    this.store.put('tasks', taskId, {
      ...task,
      coordinatorPending: pending,
      coordinatorStatus: { ...task.coordinatorStatus, state: 'running', reason: undefined },
    });
  }

  retry(taskId: string): { status: 'running' } {
    const task = this.store.get<Task>('tasks', taskId);
    if (!task || task.status !== 'DRAFT') throw new Error('task_not_draft');
    if (this.active.has(taskId)) return { status: 'running' as const };
    if (this.supported && this.running(taskId)) {
      this.reconcile();
      if (this.running(taskId)) return { status: 'running' as const };
    }
    this.enqueue(taskId, 'draft');
    return { status: 'running' as const };
  }

  tick(draining: boolean) {
    if (!this.supported) return;
    this.reconcile();
    if (draining) return;
    const rows = this.store.db
      .prepare("SELECT id FROM tasks WHERE json_array_length(doc,'$.coordinatorPending') > 0")
      .all();
    for (const row of rows) {
      const id = String(row.id);
      if (this.active.has(id)) continue;
      const task = this.store.get<Task>('tasks', id)!;
      if (task.status !== 'DRAFT') {
        this.store.put('tasks', id, { ...task, coordinatorPending: [] });
        continue;
      }
      // A persisted running slot without a local promise belongs to an interrupted service.
      // Its process group has no verified stop receipt. Never dispatch a replacement over it.
      if (this.running(id)) continue;
      const work = this.run(task).finally(() => this.active.delete(id));
      this.active.set(id, work);
    }
  }

  private reconcile() {
    for (const run of this.activeExecutions()) {
      const taskId = run.taskId;
      if (this.active.has(taskId)) continue;
      const record = this.store.get<ProcessRecord>('service_meta', 'coordinator-process:' + taskId);
      let stopped = false;
      if (record) {
        try {
          process.kill(-record.pgid, 0);
        } catch (error) {
          stopped = (error as NodeJS.ErrnoException).code === 'ESRCH';
        }
      }
      const task = this.store.get<Task>('tasks', taskId);
      const reason = stopped
        ? tr(
            '上次调查被中断，可发送消息重新调查',
            'The investigation was interrupted. Send a message to retry.',
          )
        : tr(
            '上次调查的进程组尚未确认停止',
            'The previous investigation has no confirmed process-group stop.',
          );
      this.store.tx(() => {
        if (stopped) {
          this.store.sql(
            "UPDATE coordinator_runs SET status='invalid', ended_at=? WHERE id=?",
            Date.now(),
            run.runId,
          );
          this.store.sql('DELETE FROM service_meta WHERE id=?', 'coordinator-process:' + taskId);
        }
        if (task?.status === 'DRAFT' && task.coordinatorStatus?.reason !== reason)
          this.store.put('tasks', taskId, {
            ...task,
            coordinatorStatus: { state: 'unavailable', reason },
          });
      });
    }
  }

  private running(id: string) {
    return this.store.db
      .prepare(
        "SELECT id FROM coordinator_runs WHERE task_id=? AND status IN ('running','kill_failed')",
      )
      .get(id);
  }

  activeExecutions() {
    if (!this.supported) return [];
    return this.store.db
      .prepare(
        "SELECT r.id AS runId,t.id AS taskId,json_extract(t.doc,'$.projectId') AS projectId FROM coordinator_runs r JOIN tasks t ON t.id=r.task_id WHERE r.status IN ('running','kill_failed')",
      )
      .all()
      .map((r) => ({
        taskId: String(r.taskId),
        id: 'coordinator:' + r.taskId,
        projectId: String(r.projectId),
        runId: String(r.runId),
      }));
  }

  drain() {
    return Promise.all(this.active.values());
  }

  private async run(task: Task) {
    const [template, ...remaining] = task.coordinatorPending!;
    let reserved = false;
    const controller = new AbortController();
    this.controllers.set(task.id, controller);
    try {
      const project = this.store.db
        .prepare(
          "SELECT coalesce(repo_path,json_extract(doc,'$.repo')) AS repo FROM projects WHERE id=? AND lifecycle='active' AND repo_status='ok'",
        )
        .get(task.projectId);
      if (!project?.repo) throw new Error('project unavailable');
      const candidates = this.store
        .all<Installed>('integrations')
        .filter((i) => !i.removed && i.kind !== 'acp')
        .map((integration) => {
          const current = !integration.identityBlocked && fingerprintMatches(integration);
          const quota = integration.quotaSnapshot;
          return {
            integration,
            observations: current ? latestObservations(this.store, integration.id) : [],
            quota:
              quota?.state === 'limited' && quota.resetsAt && quota.resetsAt <= Date.now()
                ? { state: 'unknown' as const }
                : (quota ?? { state: 'unknown' as const }),
          };
        });
      await runCoordinatorRound(this.store, {
        taskId: task.id,
        repoRoot: String(project.repo),
        stateDir: this.stateDir,
        template,
        candidates,
        signal: controller.signal,
        onSpawn: (pgid) =>
          this.store.put('service_meta', 'coordinator-process:' + task.id, { pgid }),
        onReserved: () => {
          this.store.put('tasks', task.id, { ...task, coordinatorPending: remaining });
          reserved = true;
        },
        onProgress: (event) =>
          this.store.sql(
            'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
            randomUUID(),
            task.projectId,
            task.id,
            event.type,
            JSON.stringify(event),
          ),
      });
    } catch {
      this.store.tx(() => {
        const cur = this.store.get<Task>('tasks', task.id);
        this.store.sql(
          "UPDATE coordinator_runs SET status='invalid',ended_at=? WHERE task_id=? AND status='running'",
          Date.now(),
          task.id,
        );
        if (cur?.status === 'DRAFT')
          this.store.put('tasks', task.id, {
            ...cur,
            coordinatorPending: reserved ? cur.coordinatorPending : remaining,
            coordinatorStatus: {
              state: 'unavailable',
              reason: tr(
                '调查失败，请检查仓库和协调者配置',
                'Investigation failed. Check the repository and coordinator configuration.',
              ),
            },
          });
      });
    } finally {
      this.controllers.delete(task.id);
      if (!this.running(task.id))
        this.store.sql('DELETE FROM service_meta WHERE id=?', 'coordinator-process:' + task.id);
    }
  }
}

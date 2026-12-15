import {
  Conflict,
  type Candidate,
  type InputRequest,
  type Pipeline,
  type RecoveryHooks,
  type RecoveryIntent,
  type Task,
} from '../domain/types.js';
import { isProjectSchedulable } from '../projects/projects.js';
import { readRecovery } from '../store/recovery.js';
import { createRecoveryWorkflow, currentBinding } from '../workflow/recovery.js';
import {
  dependencyDecisionId,
  type DependencyDecision,
} from '../workflow/recovery-dependencies.js';
import type { App } from './app.js';
import { Auth } from './auth.js';
import type { Principal } from './types.js';

/** Recheck the same actor even after the request closes and before a queued launch. */
export function bindRecovery(
  app: App,
  resume: (p: Principal, taskId: string, requestId: string) => void,
) {
  const { store, caches } = app;
  const auth = new Auth(app.directory);
  function principal({ actor, binding: b }: Pick<RecoveryIntent, 'actor' | 'binding'>) {
    if (
      app.draining ||
      !isProjectSchedulable(store, b.projectId) ||
      store.get<Task>('tasks', b.taskId)?.projectId !== b.projectId
    )
      return null;
    return auth.recoveryOwner(actor, b.projectId, b.taskId);
  }
  const hooks: RecoveryHooks = {
    current: (original) => !!principal(original),
    requeue(intent) {
      const user = principal(intent);
      if (!store.inTransaction || !user) throw new Conflict('recovery authority changed');
      resume(user, intent.binding.taskId, intent.binding.requestId);
    },
    build(original, preview, ticket) {
      const b = original.binding;
      const user = principal(original);
      const candidate = b.candidateId && store.get<Candidate>('candidates', b.candidateId);
      const row = readRecovery(store, ticket);
      if (
        !candidate ||
        !user ||
        row?.receipt.dependency !== 'approved' ||
        row.receipt.requestId !== b.requestId ||
        row.taskId !== b.taskId ||
        preview.scope !== 'one_cache_build' ||
        !preview.network
      )
        throw new Conflict('cache approval changed');
      const job = caches.build(
        {
          projectId: b.projectId,
          ecosystem: preview.ecosystem,
          lockfileHash: preview.lockfileHash,
          idempotencyKey: ticket,
        },
        { by: user.id, via: 'command_center', identity: 'user' },
        undefined,
        {
          candidateId: candidate.id,
          archiveDigest: candidate.sha256,
          scripts: preview.scripts,
          current: () => !!principal(original) && currentBinding(store, b),
        },
      );
      return job.jobId;
    },
  };
  const workflow = createRecoveryWorkflow(store, hooks);

  /** A shared lock hash or an unrelated successful build must not consume a scoped decision. */
  function ready(projectId: string, lockfileHash: string, jobId: string) {
    const cache = store.db
      .prepare(
        `SELECT c.source_ref,c.ecosystem,c.scripts_allowed,c.confirmed_by,
      json_extract(j.progress,'$.idempotencyKey') AS ticket FROM dependency_caches c
      JOIN project_jobs j ON j.id=c.job_id AND j.project_id=c.project_id
      WHERE c.project_id=? AND c.lockfile_hash=? AND c.job_id=? AND c.state='ready'
      AND j.kind='deps_build' AND j.state='passed' AND j.ref_id=c.ecosystem || ':' || c.lockfile_hash`,
      )
      .get(projectId, lockfileHash, jobId);
    if (!cache || app.draining) return;
    function matches(request: InputRequest, task: Task) {
      const id = dependencyDecisionId({ projectId, taskId: task.id, requestId: request.id });
      const decision = store.get<DependencyDecision>('submissions', id);
      if (!decision) {
        if (
          cache?.ticket &&
          readRecovery(store, String(cache.ticket))?.receipt.dependency === 'approved'
        )
          return false;
        const candidateId = store.get<Pipeline>('pipelines', task.id)?.candidateId;
        return (
          !candidateId ||
          ((cache?.ecosystem === 'npm' || cache?.ecosystem === 'uv') &&
            caches.matchesBase(projectId, candidateId, cache.ecosystem, lockfileHash))
        );
      }
      const { binding: b, ticket } = decision;
      const r = readRecovery(store, ticket)?.receipt;
      return (
        !!cache &&
        decision.state !== 'rejected' &&
        decision.state !== 'invalidated' &&
        ticket === cache.ticket &&
        decision.ecosystem === cache.ecosystem &&
        decision.lockfileHash === lockfileHash &&
        Number(decision.scripts) === cache.scripts_allowed &&
        decision.actor.id === cache.confirmed_by &&
        cache.source_ref === 'candidate:' + b.candidateId &&
        r?.dependency === 'approved' &&
        r.taskId === task.id &&
        r.requestId === request.id &&
        r.projectId === projectId &&
        (!r.buildJobId || r.buildJobId === jobId) &&
        hooks.current(decision) &&
        currentBinding(store, b)
      );
    }
    app.withCore(projectId, (core) =>
      core.resolveDependencyRequests(projectId, lockfileHash, jobId, matches),
    );
  }
  return { workflow, ready };
}

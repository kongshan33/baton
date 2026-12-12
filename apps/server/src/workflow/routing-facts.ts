import { Registry, type IntegrationSnapshot } from '../agents/registry.js';
import type { Integration, Pipeline, Review, Task } from '../domain/types.js';
import { reviewFamily } from '../domain/review-family.js';
import type { Store } from '../store/store.js';
import { effectiveSameSourceSetting } from './review-settings.js';
import { routeFull, type FullRouteInput } from './router.js';

/** The exact inputs used for a preview, a queue pass, or a launch. No reservations. */
export function routingTask(
  store: Store,
  task: Task,
  integrations: IntegrationSnapshot[],
  p = store.get<Pipeline>('pipelines', task.id),
): FullRouteInput['task'] {
  const project = store.get<{ workflow?: { developer?: string; reviewers?: string[] } }>(
    'projects',
    task.projectId,
  );
  const developer = p?.developer ?? project?.workflow?.developer;
  const result: FullRouteInput['task'] = {
    id: task.id,
    phase: task.phase,
    taskVersion: task.version,
    specVersion: task.specVersion,
    candidateId: p?.candidateId ?? null,
    policyVersion: p?.policyVersion,
    failedIntegrationId:
      task.pendingReassign?.failedIntegrationId ??
      (p?.handoff ? p.developerHistory?.at(-1)?.integrationId : null),
  };
  if (task.phase === 'AUTHOR_TESTS') {
    const dev = integrations.find((i) => i.id === developer);
    result.preference = integrations
      .filter((i) => i.kind !== dev?.kind && i.executable !== dev?.executable)
      .map((i) => i.id)
      .sort();
    result.requiredIntegrationId = p?.qaAuthor;
    return result;
  }
  if (task.phase !== 'REVIEW') {
    result.developerPreference = task.developerPreference;
    result.preference = developer ? [developer] : [];
    // The repair controller decides whether a heterogeneous switch is allowed (R34.5).
    if ((task.phase === 'REPAIR' || p?.handoff) && !task.pendingReassign)
      result.requiredIntegrationId = developer;
    return result;
  }

  const registry = new Registry(store);
  const high = p?.riskFloor === 'high' || task.riskLevel === 'high';
  const first = p?.firstReviewId ? store.get<Review>('reviews', p.firstReviewId) : null;
  const same =
    !high &&
    task.mergeFollowup?.kind !== 'conflict' &&
    effectiveSameSourceSetting(store, task.projectId, task.id).allowed;
  const minimum = task.minReviewerIndependence ?? (same ? 'L1' : 'L2');
  result.sameSourceAllowed = same;
  result.minReviewerIndependence =
    minimum === 'L3' || p?.reviewerFloor === 'L3'
      ? 'L3'
      : same && minimum === 'L1' && p?.reviewerFloor !== 'L2'
        ? 'L1'
        : 'L2';
  result.preference = p?.reviewers ?? project?.workflow?.reviewers ?? [];
  if (p?.series && p.series.candidateId === p.candidateId)
    result.requiredIntegrationId = p.series.integrationId;
  const authors: NonNullable<typeof result.authors> = [];
  const add = (i: Integration) => {
    const identity = {
      id: i.id,
      kind: i.kind,
      executable: i.command[0],
      modelFamily: i.modelFamily ?? 'unknown',
    };
    if (
      !authors.some(
        (a) =>
          a.id === identity.id &&
          a.kind === identity.kind &&
          a.executable === identity.executable &&
          a.modelFamily === identity.modelFamily,
      )
    )
      authors.push(identity);
  };
  // Use the launch identity as well as the current registration. Replacing a binary or
  // retiring a previous writer cannot make its earlier harness independent.
  const launches = store.db
    .prepare(
      `SELECT json_extract(doc,'$.payload.driverConfig') AS config
      FROM effects WHERE json_extract(doc,'$.taskId')=? AND json_extract(doc,'$.kind')='launch'
      AND json_extract(doc,'$.payload.execution.role') IN ('developer','qa_author') ORDER BY rowid`,
    )
    .all(task.id);
  for (const row of launches) if (row.config) add(JSON.parse(String(row.config)));
  const ids = new Set([developer, ...(p?.developerHistory ?? []).map((h) => h.integrationId)]);
  if (first && first.candidateId === p?.candidateId) ids.add(first.integrationId);
  for (const id of ids) if (id) add(registry.get(id));
  result.authors = authors;
  if (high && p?.candidateId) {
    const observed = store.db
      .prepare("SELECT doc FROM reviews WHERE json_extract(doc,'$.candidateId')=? ORDER BY rowid")
      .all(p.candidateId)
      .map((row) => JSON.parse(String(row.doc)) as Review)
      .filter(
        (r) =>
          r.taskId === task.id &&
          r.specVersion === p.specVersion &&
          r.valid &&
          !r.purgedAt &&
          r.output?.verdict === 'pass',
      );
    result.familyExclusions = {};
    for (const i of integrations) {
      const prior = observed.findLast(
        (r) => r.integrationId === i.id && r.fingerprint === i.fingerprint,
      );
      const family = reviewFamily(prior ? prior.model : i.modelFamily);
      if (prior && !family) result.familyExclusions[i.id] = '缺少运行时模型族证据';
      else if (first && family && family === reviewFamily(first.model))
        result.familyExclusions[i.id] = '与首审同模型族 ' + family;
    }
  }
  return result;
}

export function previewRouting(store: Store, task: Task, now = Date.now()) {
  const integrations = new Registry(store).routingSnapshot(now);
  return routeFull({ task: routingTask(store, task, integrations), integrations });
}

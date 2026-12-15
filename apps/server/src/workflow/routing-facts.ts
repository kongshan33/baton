import { Registry, type IntegrationSnapshot } from '../agents/registry.js';
import type { Effect, Integration, Pipeline, Review, Task } from '../domain/types.js';
import { repairReviewerProblem, reviewFamily } from '../domain/review-family.js';
import type { Store } from '../store/store.js';
import { effectiveSameSourceSetting } from './review-settings.js';
import {
  computeReviewerIndependence,
  routeFull,
  type CombinationBlock,
  type FullRouteCandidate,
  type FullRouteInput,
  type FullRoutingDecision,
} from './router.js';

type RouteTask = FullRouteInput['task'];
type Writers = NonNullable<RouteTask['authors']>;
type Floor = 'L2' | 'L3';

const identity = (i: IntegrationSnapshot) => ({
  id: i.id,
  kind: i.kind,
  executable: i.executable ?? i.id,
  modelFamily: i.modelFamily,
});

function excludedReviewers(task: Task, integrations: IntegrationSnapshot[]) {
  if (!task.linkedRepair) return undefined;
  const excluded: Record<string, string> = Object.create(null);
  for (const i of integrations) {
    const issue = repairReviewerProblem(task, i.id, i.modelFamily);
    if (issue) excluded[i.id] = issue;
  }
  return excluded;
}

function qualifies(c: FullRouteCandidate) {
  return c.rejected.every((reason) => reason === 'no_slot');
}

function independent(writers: Writers, reviewer: IntegrationSnapshot, floor: Floor) {
  const level = computeReviewerIndependence(writers, identity(reviewer));
  return level === 'L3' || (level === 'L2' && floor === 'L2');
}

// Registered families rule out a known collision. Only the two runtime receipts
// can prove different families at the gate, and L3 never accepts an unknown.
function canPair(first: IntegrationSnapshot, second: IntegrationSnapshot, floor: Floor) {
  const a = reviewFamily(first.modelFamily),
    b = reviewFamily(second.modelFamily);
  return independent([identity(first)], second, floor) && (!a || !b || a !== b);
}

/**
 * Try each qualified writer against the remaining reviewers. Do not reserve a slot,
 * mutate the registry or pick a permanent team. The scheduler still ranks all
 * viable choices and records why it may have to depart from a user preference.
 */
export function draftRoles(
  task: Task,
  integrations: IntegrationSnapshot[],
  floor: Floor = 'L2',
  routing: RouteTask = {
    id: task.id,
    phase: 'PLAN',
    developerPreference: task.developerPreference,
  },
  writers: Writers = [],
  plannedDeveloper?: string,
) {
  if (task.minReviewerIndependence === 'L3') floor = 'L3';
  const high = task.riskLevel === 'high';
  const assigningQa = routing.phase === 'AUTHOR_TESTS';
  const needQa = assigningQa || (high && !!task.authorTestsEnabled && routing.phase === 'PLAN');
  const dev = routeFull({
    task: assigningQa ? { id: task.id, phase: 'IMPLEMENT' } : routing,
    integrations,
  });
  const qa = needQa
    ? routeFull({
        task: assigningQa ? routing : { id: task.id, phase: 'AUTHOR_TESTS' },
        integrations,
      })
    : null;
  const review = routeFull({
    task: {
      id: task.id,
      phase: 'REVIEW',
      authors: writers,
      minReviewerIndependence: floor,
      familyExclusions: excludedReviewers(task, integrations),
    },
    integrations,
  });
  const byId = new Map(integrations.map((i) => [i.id, i]));
  const eligible = (d: FullRoutingDecision) =>
    d.candidates.filter(qualifies).map((c) => byId.get(c.id)!);
  const developers = eligible(dev);
  const testers = qa ? eligible(qa) : [];
  const options = eligible(review).filter((i) => i.reviewerVerified);
  const viable = new Set<string>(),
    keepsDeveloper = new Set<string>(),
    reviewers = new Set<string>();
  const free = (i: IntegrationSnapshot) => !i.certificationBusy && i.activeRuns < i.maxConcurrency;
  type Team = { developer: string; qa?: string; reviewers: string[]; busy: boolean };
  let example: Team | undefined;
  const preferredDeveloper = plannedDeveloper ?? dev.chosen;
  for (const developer of developers) {
    for (const tester of needQa ? testers : [null]) {
      const team = [identity(developer)];
      if (tester) team.push(identity(tester));
      const pool = options.filter((r) => independent(team, r, floor));
      for (const first of pool) {
        const second = high
          ? (pool.find((other) => free(other) && canPair(first, other, floor)) ??
            pool.find((other) => canPair(first, other, floor)))
          : undefined;
        if (high && !second) continue;
        viable.add(assigningQa && tester ? tester.id : developer.id);
        if (assigningQa && tester && developer.id === plannedDeveloper)
          keepsDeveloper.add(tester.id);
        reviewers.add(first.id);
        const busy =
          !free(developer) ||
          (!!tester && !free(tester)) ||
          !free(first) ||
          (!!second && !free(second));
        if (
          !example ||
          (example.busy && !busy) ||
          (example.busy === busy &&
            example.developer !== preferredDeveloper &&
            developer.id === preferredDeveloper)
        ) {
          example = {
            developer: developer.id,
            qa: tester?.id,
            reviewers: second ? [first.id, second.id] : [first.id],
            busy,
          };
        }
      }
    }
  }
  const reason: CombinationBlock = !developers.length
    ? 'no_developer'
    : needQa && !testers.length
      ? 'no_qa_author'
      : 'no_independent_reviewer';
  const exclusions: Record<string, CombinationBlock> = Object.fromEntries(
    (assigningQa ? testers : developers)
      .filter((i) => !viable.has(i.id))
      .map((i) => [i.id, reason]),
  );
  const preferred = [...keepsDeveloper].sort();
  const preference = [
    ...new Set([
      ...(routing.preference ?? []).filter((id) => keepsDeveloper.has(id)),
      ...preferred,
      ...(routing.preference ?? []),
    ]),
  ];
  return {
    routing: {
      ...routing,
      ...(assigningQa ? { preference } : {}),
      combinationExclusions: exclusions,
    },
    developers: developers.map((i) => i.id),
    qa: testers.map((i) => i.id),
    reviewers: [...reviewers],
    example,
    busy: example?.busy ?? false,
    candidates: {
      developer: dev.candidates,
      qa: qa?.candidates ?? [],
      reviewer: review.candidates,
    },
  };
}

function previousWriters(
  store: Store,
  task: Task,
  p?: Pipeline,
  developer?: string,
  first?: Review | null,
) {
  const registry = new Registry(store);
  const authors: Writers = [];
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
  const ids = new Set([
    developer,
    p?.qaAuthor,
    ...(p?.developerHistory ?? []).map((h) => h.integrationId),
  ]);
  if (first && first.candidateId === p?.candidateId) ids.add(first.integrationId);
  for (const id of ids) if (id) add(registry.get(id));
  return authors;
}

function blockTeam(integrations: IntegrationSnapshot[], reason: CombinationBlock) {
  return Object.fromEntries(
    integrations
      .map((i) => i.id)
      .sort()
      .map((id) => [id, reason]),
  );
}

// Completed writers need a matching receipt and current certification, not
// another free slot. A later registration must not take over the old QA lock.
function validQaLock(store: Store, task: Task, integrations: IntegrationSnapshot[]) {
  const lock = task.authorTestsLock;
  if (
    !lock ||
    !lock.quiescentConfirmed ||
    lock.invalidatedAt ||
    lock.specVersion !== task.specVersion
  )
    return false;
  const qa = integrations.find((i) => i.id === lock.qaIntegrationId);
  if (!qa?.qaVerified || qa.identityChanged || !qa.fingerprint) return false;
  const launch = store.get<Effect>('effects', 'launch:' + lock.qaRunId);
  const config = launch?.payload.driverConfig as Integration | undefined;
  const execution = launch?.payload.execution as { role?: string } | undefined;
  return (
    launch?.taskId === task.id &&
    launch.specVersion === task.specVersion &&
    launch.status === 'done' &&
    execution?.role === 'qa_author' &&
    config?.id === qa.id &&
    config.fingerprint === qa.fingerprint
  );
}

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
  // Only the independence floor is durable. Every plan (including launchPlanned's
  // transactional replan) must derive its own qualified combinations.
  const binding =
    task.status !== 'DRAFT' &&
    store.db
      .prepare(
        "SELECT json_extract(doc,'$.independentReviewFloor') AS floor FROM authorizations WHERE task_id=? ORDER BY spec_version LIMIT 1",
      )
      .get(task.id);
  const high = p?.riskFloor === 'high' || task.riskLevel === 'high';
  const floor =
    binding && binding.floor
      ? binding.floor === 'L3' || p?.reviewerFloor === 'L3' || task.minReviewerIndependence === 'L3'
        ? 'L3'
        : 'L2'
      : null;
  if (
    floor &&
    task.authorTestsEnabled &&
    ['IMPLEMENT', 'REPAIR', 'REVIEW'].includes(task.phase) &&
    !validQaLock(store, task, integrations)
  )
    return { ...result, combinationExclusions: blockTeam(integrations, 'no_qa_author') };
  if (task.phase === 'AUTHOR_TESTS') {
    const dev = integrations.find((i) => i.id === developer);
    result.preference = integrations
      .filter((i) => i.kind !== dev?.kind && i.executable !== dev?.executable)
      .map((i) => i.id)
      .sort();
    result.requiredIntegrationId = p?.qaAuthor;
  } else if (task.phase !== 'REVIEW') {
    result.developerPreference = task.developerPreference;
    result.preference = developer ? [developer] : [];
    // The repair controller decides whether a heterogeneous switch is allowed (R34.5).
    if ((task.phase === 'REPAIR' || p?.handoff) && !task.pendingReassign)
      result.requiredIntegrationId = developer;
  }
  if (task.phase !== 'REVIEW') {
    if (!floor || !['PLAN', 'IMPLEMENT', 'AUTHOR_TESTS', 'REPAIR'].includes(task.phase))
      return result;
    const writers = previousWriters(store, task, p);
    return draftRoles(
      high ? { ...task, riskLevel: 'high' } : task,
      integrations,
      floor,
      result,
      writers,
      developer,
    ).routing;
  }

  const first = p?.firstReviewId ? store.get<Review>('reviews', p.firstReviewId) : null;
  const same =
    !floor &&
    !task.linkedRepair &&
    !high &&
    task.mergeFollowup?.kind !== 'conflict' &&
    effectiveSameSourceSetting(store, task.projectId, task.id).allowed;
  const minimum = task.minReviewerIndependence ?? (same ? 'L1' : 'L2');
  result.sameSourceAllowed = same;
  result.minReviewerIndependence =
    floor === 'L3' || minimum === 'L3' || p?.reviewerFloor === 'L3'
      ? 'L3'
      : same && minimum === 'L1' && p?.reviewerFloor !== 'L2'
        ? 'L1'
        : 'L2';
  result.preference = p?.reviewers ?? project?.workflow?.reviewers ?? [];
  if (floor) result.combinationExclusions = {};
  if (floor && high && p?.firstReviewId) {
    const reviewer = integrations.find((i) => i.id === first?.integrationId);
    if (
      !first ||
      first.taskId !== task.id ||
      first.candidateId !== p.candidateId ||
      first.specVersion !== task.specVersion ||
      first.inputSeq !== task.inputSeq ||
      first.policyVersion !== p.policyVersion ||
      !first.valid ||
      first.placeholder ||
      first.purgedAt ||
      first.ineligibleAt ||
      !first.independent ||
      first.output?.verdict !== 'pass' ||
      !reviewFamily(first.model) ||
      !reviewer?.reviewerVerified ||
      reviewer.identityChanged ||
      reviewer.fingerprint !== first.fingerprint
    )
      return {
        ...result,
        combinationExclusions: blockTeam(integrations, 'no_independent_reviewer'),
      };
  }
  if (p?.series && p.series.candidateId === p.candidateId)
    result.requiredIntegrationId = p.series.integrationId;
  result.authors = previousWriters(store, task, p, developer, first);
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
  if (task.linkedRepair) {
    result.familyExclusions = {
      ...result.familyExclusions,
      ...excludedReviewers(task, integrations),
    };
  }
  if (floor && high && !first) {
    // Do not spend the first review on a harness with no independent peer.
    const { requiredIntegrationId: _pin, ...unbound } = result;
    const qualified = routeFull({ task: unbound, integrations }).candidates.filter(qualifies);
    const pool = qualified.map((c) => integrations.find((i) => i.id === c.id)!);
    result.combinationExclusions = Object.fromEntries(
      pool
        .filter((i) => !pool.some((other) => canPair(i, other, floor)))
        .map((i) => [i.id, 'no_independent_reviewer' as const]),
    );
  }
  return result;
}

export function previewRouting(store: Store, task: Task, now = Date.now()) {
  const integrations = new Registry(store).routingSnapshot(now);
  return routeFull({ task: routingTask(store, task, integrations), integrations });
}

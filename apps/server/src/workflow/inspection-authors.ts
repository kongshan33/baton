import { hash } from '../domain/hash.js';
import { reviewFamily } from '../domain/review-family.js';
import type {
  Attempt,
  Candidate,
  Effect,
  InspectionPlan,
  Integration,
  Task,
} from '../domain/types.js';
import type { Store } from '../store/store.js';
import { inspectionParent } from '../workspace/inspection.js';

// Git author/committer strings are self-assertions. Only a single recorded squash
// covering the entire comparison can supply a link to the actual writer sessions.
export function inspectionAuthors(
  store: Store,
  projectId: string,
  snapshot: Pick<InspectionPlan, 'base' | 'source' | 'repositoryDigest'>,
): InspectionPlan['authors'] {
  const unknown: InspectionPlan['authors'] = {
    status: 'unknown',
    evidenceRef: null,
    excludedIntegrations: [],
    excludedFamilies: [],
  };
  const { base, source } = snapshot;
  const matches = store.db
    .prepare(
      `SELECT id, task_id, candidate_id, resulting_candidate_id FROM merge_entries
     WHERE project_id=? AND state IN ('merged','reverted') AND merged_revision=?
     AND squash_revision=? AND pre_merge_base=? LIMIT 2`,
    )
    .all(projectId, source.commit, source.commit, base.commit);
  if (matches.length !== 1 || inspectionParent(store, { projectId, ...snapshot }) !== base.commit)
    return unknown;
  const entry = matches[0];
  const task = store.get<Task>('tasks', String(entry.task_id));
  type Frozen = Candidate & { purgedAt?: number };
  const original = store.get<Frozen>('candidates', String(entry.candidate_id));
  const appliedId = entry.resulting_candidate_id ?? entry.candidate_id;
  const applied = store.get<Frozen>('candidates', String(appliedId));
  if (
    !task ||
    task.id !== entry.task_id ||
    task.projectId !== projectId ||
    task.status !== 'DONE' ||
    !original?.writerRunId ||
    original.kind ||
    original.id !== entry.candidate_id ||
    !applied ||
    applied.id !== appliedId ||
    applied.base !== base.commit ||
    applied.tree !== source.tree ||
    [original, applied].some(
      (c) =>
        c.projectId !== projectId ||
        c.taskId !== task.id ||
        c.specVersion !== task.specVersion ||
        c.purgedAt != null ||
        c.purpose === 'baseline',
    ) ||
    (applied.id !== original.id &&
      (applied.kind !== 'replay' ||
        applied.replayOf !== original.id ||
        applied.mergeEntryId !== entry.id))
  )
    return unknown;

  const launches = store.db
    .prepare(
      `SELECT json_extract(doc,'$.runId') AS runId, json_extract(doc,'$.status') AS status,
      json_extract(doc,'$.specVersion') AS specVersion,
      json_extract(doc,'$.payload.execution.role') AS role, json_extract(doc,'$.payload.driverConfig') AS config
      FROM effects WHERE json_extract(doc,'$.taskId')=?
     AND json_extract(doc,'$.kind')='launch' ORDER BY rowid LIMIT 257`,
    )
    .all(task.id);
  if (launches.length > 256) return unknown;
  const attempts = store.db
    .prepare("SELECT id FROM attempts WHERE json_extract(doc,'$.taskId')=? LIMIT 257")
    .all(task.id);
  const pending = new Set(attempts.map((row) => String(row.id)));
  const ids = new Set<string>(),
    families = new Set<string>();
  const registered = store.all<Integration>('integrations');
  const receipts: string[] = [];
  let matched = false,
    complete = true;
  for (const row of launches) {
    const e = row as unknown as Pick<Effect, 'runId' | 'status' | 'specVersion'>;
    if (!e.runId || !pending.delete(e.runId)) complete = false;
    const role = row.role;
    if (role === 'reviewer') continue;
    const config = row.config ? (JSON.parse(String(row.config)) as Integration) : null;
    if (
      !config?.id ||
      !config.command?.[0] ||
      !config.fingerprint ||
      (role !== 'developer' && role !== 'qa_author')
    )
      return unknown;
    ids.add(config.id);
    for (const i of registered)
      if (i.kind === config.kind || i.command[0] === config.command[0]) ids.add(i.id);
    const a = e.runId && store.get<Attempt>('attempts', e.runId);
    const family = a && reviewFamily(a.driver.model);
    const declared = reviewFamily(config.modelFamily);
    if (declared) families.add(declared);
    if (family) families.add(family);
    if (
      !a ||
      !family ||
      !a.sessionId ||
      a.status !== 'stopped' ||
      e.status !== 'done' ||
      a.taskId !== task.id ||
      a.runId !== e.runId ||
      a.specVersion !== e.specVersion ||
      a.driver.name !== config.id ||
      a.driver.version !== config.version
    ) {
      complete = false;
      continue;
    }
    if (
      a.runId === original.writerRunId &&
      a.specVersion === original.specVersion &&
      role === 'developer'
    )
      matched = true;
    receipts.push(hash(JSON.stringify([a.runId, a.sessionId, config.fingerprint, family])));
  }
  // Keep excluding earlier writers when a repaired squash becomes a new source.
  if (task.linkedRepair) {
    const prior = task.linkedRepair.authors;
    if (prior.status !== 'verified' || !prior.evidenceRef) return unknown;
    for (const id of prior.excludedIntegrations) ids.add(id);
    for (const family of prior.excludedFamilies) families.add(family);
    receipts.push(hash(JSON.stringify([task.linkedRepair.repairDigest, prior])));
  }
  const verified = complete && matched && !pending.size;
  return {
    status: verified ? 'verified' : 'unknown',
    evidenceRef: verified
      ? 'author:' + hash(JSON.stringify([entry.id, original.id, applied.id, receipts]))
      : null,
    excludedIntegrations: [...ids].sort(),
    excludedFamilies: [...families].sort(),
  };
}

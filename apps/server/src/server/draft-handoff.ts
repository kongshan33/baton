import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { redactText } from '../workflow/propose.js';
import { hash } from '../domain/hash.js';
import type { DraftAssessment, DraftStartFacts, Task } from '../domain/types.js';
import { checkSetState } from '../checks/sets.js';
import { gitIdentityGate } from '../git/commit.js';
import { readBasePolicy } from '../projects/base-policy.js';
import { readProjectRow } from '../projects/projects.js';
import { latestPolicySnapshot } from '../store/v08.js';
import type { StartAvailabilityResult } from '../workflow/contract.js';
import type { Store } from '../store/store.js';
import { ApiError, type DraftHandoff, type DraftWriteReceipt } from './types.js';

export type DraftAvailability = StartAvailabilityResult & { assessment?: DraftAssessment };

export function requireDraftReadiness(preview: DraftAvailability, mode: unknown) {
  if (mode !== 'confirm' && mode !== 'defaults')
    throw new ApiError(400, 'explicit start mode required');
  const items = preview.assessment?.readiness;
  const gates = [
    'draft',
    'contract',
    'target',
    'identity',
    'policy',
    'checks',
    'developer',
    'reviewer',
    'qa',
    'capacity',
  ];
  if (
    !preview[mode].available ||
    !items ||
    !gates.every((gate) => items.some((item) => item.gate === gate)) ||
    items.some((item) => item.blocks.includes(mode))
  )
    throw new ApiError(409, 'draft preflight unavailable', 'draft_preflight_unavailable');
}

/** No HEAD fallback: a missing branch must not silently select the checkout. */
export function draftStartFacts(store: Store, projectId: string, task?: Task): DraftStartFacts {
  const row = readProjectRow(store, projectId);
  if (!row || row.lifecycle === 'removed') throw new ApiError(404, 'project missing');
  const repo = row.repoPath ?? row.repo;
  const repoAvailable = row.repoStatus === 'ok' && !!repo;
  const branch = row.targetBranch?.trim() || null;
  const base = repoAvailable && branch ? readBasePolicy(repo, 'refs/heads/' + branch) : null;
  const trusted = latestPolicySnapshot(store, projectId);
  const check = checkSetState(store, projectId);
  return {
    intent: task?.linkedRepair ? 'repair' : 'complete',
    projectId,
    active: row.lifecycle === 'active',
    repoAvailable,
    targetRef: branch,
    targetHead: base?.baseCommit ?? null,
    pushAfterMerge: row.pushAfterMerge,
    pushRemote: row.pushRemote,
    requireSigning: row.requireSigning,
    currentPolicyHash: base?.policyHash ?? null,
    trustedPolicyHash: trusted?.policyHash ?? null,
    policyState:
      !base || base.error
        ? 'unknown'
        : !base.policyHash && !trusted
          ? 'absent'
          : base.policyHash === trusted?.policyHash
            ? 'trusted'
            : 'untrusted',
    checkSetVersion: check.currentVersion,
    openProposalId: check.openProposalId,
    missingIdentity: repoAvailable ? gitIdentityGate(repo).missing : null,
  };
}

export function draftShortId(projectId: string, taskId: string) {
  return hash(JSON.stringify([projectId, taskId]))
    .slice(0, 4)
    .toUpperCase();
}

// Some draft events change a related document without incrementing Task.version.
// Read in stable order and include only hashes in the public locator.
export function draftRevision(store: Store, t: Task, facts?: DraftStartFacts) {
  if (t.status !== 'DRAFT')
    return hash(JSON.stringify([t.projectId, t.id, t.status, t.version, t.specVersion]));
  const { coordinatorStatus: _progress, coordinatorPending: _pending, ...draft } = t;
  const docs = ['open_questions', 'assumptions', 'decisions', 'imported_discussions'].map((table) =>
    store.db.prepare('SELECT * FROM ' + table + ' WHERE task_id=? ORDER BY rowid').all(t.id),
  );
  const messages = store.db
    .prepare('SELECT seq,author,text FROM draft_messages WHERE task_id=? ORDER BY seq')
    .all(t.id);
  return hash(
    JSON.stringify([
      draft,
      docs,
      messages,
      store.get('policies', t.projectId),
      store.get('relations', t.id),
      facts ?? draftStartFacts(store, t.projectId, t),
    ]),
  );
}

export function draftHandoff(store: Store, task: Task, facts?: DraftStartFacts): DraftHandoff {
  const { projectId, id: taskId, status: state } = task;
  const revision = draftRevision(store, task, facts);
  const shortId = draftShortId(projectId, taskId);
  const path = '/?' + new URLSearchParams({ project: projectId, handoff: taskId, revision });
  return { projectId, taskId, state, revision, shortId, path };
}

/** Only serve the digest-bound redacted record owned by this task. Never accept a client path. */
export function readDraftImport(store: Store, directory: string, taskId: string, importId: string) {
  const row = store.db
    .prepare('SELECT content_ref, sha256 FROM imported_discussions WHERE task_id=? AND id=?')
    .get(taskId, importId);
  const unavailable = () =>
    new ApiError(410, 'draft record unavailable', 'draft_import_unavailable');
  if (!row || !/^[a-zA-Z0-9_-]+$/.test(taskId)) throw unavailable();
  const ref = String(row.content_ref);
  const prefix = 'drafts/' + taskId + '/';
  if (!ref.startsWith(prefix) || !/^import-[0-9]+[.]md$/.test(ref.slice(prefix.length)))
    throw unavailable();
  try {
    const path = resolve(realpathSync(directory), ref);
    if (realpathSync(path) !== path) throw unavailable();
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || stat.size > 2_000_000) throw unavailable();
      const body = readFileSync(fd, 'utf8');
      if (hash(body) !== row.sha256) throw unavailable();
      return { importId, text: redactText(body) };
    } finally {
      closeSync(fd);
    }
  } catch {
    throw unavailable();
  }
}

export function staleDraft(): never {
  throw new ApiError(409, 'draft changed, reload before continuing', 'draft_revision_changed');
}

/** A retried command can only acknowledge the original effect. No draft text in receipts. */
export function writeDraftOnce(
  store: Store,
  actor: string,
  method: string,
  args: Record<string, unknown>,
  current: () => Task,
  apply: () => unknown,
): DraftWriteReceipt {
  const { projectId, taskId, expectedRevision, idempotencyKey } = args;
  if (
    typeof projectId !== 'string' ||
    typeof taskId !== 'string' ||
    typeof expectedRevision !== 'string' ||
    !/^[0-9a-f]{64}$/.test(expectedRevision) ||
    typeof idempotencyKey !== 'string' ||
    !idempotencyKey.trim() ||
    idempotencyKey.length > 200
  )
    throw new ApiError(400, 'invalid draft write binding');
  const key = 'draft-write:' + hash(JSON.stringify([actor, projectId, taskId, idempotencyKey]));
  // HTTP field order can change between retries. Preserve array order.
  const digest = hash(
    JSON.stringify([method, args], (_k, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((k) => [k, value[k]]),
          )
        : value,
    ),
  );
  return store.tx(() => {
    const t = current();
    if (t.projectId !== projectId || t.id !== taskId) throw new ApiError(403, 'task access denied');
    const prior = store.get<{ digest: string }>('submissions', key);
    if (prior) {
      if (prior.digest !== digest)
        throw new ApiError(409, 'draft command key reused', 'draft_command_conflict');
      return { taskId, accepted: true, duplicate: true };
    }
    if (t.status !== 'DRAFT' || draftRevision(store, t) !== expectedRevision) staleDraft();
    const value = apply();
    if (value instanceof Promise) throw new Error('draft writes must be synchronous');
    store.put('submissions', key, { taskId, digest });
    return { taskId, accepted: true, duplicate: false };
  });
}

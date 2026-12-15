import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { hash } from '../domain/hash.js';
import {
  Conflict,
  type Candidate,
  type DependencyPreview,
  type InputRequest,
  type RecoveryHooks,
  type RecoveryIntent,
  type RecoveryWorkflow,
  type ResolveBinding,
} from '../domain/types.js';
import { frozenManifest } from '../gate/change-inventory.js';
import { parseStructured } from '../gate/compatibility.js';
import { lockedPackages } from '../gate/supply-chain.js';
import { readRecovery, recordDependencyBuild } from '../store/recovery.js';
import type { Store } from '../store/store.js';
import { LOCKFILE_OF, MANIFEST_OF, npmLinkedPackages } from '../workspace/check-deps.js';

export interface DependencyDecision extends Pick<RecoveryIntent, 'actor' | 'binding'> {
  taskId: string;
  ticket: string;
  digest: string;
  ecosystem: DependencyPreview['ecosystem'];
  lockfileHash: string;
  scripts: boolean;
  state: 'pending' | 'rejected' | 'invalidated' | 'submitted';
}

// A different browser key or owner cannot reopen a decided request.
export const dependencyDecisionId = (
  b: Pick<ResolveBinding, 'projectId' | 'taskId' | 'requestId'>,
) => 'dependency-decision:' + hash(JSON.stringify([b.projectId, b.taskId, b.requestId]));

function versions(file: string, text?: string) {
  const entries = new Map<string, Map<string, string>>();
  if (text !== undefined)
    for (const p of lockedPackages(file, text)) {
      const group = entries.get(p.name) ?? new Map<string, string>();
      const digest = hash(JSON.stringify(p.digests));
      if (
        !/^[a-z0-9][a-z0-9.+!_-]*$/i.test(p.version) ||
        (group.has(p.version) && group.get(p.version) !== digest)
      )
        throw new Error('ambiguous package version');
      group.set(p.version, digest);
      entries.set(p.name, group);
    }
  return entries;
}

function changes(file: string, before: string | undefined, after: string) {
  const old = versions(file, before),
    next = versions(file, after);
  const result: DependencyPreview['changes'] = [];
  for (const name of [...new Set([...old.keys(), ...next.keys()])].sort()) {
    const a = old.get(name),
      b = next.get(name);
    // A digest substitution under an unchanged version cannot be described by this protocol.
    for (const [v, d] of a ?? [])
      if (b?.has(v) && b.get(v) !== d) throw new Error('artifact changed at same version');
    const removed = [...(a?.keys() ?? [])].filter((v) => !b?.has(v)).sort();
    const added = [...(b?.keys() ?? [])].filter((v) => !a?.has(v)).sort();
    if (removed.length === 1 && added.length === 1)
      result.push({ name, from: removed[0], to: added[0] });
    else {
      // Multiple versions can coexist. Do not invent a pairing between two dependency graphs.
      for (const from of removed) result.push({ name, from, to: null });
      for (const to of added) result.push({ name, from: null, to });
    }
  }
  return result;
}

/** Match the cache builder's actual archive inputs, including linked workspace manifests. */
function input(repo: string, candidate: Candidate, file: string) {
  const text = frozenManifest(repo, candidate.tree, file);
  if (!text || !/^[\w@.][\w@./-]*$/.test(file)) throw new Error('unavailable dependency file');
  const r = spawnSync('tar', ['-xOf', candidate.archive, file], {
    timeout: 10_000,
    maxBuffer: 12 * 1024 * 1024,
  });
  if (r.status !== 0 || !r.stdout.equals(Buffer.from(text)))
    throw new Error('archive differs from frozen tree');
  return text;
}

function inspect(store: Store, binding: ResolveBinding): DependencyPreview | null {
  const { projectId, taskId, candidateId, requestId } = binding;
  const request = store.get<InputRequest>('requests', requestId);
  const lockfileHash = request?.lockfileHash;
  if (
    binding.decisionId !== null ||
    !candidateId ||
    request?.kind !== 'dependency_cache_missing' ||
    !lockfileHash ||
    !/^[a-f0-9]{64}$/.test(lockfileHash)
  )
    return null;
  const candidate = store.get<Candidate>('candidates', candidateId);
  if (
    !candidate ||
    candidate.id !== candidateId ||
    candidate.projectId !== projectId ||
    candidate.taskId !== taskId ||
    candidate.specVersion !== binding.specVersion ||
    candidate.inputSeq !== binding.inputSeq ||
    candidate.policyVersion !== binding.policyVersion ||
    candidate.kind === 'replay' ||
    candidate.purpose === 'baseline' ||
    ![candidate.base, candidate.tree].every((id) => /^[a-f0-9]{40}([a-f0-9]{24})?$/.test(id))
  )
    return null;
  const rows = store.db
    .prepare(
      `SELECT c.ecosystem,c.created_at,c.updated_at,p.allow_dependency_scripts,
            coalesce(p.repo_path,json_extract(p.doc,'$.repo')) AS repo
       FROM dependency_caches c JOIN projects p ON p.id=c.project_id
      WHERE c.project_id=? AND c.lockfile_hash=? AND c.source_ref=?
        AND c.state='proposed' AND c.trigger='cache_miss' AND c.job_id IS NULL
        AND p.lifecycle='active' AND p.repo_status='ok'`,
    )
    .all(projectId, lockfileHash, 'candidate:' + candidateId);
  if (rows.length !== 1) return null;
  const { ecosystem, repo, allow_dependency_scripts } = rows[0];
  if ((ecosystem !== 'npm' && ecosystem !== 'uv') || typeof repo !== 'string' || !repo) return null;
  try {
    if (hash(readFileSync(candidate.archive)) !== candidate.sha256) return null;
    const file = LOCKFILE_OF[ecosystem],
      manifest = MANIFEST_OF[ecosystem];
    const lock = input(repo, candidate, file);
    if (hash(lock) !== lockfileHash) return null;
    const before = frozenManifest(repo, candidate.base, file);
    const diff = changes(file, before, lock);
    if (!diff.length) return null;
    const roots = ecosystem === 'npm' ? ['', ...npmLinkedPackages(lock)] : [''];
    const files: string[] = [manifest, file];
    const inputs: string[] = [];
    const packages = ecosystem === 'npm' ? JSON.parse(lock).packages : undefined;
    for (const root of roots) {
      const path = root ? root + '/' + manifest : manifest;
      const content = input(repo, candidate, path);
      const doc = parseStructured(path, content);
      if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
      if (packages) {
        for (const key of [
          'dependencies',
          'devDependencies',
          'optionalDependencies',
          'peerDependencies',
        ])
          if (
            !isDeepStrictEqual(
              (doc as Record<string, unknown>)[key] ?? {},
              packages[root][key] ?? {},
            )
          )
            return null;
      } else {
        const project = (doc as { project?: { name?: string } }).project?.name;
        const uv = parseStructured(file, lock) as {
          package: { name: string; source: { virtual?: string; editable?: string } }[];
        };
        const local = uv.package.find((p) => p.source.virtual === '.' || p.source.editable === '.');
        const normalize = (name: string) => name.toLowerCase().replace(/[-_.]+/g, '-');
        if (!project || !local?.name || normalize(project) !== normalize(local.name)) return null;
      }
      if (root) files.push(path);
      inputs.push(hash(content));
    }
    const preview: Omit<DependencyPreview, 'digest'> = {
      ecosystem,
      previousLockfileHash: before === undefined ? null : hash(before),
      lockfileHash,
      changes: diff,
      files,
      network: true,
      scripts: allow_dependency_scripts === 1,
      scope: 'one_cache_build',
    };
    const digest = hash(JSON.stringify([binding, candidate.sha256, rows[0], inputs, preview]));
    return { ...preview, digest };
  } catch {
    // Missing objects, unsupported origins and malformed locks cannot grant permission.
    return null;
  }
}

export function createDependencyRecovery(
  store: Store,
  hooks: RecoveryHooks,
  current: (binding: ResolveBinding) => boolean,
): RecoveryWorkflow {
  let advancing = false;
  function preview(binding: ResolveBinding) {
    return current(binding) && !store.get('submissions', dependencyDecisionId(binding))
      ? inspect(store, binding)
      : null;
  }

  function advanceOne(id: string, d: DependencyDecision) {
    const { binding, actor, ticket } = d;
    const { projectId, taskId, itemId, requestId } = binding;
    const row = readRecovery(store, ticket);
    const r = row?.receipt;
    function finish(jobId?: string) {
      store.tx(() => {
        if (jobId) recordDependencyBuild(store, ticket, jobId);
        store.put('submissions', id, { ...d, state: jobId ? 'submitted' : 'invalidated' });
      });
    }
    if (
      dependencyDecisionId(binding) !== id ||
      !r ||
      row.taskId !== taskId ||
      r.ticket !== ticket ||
      r.action !== 'approve_dependency' ||
      r.dependency !== 'approved' ||
      r.projectId !== projectId ||
      r.taskId !== taskId ||
      r.itemId !== itemId ||
      r.requestId !== requestId ||
      r.buildJobId !== null
    )
      return finish();

    // The cache service commits its own job before returning. Recover that exact receipt
    // after a crash, without treating another build of the same lock as our own.
    function reconcile(returned?: string) {
      const jobs = store.db
        .prepare(
          `SELECT j.id,j.ref_id,c.source_ref,c.scripts_allowed FROM project_jobs j
       LEFT JOIN dependency_caches c ON c.project_id=j.project_id AND c.job_id=j.id
          AND j.ref_id=c.ecosystem || ':' || c.lockfile_hash
       WHERE j.project_id=? AND j.kind='deps_build' AND json_extract(j.progress,'$.idempotencyKey')=?`,
        )
        .all(projectId, ticket);
      if (!jobs.length) {
        // The hook can also represent a separate cache service. A known local
        // job with a different key can never acknowledge this request.
        if (!returned) return false;
        if (store.db.prepare('SELECT 1 FROM project_jobs WHERE id=?').get(returned)) return false;
        finish(returned);
      } else {
        const job = jobs[0];
        finish(
          jobs.length === 1 &&
            (!returned || returned === job.id) &&
            job.ref_id === d.ecosystem + ':' + d.lockfileHash &&
            job.source_ref === 'candidate:' + binding.candidateId &&
            job.scripts_allowed === Number(d.scripts)
            ? String(job.id)
            : undefined,
        );
      }
      return true;
    }
    if (reconcile()) return;
    if (!current(binding) || !hooks.current({ actor, binding })) return finish();
    const plan = inspect(store, binding);
    if (!plan || plan.digest !== d.digest) return finish();
    // DependencyCaches.build can coalesce with an unrelated active job in this project.
    if (
      store.db
        .prepare("SELECT 1 FROM dependency_caches WHERE project_id=? AND state='building'")
        .get(projectId)
    )
      return;
    let jobId: string;
    try {
      jobId = hooks.build({ actor, binding }, plan, ticket);
    } catch {
      // Unknown outcome. Reconcile or retry only with this same ticket on the next tick.
      return;
    }
    if (jobId) reconcile(jobId);
  }

  return {
    preview,
    decide(binding, actor, ticket, digest, approve) {
      if (
        !store.inTransaction ||
        !ticket ||
        typeof approve !== 'boolean' ||
        readRecovery(store, ticket) ||
        !hooks.current({ actor, binding })
      )
        throw new Conflict('dependency decision no longer authorized');
      const plan = preview(binding);
      if (!plan || plan.digest !== digest) throw new Conflict('stale dependency preview');
      const decision: DependencyDecision = {
        taskId: binding.taskId,
        binding,
        actor,
        ticket,
        digest,
        ecosystem: plan.ecosystem,
        lockfileHash: plan.lockfileHash,
        scripts: plan.scripts,
        state: approve ? 'pending' : 'rejected',
      };
      store.put('submissions', dependencyDecisionId(binding), decision);
    },
    advance() {
      if (advancing || store.inTransaction) return;
      advancing = true;
      try {
        const pending = store.db
          .prepare(
            "SELECT id,doc FROM submissions WHERE id GLOB 'dependency-decision:*' AND json_extract(doc,'$.state')='pending' ORDER BY rowid",
          )
          .all();
        for (const row of pending) advanceOne(String(row.id), JSON.parse(String(row.doc)));
      } finally {
        advancing = false;
      }
    },
  };
}

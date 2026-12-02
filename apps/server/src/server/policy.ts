import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { hash } from '../domain/hash.js';
import type { PolicySnapshot } from '../domain/types.js';
import type { Store } from '../store/store.js';
import { insertPolicySnapshot, latestPolicySnapshot } from '../store/v08.js';
import { readProjectRow } from '../projects/projects.js';
import { ApiError, type PolicyStatusView, type PolicyTrustResult, type Project } from './types.js';

export interface BasePolicyRead {
  baseBranch: string;
  baseCommit: string | null;
  raw: string | null;
  policy: Record<string, unknown> | null;
  policyHash: string | null;
  error?: string;
}

function runGit(cwd: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  const r = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    timeout: 5000,
  });
  return { ok: r.status === 0, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/**
 * Reads `.baton/policy.json` exclusively from the project's merge target `base` branch commit
 * (R33.1). Never reads uncommitted working-tree or candidate-branch files.
 */
export function readBasePolicy(repoPath: string, targetBranch: string | null): BasePolicyRead {
  const baseBranch = targetBranch?.trim() || 'HEAD';
  const rev = runGit(repoPath, ['rev-parse', '--verify', baseBranch]);
  if (!rev.ok) {
    return {
      baseBranch,
      baseCommit: null,
      raw: null,
      policy: null,
      policyHash: null,
      error: `cannot resolve base ref ${baseBranch}`,
    };
  }
  const baseCommit = rev.stdout.trim();
  const show = runGit(repoPath, ['show', `${baseCommit}:.baton/policy.json`]);
  if (!show.ok) {
    // Absence of .baton/policy.json on base is valid (no repo policy configured yet).
    return { baseBranch, baseCommit, raw: null, policy: null, policyHash: null };
  }
  const raw = show.stdout;
  const policyHash = hash(raw);
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        baseBranch,
        baseCommit,
        raw,
        policy: null,
        policyHash,
        error: 'invalid .baton/policy.json: expected JSON object',
      };
    }
    return {
      baseBranch,
      baseCommit,
      raw,
      policy: parsed as Record<string, unknown>,
      policyHash,
    };
  } catch {
    return {
      baseBranch,
      baseCommit,
      raw,
      policy: null,
      policyHash,
      error: 'invalid .baton/policy.json: malformed JSON',
    };
  }
}

/** Simple line diff between trusted and current policy JSON for the confirmation drawer (Task 37.1). */
export function computePolicyDiff(
  trustedPolicy: Record<string, unknown> | null,
  currentPolicy: Record<string, unknown> | null,
): string | null {
  if (!currentPolicy) return null;
  const oldLines = trustedPolicy ? JSON.stringify(trustedPolicy, null, 2).split('\n') : [];
  const newLines = JSON.stringify(currentPolicy, null, 2).split('\n');
  if (oldLines.join('\n') === newLines.join('\n')) return null;
  const lines: string[] = [];
  const maxLen = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < maxLen; i++) {
    const o = oldLines[i];
    const n = newLines[i];
    if (o === n) {
      if (o !== undefined) lines.push('  ' + o);
    } else {
      if (o !== undefined) lines.push('- ' + o);
      if (n !== undefined) lines.push('+ ' + n);
    }
  }
  return lines.join('\n');
}

export function getPolicyStatus(store: Store, projectId: string): PolicyStatusView {
  const row = readProjectRow(store, projectId);
  const proj = store.get<Project>('projects', projectId);
  if (!row || !proj || row.lifecycle === 'removed') throw new ApiError(404, 'project missing');
  const repoPath = row.repoPath ?? proj.repo;
  const base = readBasePolicy(repoPath, row.targetBranch);
  const trusted = latestPolicySnapshot(store, projectId);
  let trustedPolicy: Record<string, unknown> | null = null;
  if (trusted) {
    try {
      trustedPolicy = JSON.parse(trusted.policyJson) as Record<string, unknown>;
    } catch {
      trustedPolicy = null;
    }
  }
  const mismatch = base.policyHash !== null && base.policyHash !== (trusted?.policyHash ?? null);
  return {
    projectId,
    mismatch,
    trustedHash: trusted?.policyHash ?? null,
    currentHash: base.policyHash,
    baseBranch: base.baseBranch,
    baseCommit: base.baseCommit,
    diff: mismatch ? computePolicyDiff(trustedPolicy, base.policy) : null,
    currentPolicy: base.policy,
    trustedPolicy,
    updatedAt: trusted?.trustedAt ?? null,
    error: base.error ?? null,
  };
}

export function trustBasePolicy(
  store: Store,
  projectId: string,
  expectedPolicyHash: string,
  trustedBy: string,
): PolicyTrustResult {
  const row = readProjectRow(store, projectId);
  const proj = store.get<Project>('projects', projectId);
  if (!row || !proj || row.lifecycle === 'removed') throw new ApiError(404, 'project missing');
  const repoPath = row.repoPath ?? proj.repo;
  const base = readBasePolicy(repoPath, row.targetBranch);
  if (base.error || !base.policy || !base.policyHash || !base.baseCommit || base.raw === null) {
    throw new ApiError(409, base.error ?? 'no valid .baton/policy.json found on base branch');
  }
  if (base.policyHash !== expectedPolicyHash) {
    throw new ApiError(
      409,
      'policy hash changed on base branch; refresh diff and confirm again',
      'policy_hash_mismatch',
      { currentHash: base.policyHash },
    );
  }
  const snapshot: PolicySnapshot = {
    id: randomUUID(),
    projectId,
    baseBranch: base.baseBranch,
    baseCommit: base.baseCommit,
    policyHash: base.policyHash,
    policyJson: base.raw,
    trustedBy,
    trustedVia: 'command_center',
    trustedAt: Date.now(),
  };
  store.tx(() => {
    insertPolicySnapshot(store, snapshot);
    store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      `policy.trusted:${snapshot.id}`,
      projectId,
      null,
      'policy.trusted',
      JSON.stringify({
        projectId,
        policyHash: snapshot.policyHash,
        baseBranch: snapshot.baseBranch,
        baseCommit: snapshot.baseCommit,
        snapshotId: snapshot.id,
        trustedBy,
      }),
    );
  });
  return {
    trusted: true,
    snapshotId: snapshot.id,
    projectId,
    policyHash: snapshot.policyHash,
    baseBranch: snapshot.baseBranch,
    baseCommit: snapshot.baseCommit,
    trustedAt: snapshot.trustedAt,
  };
}

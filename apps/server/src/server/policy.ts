import { randomUUID } from 'node:crypto';
import { readBasePolicy } from '../projects/base-policy.js';
export { readBasePolicy, type BasePolicyRead } from '../projects/base-policy.js';
import type { PolicySnapshot } from '../domain/types.js';
import type { Store } from '../store/store.js';
import { insertPolicySnapshot, latestPolicySnapshot } from '../store/v08.js';
import { readProjectRow } from '../projects/projects.js';
import { ApiError, type PolicyStatusView, type PolicyTrustResult, type Project } from './types.js';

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

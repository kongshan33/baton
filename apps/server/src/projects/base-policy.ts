import { spawnSync } from 'node:child_process';
import { hash } from '../domain/hash.js';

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

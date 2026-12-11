import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileHash } from '../domain/file-hash.js';
import { hash } from '../domain/hash.js';
import { tr } from '../domain/i18n.js';
import type { CapabilityObservation, Integration } from '../domain/types.js';
import { appendObservation } from '../store/observations.js';
import type { Store } from '../store/store.js';
import { draftRecordsFingerprint } from './records.js';

export const COORDINATOR_REQUIRED_CAPABILITIES = [
  'coordinator_readonly',
  'coordinator_schema',
  'coordinator_wall_timeout',
] as const;

export type CoordinatorUnavailableReason =
  | 'not_installed'
  | 'not_certified'
  | 'quota_limited'
  | 'auth_failed'
  | 'pending_reverify';

export interface CoordinatorQuotaState {
  state: 'ok' | 'limited' | 'auth_failed' | 'offline' | 'unknown';
  resetsAt?: number | null;
}

export interface CoordinatorCandidate {
  integration: Integration;
  observations: CapabilityObservation[];
  quota: CoordinatorQuotaState;
}

export type PickCoordinatorResult =
  | {
      available: true;
      integration: Integration;
      supportsMaxTurns: boolean;
      supportsResume: boolean;
    }
  | {
      available: false;
      reason: CoordinatorUnavailableReason;
      details: string;
    };

function hasVerifiedCapability(
  integration: Integration,
  observations: readonly CapabilityObservation[],
  cap: string,
): 'verified_pass' | 'pending' | 'missing' {
  const matching = observations
    .filter((o) => o.integrationId === integration.id && o.capability === cap)
    .sort((a, b) => b.observedAt - a.observedAt);
  const newest = matching[0];
  if (!newest) return 'missing';
  if (
    newest.evidenceLevel === 'verified' &&
    newest.result === 'pass' &&
    newest.harnessVersion === integration.version &&
    newest.envFingerprint === integration.fingerprint
  ) {
    return 'verified_pass';
  }
  return 'pending';
}

function evaluateCandidate(c: CoordinatorCandidate): {
  eligible: boolean;
  reason?: CoordinatorUnavailableReason;
  supportsMaxTurns: boolean;
  supportsResume: boolean;
} {
  if (c.quota.state === 'limited') {
    return {
      eligible: false,
      reason: 'quota_limited',
      supportsMaxTurns: false,
      supportsResume: false,
    };
  }
  if (c.quota.state === 'auth_failed') {
    return {
      eligible: false,
      reason: 'auth_failed',
      supportsMaxTurns: false,
      supportsResume: false,
    };
  }
  if (c.quota.state === 'offline') {
    return {
      eligible: false,
      reason: 'not_installed',
      supportsMaxTurns: false,
      supportsResume: false,
    };
  }

  let sawPending = false;
  for (const cap of COORDINATOR_REQUIRED_CAPABILITIES) {
    const st = hasVerifiedCapability(c.integration, c.observations, cap);
    if (st === 'missing') {
      return {
        eligible: false,
        reason: 'not_certified',
        supportsMaxTurns: false,
        supportsResume: false,
      };
    }
    if (st === 'pending') sawPending = true;
  }
  if (sawPending) {
    return {
      eligible: false,
      reason: 'pending_reverify',
      supportsMaxTurns: false,
      supportsResume: false,
    };
  }

  const supportsMaxTurns =
    hasVerifiedCapability(c.integration, c.observations, 'coordinator_max_turns') ===
    'verified_pass';
  const supportsResume =
    hasVerifiedCapability(c.integration, c.observations, 'coordinator_resume') === 'verified_pass';
  return { eligible: true, supportsMaxTurns, supportsResume };
}

/**
 * Pure harness selection for coordinator investigation (R26.1, R26.25, R26.26, Task 23.6).
 * Prefers verified & available Claude Code, falls back to verified & available Codex.
 */
export function pickCoordinator(
  candidates: readonly CoordinatorCandidate[],
): PickCoordinatorResult {
  const claude = candidates.filter((c) => c.integration.kind === 'claude');
  const codex = candidates.filter((c) => c.integration.kind === 'codex');
  const ordered = [...claude, ...codex];

  if (ordered.length === 0) {
    return {
      available: false,
      reason: 'not_installed',
      details: tr(
        '未安装已配置的 Claude Code 或 Codex harness',
        'No configured Claude Code or Codex harness is installed',
      ),
    };
  }

  const reasons: CoordinatorUnavailableReason[] = [];
  for (const c of ordered) {
    const res = evaluateCandidate(c);
    if (res.eligible) {
      return {
        available: true,
        integration: c.integration,
        supportsMaxTurns: res.supportsMaxTurns,
        supportsResume: res.supportsResume,
      };
    }
    if (res.reason) reasons.push(res.reason);
  }

  // Prioritize the most actionable reason for UI display.
  const priority: CoordinatorUnavailableReason[] = [
    'quota_limited',
    'auth_failed',
    'pending_reverify',
    'not_certified',
    'not_installed',
  ];
  const top = priority.find((r) => reasons.includes(r)) ?? 'not_certified';
  const labels: Record<CoordinatorUnavailableReason, [string, string]> = {
    not_installed: ['未安装', 'not installed'],
    not_certified: ['未认证', 'not certified'],
    quota_limited: ['额度受限', 'quota limited'],
    auth_failed: ['认证失败', 'authentication failed'],
    pending_reverify: ['待验证', 'pending re-verification'],
  };
  const [zhLabel, enLabel] = labels[top];
  return {
    available: false,
    reason: top,
    details: tr(`协调者暂时不可用：${zhLabel}`, `Coordinator temporarily unavailable: ${enLabel}`),
  };
}

export interface RepoFingerprint {
  head: string;
  branchRef: string;
  indexSha256: string;
  statusSha256: string;
  recordsSha256: string;
  statusEntries: Record<string, string>;
}

function parsePorcelainV2Z(raw: Buffer): Record<string, string> {
  const entries: Record<string, string> = {};
  const parts = raw.toString('utf8').split('\0');
  for (let i = 0; i < parts.length; i++) {
    const rec = parts[i];
    if (!rec) continue;
    if (rec.startsWith('? ') || rec.startsWith('! ')) {
      const path = rec.slice(2);
      entries[path] = rec.slice(0, 2);
    } else if (rec.startsWith('1 ') || rec.startsWith('u ')) {
      // Ordinary or unmerged entry: path is after the 8th (or 10th) space.
      const tokens = rec.split(' ');
      const path = tokens.slice(rec.startsWith('1 ') ? 8 : 10).join(' ');
      entries[path] = rec;
    } else if (rec.startsWith('2 ')) {
      const tokens = rec.split(' ');
      const path = tokens.slice(9).join(' ');
      const orig = parts[i + 1] ?? '';
      i++;
      entries[path] = `${rec}\0${orig}`;
    } else {
      entries[rec] = rec;
    }
  }
  return entries;
}

/**
 * Captures a conservative read-only boundary fingerprint of the repository and draft records dir
 * (R26.27, R26.30, Task 23.6).
 */
export function repoFingerprint(
  repoRoot: string,
  opts: {
    stateDir?: string;
    taskId?: string;
    newRecords?: ReadonlyMap<string, string>;
    timeoutMs?: number;
  } = {},
): RepoFingerprint {
  const timeout = opts.timeoutMs ?? 5000;
  const git = (args: string[]) =>
    execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...args], {
      cwd: repoRoot,
      timeout,
      stdio: ['ignore', 'pipe', 'ignore'],
    });

  let head = '';
  try {
    head = git(['rev-parse', 'HEAD']).toString('utf8').trim();
  } catch {
    head = '(unborn)';
  }

  let branchRef = '';
  try {
    branchRef = git(['symbolic-ref', '-q', 'HEAD']).toString('utf8').trim();
  } catch {
    branchRef = '(detached)';
  }

  let indexSha256 = hash('missing');
  try {
    const gitDir = git(['rev-parse', '--git-dir']).toString('utf8').trim();
    const indexPath = gitDir.startsWith('/')
      ? join(gitDir, 'index')
      : join(repoRoot, gitDir, 'index');
    if (existsSync(indexPath)) {
      indexSha256 = hash(readFileSync(indexPath));
    }
  } catch {
    indexSha256 = hash('missing');
  }

  const statusBuf = git(['status', '--porcelain=v2', '-z', '--untracked-files=all']);
  const statusEntries = parsePorcelainV2Z(statusBuf);
  for (const path of Object.keys(statusEntries)) {
    const file = join(repoRoot, path);
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (stat?.isFile()) statusEntries[path] += ':' + fileHash(file);
    if (stat?.isSymbolicLink()) statusEntries[path] += ':' + readlinkSync(file);
  }
  const statusSha256 = hash(JSON.stringify(statusEntries));

  const recordsSha256 =
    opts.stateDir && opts.taskId
      ? draftRecordsFingerprint(opts.stateDir, opts.taskId, opts.newRecords)
      : hash('none');

  return {
    head,
    branchRef,
    indexSha256,
    statusSha256,
    recordsSha256,
    statusEntries,
  };
}

export function diffFingerprints(
  before: RepoFingerprint,
  after: RepoFingerprint,
): { equal: boolean; changedPaths: string[] } {
  const changed = new Set<string>();
  if (before.head !== after.head) changed.add('HEAD');
  if (before.branchRef !== after.branchRef) changed.add('HEAD(ref)');
  if (before.indexSha256 !== after.indexSha256) changed.add('.git/index');
  if (before.recordsSha256 !== after.recordsSha256) changed.add('state/drafts');

  const allPaths = new Set([
    ...Object.keys(before.statusEntries),
    ...Object.keys(after.statusEntries),
  ]);
  for (const p of allPaths) {
    if (before.statusEntries[p] !== after.statusEntries[p]) changed.add(p);
  }

  const equal =
    before.head === after.head &&
    before.branchRef === after.branchRef &&
    before.indexSha256 === after.indexSha256 &&
    before.statusSha256 === after.statusSha256 &&
    before.recordsSha256 === after.recordsSha256;

  return { equal, changedPaths: [...changed].sort() };
}

/**
 * Marks a harness's Coordinator role as pending re-verification by appending a fail/unknown
 * observation (R26.9, R26.27).
 */
export function markCoordinatorPending(
  store: Store,
  integration: Integration,
  capability: 'coordinator_readonly' | 'coordinator_wall_timeout',
  evidenceRef: string,
  now = Date.now(),
): CapabilityObservation {
  return appendObservation(
    store,
    integration,
    {
      capability,
      evidenceLevel: 'unknown',
      result: 'fail',
      evidenceRef,
    },
    now,
  );
}

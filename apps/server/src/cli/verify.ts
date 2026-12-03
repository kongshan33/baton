import { spawnSync } from 'node:child_process';
import { runGate1 } from '../gate/gate1.js';
import { loadBaseAntiSabotagePolicy } from '../gate/policy-loader.js';
import { parseBatonTrailers, type BatonCommitTrailers } from '../git/trailers.js';

export interface OfflineVerifyOptions {
  repoPath: string;
  commit: string;
  baseRef?: string;
}

export interface OfflineVerifyCheck {
  id: string;
  ok: boolean;
  detail: string;
}

export interface OfflineVerifyResult {
  ok: boolean;
  commit: string;
  resolvedCommit: string | null;
  baseRef: string;
  resolvedBase: string | null;
  treeHash: string | null;
  policyHash: string | null;
  trailers: BatonCommitTrailers | null;
  checks: OfflineVerifyCheck[];
  gate1Failures: Array<{ ruleId: string; status: string; summary: string }>;
  error?: string;
}

function runGit(repoPath: string, args: string[]): { ok: boolean; stdout: string; stderr: string } {
  const res = spawnSync('git', ['-C', repoPath, ...args], {
    encoding: 'utf8',
    timeout: 10_000,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  return { ok: res.status === 0, stdout: res.stdout ?? '', stderr: res.stderr ?? '' };
}

/**
 * Offline read-only commit verification (R29.7, R33.1, R33.5, Task 36.4, Property 119).
 * Never starts or connects to Baton_Service:
 * 1. Resolves `<commit>` and reads its commit message + tree hash.
 * 2. Validates the 6 mandatory Baton Trailers and checks `Baton-Tree-Hash === commit^{tree}`.
 * 3. Reads `.baton/policy.json` strictly from `--base` (default `<commit>^`), never from the
 *    candidate commit or working tree, and checks `Baton-Policy-Hash` when policy is present on base.
 * 4. Independently recomputes `GATE_1_BOUNDARY` path & static anti-sabotage rules on `base..commit`.
 */
export function verifyCommitOffline(opts: OfflineVerifyOptions): OfflineVerifyResult {
  const checks: OfflineVerifyCheck[] = [];
  const baseRef = opts.baseRef?.trim() || `${opts.commit}^`;

  const revCommit = runGit(opts.repoPath, ['rev-parse', '--verify', `${opts.commit}^{commit}`]);
  if (!revCommit.ok) {
    return {
      ok: false,
      commit: opts.commit,
      resolvedCommit: null,
      baseRef,
      resolvedBase: null,
      treeHash: null,
      policyHash: null,
      trailers: null,
      checks: [{ id: 'commit_exists', ok: false, detail: `Cannot resolve commit ${opts.commit}` }],
      gate1Failures: [],
      error: revCommit.stderr.trim() || `cannot resolve commit ${opts.commit}`,
    };
  }
  const resolvedCommit = revCommit.stdout.trim();
  checks.push({ id: 'commit_exists', ok: true, detail: `Resolved commit ${resolvedCommit}` });

  const treeRes = runGit(opts.repoPath, ['rev-parse', `${resolvedCommit}^{tree}`]);
  const treeHash = treeRes.ok ? treeRes.stdout.trim() : null;
  const msgRes = runGit(opts.repoPath, ['log', '-1', '--format=%B', resolvedCommit]);
  const commitMessage = msgRes.ok ? msgRes.stdout : '';

  const parsedTrailers = parseBatonTrailers(commitMessage);
  if (!parsedTrailers.ok || !parsedTrailers.trailers) {
    checks.push({
      id: 'trailers_present',
      ok: false,
      detail: `Missing Baton trailer(s): ${parsedTrailers.missing.join(', ')}`,
    });
  } else {
    checks.push({ id: 'trailers_present', ok: true, detail: 'All 6 Baton trailers present' });
  }

  const trailers = parsedTrailers.trailers ?? null;
  if (trailers && treeHash) {
    const treeMatch = trailers.treeHash === treeHash;
    checks.push({
      id: 'tree_hash_match',
      ok: treeMatch,
      detail: treeMatch
        ? `Baton-Tree-Hash matches commit tree ${treeHash}`
        : `Baton-Tree-Hash mismatch: trailer=${trailers.treeHash}, commit=${treeHash}`,
    });
  } else {
    checks.push({
      id: 'tree_hash_match',
      ok: false,
      detail: 'Cannot verify tree hash without valid trailers and commit tree',
    });
  }

  if (trailers) {
    const validDigest = /^[0-9a-f]{64}$/i.test(trailers.evidenceDigest);
    checks.push({
      id: 'evidence_digest_format',
      ok: validDigest,
      detail: validDigest
        ? `Baton-Evidence-Digest is valid SHA-256 (${trailers.evidenceDigest.slice(0, 12)}...)`
        : `Invalid Baton-Evidence-Digest format: ${trailers.evidenceDigest}`,
    });
  }

  // Load .baton/policy.json strictly from baseRef (never candidate commit or working tree).
  const basePolicy = loadBaseAntiSabotagePolicy(opts.repoPath, baseRef);
  if (!basePolicy.baseCommit || basePolicy.error) {
    checks.push({
      id: 'base_policy_load',
      ok: false,
      detail: basePolicy.error ?? `Cannot resolve base ref ${baseRef}`,
    });
    return {
      ok: false,
      commit: opts.commit,
      resolvedCommit,
      baseRef,
      resolvedBase: basePolicy.baseCommit,
      treeHash,
      policyHash: basePolicy.policyHash,
      trailers,
      checks,
      gate1Failures: [],
      error: basePolicy.error ?? `cannot resolve base ref ${baseRef}`,
    };
  }
  checks.push({
    id: 'base_policy_load',
    ok: true,
    detail: basePolicy.present
      ? `Loaded .baton/policy.json from base ${basePolicy.baseCommit.slice(0, 12)} (${basePolicy.policyHash.slice(0, 12)})`
      : `No .baton/policy.json on base ${basePolicy.baseCommit.slice(0, 12)}; using v0.8 defaults`,
  });

  if (trailers && basePolicy.present) {
    const policyMatch = trailers.policyHash === basePolicy.policyHash;
    checks.push({
      id: 'policy_hash_match',
      ok: policyMatch,
      detail: policyMatch
        ? `Baton-Policy-Hash matches base .baton/policy.json`
        : `Baton-Policy-Hash mismatch: trailer=${trailers.policyHash}, base=${basePolicy.policyHash}`,
    });
  }

  // Recompute Gate 1 on diff baseCommit..resolvedCommit.
  const diffRes = runGit(opts.repoPath, [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '-U3',
    basePolicy.baseCommit,
    resolvedCommit,
    '--',
  ]);
  const namesRes = runGit(opts.repoPath, [
    'diff',
    '--name-only',
    basePolicy.baseCommit,
    resolvedCommit,
    '--',
  ]);
  const changedPaths = namesRes.ok
    ? namesRes.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  const gate1 = runGate1({
    ctx: {
      taskId: trailers?.taskId ?? 'offline-verify',
      attemptId: 'offline-verify',
      candidateId: resolvedCommit,
      candidateTreeHash: treeHash ?? '',
      specVersion: 1,
      policyHash: basePolicy.policyHash,
      checkSetVersion: 0,
    },
    policy: basePolicy.policy,
    scopePaths: [],
    diffText: diffRes.ok ? diffRes.stdout : '',
    changedPaths,
  });

  const gate1Failures = gate1.results
    .filter((r) => r.status === 'FAIL' || r.status === 'ESCALATE')
    .map((r) => ({ ruleId: r.ruleId, status: r.status, summary: r.summary }));

  checks.push({
    id: 'gate1_recompute',
    ok: gate1Failures.length === 0,
    detail:
      gate1Failures.length === 0
        ? 'Gate 1 boundary and anti-sabotage recomputation passed'
        : `Gate 1 found ${gate1Failures.length} blocking issue(s): ${gate1Failures.map((f) => f.ruleId).join(', ')}`,
  });

  const ok = checks.every((c) => c.ok);
  return {
    ok,
    commit: opts.commit,
    resolvedCommit,
    baseRef,
    resolvedBase: basePolicy.baseCommit,
    treeHash,
    policyHash: basePolicy.policyHash,
    trailers,
    checks,
    gate1Failures,
  };
}

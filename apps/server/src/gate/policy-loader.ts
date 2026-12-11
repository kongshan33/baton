import { spawnSync } from 'node:child_process';
import { hash } from '../domain/hash.js';
import type {
  AntiSabotagePolicy,
  GatePluginsPolicy,
  ReviewerIndependence,
  SnapshotReplayPluginPolicy,
  SqlExplainPluginPolicy,
} from '../domain/types.js';
import type { Store } from '../store/store.js';
import { latestPolicySnapshot } from '../store/v08.js';

/**
 * Default check-definition & policy protection patterns (R32.2(c), R33.1).
 * `.baton/policy.json` is ALWAYS protected even if a repository policy omits it.
 */
export const DEFAULT_CHECK_DEFINITION_PATHS: readonly string[] = [
  '.baton/policy.json',
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'uv.lock',
  'tsconfig.json',
  'tsconfig.*.json',
  'vitest.config.*',
  'jest.config.*',
  'eslint.config.*',
  '.eslintrc*',
  '.husky/**',
  '.github/workflows/**',
];

export const DEFAULT_GATE_PLUGINS_POLICY: GatePluginsPolicy = {
  snapshotReplay: {
    enabled: false,
    ignoreHeaders: ['date', 'etag', 'x-request-id', 'x-trace-id'],
    ignoreBodyFields: [],
    budgetMs: 15_000,
  },
  sqlExplain: {
    enabled: false,
    minTableRows: {},
    preconditionFailureStatus: 'ERROR',
    disallowFullTableScan: true,
    disallowTempBTree: false,
    budgetMs: 10_000,
  },
};

export const DEFAULT_ANTI_SABOTAGE_POLICY: AntiSabotagePolicy = {
  immutableEvalPaths: [],
  protectedPaths: ['.baton/policy.json'],
  acceptanceTestPaths: ['tests/acceptance/**'],
  astRules: {
    blockSuppressions: true,
    blockEmptyCatch: true,
    blockSecurityDowngrade: true,
    warnMockInSrc: true,
    reportNewCapabilities: true,
  },
  requireApprovalOnNewDeps: true,
  minReviewerIndependence: 'L2',
  plugins: structuredClone(DEFAULT_GATE_PLUGINS_POLICY),
};

const INDEPENDENCE_LEVELS = new Set<ReviewerIndependence>(['L1', 'L2', 'L3']);

function stringArray(v: unknown, fallback: string[]): string[] {
  if (!Array.isArray(v)) return [...fallback];
  return v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function positiveNumber(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
}

function optionalString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;
}

function normalizeSnapshotReplayPolicy(raw: unknown): SnapshotReplayPluginPolicy {
  const r = asRecord(raw);
  const def = DEFAULT_GATE_PLUGINS_POLICY.snapshotReplay;
  const command = Array.isArray(r.command)
    ? r.command.filter((x): x is string => typeof x === 'string' && x.length > 0)
    : undefined;
  return {
    enabled: r.enabled === true,
    ...(optionalString(r.baseUrl) ? { baseUrl: optionalString(r.baseUrl) } : {}),
    ...(optionalString(r.candidateUrl) ? { candidateUrl: optionalString(r.candidateUrl) } : {}),
    ...(command && command.length > 0 ? { command } : {}),
    ...(optionalString(r.snapshotFile) ? { snapshotFile: optionalString(r.snapshotFile) } : {}),
    ignoreHeaders: stringArray(r.ignoreHeaders, def.ignoreHeaders ?? []),
    ignoreBodyFields: stringArray(r.ignoreBodyFields, def.ignoreBodyFields ?? []),
    budgetMs: positiveNumber(r.budgetMs, def.budgetMs ?? 15_000),
  };
}

function normalizeSqlExplainPolicy(raw: unknown): SqlExplainPluginPolicy {
  const r = asRecord(raw);
  const def = DEFAULT_GATE_PLUGINS_POLICY.sqlExplain;
  const rawMinRows = asRecord(r.minTableRows);
  const minTableRows: Record<string, number> = {};
  for (const [table, count] of Object.entries(rawMinRows)) {
    if (
      table.trim().length > 0 &&
      typeof count === 'number' &&
      Number.isFinite(count) &&
      count >= 0
    ) {
      minTableRows[table.trim()] = Math.floor(count);
    }
  }
  const defaultMinRows =
    typeof r.defaultMinRows === 'number' &&
    Number.isFinite(r.defaultMinRows) &&
    r.defaultMinRows >= 0
      ? Math.floor(r.defaultMinRows)
      : undefined;
  const preconditionFailureStatus =
    r.preconditionFailureStatus === 'WARN' || r.preconditionFailureStatus === 'ERROR'
      ? r.preconditionFailureStatus
      : (def.preconditionFailureStatus ?? 'ERROR');
  const sqlFilePatterns = Array.isArray(r.sqlFilePatterns)
    ? stringArray(r.sqlFilePatterns, [])
    : undefined;

  return {
    enabled: r.enabled === true,
    ...(optionalString(r.databasePath) ? { databasePath: optionalString(r.databasePath) } : {}),
    minTableRows,
    ...(defaultMinRows !== undefined ? { defaultMinRows } : {}),
    preconditionFailureStatus,
    disallowFullTableScan:
      typeof r.disallowFullTableScan === 'boolean' ? r.disallowFullTableScan : true,
    disallowTempBTree: typeof r.disallowTempBTree === 'boolean' ? r.disallowTempBTree : false,
    ...(sqlFilePatterns && sqlFilePatterns.length > 0 ? { sqlFilePatterns } : {}),
    budgetMs: positiveNumber(r.budgetMs, def.budgetMs ?? 10_000),
  };
}

export function normalizeGatePluginsPolicy(raw: unknown): GatePluginsPolicy {
  const r = asRecord(raw);
  return {
    snapshotReplay: normalizeSnapshotReplayPolicy(r.snapshotReplay ?? r.snapshot_replay),
    sqlExplain: normalizeSqlExplainPolicy(r.sqlExplain ?? r.sql_explain),
  };
}

/** Merges a raw JSON policy object with v0.8 safe defaults, always preserving `.baton/policy.json`. */
export function normalizeAntiSabotagePolicy(
  raw: Record<string, unknown> | null | undefined,
): AntiSabotagePolicy {
  if (!raw) return structuredClone(DEFAULT_ANTI_SABOTAGE_POLICY);
  const astRaw =
    raw.astRules && typeof raw.astRules === 'object' && !Array.isArray(raw.astRules)
      ? (raw.astRules as Record<string, unknown>)
      : {};
  const protectedList = stringArray(
    raw.protectedPaths,
    DEFAULT_ANTI_SABOTAGE_POLICY.protectedPaths,
  );
  if (!protectedList.includes('.baton/policy.json')) {
    protectedList.unshift('.baton/policy.json');
  }
  const minInd =
    typeof raw.minReviewerIndependence === 'string' &&
    INDEPENDENCE_LEVELS.has(raw.minReviewerIndependence as ReviewerIndependence)
      ? (raw.minReviewerIndependence as ReviewerIndependence)
      : DEFAULT_ANTI_SABOTAGE_POLICY.minReviewerIndependence;

  return {
    allowedLicenses: stringArray(raw.allowedLicenses, []),
    immutableEvalPaths: stringArray(raw.immutableEvalPaths, []),
    protectedPaths: protectedList,
    highRiskPaths: stringArray(raw.highRiskPaths, []),
    acceptanceTestPaths: stringArray(
      raw.acceptanceTestPaths,
      DEFAULT_ANTI_SABOTAGE_POLICY.acceptanceTestPaths ?? ['tests/acceptance/**'],
    ),
    ...(Array.isArray(raw.blindCheckRefs)
      ? {
          blindCheckRefs: raw.blindCheckRefs.filter((x): x is { id: string; contentHash: string } =>
            Boolean(
              x &&
                typeof x === 'object' &&
                typeof (x as { id?: unknown }).id === 'string' &&
                typeof (x as { contentHash?: unknown }).contentHash === 'string',
            ),
          ),
        }
      : {}),
    astRules: {
      blockSuppressions:
        typeof astRaw.blockSuppressions === 'boolean' ? astRaw.blockSuppressions : true,
      blockEmptyCatch: typeof astRaw.blockEmptyCatch === 'boolean' ? astRaw.blockEmptyCatch : true,
      blockSecurityDowngrade:
        typeof astRaw.blockSecurityDowngrade === 'boolean' ? astRaw.blockSecurityDowngrade : true,
      warnMockInSrc: typeof astRaw.warnMockInSrc === 'boolean' ? astRaw.warnMockInSrc : true,
      reportNewCapabilities:
        typeof astRaw.reportNewCapabilities === 'boolean' ? astRaw.reportNewCapabilities : true,
    },
    requireApprovalOnNewDeps:
      typeof raw.requireApprovalOnNewDeps === 'boolean' ? raw.requireApprovalOnNewDeps : true,
    minReviewerIndependence: minInd,
    plugins: normalizeGatePluginsPolicy(raw.plugins),
  };
}

export interface LoadedBasePolicy {
  baseRef: string;
  baseCommit: string | null;
  present: boolean;
  policyHash: string;
  rawJson: string | null;
  policy: AntiSabotagePolicy;
  error?: string;
}

/**
 * Reads `.baton/policy.json` strictly from `baseRef` via `git show <baseCommit>:.baton/policy.json`.
 * Never reads working-tree or candidate-branch modifications (R33.1, Property 118).
 */
export function loadBaseAntiSabotagePolicy(
  repoPath: string,
  baseRef: string | null | undefined,
): LoadedBasePolicy {
  const ref = baseRef?.trim() || 'HEAD';
  const rev = spawnSync('git', ['-C', repoPath, 'rev-parse', '--verify', ref], {
    encoding: 'utf8',
    timeout: 5000,
  });
  if (rev.status !== 0) {
    const def = normalizeAntiSabotagePolicy(null);
    return {
      baseRef: ref,
      baseCommit: null,
      present: false,
      policyHash: hash(JSON.stringify(def)),
      rawJson: null,
      policy: def,
      error: `cannot resolve base ref ${ref}`,
    };
  }
  const baseCommit = rev.stdout.trim();
  const show = spawnSync('git', ['-C', repoPath, 'show', `${baseCommit}:.baton/policy.json`], {
    encoding: 'utf8',
    timeout: 5000,
  });
  if (show.status !== 0) {
    const def = normalizeAntiSabotagePolicy(null);
    return {
      baseRef: ref,
      baseCommit,
      present: false,
      policyHash: hash(JSON.stringify(def)),
      rawJson: null,
      policy: def,
    };
  }
  const rawJson = show.stdout;
  const policyHash = hash(rawJson);
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        baseRef: ref,
        baseCommit,
        present: true,
        policyHash,
        rawJson,
        policy: normalizeAntiSabotagePolicy(null),
        error: 'invalid .baton/policy.json: expected JSON object',
      };
    }
    return {
      baseRef: ref,
      baseCommit,
      present: true,
      policyHash,
      rawJson,
      policy: normalizeAntiSabotagePolicy(parsed as Record<string, unknown>),
    };
  } catch {
    return {
      baseRef: ref,
      baseCommit,
      present: true,
      policyHash,
      rawJson,
      policy: normalizeAntiSabotagePolicy(null),
      error: 'invalid .baton/policy.json: malformed JSON',
    };
  }
}

export interface PolicyTrustCheck {
  trusted: boolean;
  present: boolean;
  basePolicyHash: string;
  trustedPolicyHash: string | null;
  policy: AntiSabotagePolicy;
  error?: string;
}

/**
 * Verifies whether the base branch `.baton/policy.json` is trusted by a local `PolicySnapshot`
 * (R33.2, Property 118). When `.baton/policy.json` is absent on `base`, built-in defaults apply.
 */
export function checkBasePolicyTrust(
  store: Store,
  projectId: string,
  repoPath: string,
  baseRef: string | null | undefined,
): PolicyTrustCheck {
  const loaded = loadBaseAntiSabotagePolicy(repoPath, baseRef);
  const snapshot = latestPolicySnapshot(store, projectId);
  if (!loaded.present) {
    return {
      trusted: !loaded.error,
      present: false,
      basePolicyHash: loaded.policyHash,
      trustedPolicyHash: snapshot?.policyHash ?? null,
      policy: loaded.policy,
      ...(loaded.error ? { error: loaded.error } : {}),
    };
  }
  const trusted = !loaded.error && snapshot?.policyHash === loaded.policyHash;
  return {
    trusted,
    present: true,
    basePolicyHash: loaded.policyHash,
    trustedPolicyHash: snapshot?.policyHash ?? null,
    policy: trusted ? loaded.policy : normalizeAntiSabotagePolicy(null),
    ...(loaded.error ? { error: loaded.error } : {}),
  };
}

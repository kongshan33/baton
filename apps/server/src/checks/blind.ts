import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hash } from '../domain/hash.js';
import { integrationSignature, REQUIRED_CAPABILITIES } from '../domain/integration.js';
import type {
  BlindCheckRef,
  CapabilityObservation,
  Integration,
  RiskLevel,
} from '../domain/types.js';
import { latestObservations } from '../store/observations.js';
import type { Store } from '../store/store.js';

/** Safe identifier pattern for blind-check IDs and project IDs (no path traversal). */
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const SAFE_CATEGORY_RE = /^[A-Za-z0-9][A-Za-z0-9_.: -]{0,63}$/;

/** Keys explicitly forbidden inside repo-stored BlindCheckRef objects (R35.5). */
const FORBIDDEN_REF_KEYS = new Set([
  'argv',
  'command',
  'cmd',
  'script',
  'code',
  'input',
  'inputs',
  'expected',
  'expectedValue',
  'expectedValues',
  'cases',
  'secretLiterals',
  'secrets',
  'testData',
  'payload',
]);

const ALLOWED_REF_KEYS = new Set(['id', 'contentHash', 'visibility', 'perturbation']);

export interface BlindCheckTestCase {
  /** Safe category label for redacted developer summaries (e.g. 'boundary', 'concurrency'). */
  category: string;
  /** Raw blind input value (host-only, never leaked to developer). */
  input: string;
  /** Expected output/value (host-only, never leaked to developer). */
  expected: string;
}

export interface BlindCheckDefinition {
  id: string;
  /** Command argv executed in offline sandbox (host-only, never stored in target repo). */
  argv: string[];
  /** Optional inline script content (host-only). */
  script?: string;
  /** Optional structured test cases whose inputs/expected values are host-only and redacted on failure. */
  cases?: BlindCheckTestCase[];
  /** Optional extra literal values (inputs/expected/tokens) guaranteed never to leak to developer handoff. */
  secretLiterals?: string[];
  /** Fallback category name when a failure cannot be mapped to a case category. */
  defaultCategory?: string;
  /** Timeout in milliseconds for offline sandbox execution. */
  timeoutMs?: number;
  /** Optional perturbation policy; 'recorded' records the seed in GateCheckResult. */
  perturbation?: { seedPolicy: 'recorded' };
}

export interface StoredBlindCheck {
  id: string;
  projectId: string;
  contentHash: string;
  definition: BlindCheckDefinition;
  createdAt: number;
  updatedAt: number;
}

export interface RegisterBlindCheckResult {
  ref: BlindCheckRef;
  stored: StoredBlindCheck;
  filePath: string;
}

export type LoadBlindCheckResult =
  | { ok: true; stored: StoredBlindCheck; filePath: string }
  | {
      ok: false;
      code: 'missing' | 'corrupt' | 'hash_mismatch' | 'invalid_ref' | 'inside_repo';
      error: string;
    };

export interface BlindCheckCandidateStatus {
  id: string;
  kind?: string;
  version?: string;
  certified: boolean;
  missing: string[];
}

export interface BlindCheckHardGateResult {
  allowed: boolean;
  code?:
    | 'risk_level_not_high'
    | 'no_candidate_developer_harnesses'
    | 'uncertified_developer_sandbox'
    | 'invalid_blind_check_ref';
  error?: string;
  certifiedHarnesses: string[];
  uncertifiedHarnesses: Array<{ id: string; kind?: string; version?: string; missing: string[] }>;
}

export interface BlindCheckBindingValidation extends BlindCheckHardGateResult {
  valid: boolean;
  refs: BlindCheckRef[];
  missingRefs?: string[];
  hashMismatchRefs?: string[];
}

export interface BlindCheckFailureInput {
  exitCode?: number | null;
  failedCount?: number;
  failedCategories?: readonly string[];
  failedCategoryCounts?: Readonly<Record<string, number>>;
  failedCaseIndices?: readonly number[];
  seed?: string;
  /** Raw stdout/stderr are accepted for accounting only and NEVER copied into developer summaries. */
  stdout?: string;
  stderr?: string;
}

export interface RedactedBlindCheckFailure {
  blindCheckId: string;
  status: 'FAIL' | 'ERROR';
  failedCount: number;
  categories: string[];
  categoryCounts: Record<string, number>;
  /** Strictly category-level summary safe to send to developer handoff context. */
  developerSummary: string;
  seed?: string;
}

function assertSafeId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !SAFE_ID_RE.test(value)) {
    throw new Error(`Invalid ${label}: must match ${SAFE_ID_RE.source}`);
  }
  return value;
}

function canonicalExistingOrResolved(path: string): string {
  const abs = resolve(path);
  try {
    return realpathSync(abs);
  } catch {
    // Walk up until an existing ancestor is found so symlinks like /var -> /private/var resolve consistently.
    const parts: string[] = [];
    let cur = abs;
    while (!existsSync(cur)) {
      const parent = dirname(cur);
      if (parent === cur) return abs;
      parts.unshift(cur.slice(parent.length).replace(/^[/\\]+/, ''));
      cur = parent;
    }
    try {
      return join(realpathSync(cur), ...parts);
    } catch {
      return abs;
    }
  }
}

/**
 * Returns true if `candidatePath` is equal to or strictly inside `repoPath`.
 * Used to enforce R35.5: blind check storage MUST live outside the target git repository.
 */
export function isPathInsideRepo(candidatePath: string, repoPath: string): boolean {
  const target = canonicalExistingOrResolved(candidatePath);
  const repo = canonicalExistingOrResolved(repoPath);
  const rel = relative(repo, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/**
 * Computes the host-controlled blind check directory for a project:
 * `<stateDir>/blind-checks/<projectId>/`.
 * Fails closed if `repoPath` is provided and the resolved directory falls inside the target repository.
 */
export function blindChecksDir(stateDir: string, projectId: string, repoPath?: string): string {
  if (!stateDir || typeof stateDir !== 'string') {
    throw new Error('stateDir is required for host-external blind check storage');
  }
  const safeProject = assertSafeId(projectId, 'projectId');
  const root = join(resolve(stateDir), 'blind-checks');
  const dir = join(root, safeProject);
  if (repoPath && isPathInsideRepo(dir, repoPath)) {
    throw new Error(
      `Host blind check storage directory must be strictly outside target repository (${repoPath})`,
    );
  }
  return dir;
}

/**
 * Computes the canonical SHA-256 `contentHash` of a blind check definition.
 * Any mutation to argv, script, cases, secretLiterals, timeoutMs, or perturbation invalidates the hash.
 */
export function computeBlindCheckContentHash(def: BlindCheckDefinition): string {
  const canonical = JSON.stringify({
    id: def.id,
    argv: def.argv,
    script: def.script ?? null,
    cases: (def.cases ?? []).map((c) => ({
      category: c.category,
      input: c.input,
      expected: c.expected,
    })),
    secretLiterals: def.secretLiterals ?? [],
    defaultCategory: def.defaultCategory ?? null,
    timeoutMs: def.timeoutMs ?? null,
    perturbation: def.perturbation ?? null,
  });
  return hash(canonical);
}

/** Projects a host-stored blind check into a repo-safe `BlindCheckRef` (never includes secrets). */
export function toBlindCheckRef(
  stored: Pick<StoredBlindCheck, 'id' | 'contentHash'> & {
    definition?: Pick<BlindCheckDefinition, 'perturbation'>;
  },
): BlindCheckRef {
  return {
    id: stored.id,
    contentHash: stored.contentHash,
    visibility: 'developer_hidden',
    ...(stored.definition?.perturbation ? { perturbation: stored.definition.perturbation } : {}),
  };
}

/**
 * Validates that a `BlindCheckRef` (from `.baton/policy.json` or contract) contains ONLY
 * allowed reference metadata and NEVER plaintext blind commands, scripts, inputs, or expected values.
 */
export function validateBlindCheckRef(
  raw: unknown,
): { ok: true; ref: BlindCheckRef } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'BlindCheckRef must be a JSON object' };
  }
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_REF_KEYS.has(key)) {
      return {
        ok: false,
        error: `BlindCheckRef must not contain plaintext blind check field "${key}" (R35.5)`,
      };
    }
    if (!ALLOWED_REF_KEYS.has(key)) {
      return {
        ok: false,
        error: `BlindCheckRef contains unexpected field "${key}"`,
      };
    }
  }
  if (typeof obj.id !== 'string' || !SAFE_ID_RE.test(obj.id)) {
    return { ok: false, error: 'BlindCheckRef.id must be a safe non-empty identifier' };
  }
  if (typeof obj.contentHash !== 'string' || !SHA256_HEX_RE.test(obj.contentHash)) {
    return { ok: false, error: 'BlindCheckRef.contentHash must be a 64-character hex SHA-256' };
  }
  if (obj.visibility !== 'developer_hidden') {
    return { ok: false, error: 'BlindCheckRef.visibility must be "developer_hidden"' };
  }
  let perturbation: { seedPolicy: 'recorded' } | undefined;
  if (obj.perturbation !== undefined) {
    if (
      !obj.perturbation ||
      typeof obj.perturbation !== 'object' ||
      Array.isArray(obj.perturbation) ||
      (obj.perturbation as Record<string, unknown>).seedPolicy !== 'recorded'
    ) {
      return {
        ok: false,
        error: 'BlindCheckRef.perturbation.seedPolicy must be "recorded"',
      };
    }
    perturbation = { seedPolicy: 'recorded' };
  }
  return {
    ok: true,
    ref: {
      id: obj.id,
      contentHash: obj.contentHash,
      visibility: 'developer_hidden',
      ...(perturbation ? { perturbation } : {}),
    },
  };
}

function normalizeDefinition(def: BlindCheckDefinition): BlindCheckDefinition {
  const id = assertSafeId(def.id, 'blind check id');
  if (
    !Array.isArray(def.argv) ||
    def.argv.length === 0 ||
    !def.argv.every((a) => typeof a === 'string' && a.length > 0)
  ) {
    throw new Error('BlindCheckDefinition.argv must be a non-empty array of non-empty strings');
  }
  if (def.script !== undefined && typeof def.script !== 'string') {
    throw new Error('BlindCheckDefinition.script must be a string');
  }
  if (def.cases !== undefined) {
    if (!Array.isArray(def.cases)) {
      throw new Error('BlindCheckDefinition.cases must be an array');
    }
    for (const c of def.cases) {
      if (
        !c ||
        typeof c !== 'object' ||
        typeof c.category !== 'string' ||
        !c.category.trim() ||
        typeof c.input !== 'string' ||
        typeof c.expected !== 'string'
      ) {
        throw new Error('Each blind check case requires string category, input, and expected');
      }
    }
  }
  if (
    def.secretLiterals !== undefined &&
    (!Array.isArray(def.secretLiterals) || !def.secretLiterals.every((s) => typeof s === 'string'))
  ) {
    throw new Error('BlindCheckDefinition.secretLiterals must be an array of strings');
  }
  if (
    def.timeoutMs !== undefined &&
    (typeof def.timeoutMs !== 'number' || !Number.isFinite(def.timeoutMs) || def.timeoutMs <= 0)
  ) {
    throw new Error('BlindCheckDefinition.timeoutMs must be a positive number');
  }
  if (def.perturbation !== undefined && def.perturbation.seedPolicy !== 'recorded') {
    throw new Error('BlindCheckDefinition.perturbation.seedPolicy must be "recorded"');
  }
  return {
    id,
    argv: [...def.argv],
    ...(def.script !== undefined ? { script: def.script } : {}),
    ...(def.cases !== undefined
      ? {
          cases: def.cases.map((c) => ({
            category: c.category.trim(),
            input: c.input,
            expected: c.expected,
          })),
        }
      : {}),
    ...(def.secretLiterals !== undefined ? { secretLiterals: [...def.secretLiterals] } : {}),
    ...(def.defaultCategory !== undefined ? { defaultCategory: def.defaultCategory.trim() } : {}),
    ...(def.timeoutMs !== undefined ? { timeoutMs: def.timeoutMs } : {}),
    ...(def.perturbation !== undefined ? { perturbation: { seedPolicy: 'recorded' } } : {}),
  };
}

/**
 * Registers (creates or updates) a blind check in host-external storage under
 * `<stateDir>/blind-checks/<projectId>/<id>.json` with `0700` directory and `0600` file modes.
 */
export function registerBlindCheck(
  stateDir: string,
  projectId: string,
  definition: BlindCheckDefinition,
  options: { repoPath?: string; now?: number } = {},
): RegisterBlindCheckResult {
  const normalized = normalizeDefinition(definition);
  const root = join(resolve(stateDir), 'blind-checks');
  const dir = blindChecksDir(stateDir, projectId, options.repoPath);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);

  const filePath = join(dir, `${normalized.id}.json`);
  const now = options.now ?? Date.now();
  let createdAt = now;
  if (existsSync(filePath)) {
    try {
      const prev = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<StoredBlindCheck>;
      if (typeof prev.createdAt === 'number') createdAt = prev.createdAt;
    } catch {
      /* overwrite corrupt prior record */
    }
  }

  const contentHash = computeBlindCheckContentHash(normalized);
  const stored: StoredBlindCheck = {
    id: normalized.id,
    projectId,
    contentHash,
    definition: normalized,
    createdAt,
    updatedAt: now,
  };

  const tmpPath = join(dir, `.${normalized.id}.${randomUUID()}.tmp`);
  writeFileSync(tmpPath, JSON.stringify(stored, null, 2), { encoding: 'utf8', mode: 0o600 });
  chmodSync(tmpPath, 0o600);
  renameSync(tmpPath, filePath);
  chmodSync(filePath, 0o600);

  return { ref: toBlindCheckRef(stored), stored, filePath };
}

/**
 * Loads a blind check from host-external storage and verifies its SHA-256 `contentHash` against
 * both the stored metadata and the caller's `BlindCheckRef`. Any mismatch fails closed.
 */
export function loadBlindCheck(
  stateDir: string,
  projectId: string,
  ref: BlindCheckRef,
  options: { repoPath?: string } = {},
): LoadBlindCheckResult {
  const validated = validateBlindCheckRef(ref);
  if (!validated.ok) {
    return { ok: false, code: 'invalid_ref', error: validated.error };
  }
  let dir: string;
  try {
    dir = blindChecksDir(stateDir, projectId, options.repoPath);
  } catch (err) {
    return {
      ok: false,
      code: 'inside_repo',
      error: err instanceof Error ? err.message : 'blind check storage path invalid',
    };
  }
  const filePath = join(dir, `${validated.ref.id}.json`);
  if (!existsSync(filePath)) {
    return {
      ok: false,
      code: 'missing',
      error: `Host blind check "${validated.ref.id}" not found for project "${projectId}"`,
    };
  }
  let parsed: StoredBlindCheck;
  try {
    parsed = JSON.parse(readFileSync(filePath, 'utf8')) as StoredBlindCheck;
  } catch {
    return {
      ok: false,
      code: 'corrupt',
      error: `Host blind check "${validated.ref.id}" is unreadable or malformed`,
    };
  }
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    parsed.id !== validated.ref.id ||
    parsed.projectId !== projectId ||
    !parsed.definition ||
    typeof parsed.definition !== 'object'
  ) {
    return {
      ok: false,
      code: 'corrupt',
      error: `Host blind check "${validated.ref.id}" failed structural validation`,
    };
  }
  let actualHash: string;
  try {
    actualHash = computeBlindCheckContentHash(normalizeDefinition(parsed.definition));
  } catch {
    return {
      ok: false,
      code: 'corrupt',
      error: `Host blind check "${validated.ref.id}" contains an invalid definition`,
    };
  }
  if (actualHash !== parsed.contentHash || actualHash !== validated.ref.contentHash) {
    return {
      ok: false,
      code: 'hash_mismatch',
      error: `SHA-256 contentHash mismatch for blind check "${validated.ref.id}" (expected ${validated.ref.contentHash.slice(0, 12)}..., got ${actualHash.slice(0, 12)}...)`,
    };
  }
  return { ok: true, stored: parsed, filePath };
}

/**
 * Lists host-stored blind checks for a project as safe `BlindCheckRef[]` objects.
 * Never returns plaintext commands, scripts, inputs, or expected values.
 */
export function listBlindChecks(
  stateDir: string,
  projectId: string,
  options: { repoPath?: string } = {},
): BlindCheckRef[] {
  const dir = blindChecksDir(stateDir, projectId, options.repoPath);
  if (!existsSync(dir)) return [];
  const refs: BlindCheckRef[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (!name.endsWith('.json') || name.startsWith('.')) continue;
    try {
      const parsed = JSON.parse(readFileSync(join(dir, name), 'utf8')) as StoredBlindCheck;
      if (
        parsed &&
        typeof parsed.id === 'string' &&
        typeof parsed.contentHash === 'string' &&
        SHA256_HEX_RE.test(parsed.contentHash)
      ) {
        refs.push(toBlindCheckRef(parsed));
      }
    } catch {
      /* skip corrupt files in listing; loadBlindCheck will fail closed on execution */
    }
  }
  return refs;
}

/** Deletes a host-stored blind check definition by ID. Returns true if removed. */
export function deleteBlindCheck(
  stateDir: string,
  projectId: string,
  checkId: string,
  options: { repoPath?: string } = {},
): boolean {
  const safeId = assertSafeId(checkId, 'blind check id');
  const dir = blindChecksDir(stateDir, projectId, options.repoPath);
  const filePath = join(dir, `${safeId}.json`);
  if (!existsSync(filePath)) return false;
  unlinkSync(filePath);
  return true;
}

/**
 * Checks whether an integration has a current, verified, passing `filesystem_sandbox` observation,
 * matching `fleet.ts`'s `certified('filesystem_sandbox')` invariant.
 */
export function isFilesystemSandboxCertified(
  integration: Integration,
  observations: readonly Pick<
    CapabilityObservation,
    'capability' | 'evidenceLevel' | 'result' | 'harnessVersion' | 'envFingerprint'
  >[],
): boolean {
  if (integration.removed) return false;
  let current = false;
  try {
    current = integrationSignature(integration) === integration.fingerprint;
  } catch {
    return false;
  }
  if (!current) return false;
  return observations.some(
    (o) =>
      o.capability === 'filesystem_sandbox' &&
      o.envFingerprint === integration.fingerprint &&
      o.harnessVersion === integration.version &&
      o.evidenceLevel === 'verified' &&
      o.result === 'pass',
  );
}

/**
 * Pure hard-gate evaluator for R35.1 + R35.6 + Property 123:
 * 1. Rejects if `riskLevel !== 'high'` (R35.1).
 * 2. Rejects if there are no candidate developer harnesses or ANY candidate developer harness lacks
 *    a verified `filesystem_sandbox` observation (R35.6 — no weak-evidence fallback mode).
 * 3. Rejects if any provided `BlindCheckRef` is malformed or contains plaintext blind data (R35.5).
 */
export function evaluateBlindCheckHardGate(input: {
  riskLevel?: RiskLevel;
  candidates: readonly BlindCheckCandidateStatus[];
  blindChecks?: readonly unknown[];
}): BlindCheckHardGateResult {
  const certifiedHarnesses = input.candidates.filter((c) => c.certified).map((c) => c.id);
  const uncertifiedHarnesses = input.candidates
    .filter((c) => !c.certified)
    .map((c) => ({
      id: c.id,
      ...(c.kind ? { kind: c.kind } : {}),
      ...(c.version ? { version: c.version } : {}),
      missing: c.missing.length ? [...c.missing] : ['filesystem_sandbox'],
    }));

  if (input.riskLevel !== undefined && input.riskLevel !== 'high') {
    return {
      allowed: false,
      code: 'risk_level_not_high',
      error: `Blind checks may only be enabled or bound when riskLevel is "high" (current: "${input.riskLevel}")`,
      certifiedHarnesses,
      uncertifiedHarnesses,
    };
  }

  if (input.candidates.length === 0) {
    return {
      allowed: false,
      code: 'no_candidate_developer_harnesses',
      error:
        'Blind checks cannot be enabled: no candidate developer harnesses are configured for this project; certify at least one developer harness with verified filesystem_sandbox first',
      certifiedHarnesses: [],
      uncertifiedHarnesses: [],
    };
  }

  if (uncertifiedHarnesses.length > 0) {
    const names = uncertifiedHarnesses
      .map((u) => `${u.id} (missing: ${u.missing.join(', ')})`)
      .join('; ');
    return {
      allowed: false,
      code: 'uncertified_developer_sandbox',
      error: `Blind checks rejected (R35.6 hard gate, no weak-evidence fallback): candidate developer harness(es) lack verified filesystem_sandbox certification: ${names}`,
      certifiedHarnesses,
      uncertifiedHarnesses,
    };
  }

  if (input.blindChecks !== undefined) {
    for (const raw of input.blindChecks) {
      const check = validateBlindCheckRef(raw);
      if (!check.ok) {
        return {
          allowed: false,
          code: 'invalid_blind_check_ref',
          error: check.error,
          certifiedHarnesses,
          uncertifiedHarnesses: [],
        };
      }
    }
  }

  return {
    allowed: true,
    certifiedHarnesses,
    uncertifiedHarnesses: [],
  };
}

function isDeveloperCandidate(i: Integration, projectDeveloperId?: string): boolean {
  if (i.removed) return false;
  if (projectDeveloperId && i.id === projectDeveloperId) return true;
  return (
    i.declared.includes('developer') ||
    REQUIRED_CAPABILITIES.developer.every((c) => i.declared.includes(c))
  );
}

/**
 * Evaluates the R35.6 / Property 123 hard gate against the live SQLite `Store`.
 * Inspects ALL candidate developer harnesses for the project; if ANY lacks verified
 * `filesystem_sandbox` certification, strictly rejects enabling or binding `blindChecks`.
 */
export function checkBlindCheckHardGate(
  store: Store,
  options: {
    projectId: string;
    riskLevel?: RiskLevel;
    candidateDeveloperIds?: readonly string[];
    blindChecks?: readonly unknown[];
  },
): BlindCheckHardGateResult {
  const project = store.get<{ workflow?: { developer?: string } }>('projects', options.projectId);
  const projectDevId = project?.workflow?.developer;
  const allIntegrations = store.all<Integration>('integrations');
  const byId = new Map(allIntegrations.map((i) => [i.id, i]));

  const candidates: BlindCheckCandidateStatus[] = [];
  if (options.candidateDeveloperIds && options.candidateDeveloperIds.length > 0) {
    for (const id of new Set(options.candidateDeveloperIds)) {
      const integration = byId.get(id);
      if (!integration || integration.removed) {
        candidates.push({
          id,
          certified: false,
          missing: ['integration_not_found', 'filesystem_sandbox'],
        });
        continue;
      }
      const obs = latestObservations(store, integration.id);
      const certified = isFilesystemSandboxCertified(integration, obs);
      candidates.push({
        id: integration.id,
        kind: integration.kind,
        version: integration.version,
        certified,
        missing: certified ? [] : ['filesystem_sandbox'],
      });
    }
  } else {
    const matched = allIntegrations.filter((i) => isDeveloperCandidate(i, projectDevId));
    const seen = new Set<string>();
    for (const integration of matched) {
      seen.add(integration.id);
      const obs = latestObservations(store, integration.id);
      const certified = isFilesystemSandboxCertified(integration, obs);
      candidates.push({
        id: integration.id,
        kind: integration.kind,
        version: integration.version,
        certified,
        missing: certified ? [] : ['filesystem_sandbox'],
      });
    }
    if (projectDevId && !seen.has(projectDevId)) {
      candidates.push({
        id: projectDevId,
        certified: false,
        missing: ['integration_not_found', 'filesystem_sandbox'],
      });
    }
  }

  return evaluateBlindCheckHardGate({
    riskLevel: options.riskLevel,
    candidates,
    blindChecks: options.blindChecks,
  });
}

/**
 * Full binding validation: enforces R35.1 (`riskLevel === 'high'`), R35.6 (all candidate developer
 * harnesses have verified `filesystem_sandbox`), R35.5 (`BlindCheckRef` schema without plaintext),
 * AND verifies every referenced blind check exists in host storage with matching SHA-256 `contentHash`.
 */
export function validateBlindCheckBinding(
  store: Store,
  stateDir: string,
  options: {
    projectId: string;
    repoPath?: string;
    riskLevel: RiskLevel;
    blindChecks: readonly unknown[];
    candidateDeveloperIds?: readonly string[];
  },
): BlindCheckBindingValidation {
  const gate = checkBlindCheckHardGate(store, {
    projectId: options.projectId,
    riskLevel: options.riskLevel,
    candidateDeveloperIds: options.candidateDeveloperIds,
    blindChecks: options.blindChecks,
  });
  if (!gate.allowed) {
    return { ...gate, valid: false, refs: [] };
  }

  const refs: BlindCheckRef[] = [];
  const missingRefs: string[] = [];
  const hashMismatchRefs: string[] = [];

  for (const raw of options.blindChecks) {
    const validated = validateBlindCheckRef(raw);
    if (!validated.ok) {
      return {
        ...gate,
        allowed: false,
        valid: false,
        code: 'invalid_blind_check_ref',
        error: validated.error,
        refs: [],
      };
    }
    const loaded = loadBlindCheck(stateDir, options.projectId, validated.ref, {
      repoPath: options.repoPath,
    });
    if (!loaded.ok) {
      if (loaded.code === 'missing') missingRefs.push(validated.ref.id);
      else if (loaded.code === 'hash_mismatch') hashMismatchRefs.push(validated.ref.id);
      else {
        return {
          ...gate,
          allowed: false,
          valid: false,
          code: 'invalid_blind_check_ref',
          error: loaded.error,
          refs: [],
        };
      }
      continue;
    }
    refs.push(validated.ref);
  }

  if (missingRefs.length > 0 || hashMismatchRefs.length > 0) {
    const parts: string[] = [];
    if (missingRefs.length > 0)
      parts.push(`missing host blind check(s): ${missingRefs.join(', ')}`);
    if (hashMismatchRefs.length > 0)
      parts.push(`contentHash mismatch for: ${hashMismatchRefs.join(', ')}`);
    return {
      ...gate,
      allowed: false,
      valid: false,
      code: 'invalid_blind_check_ref',
      error: `Blind check binding failed: ${parts.join('; ')}`,
      refs: [],
      ...(missingRefs.length ? { missingRefs } : {}),
      ...(hashMismatchRefs.length ? { hashMismatchRefs } : {}),
    };
  }

  return {
    ...gate,
    valid: true,
    refs,
  };
}

/** Collects all sensitive literal values from a host blind check definition for redaction verification. */
export function collectBlindSecrets(definition: BlindCheckDefinition): string[] {
  const secrets: string[] = [];
  for (const c of definition.cases ?? []) {
    if (c.input.length > 0) secrets.push(c.input);
    if (c.expected.length > 0) secrets.push(c.expected);
  }
  for (const s of definition.secretLiterals ?? []) {
    if (s.length > 0) secrets.push(s);
  }
  if (definition.script && definition.script.length > 0) {
    secrets.push(definition.script);
  }
  return secrets;
}

function sanitizeCategoryLabel(raw: string, secrets: readonly string[]): string {
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_CATEGORY_RE.test(trimmed)) return 'contract_violation';
  for (const secret of secrets) {
    if (secret.length > 0 && trimmed.includes(secret)) {
      return 'contract_violation';
    }
  }
  return trimmed;
}

/**
 * Produces a strictly category-level redacted failure summary for developer handoff (R35.5, Property 123).
 * Constructed via allowlist-only synthesis: raw stdout, stderr, argv, script, host paths, test inputs,
 * and expected values are NEVER included.
 */
export function redactBlindCheckFailure(
  definition: BlindCheckDefinition,
  attempt: BlindCheckFailureInput,
): RedactedBlindCheckFailure {
  const secrets = collectBlindSecrets(definition);
  const fallbackCategory = sanitizeCategoryLabel(
    definition.defaultCategory ?? 'contract_violation',
    secrets,
  );
  const categoryCounts: Record<string, number> = {};

  const addCount = (rawCat: string, count: number) => {
    if (!Number.isFinite(count) || count <= 0) return;
    const cat = sanitizeCategoryLabel(rawCat, secrets);
    categoryCounts[cat] = (categoryCounts[cat] ?? 0) + Math.floor(count);
  };

  if (attempt.failedCategoryCounts && Object.keys(attempt.failedCategoryCounts).length > 0) {
    for (const [cat, count] of Object.entries(attempt.failedCategoryCounts)) {
      addCount(cat, count);
    }
  } else if (attempt.failedCategories && attempt.failedCategories.length > 0) {
    for (const cat of attempt.failedCategories) {
      addCount(cat, 1);
    }
  } else if (attempt.failedCaseIndices && attempt.failedCaseIndices.length > 0) {
    for (const idx of attempt.failedCaseIndices) {
      const cat = definition.cases?.[idx]?.category ?? fallbackCategory;
      addCount(cat, 1);
    }
  }

  let totalFailed = Object.values(categoryCounts).reduce((a, b) => a + b, 0);
  if (totalFailed === 0) {
    const count =
      typeof attempt.failedCount === 'number' && attempt.failedCount > 0
        ? Math.floor(attempt.failedCount)
        : 1;
    categoryCounts[fallbackCategory] = count;
    totalFailed = count;
  }

  const categories = Object.keys(categoryCounts).sort();
  const breakdown = categories.map((c) => `${c}=${categoryCounts[c]}`).join(', ');
  const seedSuffix = attempt.seed ? ` [seed=${attempt.seed}]` : '';
  const developerSummary = `Blind check "${definition.id}" failed (${totalFailed} failure(s)): ${breakdown}${seedSuffix}. Raw blind inputs and expected values are redacted.`;

  return {
    blindCheckId: definition.id,
    status: 'FAIL',
    failedCount: totalFailed,
    categories,
    categoryCounts,
    developerSummary,
    ...(attempt.seed ? { seed: attempt.seed } : {}),
  };
}

/**
 * Formats one or more redacted blind-check failures into a developer handoff context block.
 * Returns null if there are no failures.
 */
export function formatBlindCheckHandoffContext(
  failures: readonly RedactedBlindCheckFailure[],
): string | null {
  if (!failures.length) return null;
  const lines = [
    'Blind verification failed (category-level summary; raw hidden test inputs and expected values are omitted):',
    ...failures.map((f) => `- ${f.developerSummary}`),
  ];
  return lines.join('\n');
}

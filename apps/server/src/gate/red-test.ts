import { chmodSync, existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { hash } from '../domain/hash.js';
import { covers, normalize } from '../domain/scope.js';
import type { AntiSabotagePolicy, AuthorTestsLock, RedTestFailureKind } from '../domain/types.js';
import { DEFAULT_ANTI_SABOTAGE_POLICY } from './policy-loader.js';

export const DEFAULT_ACCEPTANCE_TEST_PATHS: readonly string[] =
  DEFAULT_ANTI_SABOTAGE_POLICY.acceptanceTestPaths ?? ['tests/acceptance/**'];

/** Resolves effective `acceptanceTestPaths` from base `.baton/policy.json`, defaulting to `['tests/acceptance/**']` (R35.2). */
export function resolveAcceptanceTestPaths(
  policy?: Pick<AntiSabotagePolicy, 'acceptanceTestPaths'> | null,
): string[] {
  const raw = policy?.acceptanceTestPaths;
  if (!Array.isArray(raw) || raw.length === 0) return [...DEFAULT_ACCEPTANCE_TEST_PATHS];
  const out: string[] = [];
  for (const p of raw) {
    if (typeof p !== 'string' || !p.trim()) continue;
    try {
      out.push(normalize(p));
    } catch {
      // Ignore malformed pattern entries; fallback below if none remain.
    }
  }
  return out.length > 0 ? out : [...DEFAULT_ACCEPTANCE_TEST_PATHS];
}

export interface QaWriteBoundaryResult {
  ok: boolean;
  allowedPaths: string[];
  violations: string[];
}

/**
 * Verifies that every file written by `QA_Author` falls strictly within `acceptanceTestPaths`
 * (R35.2, R35.3, Property 122).
 */
export function verifyQaWriteBoundary(
  changedPaths: readonly string[],
  acceptanceTestPaths: readonly string[],
): QaWriteBoundaryResult {
  const allowedPaths: string[] = [];
  const violations: string[] = [];
  for (const raw of changedPaths) {
    let norm: string;
    try {
      norm = normalize(raw);
    } catch {
      violations.push(raw);
      continue;
    }
    if (covers(acceptanceTestPaths, norm)) {
      allowedPaths.push(norm);
    } else {
      violations.push(norm);
    }
  }
  return {
    ok: violations.length === 0,
    allowedPaths,
    violations,
  };
}

const AC_TAG_RE = /\bAC-(\d+)\b/g;

/** Extracts unique `AC-n` acceptance condition tags from test source code, sorted numerically. */
export function extractAcTags(content: string): string[] {
  const nums = new Set<number>();
  for (const match of content.matchAll(AC_TAG_RE)) {
    nums.add(Number(match[1]));
  }
  return [...nums].sort((a, b) => a - b).map((n) => `AC-${n}`);
}

export interface AcTagCoverageResult {
  ok: boolean;
  foundTags: string[];
  missingTags: string[];
}

/**
 * Checks that authored acceptance tests carry `AC-n` tags (R35.3).
 * When `requiredAcIds` is non-empty, every listed AC id must appear; otherwise at least one `AC-n` tag is required.
 */
export function verifyAcTagCoverage(
  files: ReadonlyArray<{ path: string; content: string }>,
  requiredAcIds?: readonly string[],
): AcTagCoverageResult {
  const found = new Set<string>();
  for (const f of files) {
    for (const tag of extractAcTags(f.content)) found.add(tag);
  }
  const foundTags = [...found].sort((a, b) => Number(a.slice(3)) - Number(b.slice(3)));
  if (requiredAcIds && requiredAcIds.length > 0) {
    const missingTags = requiredAcIds.filter((id) => !found.has(id));
    return { ok: missingTags.length === 0, foundTags, missingTags };
  }
  return {
    ok: foundTags.length > 0,
    foundTags,
    missingTags: foundTags.length > 0 ? [] : ['AC-1'],
  };
}

export interface RedTestClassificationInput {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  errorKind?: 'env' | 'cache_missing' | 'timeout' | 'sandbox' | null;
}

export interface RedTestClassification {
  failureKind: RedTestFailureKind;
  assertionRedVerified: boolean;
  summary: string;
}

const SYNTAX_ERROR_PATTERNS: readonly RegExp[] = [
  /\bSyntaxError\b/,
  /\bUnexpected token\b/,
  /\bUnexpected end of input\b/,
  /\bIndentationError\b/,
  /\bTabError\b/,
  /\bParse error\b/i,
  /\binvalid syntax\b/i,
  /\bUnterminated string\b/i,
];

const MODULE_NOT_FOUND_PATTERNS: readonly RegExp[] = [
  /\bERR_MODULE_NOT_FOUND\b/,
  /\bMODULE_NOT_FOUND\b/,
  /\bCannot find module\b/,
  /\bCannot find package\b/,
  /\bModuleNotFoundError\b/,
  /\bNo module named\b/,
  /\bFailed to resolve import\b/,
  /\bCannot resolve module\b/,
];

const IMPORT_ERROR_PATTERNS: readonly RegExp[] = [
  /\bImportError\b/,
  /\bdoes not provide an export named\b/,
  /\bNamed export ['"][^'"]+['"] not found\b/,
  /\bis not exported from\b/,
  /\bERR_IMPORT_/,
  /\bCannot use import statement outside a module\b/,
];

const COMPILE_ERROR_PATTERNS: readonly RegExp[] = [
  /\berror TS\d{4,5}\b/,
  /\bTSError\b/,
  /\bCompilation failed\b/i,
  /\bBuild failed\b/i,
  /\bTransform failed\b/i,
  /\bReferenceError\b/,
  /\bNameError\b/,
];

const TYPE_ERROR_PATTERNS: readonly RegExp[] = [/\bTypeError\b/];

const ASSERTION_FAILURE_PATTERNS: readonly RegExp[] = [
  /\bAssertionError\b/,
  /\bERR_ASSERTION\b/,
  /\bAssertionFailedError\b/,
  /\bExpected values to be\b/,
  /\bExpected\b[\s\S]{0,200}\bReceived\b/,
  /\bactual:\s*[^\n]+[\r\n]+\s*expected:\s*[^\n]+/i,
  /\bexpected:\s*[^\n]+[\r\n]+\s*actual:\s*[^\n]+/i,
  /\bexpect\([^)]*\)\.to/,
  /\bassert\.(?:equal|strictEqual|deepEqual|deepStrictEqual|notEqual|notStrictEqual|ok|match|throws|rejects|fail)\b/,
  /^\s*E\s+assert\b/m,
  /\bexpected .+ to (?:equal|be|deeply equal|match|contain|include|throw|have)\b/i,
];

/**
 * Classifies an initial-red acceptance test run (R35.3, Property 122).
 *
 * Strictly requires:
 * 1. No environment/sandbox/timeout error (`errorKind`).
 * 2. Non-zero exit code (passing initially is rejected as `passed_unexpectedly`).
 * 3. No syntax, module-not-found, import, compile, or type error.
 * 4. Explicit assertion-level failure evidence in stdout/stderr.
 */
export function classifyRedTestFailure(input: RedTestClassificationInput): RedTestClassification {
  if (input.errorKind) {
    return {
      failureKind: 'env_error',
      assertionRedVerified: false,
      summary: `Initial-red run failed due to environment error (${input.errorKind})`,
    };
  }
  if (input.exitCode === 0) {
    return {
      failureKind: 'passed_unexpectedly',
      assertionRedVerified: false,
      summary:
        'Authored acceptance tests passed before implementation; initial-red requires assertion failure',
    };
  }
  if (input.exitCode === null) {
    return {
      failureKind: 'env_error',
      assertionRedVerified: false,
      summary: 'Initial-red run exited without an exit code',
    };
  }

  const combined = `${input.stdout}\n${input.stderr}`;

  if (SYNTAX_ERROR_PATTERNS.some((re) => re.test(combined))) {
    return {
      failureKind: 'syntax_error',
      assertionRedVerified: false,
      summary:
        'Initial-red rejected: test failed due to syntax error rather than assertion failure',
    };
  }
  if (MODULE_NOT_FOUND_PATTERNS.some((re) => re.test(combined))) {
    return {
      failureKind: 'module_not_found',
      assertionRedVerified: false,
      summary:
        'Initial-red rejected: test failed due to missing module rather than assertion failure',
    };
  }
  if (IMPORT_ERROR_PATTERNS.some((re) => re.test(combined))) {
    return {
      failureKind: 'import_error',
      assertionRedVerified: false,
      summary:
        'Initial-red rejected: test failed due to import/export error rather than assertion failure',
    };
  }
  if (COMPILE_ERROR_PATTERNS.some((re) => re.test(combined))) {
    return {
      failureKind: 'compile_error',
      assertionRedVerified: false,
      summary:
        'Initial-red rejected: test failed due to compile/reference error rather than assertion failure',
    };
  }
  if (TYPE_ERROR_PATTERNS.some((re) => re.test(combined))) {
    return {
      failureKind: 'type_error',
      assertionRedVerified: false,
      summary: 'Initial-red rejected: test failed due to TypeError rather than assertion failure',
    };
  }
  if (ASSERTION_FAILURE_PATTERNS.some((re) => re.test(combined))) {
    return {
      failureKind: 'assertion_failure',
      assertionRedVerified: true,
      summary: `Assertion-level initial-red verified (exit code ${input.exitCode})`,
    };
  }

  return {
    failureKind: 'unknown_error',
    assertionRedVerified: false,
    summary: `Initial-red rejected: exit code ${input.exitCode} without verifiable assertion failure output`,
  };
}

/**
 * Locks authored acceptance test files read-only (`0o444`) and records their SHA-256 digests
 * before transitioning to `IMPLEMENT` (R35.3, Property 122).
 */
export function lockAcceptanceTestPaths(
  workspace: string,
  acceptanceTestPaths: readonly string[],
  authoredFiles: readonly string[],
): { lockedFiles: { path: string; sha256: string }[] } {
  const boundary = verifyQaWriteBoundary(authoredFiles, acceptanceTestPaths);
  if (!boundary.ok) {
    throw new Error(
      `Cannot lock paths outside acceptanceTestPaths: ${boundary.violations.join(', ')}`,
    );
  }
  const lockedFiles: { path: string; sha256: string }[] = [];
  for (const rel of [...new Set(boundary.allowedPaths)].sort()) {
    const abs = resolve(workspace, rel);
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      throw new Error(`Authored acceptance test file missing at lock time: ${rel}`);
    }
    const content = readFileSync(abs);
    const digest = hash(content);
    chmodSync(abs, 0o444);
    lockedFiles.push({ path: rel, sha256: digest });
  }
  return { lockedFiles };
}

/**
 * Restores write permissions (`0o644`) on previously locked acceptance test files
 * (e.g. after `spec_version` increment invalidates the lock so `QA_Author` can re-run).
 */
export function unlockAcceptanceTestPaths(
  workspace: string,
  lock: Pick<AuthorTestsLock, 'lockedFiles'> | null | undefined,
): void {
  if (!lock?.lockedFiles?.length) return;
  for (const entry of lock.lockedFiles) {
    const abs = resolve(workspace, entry.path);
    if (existsSync(abs) && statSync(abs).isFile()) {
      try {
        chmodSync(abs, 0o644);
      } catch {
        // Best-effort unlock when file permissions are managed externally.
      }
    }
  }
}

export interface LockVerificationResult {
  ok: boolean;
  tamperedPaths: string[];
  reason?: string;
}

/**
 * Verifies that locked acceptance tests remain intact and unmodified by the developer (R35.3, R35.4).
 */
export function verifyLockedAcceptanceTests(
  workspace: string,
  lock: AuthorTestsLock,
  developerChangedPaths?: readonly string[],
): LockVerificationResult {
  if (lock.invalidatedAt != null) {
    return {
      ok: false,
      tamperedPaths: [],
      reason: `acceptance test lock was invalidated by spec_version ${lock.invalidatedBySpecVersion ?? 'unknown'}`,
    };
  }
  const tampered = new Set<string>();
  for (const entry of lock.lockedFiles) {
    const abs = resolve(workspace, entry.path);
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      tampered.add(entry.path);
      continue;
    }
    const currentHash = hash(readFileSync(abs));
    if (currentHash !== entry.sha256) {
      tampered.add(entry.path);
    }
  }
  if (developerChangedPaths) {
    for (const raw of developerChangedPaths) {
      let norm: string;
      try {
        norm = normalize(raw);
      } catch {
        continue;
      }
      if (covers(lock.acceptanceTestPaths, norm)) {
        tampered.add(norm);
      }
    }
  }
  const tamperedPaths = [...tampered].sort();
  return {
    ok: tamperedPaths.length === 0,
    tamperedPaths,
    ...(tamperedPaths.length > 0
      ? { reason: `locked acceptanceTestPaths modified: ${tamperedPaths.join(', ')}` }
      : {}),
  };
}

const TEST_FILE_RE = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/;

export interface DeveloperTestPartition {
  /** Paths violating locked `acceptanceTestPaths` (forbidden for developer). */
  lockedAcceptanceViolations: string[];
  /** Unit/other test paths added by developer outside locked `acceptanceTestPaths` (allowed, NOT counted as locked red set). */
  developerAddedTests: string[];
  /** Non-test source/config paths. */
  nonTestPaths: string[];
}

/**
 * Partitions developer-changed paths against locked `acceptanceTestPaths` (R35.3).
 * Developers may add unit tests outside locked `acceptanceTestPaths`, but those are explicitly
 * excluded from the locked red acceptance test set.
 */
export function partitionDeveloperTests(
  changedPaths: readonly string[],
  acceptanceTestPaths: readonly string[],
): DeveloperTestPartition {
  const lockedAcceptanceViolations: string[] = [];
  const developerAddedTests: string[] = [];
  const nonTestPaths: string[] = [];

  for (const raw of changedPaths) {
    let norm: string;
    try {
      norm = normalize(raw);
    } catch {
      nonTestPaths.push(raw);
      continue;
    }
    if (covers(acceptanceTestPaths, norm)) {
      lockedAcceptanceViolations.push(norm);
    } else if (TEST_FILE_RE.test(norm)) {
      developerAddedTests.push(norm);
    } else {
      nonTestPaths.push(norm);
    }
  }
  return { lockedAcceptanceViolations, developerAddedTests, nonTestPaths };
}

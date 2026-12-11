import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { invalidateSpecBoundMcArtifacts, type SpecInvalidationReport } from '../core/core.js';
import { hash } from '../domain/hash.js';
import { integrationEligible, missingCapabilities } from '../domain/integration.js';
import type { AuthorTestsLock, Integration, RedTestEvidence, Task } from '../domain/types.js';
import { loadBaseAntiSabotagePolicy } from '../gate/policy-loader.js';
import {
  classifyRedTestFailure,
  lockAcceptanceTestPaths,
  partitionDeveloperTests,
  resolveAcceptanceTestPaths,
  unlockAcceptanceTestPaths,
  verifyAcTagCoverage,
  verifyLockedAcceptanceTests,
  verifyQaWriteBoundary,
  type RedTestClassificationInput,
} from '../gate/red-test.js';
import { latestObservations } from '../store/observations.js';
import type { Store } from '../store/store.js';
import { validateAuthorTestsPreconditions } from './contract.js';
import { selectQaAuthor, type QaAuthorOption, type QaAuthorSelection } from './router.js';

export {
  invalidateSpecBoundMcArtifacts,
  type SpecInvalidationReport,
  partitionDeveloperTests,
  resolveAcceptanceTestPaths,
  unlockAcceptanceTestPaths,
  verifyLockedAcceptanceTests,
  verifyQaWriteBoundary,
};

/** Returns true iff this task must execute the `AUTHOR_TESTS` stage before `IMPLEMENT` (R35.1, R35.3). */
export function shouldRunAuthorTests(
  task: Pick<Task, 'riskLevel' | 'authorTestsEnabled'>,
): boolean {
  return task.riskLevel === 'high' && Boolean(task.authorTestsEnabled);
}

/** Resolves project `acceptanceTestPaths` strictly from the base `.baton/policy.json` (default `['tests/acceptance/**']`). */
export function resolveTaskAcceptanceTestPaths(
  store: Store,
  task: Pick<Task, 'projectId' | 'workspace'>,
  baseRef?: string | null,
): string[] {
  const projRow = store.db
    .prepare('SELECT repo_path, target_branch FROM projects WHERE id=?')
    .get(task.projectId) as { repo_path: string | null; target_branch: string | null } | undefined;
  const repoPath = projRow?.repo_path || task.workspace;
  if (!repoPath) return resolveAcceptanceTestPaths(null);
  const loaded = loadBaseAntiSabotagePolicy(repoPath, baseRef ?? projRow?.target_branch ?? 'HEAD');
  return resolveAcceptanceTestPaths(loaded.policy);
}

type QaIntegration = Integration & { quotaSnapshot?: { state: string; resetsAt?: number } };

/** Build the same dispatch candidate for task routing and for the fleet card. */
export function qaAuthorOption(
  r: QaIntegration,
  obs: ReturnType<typeof latestObservations>,
  now: number,
): QaAuthorOption {
  const qaWriteScopeVerified = integrationEligible(r, 'qa_author', obs);
  const missing = qaWriteScopeVerified ? [] : missingCapabilities(r, 'qa_author', obs);
  const limited =
    r.quotaSnapshot?.state === 'limited' &&
    (!r.quotaSnapshot.resetsAt || r.quotaSnapshot.resetsAt > now);
  return {
    id: r.id,
    kind: r.kind,
    executable: r.command[0] ?? r.kind,
    qaWriteScopeVerified,
    quota: limited ? 'limited' : ((r.quotaSnapshot?.state as 'ok' | 'unknown') ?? 'unknown'),
    missing,
  };
}

/**
 * Selects a `QA_Author` integration for a task (R35.2, R35.3):
 * - Requires verified `qa_write_scope` capability (and `execute`, `stop`) under current version & fingerprint.
 * - Prefers a harness different from the planned developer when available.
 */
export function selectQaAuthorForTask(
  store: Store,
  plannedDeveloperId: string | null,
  preferredOrder?: readonly string[],
): QaAuthorSelection {
  const all = store.all<QaIntegration>('integrations');
  const active = all.filter((r) => !r.removed);
  const order = preferredOrder ?? [];
  const sorted = [...active].sort((a, b) => {
    const aIdx = order.indexOf(a.id);
    const bIdx = order.indexOf(b.id);
    const aRank = aIdx >= 0 ? aIdx : Number.MAX_SAFE_INTEGER;
    const bRank = bIdx >= 0 ? bIdx : Number.MAX_SAFE_INTEGER;
    if (aRank !== bRank) return aRank - bRank;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  const dev = plannedDeveloperId ? (active.find((r) => r.id === plannedDeveloperId) ?? null) : null;
  const now = Date.now();

  const options = sorted.map((r) => qaAuthorOption(r, latestObservations(store, r.id), now));

  return selectQaAuthor({
    plannedDeveloper: dev
      ? { id: dev.id, kind: dev.kind, executable: dev.command[0] ?? dev.kind }
      : null,
    options,
  });
}

/** Builds the structured JSON prompt/context packet for `QA_Author` in `AUTHOR_TESTS` (R35.3). */
export function buildQaAuthorContext(
  task: Pick<
    Task,
    | 'id'
    | 'goal'
    | 'scope'
    | 'acceptance'
    | 'acceptanceIds'
    | 'acceptanceItems'
    | 'interfaceSignatures'
    | 'specVersion'
  >,
  acceptanceTestPaths: readonly string[],
): string {
  return JSON.stringify({
    role: 'qa_author',
    taskId: task.id,
    specVersion: task.specVersion,
    goal: task.goal,
    scope: task.scope,
    acceptance: task.acceptance,
    acceptanceIds: task.acceptanceIds ?? [],
    acceptanceItems: task.acceptanceItems ?? [],
    interfaceSignatures: task.interfaceSignatures ?? [],
    acceptanceTestPaths: [...acceptanceTestPaths],
    instructions:
      'Write AC-n tagged acceptance tests strictly inside acceptanceTestPaths against the declared interfaceSignatures. Tests must compile and fail on assertions before implementation.',
  });
}

export interface VerifyAndLockAuthorTestsInput {
  task: Task;
  workspace: string;
  qaIntegrationId: string;
  qaRunId: string;
  acceptanceTestPaths: readonly string[];
  /** All repo-relative paths written/modified by QA_Author during AUTHOR_TESTS. */
  changedPaths: readonly string[];
  /** True iff stop-write / quiescent confirmation has succeeded for qaRunId. */
  quiescentConfirmed: boolean;
  /** Result of running the authored acceptance tests once in the offline sandbox. */
  redTestRun: RedTestClassificationInput & { argv: string[] };
  now?: number;
}

export type VerifyAndLockAuthorTestsResult =
  | {
      ok: true;
      lock: AuthorTestsLock;
      evidence: RedTestEvidence;
    }
  | {
      ok: false;
      code:
        | 'preconditions_failed'
        | 'stop_unconfirmed'
        | 'qa_write_scope_violation'
        | 'no_acceptance_tests_authored'
        | 'ac_tags_missing'
        | 'initial_red_not_assertion';
      message: string;
      violations?: string[];
      missingTags?: string[];
      evidence?: RedTestEvidence;
    };

/**
 * Deterministic verification & locking gate at the end of `AUTHOR_TESTS` before `IMPLEMENT` (R35.1–R35.3, Property 122):
 * 1. Enforces `riskLevel === 'high'` and non-empty `interfaceSignatures`.
 * 2. Requires stop-write / quiescent confirmation before locking.
 * 3. Verifies every file written by `QA_Author` lies strictly within `acceptanceTestPaths`.
 * 4. Verifies authored acceptance tests carry `AC-n` tags.
 * 5. Verifies the offline sandbox run failed specifically on an assertion (NOT syntax, import, module-not-found, type, or compile error).
 * 6. Locks authored acceptance test files read-only (`0o444`) and returns `AuthorTestsLock` + `RedTestEvidence`.
 */
export function verifyAndLockAuthorTests(
  input: VerifyAndLockAuthorTestsInput,
): VerifyAndLockAuthorTestsResult {
  const now = input.now ?? Date.now();
  const pre = validateAuthorTestsPreconditions({
    riskLevel: input.task.riskLevel,
    authorTestsEnabled: input.task.authorTestsEnabled,
    interfaceSignatures: input.task.interfaceSignatures,
    blindChecks: input.task.blindChecks,
  });
  if (!pre.ok) {
    return { ok: false, code: 'preconditions_failed', message: pre.message };
  }

  if (!input.quiescentConfirmed) {
    return {
      ok: false,
      code: 'stop_unconfirmed',
      message:
        'Cannot lock acceptanceTestPaths or enter IMPLEMENT before QA_Author stop-write confirmation',
    };
  }

  const boundary = verifyQaWriteBoundary(input.changedPaths, input.acceptanceTestPaths);
  if (!boundary.ok) {
    return {
      ok: false,
      code: 'qa_write_scope_violation',
      message: `QA_Author wrote outside acceptanceTestPaths: ${boundary.violations.join(', ')}`,
      violations: boundary.violations,
    };
  }
  if (boundary.allowedPaths.length === 0) {
    return {
      ok: false,
      code: 'no_acceptance_tests_authored',
      message: 'QA_Author did not produce any acceptance test files inside acceptanceTestPaths',
    };
  }

  const fileContents: { path: string; content: string }[] = [];
  for (const rel of boundary.allowedPaths) {
    const abs = resolve(input.workspace, rel);
    if (!existsSync(abs) || !statSync(abs).isFile()) {
      return {
        ok: false,
        code: 'no_acceptance_tests_authored',
        message: `Authored acceptance test file missing on disk: ${rel}`,
      };
    }
    fileContents.push({ path: rel, content: readFileSync(abs, 'utf8') });
  }

  const requiredAcIds = (input.task.acceptanceItems ?? [])
    .filter((ac) => ac.verify.kind === 'acceptance_test')
    .map((ac) => ac.id);
  const acCheck = verifyAcTagCoverage(
    fileContents,
    requiredAcIds.length > 0 ? requiredAcIds : undefined,
  );
  if (!acCheck.ok) {
    return {
      ok: false,
      code: 'ac_tags_missing',
      message: `Authored acceptance tests missing required AC-n tags: ${acCheck.missingTags.join(', ')}`,
      missingTags: acCheck.missingTags,
    };
  }

  const classification = classifyRedTestFailure(input.redTestRun);
  const evidence: RedTestEvidence = {
    id: randomUUID(),
    taskId: input.task.id,
    specVersion: input.task.specVersion,
    qaRunId: input.qaRunId,
    qaIntegrationId: input.qaIntegrationId,
    acceptanceTestPaths: [...input.acceptanceTestPaths],
    authoredFiles: [...boundary.allowedPaths].sort(),
    acTagsFound: acCheck.foundTags,
    argv: [...input.redTestRun.argv],
    exitCode: input.redTestRun.exitCode,
    failureKind: classification.failureKind,
    assertionRedVerified: classification.assertionRedVerified,
    summary: classification.summary,
    stdoutHash: hash(input.redTestRun.stdout),
    stderrHash: hash(input.redTestRun.stderr),
    verifiedAt: now,
  };

  if (!classification.assertionRedVerified) {
    return {
      ok: false,
      code: 'initial_red_not_assertion',
      message: classification.summary,
      evidence,
    };
  }

  const { lockedFiles } = lockAcceptanceTestPaths(
    input.workspace,
    input.acceptanceTestPaths,
    boundary.allowedPaths,
  );
  const lock: AuthorTestsLock = {
    specVersion: input.task.specVersion,
    acceptanceTestPaths: [...input.acceptanceTestPaths],
    lockedFiles,
    lockedAt: now,
    qaIntegrationId: input.qaIntegrationId,
    qaRunId: input.qaRunId,
    redEvidenceId: evidence.id,
    quiescentConfirmed: true,
  };

  return { ok: true, lock, evidence };
}

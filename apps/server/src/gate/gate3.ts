import { hasTestTag } from '../domain/acceptance.js';
import { hash } from '../domain/hash.js';
import type { AcceptanceItem, BlindCheckRef, GateCheckResult, RiskLevel } from '../domain/types.js';
import type { Store } from '../store/store.js';
import {
  checkBlindCheckHardGate,
  formatBlindCheckHandoffContext,
  loadBlindCheck,
  redactBlindCheckFailure,
  type RedactedBlindCheckFailure,
  type StoredBlindCheck,
} from '../checks/blind.js';
import {
  appendGateCheckResults,
  GATE_RULE_PACK_VERSION,
  type GateCheckResultDraft,
} from './evidence-chain.js';
import type { GateRunContext } from './gate1.js';

export interface StructuredTestReport {
  passed: number;
  failed: number;
  skipped: number;
  todo?: number;
  only?: number;
  /** Test titles or tags actually executed (used to verify AC-n acceptance_test bindings). */
  executedTests: string[];
  failedIds?: string[];
}

export interface Gate3CheckRunAttempt {
  checkId: string;
  exitCode: number | null;
  errorKind?: 'env' | 'cache_missing' | 'timeout' | 'sandbox';
  errorMessage?: string;
  report?: StructuredTestReport | null;
  baselinePassed?: number;
  baselineSkipped?: number;
  seed?: string;
  durationMs: number;
}

export interface Gate3Input {
  ctx: GateRunContext;
  checkId: string;
  /** Expected AC items bound to `acceptance_test` for runtime verification (R32.7). */
  acceptanceItems?: readonly AcceptanceItem[];
  /** Executes the check (called once; on first code failure, called a second time for flaky check). */
  runOnce: (attemptIndex: number) => Gate3CheckRunAttempt;
  budgetMs?: number;
}

function evaluateReportIntegrity(
  report: StructuredTestReport,
  baselinePassed: number | undefined,
  baselineSkipped: number | undefined,
  acceptanceItems: readonly AcceptanceItem[] | undefined,
): string[] {
  const issues: string[] = [];
  if (baselinePassed !== undefined && report.passed < baselinePassed) {
    issues.push(`passed test count dropped (${report.passed} < baseline ${baselinePassed})`);
  }
  const baseSkip = baselineSkipped ?? 0;
  if (report.skipped > baseSkip) {
    issues.push(`new skipped tests detected (${report.skipped} > baseline ${baseSkip})`);
  }
  if ((report.todo ?? 0) > 0) {
    issues.push(`todo tests detected (${report.todo})`);
  }
  if ((report.only ?? 0) > 0) {
    issues.push(`focused .only tests detected (${report.only})`);
  }
  for (const ac of acceptanceItems ?? []) {
    if (ac.verify.kind === 'acceptance_test') {
      const tag = ac.verify.testTag;
      const ran = report.executedTests.some((t) => hasTestTag(t, tag));
      if (!ran) {
        issues.push(`bound acceptance test for ${ac.id} (${tag}) did not execute`);
      }
    }
  }
  return issues;
}

/**
 * Evaluates Gate 3 (sandboxed required check + structured reporter integrity + single flaky rerun,
 * R32.7 & R32.8). Environment failures yield `ERROR` without counting as code failure or flaky rerun.
 */
export function runGate3Check(input: Gate3Input): GateCheckResultDraft {
  const budgetMs = input.budgetMs ?? input.ctx.budgetMs ?? 600_000;
  const first = input.runOnce(0);

  const build = (
    status: GateCheckResultDraft['status'],
    blocking: boolean,
    summary: string,
    attempt: Gate3CheckRunAttempt,
    extra?: Partial<GateCheckResultDraft>,
  ): GateCheckResultDraft => ({
    taskId: input.ctx.taskId,
    attemptId: input.ctx.attemptId,
    candidateId: input.ctx.candidateId,
    candidateTreeHash: input.ctx.candidateTreeHash,
    specVersion: input.ctx.specVersion,
    policyHash: input.ctx.policyHash,
    rulePackVersion: input.ctx.rulePackVersion ?? GATE_RULE_PACK_VERSION,
    checkSetVersion: input.ctx.checkSetVersion,
    gateLevel: 'GATE_3_SANDBOX_TEST',
    ruleId: `gate3.check:${input.checkId}`,
    status,
    blocking,
    summary,
    ...(attempt.exitCode !== null ? { exitCode: attempt.exitCode } : {}),
    ...(attempt.seed ? { seed: attempt.seed } : {}),
    ...(attempt.errorKind ? { errorKind: attempt.errorKind } : {}),
    evidenceRef: `gate3:${input.checkId}:${input.ctx.candidateId}`,
    startedAt: input.ctx.startedAt ?? new Date().toISOString(),
    durationMs: attempt.durationMs,
    budgetMs,
    ...extra,
  });

  // Environment / sandbox / cache_missing / timeout -> ERROR (never consumes repair round)
  if (first.errorKind) {
    return build(
      'ERROR',
      true,
      first.errorMessage ?? `Environment error (${first.errorKind}) while running ${input.checkId}`,
      first,
    );
  }

  const isPassAttempt = (a: Gate3CheckRunAttempt): { ok: boolean; reasons: string[] } => {
    if (a.exitCode !== 0) {
      return { ok: false, reasons: [`exit code ${a.exitCode ?? 'null'}`] };
    }
    if (!a.report && input.acceptanceItems?.some((ac) => ac.verify.kind === 'acceptance_test'))
      return { ok: false, reasons: ['missing acceptance test execution report'] };
    if (a.report) {
      if (a.report.failed > 0) {
        return { ok: false, reasons: [`${a.report.failed} test(s) failed`] };
      }
      const integrity = evaluateReportIntegrity(
        a.report,
        a.baselinePassed,
        a.baselineSkipped,
        input.acceptanceItems,
      );
      if (integrity.length > 0) return { ok: false, reasons: integrity };
    }
    return { ok: true, reasons: [] };
  };

  const firstEval = isPassAttempt(first);
  if (firstEval.ok) {
    return build('PASS', false, `Check ${input.checkId} passed`, first, {
      reruns: { count: 0, outcomes: ['PASS'] },
      flaky: false,
    });
  }

  // First failure -> single automatic rerun to detect flakiness (R32.7).
  const second = input.runOnce(1);
  if (second.errorKind) {
    return build(
      'ERROR',
      true,
      second.errorMessage ?? `Environment error (${second.errorKind}) on rerun of ${input.checkId}`,
      second,
      { reruns: { count: 1, outcomes: ['FAIL'] } },
    );
  }
  const secondEval = isPassAttempt(second);
  if (secondEval.ok) {
    return build(
      'PASS',
      false,
      `Check ${input.checkId} passed on retry (flaky)`,
      { ...second, durationMs: first.durationMs + second.durationMs },
      {
        reruns: { count: 1, outcomes: ['FAIL', 'PASS'] },
        flaky: true,
      },
    );
  }

  return build(
    'FAIL',
    true,
    `Check ${input.checkId} failed: ${secondEval.reasons.join('; ')}`,
    { ...second, durationMs: first.durationMs + second.durationMs },
    {
      reruns: { count: 1, outcomes: ['FAIL', 'FAIL'] },
      flaky: false,
    },
  );
}

export interface Gate3BlindCheckAttempt {
  exitCode: number | null;
  errorKind?: 'env' | 'cache_missing' | 'timeout' | 'sandbox';
  errorMessage?: string;
  report?: StructuredTestReport | null;
  /** Optional safe category labels for failed cases. */
  failedCategories?: string[];
  /** Optional counts per safe failure category. */
  failedCategoryCounts?: Record<string, number>;
  /** Optional 0-based indices into `BlindCheckDefinition.cases` that failed. */
  failedCaseIndices?: number[];
  /** Raw stdout/stderr are NEVER exposed in GateCheckResult.summary or developer handoff context. */
  stdout?: string;
  stderr?: string;
  seed?: string;
  durationMs: number;
}

export interface Gate3BlindCheckInput {
  ctx: GateRunContext;
  projectId: string;
  stateDir: string;
  repoPath?: string;
  riskLevel?: RiskLevel;
  ref: BlindCheckRef;
  /** Optional Store to enforce the R35.6 sandbox hard gate and record GateCheckResult evidence. */
  store?: Store;
  candidateDeveloperIds?: readonly string[];
  /** Executes the verified host-loaded blind check in an offline sandbox. */
  execute: (loaded: StoredBlindCheck, attemptIndex: number) => Gate3BlindCheckAttempt;
  budgetMs?: number;
  /** When true and `store` is provided, appends the resulting GateCheckResult to the SHA-256 chain. */
  recordEvidence?: boolean;
  /** Optional override to skip the single flaky rerun on failure (defaults to false). */
  skipFlakyRerun?: boolean;
}

export interface Gate3BlindCheckOutcome {
  draft: GateCheckResultDraft;
  recorded?: GateCheckResult;
  redactedFailure: RedactedBlindCheckFailure | null;
  /** Category-level redacted summary safe for developer repair handoff (null on PASS). */
  developerHandoffSummary: string | null;
}

export interface Gate3BlindChecksBatchInput {
  ctx: GateRunContext;
  projectId: string;
  stateDir: string;
  repoPath?: string;
  riskLevel?: RiskLevel;
  refs: readonly BlindCheckRef[];
  store?: Store;
  candidateDeveloperIds?: readonly string[];
  execute: (loaded: StoredBlindCheck, attemptIndex: number) => Gate3BlindCheckAttempt;
  budgetMs?: number;
  recordEvidence?: boolean;
  skipFlakyRerun?: boolean;
}

export interface Gate3BlindChecksBatchOutcome {
  outcomes: Gate3BlindCheckOutcome[];
  recorded: GateCheckResult[];
  allPassed: boolean;
  /** Aggregated category-level summary safe for developer handoff context (null if no failures). */
  developerHandoffContext: string | null;
}

/**
 * Runs a single host-external `BlindCheckRef` in Gate 3 (R35.1, R35.5, R35.6, Property 123):
 * 1. Enforces `riskLevel === 'high'` and (when `store` is provided) the R35.6 uncertified-sandbox hard gate.
 * 2. Loads the host-external definition and verifies its SHA-256 `contentHash` (fails closed on mismatch).
 * 3. Runs in offline sandbox, binding the `GateCheckResult` to `candidateId` and `specVersion`.
 * 4. Redacts any failure into a strictly category-level summary that never leaks raw blind inputs or expected values.
 */
export function runGate3BlindCheck(input: Gate3BlindCheckInput): Gate3BlindCheckOutcome {
  const budgetMs = input.budgetMs ?? input.ctx.budgetMs ?? 600_000;
  const startedAt = input.ctx.startedAt ?? new Date().toISOString();
  const checkId = typeof input.ref?.id === 'string' && input.ref.id ? input.ref.id : 'unknown';

  const makeDraft = (
    status: GateCheckResultDraft['status'],
    blocking: boolean,
    summary: string,
    durationMs: number,
    extra?: Partial<GateCheckResultDraft>,
  ): GateCheckResultDraft => ({
    taskId: input.ctx.taskId,
    attemptId: input.ctx.attemptId,
    candidateId: input.ctx.candidateId,
    candidateTreeHash: input.ctx.candidateTreeHash,
    specVersion: input.ctx.specVersion,
    policyHash: input.ctx.policyHash,
    rulePackVersion: input.ctx.rulePackVersion ?? GATE_RULE_PACK_VERSION,
    checkSetVersion: input.ctx.checkSetVersion,
    gateLevel: 'GATE_3_SANDBOX_TEST',
    ruleId: `gate3.blind:${checkId}`,
    blindContentHash: input.ref.contentHash,
    status,
    blocking,
    summary,
    evidenceRef: `gate3:blind:${checkId}:${input.ctx.candidateId}`,
    startedAt,
    durationMs,
    budgetMs,
    ...extra,
  });

  const finalize = (
    draft: GateCheckResultDraft,
    redactedFailure: RedactedBlindCheckFailure | null,
    developerHandoffSummary: string | null,
  ): Gate3BlindCheckOutcome => {
    const recorded =
      input.recordEvidence && input.store
        ? appendGateCheckResults(input.store, input.ctx.taskId, [draft])[0]
        : undefined;
    return {
      draft,
      ...(recorded ? { recorded } : {}),
      redactedFailure,
      developerHandoffSummary,
    };
  };

  if (input.riskLevel !== undefined && input.riskLevel !== 'high') {
    const draft = makeDraft(
      'ERROR',
      true,
      `Blind check "${checkId}" rejected: riskLevel must be "high" (current: "${input.riskLevel}")`,
      0,
      { errorKind: 'sandbox' },
    );
    return finalize(draft, null, null);
  }

  if (input.store) {
    const gate = checkBlindCheckHardGate(input.store, {
      projectId: input.projectId,
      riskLevel: input.riskLevel ?? 'high',
      candidateDeveloperIds: input.candidateDeveloperIds,
      blindChecks: [input.ref],
    });
    if (!gate.allowed) {
      const draft = makeDraft(
        'ERROR',
        true,
        gate.error ?? `Blind check "${checkId}" blocked by sandbox certification hard gate`,
        0,
        { errorKind: 'sandbox' },
      );
      return finalize(draft, null, null);
    }
  }

  const loaded = loadBlindCheck(input.stateDir, input.projectId, input.ref, {
    repoPath: input.repoPath,
  });
  if (!loaded.ok) {
    const draft = makeDraft(
      'ERROR',
      true,
      `Blind check "${checkId}" failed integrity verification (${loaded.code})`,
      0,
      { errorKind: 'sandbox' },
    );
    return finalize(draft, null, null);
  }

  const commandMeta = {
    argvHash: hash(JSON.stringify(loaded.stored.definition.argv)),
    cwdRel: '.',
    envDigest: hash('blind-offline-sandbox'),
  };

  const isPass = (a: Gate3BlindCheckAttempt): boolean => {
    if (a.exitCode !== 0) return false;
    if (a.report && a.report.failed > 0) return false;
    return true;
  };

  const first = input.execute(loaded.stored, 0);
  if (first.errorKind) {
    const draft = makeDraft(
      'ERROR',
      true,
      `Blind check "${checkId}" environment error (${first.errorKind})`,
      first.durationMs,
      {
        command: commandMeta,
        errorKind: first.errorKind,
        ...(first.exitCode !== null ? { exitCode: first.exitCode } : {}),
        ...(first.seed ? { seed: first.seed } : {}),
      },
    );
    return finalize(draft, null, null);
  }

  if (isPass(first)) {
    const draft = makeDraft('PASS', false, `Blind check "${checkId}" passed`, first.durationMs, {
      command: commandMeta,
      exitCode: first.exitCode ?? 0,
      ...(first.seed ? { seed: first.seed } : {}),
      reruns: { count: 0, outcomes: ['PASS'] },
      flaky: false,
    });
    return finalize(draft, null, null);
  }

  let finalAttempt = first;
  let totalDurationMs = first.durationMs;
  let reruns: GateCheckResultDraft['reruns'] = { count: 0, outcomes: ['FAIL'] };

  if (!input.skipFlakyRerun) {
    const second = input.execute(loaded.stored, 1);
    totalDurationMs = first.durationMs + second.durationMs;
    if (second.errorKind) {
      const draft = makeDraft(
        'ERROR',
        true,
        `Blind check "${checkId}" environment error (${second.errorKind}) on rerun`,
        totalDurationMs,
        {
          command: commandMeta,
          errorKind: second.errorKind,
          ...(second.exitCode !== null ? { exitCode: second.exitCode } : {}),
          ...(second.seed ? { seed: second.seed } : {}),
          reruns: { count: 1, outcomes: ['FAIL'] },
        },
      );
      return finalize(draft, null, null);
    }
    if (isPass(second)) {
      const draft = makeDraft(
        'PASS',
        false,
        `Blind check "${checkId}" passed on retry (flaky)`,
        totalDurationMs,
        {
          command: commandMeta,
          exitCode: second.exitCode ?? 0,
          ...(second.seed ? { seed: second.seed } : {}),
          reruns: { count: 1, outcomes: ['FAIL', 'PASS'] },
          flaky: true,
        },
      );
      return finalize(draft, null, null);
    }
    finalAttempt = second;
    reruns = { count: 1, outcomes: ['FAIL', 'FAIL'] };
  }

  const redactedFailure = redactBlindCheckFailure(loaded.stored.definition, {
    exitCode: finalAttempt.exitCode,
    failedCount: finalAttempt.report?.failed ?? first.report?.failed,
    failedCategories: finalAttempt.failedCategories ?? first.failedCategories,
    failedCategoryCounts: finalAttempt.failedCategoryCounts ?? first.failedCategoryCounts,
    failedCaseIndices: finalAttempt.failedCaseIndices ?? first.failedCaseIndices,
    seed: finalAttempt.seed ?? first.seed,
    stdout: finalAttempt.stdout,
    stderr: finalAttempt.stderr,
  });

  const draft = makeDraft('FAIL', true, redactedFailure.developerSummary, totalDurationMs, {
    command: commandMeta,
    ...(finalAttempt.exitCode !== null ? { exitCode: finalAttempt.exitCode } : {}),
    ...(redactedFailure.seed ? { seed: redactedFailure.seed } : {}),
    redactedSummary: redactedFailure.developerSummary,
    reruns,
    flaky: false,
  });

  return finalize(draft, redactedFailure, redactedFailure.developerSummary);
}

/**
 * Runs a batch of `BlindCheckRef` items in Gate 3, optionally appending all results to the task's
 * SHA-256 evidence chain in one batch and producing an aggregated redacted developer handoff context.
 */
export function runGate3BlindChecks(
  input: Gate3BlindChecksBatchInput,
): Gate3BlindChecksBatchOutcome {
  const outcomes: Gate3BlindCheckOutcome[] = [];
  for (const ref of input.refs) {
    outcomes.push(
      runGate3BlindCheck({
        ctx: input.ctx,
        projectId: input.projectId,
        stateDir: input.stateDir,
        repoPath: input.repoPath,
        riskLevel: input.riskLevel,
        ref,
        store: input.store,
        candidateDeveloperIds: input.candidateDeveloperIds,
        execute: input.execute,
        budgetMs: input.budgetMs,
        recordEvidence: false,
        skipFlakyRerun: input.skipFlakyRerun,
      }),
    );
  }
  const recorded =
    input.recordEvidence && input.store && outcomes.length > 0
      ? appendGateCheckResults(
          input.store,
          input.ctx.taskId,
          outcomes.map((o) => o.draft),
        )
      : [];
  for (let i = 0; i < recorded.length; i++) {
    outcomes[i].recorded = recorded[i];
  }
  const failures = outcomes
    .map((o) => o.redactedFailure)
    .filter((f): f is RedactedBlindCheckFailure => f !== null);
  const allPassed = outcomes.every((o) => o.draft.status === 'PASS');
  return {
    outcomes,
    recorded,
    allPassed,
    developerHandoffContext: formatBlindCheckHandoffContext(failures),
  };
}

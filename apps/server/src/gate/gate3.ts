import type { AcceptanceItem } from '../domain/types.js';
import { GATE_RULE_PACK_VERSION, type GateCheckResultDraft } from './evidence-chain.js';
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
      const ran = report.executedTests.some((t) => t.includes(tag) || t.includes(ac.id));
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

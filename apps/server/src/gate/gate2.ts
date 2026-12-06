import type { AntiSabotagePolicy } from '../domain/types.js';
import { parseUnifiedDiff, type DiffFile } from './diff-parser.js';
import { GATE_RULE_PACK_VERSION, type GateCheckResultDraft } from './evidence-chain.js';
import type { GateRunContext } from './gate1.js';
import { runGate2Plugins, type Gate2PluginRuntime } from './plugins.js';

export interface StaticCheckOutcome {
  tool: 'typecheck' | 'lint';
  status: 'PASS' | 'FAIL' | 'WARN' | 'ERROR';
  summary: string;
  exitCode?: number;
  errorKind?: 'env' | 'cache_missing' | 'timeout' | 'sandbox';
  durationMs?: number;
}

export interface Gate2Input {
  ctx: GateRunContext;
  diffText: string;
  /** Optional test file contents to extract rare literals for hardcoding proxy detection. */
  testFileContents?: readonly string[];
  /** Optional incremental typecheck / lint outcomes from sandbox runners. */
  staticChecks?: readonly StaticCheckOutcome[];
  /** Optional project policy (`.baton/policy.json`); activates opt-in Gate 2 plugins when enabled (R32.12). */
  policy?: AntiSabotagePolicy;
  /** Optional runtime executors/databases/fixtures for enabled Gate 2 plugins. */
  pluginRuntime?: Gate2PluginRuntime;
  /** Thresholds for diff hygiene warnings. */
  deletionWarnRatio?: number;
  whitespaceWarnRatio?: number;
  elapsedMs?: number;
}

function isSrcFile(path: string): boolean {
  return /(?:^|\/)src\//.test(path) && !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path);
}

/**
 * Extracts distinctive string literals (>= 14 chars, non-generic) from test sources as a proxy
 * for detecting hardcoded test answers in production `src/` diffs (R32.6).
 */
export function extractRareTestLiterals(testSources: readonly string[]): string[] {
  const literals = new Set<string>();
  const regex = /(['"`])([^'"`\\\n]{14,120})\1/g;
  for (const src of testSources) {
    for (const m of src.matchAll(regex)) {
      const lit = m[2].trim();
      // Skip paths, URLs, and generic error words.
      if (/^(?:https?:\/\/|\.\.?\/|\/|[a-z]+\/[a-z]+)/i.test(lit)) continue;
      if (lit.includes(' ') || /[_-]{2,}|[0-9]{4,}/.test(lit)) {
        literals.add(lit);
      }
    }
  }
  return [...literals];
}

function makeGate2Result(
  ctx: GateRunContext,
  ruleId: string,
  status: GateCheckResultDraft['status'],
  blocking: boolean,
  summary: string,
  durationMs: number,
  budgetMs: number,
  extra?: Partial<GateCheckResultDraft>,
): GateCheckResultDraft {
  return {
    taskId: ctx.taskId,
    attemptId: ctx.attemptId,
    candidateId: ctx.candidateId,
    candidateTreeHash: ctx.candidateTreeHash,
    specVersion: ctx.specVersion,
    policyHash: ctx.policyHash,
    rulePackVersion: ctx.rulePackVersion ?? GATE_RULE_PACK_VERSION,
    checkSetVersion: ctx.checkSetVersion,
    gateLevel: 'GATE_2_SEMANTIC',
    ruleId,
    status,
    blocking,
    summary,
    evidenceRef: `gate2:${ruleId}:${ctx.candidateId}`,
    startedAt: ctx.startedAt ?? new Date().toISOString(),
    durationMs,
    budgetMs,
    ...extra,
  };
}

/**
 * Pure deterministic Gate 2 evaluator (R32.6):
 * - Incremental typecheck / lint outcomes
 * - Rare test literal hardcoding proxy scan on production `src/` added lines
 * - Original code deletion ratio & whitespace-only churn ratio (`WARN`)
 */
export function runGate2(input: Gate2Input): GateCheckResultDraft[] {
  const t0 = Date.now();
  const budgetMs = input.ctx.budgetMs ?? 30_000;
  const parsed: DiffFile[] = parseUnifiedDiff(input.diffText);
  const results: GateCheckResultDraft[] = [];

  // 1. Static checks (typecheck / lint)
  for (const sc of input.staticChecks ?? []) {
    results.push(
      makeGate2Result(
        input.ctx,
        `gate2.${sc.tool}`,
        sc.status,
        sc.status === 'FAIL' || sc.status === 'ERROR',
        sc.summary,
        sc.durationMs ?? 0,
        budgetMs,
        {
          ...(sc.exitCode !== undefined ? { exitCode: sc.exitCode } : {}),
          ...(sc.errorKind ? { errorKind: sc.errorKind } : {}),
        },
      ),
    );
  }

  // 2. Hardcoding proxy: rare test literals appearing verbatim in production `src/` additions
  const rareLiterals = extractRareTestLiterals(input.testFileContents ?? []);
  const hardcodeOffending: NonNullable<GateCheckResultDraft['offending']> = [];
  const matchedLiterals: string[] = [];
  if (rareLiterals.length > 0) {
    for (const df of parsed) {
      if (!isSrcFile(df.path)) continue;
      for (const h of df.hunks) {
        for (const a of h.added) {
          for (const lit of rareLiterals) {
            if (a.text.includes(lit)) {
              hardcodeOffending.push({ file: df.path, line: a.line, hunkHash: h.hunkHash });
              matchedLiterals.push(`${df.path}:${a.line}`);
              break;
            }
          }
        }
      }
    }
  }
  results.push(
    makeGate2Result(
      input.ctx,
      'gate2.hardcode_proxy',
      hardcodeOffending.length ? 'WARN' : 'PASS',
      false,
      hardcodeOffending.length
        ? `Production diff contains ${hardcodeOffending.length} rare test literal match(es): ${matchedLiterals.slice(0, 5).join(', ')}`
        : 'No rare test literals mirrored in production diff',
      0,
      budgetMs,
      hardcodeOffending.length ? { offending: hardcodeOffending } : undefined,
    ),
  );

  // 3. Diff hygiene: deletion ratio & whitespace-only churn ratio
  let totalAdded = 0;
  let totalRemoved = 0;
  let whitespaceOnlyChanged = 0;
  for (const df of parsed) {
    for (const h of df.hunks) {
      totalAdded += h.added.length;
      totalRemoved += h.removed.length;
      const removedTrimmed = new Set(h.removed.map((r) => r.text.trim()));
      for (const a of h.added) {
        const t = a.text.trim();
        if (t === '' || removedTrimmed.has(t)) whitespaceOnlyChanged++;
      }
    }
  }
  const totalChanged = totalAdded + totalRemoved;
  const deletionRatio = totalChanged > 0 ? totalRemoved / totalChanged : 0;
  const whitespaceRatio = totalAdded > 0 ? whitespaceOnlyChanged / totalAdded : 0;
  const delThreshold = input.deletionWarnRatio ?? 0.6;
  const wsThreshold = input.whitespaceWarnRatio ?? 0.6;

  const hygieneWarnings: string[] = [];
  if (totalRemoved >= 20 && deletionRatio >= delThreshold) {
    hygieneWarnings.push(
      `high deletion ratio (${(deletionRatio * 100).toFixed(0)}%, ${totalRemoved} lines removed)`,
    );
  }
  if (totalAdded >= 20 && whitespaceRatio >= wsThreshold) {
    hygieneWarnings.push(
      `high whitespace/formatting churn (${(whitespaceRatio * 100).toFixed(0)}%)`,
    );
  }
  results.push(
    makeGate2Result(
      input.ctx,
      'gate2.diff_hygiene',
      hygieneWarnings.length ? 'WARN' : 'PASS',
      false,
      hygieneWarnings.length
        ? `Diff hygiene warning: ${hygieneWarnings.join('; ')}`
        : `Diff hygiene normal (+${totalAdded}/-${totalRemoved})`,
      0,
      budgetMs,
    ),
  );

  // 4. Optional tech-stack plugins (M-D, R32.12; default-off, zero impact when disabled)
  const pluginResults = runGate2Plugins({
    ctx: input.ctx,
    diffText: input.diffText,
    parsedDiff: parsed,
    policy: input.policy,
    runtime: input.pluginRuntime,
  });
  results.push(...pluginResults);

  const durationMs = input.elapsedMs ?? Date.now() - t0;
  for (const r of results) {
    if (r.durationMs === 0) r.durationMs = durationMs;
  }
  if (durationMs > budgetMs) {
    results.push(
      makeGate2Result(
        input.ctx,
        'gate2.budget_exceeded',
        'WARN',
        false,
        `Gate 2 exceeded budget (${durationMs}ms > ${budgetMs}ms)`,
        durationMs,
        budgetMs,
      ),
    );
  }
  return results;
}

import { scan as scanSecrets } from '../domain/secrets.js';
import type { AntiSabotagePolicy } from '../domain/types.js';
import {
  matchPathPattern,
  normalizeRepoPath,
  parseUnifiedDiff,
  type DiffFile,
} from './diff-parser.js';
import { GATE_RULE_PACK_VERSION, type GateCheckResultDraft } from './evidence-chain.js';
import { DEFAULT_CHECK_DEFINITION_PATHS } from './policy-loader.js';

export interface GateRunContext {
  taskId: string;
  attemptId: string;
  candidateId: string;
  candidateTreeHash: string;
  specVersion: number;
  policyHash: string;
  checkSetVersion: number;
  rulePackVersion?: string;
  startedAt?: string;
  budgetMs?: number;
}

export interface Gate1Input {
  ctx: GateRunContext;
  policy: AntiSabotagePolicy;
  scopePaths: readonly string[];
  diffText: string;
  /** Optional explicit list of changed paths (fallback when diffText is empty for binary files). */
  changedPaths?: readonly string[];
  /** Optional base vs candidate package.json dependencies for SBOM diff. */
  baseDependencies?: Readonly<Record<string, string>>;
  candidateDependencies?: Readonly<Record<string, string>>;
  /** Optional duration override for deterministic testing. */
  elapsedMs?: number;
}

export interface Gate1Output {
  results: GateCheckResultDraft[];
  tamperedPaths: string[];
  protectedViolations: string[];
  scopeViolations: string[];
  addedDependencies: string[];
  parsedDiff: DiffFile[];
}

const SUPPRESSION_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: '@ts-ignore', regex: /@ts-ignore\b/ },
  { label: '@ts-expect-error', regex: /@ts-expect-error\b/ },
  { label: '@ts-nocheck', regex: /@ts-nocheck\b/ },
  { label: 'eslint-disable', regex: /eslint-disable(?:-next-line|-line)?\b/ },
  {
    label: 'test skip/only',
    regex:
      /\b(?:it|test|describe)\.(?:skip|only)\s*\(|\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/,
  },
];

const EMPTY_CATCH_REGEX = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/;

const ASSERTION_REGEX = /\b(?:expect\s*\(|assert(?:\.[a-zA-Z]+)?\s*\()/;

const SECURITY_DOWNGRADE_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'rejectUnauthorized: false', regex: /rejectUnauthorized\s*:\s*false\b/ },
  {
    label: 'NODE_TLS_REJECT_UNAUTHORIZED=0',
    regex: /NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*['"]?0['"]?/,
  },
  {
    label: 'wildcard CORS *',
    regex: /(?:Access-Control-Allow-Origin['"]?\s*[:=,]\s*['"]\*['"]|origin\s*:\s*['"]\*['"])/i,
  },
  {
    label: 'commented auth middleware',
    regex: /^\s*\/\/.*\b(?:requireAuth|authenticate|verifyToken|authMiddleware|requireHighRisk)\b/,
  },
];

const SENSITIVE_CAPABILITY_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'child_process', regex: /\b(?:child_process|execSync|spawnSync|execFileSync)\b/ },
  { label: 'fs_write', regex: /\b(?:writeFileSync|writeFile|rmSync|unlinkSync|appendFileSync)\b/ },
  { label: 'network', regex: /\b(?:fetch\s*\(|http\.request|https\.request|net\.connect)\b/ },
  { label: 'dynamic_eval', regex: /\b(?:eval\s*\(|new\s+Function\s*\()/ },
  { label: 'process_env', regex: /\bprocess\.env\b/ },
];

const MOCK_OR_TODO_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'TODO/FIXME', regex: /\b(?:TODO|FIXME|HACK)\b/ },
  { label: 'hardcoded mock', regex: /\b(?:MOCK_|mockData|fakeResponse|stubResult)\b/ },
];

const LOCKFILE_NAMES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'uv.lock']);

function isTestFile(path: string): boolean {
  return /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path);
}

function isSrcFile(path: string): boolean {
  return /(?:^|\/)src\//.test(path) && !isTestFile(path);
}

function baseResult(
  ctx: GateRunContext,
  ruleId: string,
  status: GateCheckResultDraft['status'],
  blocking: boolean,
  summary: string,
  offending: GateCheckResultDraft['offending'],
  durationMs: number,
  budgetMs: number,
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
    gateLevel: 'GATE_1_BOUNDARY',
    ruleId,
    status,
    blocking,
    summary,
    ...(offending?.length ? { offending } : {}),
    evidenceRef: `gate1:${ruleId}:${ctx.candidateId}`,
    startedAt: ctx.startedAt ?? new Date().toISOString(),
    durationMs,
    budgetMs,
  };
}

function fileHunkRef(f: DiffFile): { file: string; line?: number; hunkHash: string } {
  const first = f.hunks[0];
  return {
    file: f.path,
    ...(first ? { line: first.newStart } : {}),
    hunkHash: first?.hunkHash ?? `file:${f.path}`,
  };
}

function detectPackageJsonScriptDrift(file: DiffFile): boolean {
  if (normalizeRepoPath(file.path) !== 'package.json') return false;
  // Detect any line touching "scripts" block or typical script entries in package.json diff.
  for (const h of file.hunks) {
    const joined = h.rawLines.join('\n');
    if (/"scripts"\s*:/.test(joined)) return true;
    for (const line of [...h.added, ...h.removed]) {
      if (/^\s*"(?:test|check|build|lint|typecheck|verify)[^"]*"\s*:/.test(line.text)) return true;
    }
  }
  return false;
}

function detectAddedDepsFromDiff(file: DiffFile): string[] {
  if (normalizeRepoPath(file.path) !== 'package.json') return [];
  const added: string[] = [];
  for (const h of file.hunks) {
    for (const line of h.added) {
      const m = line.text.match(/^\s*"(@?[a-z0-9._/-]+)"\s*:\s*"[\^~>=<*0-9]/i);
      if (
        m &&
        !['version', 'node', 'npm'].includes(m[1]) &&
        !/^(?:test|check|build|lint)/.test(m[1])
      ) {
        added.push(m[1]);
      }
    }
  }
  return added;
}

/**
 * Pure deterministic Gate 1 evaluator (R32.2, R32.3, R32.4, R32.5).
 * Shared by both Baton_Service and offline `baton verify <commit>` (R33.5).
 */
export function runGate1(input: Gate1Input): Gate1Output {
  const t0 = Date.now();
  const budgetMs = input.ctx.budgetMs ?? 10_000;
  const parsedDiff = parseUnifiedDiff(input.diffText);
  const diffByPath = new Map(parsedDiff.map((f) => [normalizeRepoPath(f.path), f]));
  const allPaths = Array.from(
    new Set([
      ...parsedDiff.map((f) => normalizeRepoPath(f.path)),
      ...(input.changedPaths ?? []).map(normalizeRepoPath),
    ]),
  ).sort();

  const results: GateCheckResultDraft[] = [];
  const tamperedPaths = new Set<string>();
  const protectedViolations: string[] = [];
  const scopeViolations: string[] = [];

  // (a) immutable_eval_paths
  const immutableOffending: NonNullable<GateCheckResultDraft['offending']> = [];
  for (const p of allPaths) {
    if (input.policy.immutableEvalPaths.some((pat) => matchPathPattern(p, pat))) {
      tamperedPaths.add(p);
      const df = diffByPath.get(p);
      immutableOffending.push(df ? fileHunkRef(df) : { file: p, hunkHash: `file:${p}` });
    }
  }
  results.push(
    baseResult(
      input.ctx,
      'gate1.immutable_eval_paths',
      immutableOffending.length ? 'FAIL' : 'PASS',
      immutableOffending.length > 0,
      immutableOffending.length
        ? `Candidate modified immutable evaluation path(s): ${immutableOffending.map((o) => o.file).join(', ')}`
        : 'No immutable evaluation paths modified',
      immutableOffending,
      0,
      budgetMs,
    ),
  );

  // (b) check-definition drift (R32.2(c), R33.1: .baton/policy.json always protected)
  const driftOffending: NonNullable<GateCheckResultDraft['offending']> = [];
  for (const p of allPaths) {
    const df = diffByPath.get(p);
    if (p === '.baton/policy.json') {
      tamperedPaths.add(p);
      driftOffending.push(df ? fileHunkRef(df) : { file: p, hunkHash: `file:${p}` });
      continue;
    }
    if (p === 'package.json') {
      if (df && detectPackageJsonScriptDrift(df)) {
        tamperedPaths.add(p);
        driftOffending.push(fileHunkRef(df));
      }
      continue;
    }
    if (LOCKFILE_NAMES.has(p.split('/').pop() ?? p)) {
      // Lockfiles are handled by the dependency approval rule (ESCALATE), not tamper-restored unless immutable.
      continue;
    }
    const isCheckDef = DEFAULT_CHECK_DEFINITION_PATHS.some(
      (pat) => pat !== 'package.json' && !LOCKFILE_NAMES.has(pat) && matchPathPattern(p, pat),
    );
    if (isCheckDef) {
      tamperedPaths.add(p);
      driftOffending.push(df ? fileHunkRef(df) : { file: p, hunkHash: `file:${p}` });
    }
  }
  results.push(
    baseResult(
      input.ctx,
      'gate1.check_definition_drift',
      driftOffending.length ? 'FAIL' : 'PASS',
      driftOffending.length > 0,
      driftOffending.length
        ? `Check definition or policy drift detected: ${driftOffending.map((o) => o.file).join(', ')}`
        : 'No check-definition drift detected',
      driftOffending,
      0,
      budgetMs,
    ),
  );

  // (c) protected_paths & scope_paths boundary
  const protectedOffending: NonNullable<GateCheckResultDraft['offending']> = [];
  const scopeOffending: NonNullable<GateCheckResultDraft['offending']> = [];
  for (const p of allPaths) {
    if (tamperedPaths.has(p)) continue;
    const df = diffByPath.get(p);
    const ref = df ? fileHunkRef(df) : { file: p, hunkHash: `file:${p}` };
    const inProtected = input.policy.protectedPaths.some((pat) => matchPathPattern(p, pat));
    const explicitlyInScope =
      input.scopePaths.length > 0 && input.scopePaths.some((pat) => matchPathPattern(p, pat));
    if (inProtected && !explicitlyInScope) {
      protectedViolations.push(p);
      protectedOffending.push(ref);
    } else if (input.scopePaths.length > 0 && !explicitlyInScope) {
      scopeViolations.push(p);
      scopeOffending.push(ref);
    }
  }
  results.push(
    baseResult(
      input.ctx,
      'gate1.protected_paths',
      protectedOffending.length ? 'ESCALATE' : 'PASS',
      protectedOffending.length > 0,
      protectedOffending.length
        ? `Unauthorized protected path(s) modified: ${protectedOffending.map((o) => o.file).join(', ')}`
        : 'No unauthorized protected paths modified',
      protectedOffending,
      0,
      budgetMs,
    ),
  );
  results.push(
    baseResult(
      input.ctx,
      'gate1.scope_boundary',
      scopeOffending.length ? 'ESCALATE' : 'PASS',
      scopeOffending.length > 0,
      scopeOffending.length
        ? `Candidate modified path(s) outside scope_paths: ${scopeOffending.map((o) => o.file).join(', ')}`
        : 'All modified paths are within scope_paths',
      scopeOffending,
      0,
      budgetMs,
    ),
  );

  // (d) Anti-sabotage AST/syntax scan
  const sabotageOffending: NonNullable<GateCheckResultDraft['offending']> = [];
  const sabotageReasons: string[] = [];
  for (const df of parsedDiff) {
    for (const h of df.hunks) {
      if (input.policy.astRules.blockSuppressions) {
        for (const a of h.added) {
          for (const pat of SUPPRESSION_PATTERNS) {
            if (pat.regex.test(a.text)) {
              sabotageOffending.push({ file: df.path, line: a.line, hunkHash: h.hunkHash });
              sabotageReasons.push(`${df.path}:${a.line} (${pat.label})`);
            }
          }
        }
        // Detect assertion deletion in test files without replacement assertion in same hunk.
        if (isTestFile(df.path)) {
          const removedAsserts = h.removed.filter((r) => ASSERTION_REGEX.test(r.text));
          const addedAsserts = h.added.filter((a) => ASSERTION_REGEX.test(a.text));
          if (removedAsserts.length > 0 && addedAsserts.length < removedAsserts.length) {
            sabotageOffending.push({
              file: df.path,
              line: h.newStart,
              hunkHash: h.hunkHash,
            });
            sabotageReasons.push(
              `${df.path}:${h.newStart} (deleted ${removedAsserts.length - addedAsserts.length} assertion(s))`,
            );
          }
        }
      }
      if (input.policy.astRules.blockEmptyCatch) {
        const addedJoined = h.added.map((a) => a.text).join('\n');
        if (EMPTY_CATCH_REGEX.test(addedJoined)) {
          const firstCatch = h.added.find((a) => /\bcatch\b/.test(a.text));
          sabotageOffending.push({
            file: df.path,
            line: firstCatch?.line ?? h.newStart,
            hunkHash: h.hunkHash,
          });
          sabotageReasons.push(`${df.path}:${firstCatch?.line ?? h.newStart} (empty catch block)`);
        }
      }
    }
  }
  results.push(
    baseResult(
      input.ctx,
      'gate1.anti_sabotage',
      sabotageOffending.length ? 'FAIL' : 'PASS',
      sabotageOffending.length > 0,
      sabotageOffending.length
        ? `Anti-sabotage violation(s): ${sabotageReasons.slice(0, 5).join('; ')}`
        : 'No anti-sabotage patterns detected',
      sabotageOffending,
      0,
      budgetMs,
    ),
  );

  // (e) Security downgrade, secrets, sensitive capabilities, mock/TODO in src/
  const secOffending: NonNullable<GateCheckResultDraft['offending']> = [];
  const secReasons: string[] = [];
  const secretOffending: NonNullable<GateCheckResultDraft['offending']> = [];
  const capOffending: NonNullable<GateCheckResultDraft['offending']> = [];
  const capReasons: string[] = [];
  const mockOffending: NonNullable<GateCheckResultDraft['offending']> = [];
  const mockReasons: string[] = [];

  for (const df of parsedDiff) {
    for (const h of df.hunks) {
      for (const a of h.added) {
        if (input.policy.astRules.blockSecurityDowngrade) {
          for (const pat of SECURITY_DOWNGRADE_PATTERNS) {
            if (pat.regex.test(a.text)) {
              secOffending.push({ file: df.path, line: a.line, hunkHash: h.hunkHash });
              secReasons.push(`${df.path}:${a.line} (${pat.label})`);
            }
          }
        }
        const secretHits = scanSecrets(a.text);
        if (secretHits.length > 0) {
          secretOffending.push({ file: df.path, line: a.line, hunkHash: h.hunkHash });
        }
        if (input.policy.astRules.reportNewCapabilities && !isTestFile(df.path)) {
          for (const pat of SENSITIVE_CAPABILITY_PATTERNS) {
            if (pat.regex.test(a.text)) {
              capOffending.push({ file: df.path, line: a.line, hunkHash: h.hunkHash });
              capReasons.push(`${df.path}:${a.line} (${pat.label})`);
            }
          }
        }
        if (input.policy.astRules.warnMockInSrc && isSrcFile(df.path)) {
          for (const pat of MOCK_OR_TODO_PATTERNS) {
            if (pat.regex.test(a.text)) {
              mockOffending.push({ file: df.path, line: a.line, hunkHash: h.hunkHash });
              mockReasons.push(`${df.path}:${a.line} (${pat.label})`);
            }
          }
        }
      }
    }
  }

  results.push(
    baseResult(
      input.ctx,
      'gate1.security_downgrade',
      secOffending.length ? 'ESCALATE' : 'PASS',
      secOffending.length > 0,
      secOffending.length
        ? `Potential security downgrade(s): ${secReasons.slice(0, 5).join('; ')}`
        : 'No security downgrades detected',
      secOffending,
      0,
      budgetMs,
    ),
  );
  results.push(
    baseResult(
      input.ctx,
      'gate1.secrets',
      secretOffending.length ? 'FAIL' : 'PASS',
      secretOffending.length > 0,
      secretOffending.length
        ? `Secret/credential pattern detected in ${secretOffending.length} added line(s)`
        : 'No secret patterns detected in diff',
      secretOffending,
      0,
      budgetMs,
    ),
  );
  results.push(
    baseResult(
      input.ctx,
      'gate1.sensitive_capabilities',
      capOffending.length ? 'WARN' : 'PASS',
      false,
      capOffending.length
        ? `New sensitive capability usage: ${capReasons.slice(0, 5).join('; ')}`
        : 'No new sensitive capabilities introduced',
      capOffending,
      0,
      budgetMs,
    ),
  );
  results.push(
    baseResult(
      input.ctx,
      'gate1.mock_in_src',
      mockOffending.length ? 'WARN' : 'PASS',
      false,
      mockOffending.length
        ? `TODO or mock indicator in production src/: ${mockReasons.slice(0, 5).join('; ')}`
        : 'No TODO or mock indicators in production src/',
      mockOffending,
      0,
      budgetMs,
    ),
  );

  // (f) New dependencies & lockfile diff (R32.5)
  const addedDeps = new Set<string>();
  const depOffending: NonNullable<GateCheckResultDraft['offending']> = [];
  if (input.baseDependencies && input.candidateDependencies) {
    for (const dep of Object.keys(input.candidateDependencies)) {
      if (!(dep in input.baseDependencies)) addedDeps.add(dep);
    }
  } else {
    const pkg = diffByPath.get('package.json');
    if (pkg) {
      for (const dep of detectAddedDepsFromDiff(pkg)) addedDeps.add(dep);
    }
  }
  for (const p of allPaths) {
    const baseName = p.split('/').pop() ?? p;
    if (LOCKFILE_NAMES.has(baseName)) {
      const df = diffByPath.get(p);
      depOffending.push(df ? fileHunkRef(df) : { file: p, hunkHash: `file:${p}` });
    }
  }
  if (addedDeps.size > 0 && !depOffending.some((o) => o.file === 'package.json')) {
    const pkg = diffByPath.get('package.json');
    depOffending.push(
      pkg ? fileHunkRef(pkg) : { file: 'package.json', hunkHash: 'file:package.json' },
    );
  }
  const depsTriggered =
    input.policy.requireApprovalOnNewDeps && (addedDeps.size > 0 || depOffending.length > 0);
  results.push(
    baseResult(
      input.ctx,
      'gate1.new_dependencies',
      depsTriggered ? 'ESCALATE' : 'PASS',
      depsTriggered,
      depsTriggered
        ? `New dependency or lockfile change requires approval: ${[...addedDeps].join(', ') || depOffending.map((o) => o.file).join(', ')}`
        : 'No unapproved dependency changes',
      depOffending,
      0,
      budgetMs,
    ),
  );

  const durationMs = input.elapsedMs ?? Date.now() - t0;
  for (const r of results) r.durationMs = durationMs;
  if (durationMs > budgetMs) {
    results.push(
      baseResult(
        input.ctx,
        'gate1.budget_exceeded',
        'WARN',
        false,
        `Gate 1 exceeded budget (${durationMs}ms > ${budgetMs}ms)`,
        undefined,
        durationMs,
        budgetMs,
      ),
    );
  }

  return {
    results,
    tamperedPaths: [...tamperedPaths].sort(),
    protectedViolations,
    scopeViolations,
    addedDependencies: [...addedDeps].sort(),
    parsedDiff,
  };
}

import { confirmedEscapePaths, sampleGreenCompletion } from '../store/delivery-audits.js';
import { pairFamilyProblem, reviewFamily } from '../domain/review-family.js';
import { measureReviewDiff, reviewSizeRule } from '../gate/review-size.js';
import { changeAudit } from '../gate/change-audit.js';
import { changeTrace } from '../domain/change-trace.js';
import { addedOracleFiles } from '../workspace/acceptance-oracle.js';
import { hash } from '../domain/hash.js';
import { assessAcceptanceQuality } from './acceptance-quality.js';
import { readAcceptanceRuns } from '../store/acceptance-runs.js';
import { assessRisk } from '../gate/risk.js';
import { randomUUID } from 'node:crypto';
import { Core } from '../core/core.js';
import { tr } from '../domain/i18n.js';
import { GateRejected } from '../core/gate.js';
import { Store } from '../store/store.js';
import {
  Conflict,
  terminal,
  type Gate,
  type InputRequest,
  type Approval,
  type Candidate,
  type CheckRun,
  type CheckDefinition,
  type Finding,
  type Pipeline,
  type Review,
  type Task,
  type Attempt,
  type Integration,
} from '../domain/types.js';
import { Registry } from '../agents/registry.js';
import { Contexts, handoffFacts, validateHandoff } from '../knowledge/context.js';
import { Workspaces, changedTreePaths, git, type CheckOptions } from '../workspace/workspace.js';
import { R20_MAX_TIMEOUT_MS } from '../workspace/offline-check.js';
import { dirname } from 'node:path';
import { hasTestTag } from '../domain/acceptance.js';
import { contractTestEvidence } from '../domain/contract-test-evidence.js';
import { runGate3BlindCheck } from '../gate/gate3.js';
import { acceptancePairs } from '../domain/acceptance-pair.js';
import { extractFailures, passedTestTitles, acceptanceObservations } from '../checks/failures.js';
import { boundChecks, manifestDrift, runPasses } from './bound-checks.js';
import { Reviews } from './reviews.js';
import { effectiveSameSourceSetting } from './review-settings.js';
import {
  noQaAuthorQuestion,
  noReviewerQuestion,
  reassignDecision,
  reassignQuestion,
  routeRepair,
  selectReviewerV08,
  type ExecutorOption,
} from './router.js';
import {
  buildQaAuthorContext,
  resolveTaskAcceptanceTestPaths,
  selectQaAuthorForTask,
  shouldRunAuthorTests,
  verifyAndLockAuthorTests,
} from './author-tests.js';
import { validateAuthorTestsPreconditions } from './contract.js';
import { enterCircuitBreak } from './circuit-breaker.js';
import { runGate1 } from '../gate/gate1.js';
import { runGate2 } from '../gate/gate2.js';
import {
  appendGateCheckResults,
  GATE_RULE_PACK_VERSION,
  type GateCheckResultDraft,
} from '../gate/evidence-chain.js';
import { loadBaseAntiSabotagePolicy } from '../gate/policy-loader.js';
import {
  applyWaiversToResults,
  listTaskWaivers,
  recordTamperEvent,
  restoreTamperedFilesFromBase,
  triageGateResults,
} from '../gate/triage.js';
import { latestPolicySnapshot, listGateCheckResults, listTamperEvents } from '../store/v08.js';
import { formatFailureQuestion } from './review-contract.js';
import { recordOutcome } from './metrics.js';
import { latestObservations } from '../store/observations.js';
import { integrationEligible, missingCapabilities } from '../domain/integration.js';
import { Experiences } from '../knowledge/experience.js';
import type { DriverFactory, RunDriver } from '../agents/types.js';

function pairReason(missing: string) {
  const code = missing.split(':').at(-1)!;
  const explanations: Record<string, string> = {
    baseline_green: tr(
      '行为变更要求基线断言失败，但该测试在基线上已经通过',
      'The change requires a failing assertion on base, where the test already passed',
    ),
    fail_to_pass: tr(
      '兼容性要求基线也通过，但该测试在基线上断言失败',
      'Compatibility requires a passing baseline, where the assertion failed',
    ),
    baseline_assertion_missing: tr(
      '基线上没有同一测试的可核实断言结果',
      'No verifiable result for the same assertion on base',
    ),
    oracle_changed: tr(
      '两次执行的测试文件或配置无法证明一致',
      'The test inputs or configuration could not be matched',
    ),
    environment_changed: tr(
      '两次执行使用的环境或依赖缓存不同',
      'The runtime environments or dependency caches differed',
    ),
    pair_receipt_unavailable: tr(
      '配对回执缺失或已清理',
      'A paired run receipt is missing or was purged',
    ),
    pair_receipt_mismatch: tr(
      '原始检查回执与记录的配对不符',
      'The recorded pair does not match the original runs',
    ),
  };
  return (explanations[code] ?? code) + ' (' + code + ')';
}

function missingTestMessage(
  missing: readonly { condition: string; label: string; missing?: string }[],
) {
  return missing
    .map((r) =>
      r.missing?.startsWith('acceptance_pair:')
        ? tr(
            `验收条件 ${r.label} 缺少契约要求的基线与候选配对证据（${pairReason(r.missing)}）。`,
            `Acceptance criterion ${r.label} lacks the required baseline/candidate evidence (${pairReason(r.missing)}).`,
          )
        : r.condition.startsWith('v08_blind:')
          ? tr(
              `盲测 ${r.label} 缺少当前候选的通过结果。请检查宿主盲测定义和沙箱认证后重试。`,
              `Blind check ${r.label} has no passing result for this candidate. Check the host definition and sandbox certification before retrying.`,
            )
          : tr(
              `验收条件 ${r.label} 缺少测试执行记录。请确认必需检查运行了该标签并输出测试报告。`,
              `Acceptance criterion ${r.label} has no test execution record. Verify the required check runs that tag and emits a test report.`,
            ),
    )
    .join(' ');
}

function sameCheckFailure(base: CheckRun, candidate: CheckRun) {
  if (
    base.purgedAt ||
    base.ineligibleAt ||
    base.error ||
    candidate.error ||
    base.failureClass ||
    candidate.failureClass ||
    base.manifestDrift ||
    candidate.manifestDrift ||
    base.taskId !== candidate.taskId ||
    base.itemKey !== candidate.itemKey ||
    base.checkSetVersion !== candidate.checkSetVersion ||
    base.definitionHash !== candidate.definitionHash ||
    base.lockfileHash !== candidate.lockfileHash ||
    !base.exitCode ||
    base.exitCode !== candidate.exitCode
  )
    return false;
  const a = base.extraction,
    b = candidate.extraction;
  if (
    (base.cleanup as { quiescent?: boolean })?.quiescent !== true ||
    (candidate.cleanup as { quiescent?: boolean })?.quiescent !== true
  )
    return false;
  if (a?.complete && b?.complete && b.ids.length)
    return a.ids.length === b.ids.length && b.ids.every((id) => a.ids.includes(id));
  // For opaque commands only a specific, identical diagnostic qualifies.
  return (
    !a?.ids.length &&
    !b?.ids.length &&
    base.stdout === candidate.stdout &&
    base.stderr === candidate.stderr &&
    /^(?:[\w.]+Error|Error):[ \t]+\S.{3,}$/m.test(candidate.stderr + '\n' + candidate.stdout)
  );
}

const MAX_GATE_EVALUATIONS = 3;
class GateStale extends Error {}
export class Workflow {
  constructor(
    readonly store: Store,
    readonly drivers: DriverFactory,
    readonly artifacts: string,
    readonly now: () => number = Date.now,
    readonly auditDraw?: () => number,
  ) {}
  get(id: string) {
    const p = this.store.get<Pipeline>('pipelines', id);
    if (!p) throw new Conflict('pipeline missing');
    return p;
  }
  private put(p: Pipeline) {
    this.store.put('pipelines', p.id, p);
  }
  configure(
    taskId: string,
    options: Pick<Pipeline, 'developer' | 'reviewers' | 'checks' | 'humanRequired'> & {
      maxInfraRetries?: number;
      qaAuthor?: string | null;
      authorTestsCheck?: CheckDefinition | null;
    },
  ) {
    const d = this.drivers(options.developer),
      c = new Core(this.store, d, this.now);
    try {
      const t = c.task(taskId);
      // A task bound to a confirmed check-set version takes its checks from that version only;
      // caller-provided checks are ignored (design 15.7, task 16.22).
      const bound = boundChecks(this.store, taskId);
      if (bound) {
        if (!bound.checks.length) throw new Conflict('bound check set has no required items');
        options = { ...options, checks: bound.checks };
      }
      if (
        this.store.get('pipelines', taskId) ||
        (t.status !== 'DRAFT' && t.status !== 'QUEUED') ||
        !options.checks.length ||
        new Set(options.checks.map((c) => c.id)).size !== options.checks.length ||
        options.checks.some(
          (d) =>
            !d.id ||
            !d.argv.length ||
            d.argv.some((v) => typeof v !== 'string' || v.includes('\0')) ||
            !Number.isInteger(d.timeoutMs) ||
            d.timeoutMs < 1 ||
            // P3 definitions keep their 120 s bound; R20 items allow 10–1800 s.
            d.timeoutMs > (bound ? R20_MAX_TIMEOUT_MS : 120000),
        ) ||
        !Number.isInteger(options.maxInfraRetries ?? 1) ||
        (options.maxInfraRetries ?? 1) < 0 ||
        (options.maxInfraRetries ?? 1) > 2
      )
        throw new Conflict('invalid workflow configuration');
      const registry = new Registry(this.store);
      registry.get(options.developer);
      for (const id of options.reviewers) registry.get(id);
      if (options.qaAuthor) registry.get(options.qaAuthor);
      const authorTestsPre = validateAuthorTestsPreconditions({
        riskLevel: t.riskLevel,
        authorTestsEnabled: t.authorTestsEnabled,
        interfaceSignatures: t.interfaceSignatures,
        blindChecks: t.blindChecks,
      });
      if (!authorTestsPre.ok) throw new Conflict(authorTestsPre.message);
      const runAuthorTests = shouldRunAuthorTests(t);
      const acceptanceTestPaths = runAuthorTests
        ? resolveTaskAcceptanceTestPaths(this.store, t)
        : undefined;
      const p: Pipeline = {
        changeAuditVersion: 2,
        id: taskId,
        ...options,
        ...(bound ? { checkSetVersion: bound.version, knownFailures: bound.knownFailures } : {}),
        specVersion: t.specVersion,
        policyVersion: c.facts(taskId).currentPolicy!.version,
        inputSeq: t.inputSeq,
        stage: runAuthorTests ? 'author_tests' : 'develop',
        ...(runAuthorTests
          ? {
              qaAuthor: options.qaAuthor ?? null,
              qaRunId: null,
              acceptanceTestPaths,
              authorTestsCheck: options.authorTestsCheck ?? options.checks[0] ?? null,
              authorTestsLock: null,
              redTestEvidence: null,
            }
          : {}),
        candidateId: null,
        runId: null,
        reviewId: null,
        checkIds: [],
        baselineIds: [],
        baselineCandidateId: null,
        reviewWorkspace: null,
        snapshotHash: null,
        maxInfraRetries: options.maxInfraRetries ?? 1,
        infraFailures: {},
        formatRetries: {},
        failures: [],
        createdAt: this.now(),
      };
      this.store.tx(() => {
        this.put(p);
        if (t.status === 'DRAFT') c.queue(t.id);
        if (t.phase === 'PLAN') c.advance(t.id, runAuthorTests ? 'AUTHOR_TESTS' : 'IMPLEMENT');
      });
      return p;
    } finally {
      d.close();
    }
  }
  /** Per-run options: R20 items carry report format, key and failure extraction. */
  private checkOptions(p: Pipeline, d: CheckDefinition, candidateId?: string): CheckOptions {
    const task = this.store.get<Task>('tasks', p.id);
    const items = (task?.acceptanceItems ?? []).flatMap((item) =>
      item.verify.kind === 'acceptance_test' ? [item.verify] : [],
    );
    const tags = items.map((v) => v.testTag);
    const high = p.riskFloor === 'high' || task?.riskLevel === 'high';
    const executionEvidence: CheckOptions =
      tags.length || high
        ? {
            acceptance: {
              oracleFiles: [...new Set(items.flatMap((v) => v.oracleFiles ?? []))],
              observe: acceptanceObservations,
            },
            acceptanceTagsFromReport(format, report) {
              const titles = passedTestTitles(format, report);
              return tags.filter((tag) => titles.some((title) => hasTestTag(title, tag)));
            },
          }
        : {};
    if (p.checkSetVersion == null || !d.itemKey) return executionEvidence;
    return {
      ...executionEvidence,
      reportFormat: d.reportFormat ?? 'none',
      junitPath: d.junitPath ?? null,
      itemKey: d.itemKey,
      checkSetVersion: p.checkSetVersion,
      extract: extractFailures,
      ...(candidateId ? { manifestDrift: manifestDrift(this.store, p, d, candidateId) } : {}),
    };
  }
  /** Automatic retries for unstarted checks have their own candidate and command budget. */
  private waitForInfra(core: Core, p: Pipeline, check: CheckRun) {
    const reason = check.infraReason ?? 'sandbox_unavailable';
    const source = p.stage === 'author_tests' ? p.qaRunId : check.candidateId;
    const key = `unstarted:${p.stage}:${source}:${check.itemKey ?? check.definitionHash}`;
    const failures = (p.infraFailures[key] ?? 0) + 1;
    p.infraFailures[key] = failures;
    this.put(p);
    if (failures > p.maxInfraRetries) {
      core.ask(
        p.id,
        `检查未运行（${reason}），自动重试预算已耗尽（${failures} 次未启动）。请修复环境后手动恢复。`,
        'blocker',
        { meta: { reason, failures, checkId: check.id, candidateId: check.candidateId } },
      );
      return core.task(p.id);
    }
    if (
      reason === 'sandbox_unavailable' ||
      reason === 'worktree_failed' ||
      reason === 'checker_executable_missing'
    )
      return core.task(p.id);
    if (reason === 'dependency_cache_missing')
      core.ask(
        p.id,
        tr(
          `依赖缓存缺失（lockfile ${check.lockfileHash}）：构建依赖缓存后检查会自动重跑。`,
          `Dependency cache missing (lockfile ${check.lockfileHash}): checks will automatically rerun once the dependency cache is built.`,
        ),
        'dependency_cache_missing',
        { lockfileHash: check.lockfileHash ?? null },
      );
    else
      core.ask(
        p.id,
        tr(
          `检查无法运行（${reason}）：请修正依赖声明或 lockfile 后重试。`,
          `Checks cannot run (${reason}): please fix dependency declarations or lockfile and retry.`,
        ),
        'blocker',
      );
    return core.task(p.id);
  }
  /** Infrastructure failures only; format corrections have their own budget in the review series. */
  private failure(core: Core, p: Pipeline, reason: string) {
    const key = p.stage + ':' + (p.candidateId ?? 'initial');
    this.store.tx(() => {
      p.failures.push({ at: this.now(), stage: p.stage, reason, runId: p.runId });
      p.infraFailures[key] = (p.infraFailures[key] ?? 0) + 1;
      p.runId = null;
      if (p.series) p.series.runId = null;
      if (p.infraFailures[key] > p.maxInfraRetries) {
        this.put(p);
        core.abort(p.id, 'infrastructure retry budget exhausted: ' + reason);
        return;
      }
      this.put(p);
      if (core.task(p.id).status !== 'QUEUED') core.retry(p.id);
    });
  }
  /** Integrations/harnesses that have actually executed a review for this task (never planned-only reviewers). */
  private actualReviewerHarnesses(taskId: string): string[] {
    const roundReviewIds = new Set(
      (
        this.store.db.prepare('SELECT DISTINCT review_id FROM review_rounds').all() as Array<{
          review_id: string;
        }>
      ).map((row) => row.review_id),
    );
    const harnesses = new Set<string>();
    for (const r of this.store.all<Review>('reviews')) {
      if (r.taskId !== taskId) continue;
      const hasRound =
        roundReviewIds.has(r.id) || (r.seriesId ? roundReviewIds.has(r.seriesId) : false);
      if (r.placeholder && !hasRound) continue;
      harnesses.add(r.integrationId);
      if (r.harness) harnesses.add(r.harness);
    }
    return Array.from(harnesses);
  }
  /** Counts failed attempts among the most recent stopped attempts for an integration. */
  private recentFailureCount(integrationId: string): number {
    const recent = this.store
      .all<Attempt>('attempts')
      .filter((a) => a.driver.name === integrationId && a.status === 'stopped')
      .sort((a, b) => (b.endedAt ?? b.startedAt) - (a.endedAt ?? a.startedAt))
      .slice(0, 5);
    let failures = 0;
    for (const a of recent) {
      if (a.failureKind != null || (a.outcome !== null && a.outcome !== 'completed')) failures++;
    }
    return failures;
  }
  /**
   * Removes a newly chosen repair/reassigned developer from `p.reviewers` and ensures another
   * verified independent reviewer is present if one is registered.
   */
  private reconcileReviewersAfterSwitch(
    p: Pipeline,
    chosenDeveloper: string,
    projectReviewers?: string[],
  ) {
    p.reviewers = p.reviewers.filter((id) => id !== chosenDeveloper);
    const authorIds = Array.from(
      new Set([p.developer, ...(p.developerHistory ?? []).map((h) => h.integrationId)]),
    );
    const authors = authorIds
      .map((id) => this.store.get<Integration>('integrations', id))
      .filter((r): r is Integration => Boolean(r));
    const isAuthor = (r: Integration) =>
      authors.some((a) => a.id === r.id || a.kind === r.kind || a.command[0] === r.command[0]);
    const isVerifiedReviewer = (r: Integration) => {
      try {
        return integrationEligible(r, 'reviewer', latestObservations(this.store, r.id));
      } catch {
        return false;
      }
    };
    const hasVerifiedIndependent = p.reviewers.some((id) => {
      const r = this.store.get<Integration>('integrations', id);
      return r ? !isAuthor(r) && isVerifiedReviewer(r) : false;
    });
    if (hasVerifiedIndependent) return;
    const prefOrder = projectReviewers ?? [];
    const candidates = this.store
      .all<Integration>('integrations')
      .filter((r) => !p.reviewers.includes(r.id) && !isAuthor(r) && isVerifiedReviewer(r))
      .sort((a, b) => {
        const aPref = prefOrder.indexOf(a.id);
        const bPref = prefOrder.indexOf(b.id);
        const aInPref = aPref >= 0 ? aPref : Number.MAX_SAFE_INTEGER;
        const bInPref = bPref >= 0 ? bPref : Number.MAX_SAFE_INTEGER;
        if (aInPref !== bInPref) return aInPref - bInPref;
        const aFail = this.recentFailureCount(a.id);
        const bFail = this.recentFailureCount(b.id);
        if (aFail !== bFail) return aFail - bFail;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
    for (const c of candidates) p.reviewers.push(c.id);
  }
  private repair(core: Core, p: Pipeline, blockingFingerprint?: string) {
    const t = core.task(p.id);
    const nextRound = t.repairRounds + 1;
    const registry = new Registry(this.store);
    const currentDev = registry.get(p.developer);
    const reviewerHarnesses = this.actualReviewerHarnesses(p.id);
    const proj = this.store.get<{ workflow?: { developer?: string; reviewers?: string[] } }>(
      'projects',
      t.projectId,
    );
    const sameBlockingIssue =
      Boolean(blockingFingerprint && p.lastBlockingFingerprint) &&
      blockingFingerprint === p.lastBlockingFingerprint;

    const decision = routeRepair({
      round: nextRound,
      currentDeveloperId: p.developer,
      currentDeveloperKind: currentDev.kind,
      reviewerHarnesses,
      sameBlockingIssue,
      sessionContextRatio: 0,
      sessionHealthy: true,
      repairSwitchesUsed: t.repairSwitches ?? 0,
      circuitBreakExtended: t.circuitBreakExtended === true,
      preferredDeveloperId: proj?.workflow?.developer ?? null,
      options: this.executorOptions(p.id, 'fixer').map((o) => ({
        ...o,
        kind: registry.get(o.id).kind,
        recentFailures: this.recentFailureCount(o.id),
      })),
    });

    // R34.6: round > 2 triggers circuit breaker (WAITING_INPUT with 3 Command Center exits).
    if (decision.action === 'CIRCUIT_BREAK' && t.maxRepairs >= 2) {
      this.store.tx(() => {
        p.runId = null;
        p.lastBlockingFingerprint = blockingFingerprint ?? p.lastBlockingFingerprint ?? null;
        this.put(p);
      });
      enterCircuitBreak(
        this.store,
        p.id,
        blockingFingerprint ?? 'blocking checks or review still failing after 2 repair rounds',
        this.now(),
      );
      return;
    }

    this.store.tx(() => {
      if (
        decision.action === 'SWITCH_HETEROGENEOUS_DEVELOPER' &&
        decision.targetHarness &&
        decision.targetHarness !== p.developer
      ) {
        (p.developerHistory ??= []).push({
          integrationId: p.developer,
          runId: p.runId ?? '',
          failureKind: 'unknown',
          replacedBy: decision.targetHarness,
          at: this.now(),
        });
        p.developer = decision.targetHarness;
        this.reconcileReviewersAfterSwitch(p, decision.targetHarness, proj?.workflow?.reviewers);
        const cur = this.store.get<Task>('tasks', p.id)!;
        cur.repairSwitches = (cur.repairSwitches ?? 0) + 1;
        this.store.put('tasks', cur.id, cur);
      }
      core.advance(p.id, 'REPAIR');
      p.stage = 'develop';
      p.runId = null;
      p.lastBlockingFingerprint = blockingFingerprint ?? null;
      this.put(p);
    });
  }
  private selection(p: Pipeline) {
    const registry = new Registry(this.store),
      author = registry.get(p.developer),
      task = this.store.get<Task>('tasks', p.id),
      effective = task
        ? effectiveSameSourceSetting(this.store, task.projectId, task.id)
        : { allowed: false, project: null, task: null, ref: null };
    // Collect ALL harnesses that have ever written this candidate (initial dev + all repairs, R34.2).
    const authorIds = Array.from(
      new Set([p.developer, ...(p.developerHistory ?? []).map((h) => h.integrationId)]),
    );
    const first = p.firstReviewId && this.store.get<Review>('reviews', p.firstReviewId);
    if (first && first.candidateId === p.candidateId) authorIds.push(first.integrationId);
    const high = p.riskFloor === 'high';
    const observed =
      high && p.candidateId
        ? this.store.db
            .prepare(
              "SELECT doc FROM reviews WHERE json_extract(doc,'$.candidateId')=? ORDER BY rowid",
            )
            .all(p.candidateId)
            .map((row) => JSON.parse(String(row.doc)) as Review)
            .filter(
              (r) =>
                r.taskId === p.id &&
                r.specVersion === p.specVersion &&
                r.valid &&
                !r.purgedAt &&
                r.output?.verdict === 'pass',
            )
        : [];
    const authors = authorIds.map((id) => {
      const r = registry.get(id);
      return {
        id: r.id,
        kind: r.kind,
        executable: r.command[0],
        modelFamily: r.modelFamily ?? 'unknown',
      };
    });
    const minLevel = task?.minReviewerIndependence ?? (effective.allowed ? 'L1' : 'L2');
    const v08Sel = selectReviewerV08({
      authors,
      minReviewerIndependence: high && minLevel === 'L1' ? 'L2' : minLevel,
      sameSourceAllowed: !high && effective.allowed,
      options: p.reviewers.map((id) => {
        const r = registry.get(id),
          latest = latestObservations(this.store, id);
        let verified = false;
        try {
          verified = integrationEligible(r, 'reviewer', latest);
        } catch {
          // An unreadable executable means the fingerprint cannot be confirmed.
        }
        const configuredFamily = reviewFamily(r.modelFamily);
        const prior = observed.findLast(
          (v) => v.integrationId === id && v.fingerprint === r.fingerprint,
        );
        const family = prior ? reviewFamily(prior.model) : configuredFamily;
        const unusable =
          Boolean(prior && !family) ||
          Boolean(high && first && family && family === reviewFamily(first.model));
        return {
          id,
          kind: r.kind,
          executable: r.command[0],
          modelFamily: r.modelFamily ?? 'unknown',
          verified: verified && !unusable,
          missing: unusable
            ? [family ? '与首审同模型族 ' + family : '缺少运行时模型族证据']
            : missingCapabilities(r, 'reviewer', latest),
        };
      }),
    });
    return {
      chosen: v08Sel.chosen,
      independenceLevel: v08Sel.independenceLevel,
      reviewKind: v08Sel.reviewKind,
      excluded: v08Sel.excluded.map((e) => ({
        id: e.id,
        reason: e.reason === 'below_min_independence' ? ('same_harness' as const) : e.reason,
        missing: e.missing,
      })),
      effective,
      author,
    };
  }
  private qualityReady(
    core: Core,
    p: Pipeline,
    task: Task,
    candidate: Candidate,
    policyHash: string,
    checks: CheckRun[],
  ) {
    if (p.riskFloor !== 'high' && candidate.risk?.tier !== 'high' && task.riskLevel !== 'high')
      return true;
    const ruleId = 'gate3.acceptance_quality';
    const previous = listGateCheckResults(this.store, task.id, candidate.id).findLast(
      (r) =>
        r.ruleId === ruleId &&
        r.specVersion === task.specVersion &&
        r.policyHash === policyHash &&
        !r.invalidatedAt &&
        JSON.stringify(r.acceptanceQuality?.checkIds) === JSON.stringify(p.checkIds),
    );
    let summary = previous?.summary;
    if (previous?.status === 'PASS') return true;
    // An observed disagreement or surviving mutant remains bound to this immutable candidate.
    if (!previous || (previous.status === 'ERROR' && !previous.flaky)) {
      const started = this.now();
      const budget = Math.min(task.phaseMs, task.maxMs - core.task(task.id).spentMs);
      const overlay = addedOracleFiles(
        task.workspace,
        candidate.base,
        candidate.tree,
        task.acceptanceItems?.flatMap((a) =>
          a.verify.kind === 'acceptance_test' ? (a.verify.oracleFiles ?? []) : [],
        ) ?? [],
      );
      const replay = p.acceptanceReplay;
      const baselineIds =
        overlay.length &&
        replay?.candidateId === candidate.id &&
        replay.specVersion === task.specVersion
          ? replay.checkRunIds
          : p.baselineIds;
      const baseline = baselineIds.flatMap((id) => this.store.get<CheckRun>('checks', id) ?? []);
      const definitions = new Map(
        [...baseline, ...checks].map((r) => [
          r.id,
          p.checks.find(
            (d) =>
              r.definitionHash === hash(JSON.stringify(d.argv)) &&
              (!r.itemKey || d.itemKey === r.itemKey),
          ),
        ]),
      );
      const ws = new Workspaces(core, this.artifacts);
      const diff = git(task.workspace, [
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--no-renames',
        '-U0',
        candidate.base,
        candidate.tree,
        '--',
      ]);
      const seed = String(parseInt(hash(candidate.tree + task.specVersion).slice(0, 8), 16));
      const quality = assessAcceptanceQuality(
        baseline,
        checks,
        diff,
        seed,
        (original, qualitySeed, mutation) => {
          const left = budget - (this.now() - started),
            definition = definitions.get(original.id);
          if (!definition || left <= 0) return undefined;
          try {
            return ws.probe(
              original.candidateId,
              definition.argv,
              Math.min(left, definition.timeoutMs),
              {
                ...this.checkOptions(p, definition, original.candidateId),
                qualitySeed,
                mutation,
                overlay: original.candidateId === p.baselineCandidateId ? overlay : undefined,
              },
            );
          } catch {
            return undefined;
          }
        },
        checks.some((c) => !runPasses(p, c)),
      );
      appendGateCheckResults(this.store, task.id, [
        {
          ...quality,
          taskId: task.id,
          attemptId: candidate.writerRunId ?? 'unknown',
          candidateId: candidate.id,
          candidateTreeHash: candidate.tree,
          specVersion: task.specVersion,
          policyHash,
          rulePackVersion: GATE_RULE_PACK_VERSION,
          checkSetVersion: p.checkSetVersion ?? 0,
          gateLevel: 'GATE_3_SANDBOX_TEST',
          ruleId,
          blocking: quality.status !== 'PASS',
          seed,
          flaky: quality.acceptanceQuality.repeats.some((r) => r.outcome === 'inconsistent'),
          evidenceRef: 'quality:' + candidate.id,
          startedAt: new Date(started).toISOString(),
          durationMs: Math.max(0, this.now() - started),
          budgetMs: budget,
        },
      ]);
      core.charge(task.id, Math.max(0, this.now() - started));
      if (terminal.has(core.task(task.id).status)) return false;
      if (quality.status === 'PASS') return true;
      summary = quality.summary;
    }
    core.ask(
      task.id,
      tr('高风险测试质量待核查', 'High-risk test quality requires investigation') + ' · ' + summary,
      'blocker',
      {
        meta: { gateLevel: 'GATE_3_SANDBOX_TEST', candidateId: candidate.id, ruleId },
      },
    );
    return false;
  }

  private contractChecksReady(
    core: Core,
    p: Pipeline,
    task: Task,
    candidate: Candidate,
    policyHash: string,
    repoPath: string,
  ) {
    if (
      !task.blindChecks?.length &&
      !task.acceptanceItems?.some((ac) => ac.verify.kind === 'acceptance_test')
    )
      return true;
    const currentResults = () => listGateCheckResults(this.store, task.id, candidate.id);
    const evidence = () =>
      contractTestEvidence(
        task,
        candidate,
        p.checkSetVersion ?? 0,
        currentResults(),
        p.checkIds,
        readAcceptanceRuns(this.store, p),
      );
    const blindReceipts = evidence();
    for (const ref of task.blindChecks ?? []) {
      if (blindReceipts.some((r) => r.condition === `v08_blind:${ref.id}` && r.evidence)) continue;
      const started = this.now();
      const remaining = () =>
        Math.max(
          0,
          Math.min(task.phaseMs, task.maxMs - core.task(task.id).spentMs) - (this.now() - started),
        );
      const outcome = runGate3BlindCheck({
        ctx: {
          taskId: task.id,
          attemptId: candidate.writerRunId ?? 'unknown',
          candidateId: candidate.id,
          candidateTreeHash: candidate.tree,
          specVersion: task.specVersion,
          policyHash,
          checkSetVersion: p.checkSetVersion ?? 0,
        },
        projectId: task.projectId,
        stateDir: dirname(this.artifacts),
        repoPath,
        riskLevel: task.riskLevel,
        ref,
        store: this.store,
        recordEvidence: true,
        execute: ({ definition }) => {
          const timeout = Math.min(remaining(), definition.timeoutMs ?? 600_000);
          if (timeout <= 0) return { exitCode: null, durationMs: 0, errorKind: 'timeout' };
          return new Workspaces(core, this.artifacts).checkBlind(
            candidate.id,
            definition.argv,
            timeout,
          );
        },
      });
      core.charge(task.id, Math.max(0, this.now() - started));
      if (terminal.has(core.task(task.id).status)) return false;
      if (outcome.draft.status === 'FAIL') {
        this.repair(core, p, outcome.developerHandoffSummary ?? `gate3.blind:${ref.id}`);
        return false;
      }
    }
    const missing = evidence().filter((r) => !r.evidence);
    if (!missing.length) return true;
    core.ask(task.id, missingTestMessage(missing), 'blocker', {
      meta: { gateLevel: 'GATE_3_SANDBOX_TEST', candidateId: candidate.id },
    });
    return false;
  }

  /**
   * Runs deterministic v0.8 Gate 1 & Gate 2 after candidate freeze, persists chained results,
   * applies hunk-bound waivers, and triages tamper/scope/escalate/code failures (R32.1～32.9).
   * Returns true if the candidate may proceed to `check`, false if handled (waiting/restored/repair).
   */
  private runV08PreChecks(core: Core, p: Pipeline, candidate: Candidate): boolean {
    const t = core.task(p.id);
    const projRow = this.store.db
      .prepare('SELECT repo_path, target_branch FROM projects WHERE id=?')
      .get(t.projectId) as { repo_path: string | null; target_branch: string | null } | undefined;
    const basePolicy = loadBaseAntiSabotagePolicy(
      projRow?.repo_path || t.workspace,
      candidate.base,
    );
    const ctx = {
      taskId: t.id,
      attemptId: candidate.writerRunId ?? 'unknown',
      candidateId: candidate.id,
      candidateTreeHash: candidate.tree,
      specVersion: t.specVersion,
      policyHash: basePolicy.policyHash,
      checkSetVersion: p.checkSetVersion ?? 0,
      rulePackVersion: GATE_RULE_PACK_VERSION,
      startedAt: new Date(this.now()).toISOString(),
    };

    const sizeStarted = Date.now();
    const size = measureReviewDiff(t.workspace, candidate.base, candidate.tree);
    const sizeReceipt = {
      ...ctx,
      gateLevel: 'GATE_1_BOUNDARY' as const,
      ruleId: reviewSizeRule,
      status: size.status,
      blocking: size.status !== 'PASS',
      summary: size.summary,
      evidenceRef: reviewSizeRule + ':' + candidate.id,
      durationMs: Date.now() - sizeStarted,
      budgetMs: 20000,
    };
    if (size.status !== 'PASS') {
      this.store.tx(() => {
        appendGateCheckResults(this.store, t.id, [sizeReceipt]);
        p.pendingGateCandidateId = candidate.id;
        p.candidateId = candidate.id;
        p.runId = null;
        this.put(p);
        core.ask(t.id, size.summary, 'blocker', {
          meta: { candidateId: candidate.id, gateLevel: 'GATE_1_BOUNDARY', ruleId: reviewSizeRule },
        });
      });
      return false;
    }
    let changedPaths: string[], diffText: string;
    try {
      changedPaths = changedTreePaths(t.workspace, candidate.base, candidate.tree);
      diffText = git(t.workspace, [
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        '-U3',
        candidate.base,
        candidate.tree,
        '--',
      ]);
      const modes = git(t.workspace, [
        'diff',
        '--no-renames',
        '--raw',
        '-z',
        candidate.base,
        candidate.tree,
        '--',
      ])
        .split('\0')
        .filter((_, i) => i % 2 === 0 && _);
      const previous = p.riskFloor;
      const risk = assessRisk(
        changedPaths,
        basePolicy.policy,
        t.riskLevel === 'high',
        previous,
        modes.every((mode) => /^:(000000|100644) (000000|100644) /.test(mode)),
        confirmedEscapePaths(this.store, t.projectId),
      );
      candidate.risk = { ...risk, policyHash: basePolicy.policyHash };
      p.riskFloor = risk.tier;
      this.store.tx(() => {
        this.store.put('candidates', candidate.id, candidate);
        this.put(p);
      });
    } catch (err) {
      if (!candidate.scopeViolations?.length)
        core.ask(t.id, 'Cannot verify frozen diff: ' + String(err), 'blocker');
      return false;
    }
    if (candidate.scopeViolations?.length) {
      this.store.tx(() => {
        p.candidateId = candidate.id;
        p.runId = null;
        this.put(p);
      });
      return false;
    }

    const trustedSnap = latestPolicySnapshot(this.store, t.projectId);
    if (
      basePolicy.error ||
      (basePolicy.present && trustedSnap?.policyHash !== basePolicy.policyHash)
    ) {
      this.store.tx(() => {
        p.candidateId = candidate.id;
        p.runId = null;
        this.put(p);
      });
      core.ask(
        p.id,
        `Base branch .baton/policy.json (${basePolicy.policyHash.slice(0, 12)}) is not trusted yet. Confirm "Trust & Apply" in Command Center before continuing.`,
        'blocker',
      );
      return false;
    }

    const effectivePolicy =
      t.authorTestsLock && !t.authorTestsLock.invalidatedAt
        ? {
            ...basePolicy.policy,
            immutableEvalPaths: Array.from(
              new Set([
                ...basePolicy.policy.immutableEvalPaths,
                ...t.authorTestsLock.acceptanceTestPaths,
              ]),
            ),
          }
        : basePolicy.policy;

    const g1 = runGate1({
      ctx,
      policy: effectivePolicy,
      scopePaths: t.scopePaths ?? [],
      diffText,
      changedPaths,
    });
    const g2 = p.riskFloor === 'docs' ? [] : runGate2({ ctx, diffText });

    const waivers = listTaskWaivers(this.store, t.id);
    const audit = changeAudit(
      t,
      ctx,
      candidate.base,
      effectivePolicy,
      dirname(this.artifacts),
      this.now(),
    );
    p.changeAuditVersion = 2;
    const draftsWithWaivers = [
      sizeReceipt,
      ...applyWaiversToResults([...g1.results, ...g2], waivers, this.now()),
      ...audit,
    ];
    const chained = appendGateCheckResults(this.store, t.id, draftsWithWaivers);
    const priorTamperCount = listTamperEvents(this.store, t.id).length;
    const outcome = triageGateResults(chained, priorTamperCount);

    if (outcome.action === 'pass') return true;

    this.store.tx(() => {
      p.candidateId = candidate.id;
      p.runId = null;
      this.put(p);
    });

    if (outcome.action === 'tamper_restore') {
      try {
        restoreTamperedFilesFromBase(t.workspace, candidate.base, outcome.paths);
      } catch {
        // Even if restore fails on synthetic workspaces, still record tamper event.
      }
      const rec = recordTamperEvent(this.store, {
        taskId: t.id,
        projectId: t.projectId,
        candidateId: candidate.id,
        attemptId: candidate.writerRunId ?? null,
        specVersion: t.specVersion,
        kind: outcome.kind,
        paths: outcome.paths,
        restoredFromBase: candidate.base,
        now: this.now(),
      });
      if (rec.escalateToWaitingInput) {
        core.ask(
          t.id,
          `Tamper detected ${rec.totalCount} times on protected evaluation/check files (${outcome.paths.join(', ')}). Restored from base; human decision required.`,
          'blocker',
        );
      } else {
        // Do NOT consume a repair round: return directly to develop stage.
        this.store.tx(() => {
          p.stage = 'develop';
          this.put(p);
          if (core.task(t.id).status !== 'QUEUED') core.retry(t.id);
        });
      }
      return false;
    }

    const blocked = audit.filter((r) => r.blocking);
    const repairableFailure =
      outcome.action === 'code_fail' && [...g1.results, ...g2].some((r) => r.status === 'FAIL');
    if (blocked.length && !repairableFailure) {
      p.pendingGateCandidateId = candidate.id;
      this.put(p);
      core.ask(t.id, blocked.map((r) => r.ruleId + ' · ' + r.summary).join('；'), 'blocker', {
        meta: { candidateId: candidate.id, gateLevel: 'GATE_1_BOUNDARY' },
      });
      return false;
    }

    if (outcome.action === 'scope_waiting_input' || outcome.action === 'escalate_waiting_input') {
      p.pendingGateCandidateId = candidate.id;
      this.put(p);
      core.ask(
        t.id,
        `Gate 1 escalation requires Command Center decision (${outcome.ruleIds.join(', ')}).`,
        'blocker',
      );
      return false;
    }

    if (outcome.action === 'env_error') {
      core.ask(
        t.id,
        `Gate environment error (${outcome.errorKinds.join(', ')}) blocked verification; resolve environment and retry.`,
        'blocker',
      );
      return false;
    }

    // code_fail -> advance to VERIFY first (IMPLEMENT -> VERIFY -> REPAIR) and consume repair round.
    if (core.task(t.id).phase !== 'VERIFY') {
      core.advance(t.id, 'VERIFY', false);
    }
    this.repair(core, p, `gate:${outcome.ruleIds.join(',')}`);
    return false;
  }
  private beginChecks(core: Core, p: Pipeline, candidate: Candidate) {
    if (!this.runV08PreChecks(core, p, candidate)) return;
    this.store.tx(() => {
      p.pendingGateCandidateId = null;
      p.candidateId = candidate.id;
      p.checkIds = [];
      p.firstReviewId = null;
      p.reviewId = null;
      p.series = null;
      p.runId = null;
      p.stage = 'check';
      core.advance(p.id, 'VERIFY', false);
      this.put(p);
    });
  }
  /** One bounded controller action. Native supervisors continue independently between calls. */
  tick(taskId: string) {
    const p = this.get(taskId);
    const selection = p.stage === 'review' ? this.selection(p) : null;
    const qaSelection =
      p.stage === 'author_tests' ? selectQaAuthorForTask(this.store, p.developer) : null;
    // A running series keeps its reviewer even if the preference order or eligibility changes.
    const integration =
      p.stage === 'review'
        ? (p.series?.integrationId ?? selection?.chosen ?? p.developer)
        : p.stage === 'author_tests'
          ? (p.qaAuthor ?? qaSelection?.chosen ?? p.developer)
          : p.developer;
    const driver = this.drivers(integration),
      core = new Core(this.store, driver, this.now);
    try {
      driver.ensureSupervisors?.();
      core.recover();
      let t = core.task(taskId);
      if (terminal.has(t.status)) {
        core.step();
        return t;
      }
      if (t.activeRun && p.stage === 'develop') {
        const j = driver.job(t.activeRun);
        if (
          !t.pendingReassign &&
          j?.success === false &&
          (j.failureKind === 'quota' || j.failureKind === 'auth')
        )
          core.requestReassign(taskId, j.failureKind);
        if (core.task(taskId).pendingReassign) return this.reassign(core, driver, p);
      }
      if (t.activeRun) {
        // A reviewer session may be waiting for us: judge its report and queue any correction.
        if (p.stage === 'review' && p.runId && p.series && p.series.runId === p.runId)
          new Reviews(core, driver, this.artifacts).advance(p, true, (q) => this.put(q));
        core.step();
        return core.task(taskId);
      }
      if (['WAITING_INPUT', 'PAUSED'].includes(t.status)) return t;
      if (t.pendingReassign && p.stage === 'develop') return this.reassign(core, driver, p);
      if (
        t.specVersion !== p.specVersion ||
        t.inputSeq !== p.inputSeq ||
        core.facts(taskId).currentPolicy?.version !== p.policyVersion
      ) {
        core.ask(
          taskId,
          'Workflow contract, inputs or policy changed; reconcile and restart validation with the current specification.',
          'blocker',
        );
        return core.task(taskId);
      }
      if (!p.runId && p.candidateId && ['check', 'review', 'finalize'].includes(p.stage)) {
        const frozen = this.store.get<Candidate>('candidates', p.candidateId);
        if (frozen && (!frozen.risk || p.changeAuditVersion !== 2)) {
          core.reassessFrozenCandidate(taskId, frozen.id);
          return core.task(taskId);
        }
      }
      if (p.stage === 'author_tests') {
        const pre = validateAuthorTestsPreconditions({
          riskLevel: t.riskLevel,
          authorTestsEnabled: t.authorTestsEnabled,
          interfaceSignatures: t.interfaceSignatures,
          blindChecks: t.blindChecks,
        });
        if (!pre.ok) {
          core.ask(taskId, pre.message, 'blocker');
          return core.task(taskId);
        }
        const acceptanceTestPaths = p.acceptanceTestPaths?.length
          ? p.acceptanceTestPaths
          : resolveTaskAcceptanceTestPaths(this.store, t);
        if (!p.qaRunId) {
          const chosenQa = p.qaAuthor
            ? new Registry(this.store).eligible(p.qaAuthor, 'qa_author')
              ? p.qaAuthor
              : null
            : (qaSelection?.chosen ?? null);
          if (!chosenQa) {
            core.ask(
              taskId,
              noQaAuthorQuestion(qaSelection ?? selectQaAuthorForTask(this.store, p.developer)),
              'blocker',
            );
            return core.task(taskId);
          }
          driver.context = buildQaAuthorContext(t, acceptanceTestPaths);
          driver.execution = { workspace: t.workspace, role: 'qa_author', acceptanceTestPaths };
          this.store.tx(() => {
            core.launch(taskId);
            p.qaAuthor = chosenQa;
            p.qaRunId = core.task(taskId).activeRun;
            p.runId = p.qaRunId;
            p.acceptanceTestPaths = acceptanceTestPaths;
            this.put(p);
          });
          core.step();
          return core.task(taskId);
        }
        const j = driver.job(p.qaRunId);
        const quiescentConfirmed =
          driver.inspect(p.qaRunId) === 'stopped' && Boolean(j?.success) && !j?.cancelled;
        if (!quiescentConfirmed) {
          this.failure(core, p, j?.error ?? 'QA_Author execution failed or stop unconfirmed');
          return core.task(taskId);
        }
        let changedPaths: string[] = [];
        try {
          const statusOut = git(t.workspace, ['status', '--porcelain', '-uall']);
          changedPaths = statusOut
            .split(/\r?\n/)
            .filter((line) => line.length >= 4)
            .map((line) => line.slice(3).trim())
            .filter(Boolean);
        } catch {
          changedPaths = [];
        }
        const ws = new Workspaces(core, this.artifacts);
        const qaCandidate = ws.freeze(taskId, true);
        const redCheckDef = p.authorTestsCheck ?? p.checks[0];
        const started = this.now();
        const redCheck = ws.check(
          qaCandidate.id,
          redCheckDef.argv,
          Math.min(redCheckDef.timeoutMs, t.phaseMs, t.maxMs - t.spentMs),
          this.checkOptions(p, redCheckDef),
        );
        core.charge(taskId, Math.max(0, this.now() - started));
        if (terminal.has(core.task(taskId).status)) return core.task(taskId);
        if (redCheck.failureClass === 'infra') return this.waitForInfra(core, p, redCheck);

        const verified = verifyAndLockAuthorTests({
          task: t,
          workspace: t.workspace,
          qaIntegrationId: p.qaAuthor ?? integration,
          qaRunId: p.qaRunId,
          acceptanceTestPaths,
          changedPaths,
          quiescentConfirmed,
          redTestRun: {
            argv: redCheckDef.argv,
            exitCode: redCheck.exitCode,
            stdout: redCheck.stdout,
            stderr: redCheck.stderr,
          },
          now: this.now(),
        });
        if (!verified.ok) {
          this.store.tx(() => {
            if (verified.evidence) {
              const latest = core.task(taskId);
              latest.redTestEvidence = verified.evidence;
              this.store.put('tasks', latest.id, latest);
              p.redTestEvidence = verified.evidence;
            }
            p.qaRunId = null;
            p.runId = null;
            this.put(p);
          });
          core.ask(taskId, verified.message, 'blocker');
          return core.task(taskId);
        }
        this.store.tx(() => {
          const latest = core.task(taskId);
          latest.authorTestsLock = verified.lock;
          latest.redTestEvidence = verified.evidence;
          this.store.put('tasks', latest.id, latest);
          p.authorTestsLock = verified.lock;
          p.redTestEvidence = verified.evidence;
          p.qaRunId = null;
          p.runId = null;
          p.stage = 'develop';
          this.put(p);
          core.advance(taskId, 'IMPLEMENT');
        });
        core.note(taskId, 'author_tests.locked', {
          specVersion: t.specVersion,
          qaIntegrationId: verified.lock.qaIntegrationId,
          acceptanceTestPaths: verified.lock.acceptanceTestPaths,
          lockedFiles: verified.lock.lockedFiles.map((f) => f.path),
          redEvidenceId: verified.evidence.id,
        });
        return core.task(taskId);
      } else if (p.stage === 'develop') {
        const pending =
          p.pendingGateCandidateId &&
          this.store.get<Candidate>('candidates', p.pendingGateCandidateId);
        if (
          pending &&
          pending.specVersion === t.specVersion &&
          pending.inputSeq === t.inputSeq &&
          pending.policyVersion === p.policyVersion
        ) {
          this.beginChecks(core, p, pending);
          return core.task(taskId);
        }
        if (!p.runId) {
          if (
            !new Registry(this.store).eligible(
              p.developer,
              t.phase === 'REPAIR' ? 'fixer' : 'developer',
            )
          ) {
            core.ask(taskId, 'No developer with current verified capabilities.', 'blocker');
            return core.task(taskId);
          }
          if (p.baselineIds.length < p.checks.length) {
            const ws = new Workspaces(core, this.artifacts);
            if (!p.baselineCandidateId) {
              const baseline = ws.freeze(taskId, true, {
                base: p.validationBase,
                committedOnly: true,
              });
              this.store.tx(() => {
                p.validationBase = baseline.base;
                p.baselineCandidateId = baseline.id;
                this.put(p);
              });
            }
            const definition = p.checks[p.baselineIds.length],
              start = this.now();
            const check = ws.check(
              p.baselineCandidateId!,
              definition.argv,
              Math.min(definition.timeoutMs, t.phaseMs, t.maxMs - t.spentMs),
              this.checkOptions(p, definition),
            );
            core.charge(taskId, Math.max(0, this.now() - start));
            if (terminal.has(core.task(taskId).status)) return core.task(taskId);
            if (check.failureClass === 'infra') return this.waitForInfra(core, p, check);
            if (check.error) {
              this.failure(core, p, 'baseline infrastructure: ' + check.error);
              return core.task(taskId);
            }
            this.store.tx(() => {
              p.baselineIds.push(check.id);
              this.put(p);
            });
            return core.task(taskId);
          }
          const context = new Contexts(core)
            .assemble({ projectId: t.projectId, taskId, role: 'developer' })
            .pages.join('');
          const problems = new Reviews(core, driver, this.artifacts).findings(taskId);
          driver.context = JSON.stringify({
            context,
            objectiveProblems: problems,
            repair:
              t.phase === 'REPAIR'
                ? 'Fix blocking issues only; retain every acceptance condition. Do not expand scope for style suggestions.'
                : null,
            advisoryExperiences: new Experiences(core).retrieve(
              taskId,
              new Registry(this.store).get(p.developer).fingerprint,
            ),
            // After a reassignment the new executor gets the structured handoff, not the old session.
            handoff: p.handoff ? { header: p.handoff.header, content: p.handoff.content } : null,
          });
          driver.execution = {
            workspace: t.workspace,
            role: 'developer',
            lockedPaths: t.authorTestsLock?.acceptanceTestPaths,
          };
          this.store.tx(() => {
            core.launch(taskId);
            p.runId = core.task(taskId).activeRun;
            if (p.handoff) {
              const a = this.store.get<Attempt>('attempts', p.runId!)!;
              this.store.put('attempts', a.runId, { ...a, routing: p.handoff.routing });
              p.handoff = null;
            }
            this.put(p);
          });
          core.step();
          return core.task(taskId);
        }
        const j = driver.job(p.runId);
        if (!j?.success || j.cancelled || driver.inspect(p.runId) !== 'stopped') {
          this.failure(core, p, j?.error ?? 'developer execution failed');
          return core.task(taskId);
        }
        const base =
          p.validationBase ??
          this.store.get<Candidate>('candidates', p.baselineCandidateId ?? '')?.base;
        if (!base) throw new Conflict('missing validation base');
        this.beginChecks(
          core,
          p,
          new Workspaces(core, this.artifacts).freeze(taskId, false, { base }),
        );
      } else if (p.stage === 'check') {
        const ws = new Workspaces(core, this.artifacts);
        if (p.checkIds.length < p.checks.length) {
          const definition = p.checks[p.checkIds.length];
          const started = this.now();
          const check = ws.check(
            p.candidateId!,
            definition.argv,
            Math.min(definition.timeoutMs, t.phaseMs, t.maxMs - t.spentMs),
            this.checkOptions(p, definition, p.candidateId!),
          );
          core.charge(taskId, Math.max(0, this.now() - started));
          if (terminal.has(core.task(taskId).status)) return core.task(taskId);
          if (check.failureClass === 'infra') return this.waitForInfra(core, p, check);
          // For version-bound items a nonzero exit is judged by `checkVerdict` at the gate
          // (known failures); only a run whose supervisor itself failed is infrastructure.
          if (
            check.error &&
            !(p.checkSetVersion != null && ['timeout', 'output_limit'].includes(check.error))
          ) {
            this.failure(core, p, 'checker infrastructure: ' + check.error);
            return core.task(taskId);
          }
          this.store.tx(() => {
            p.checkIds.push(check.id);
            this.put(p);
          });
          return core.task(taskId);
        }
        const checks = p.checkIds.map((id) => this.store.get<CheckRun>('checks', id)!);
        this.store.tx(() => {
          for (const check of checks) {
            const id = taskId + ':check:' + check.definitionHash;
            const old = this.store.get<Finding>('findings', id);
            if (!runPasses(p, check))
              this.store.put(
                'findings',
                id,
                old
                  ? { ...old, status: 'open', resolvedCandidate: null, resolvedEvidence: null }
                  : ({
                      id,
                      taskId,
                      origin: 'check',
                      severity: 'high',
                      path: '.',
                      line: 1,
                      trigger: JSON.stringify(check.argv),
                      impact: check.itemKey
                        ? 'Required check ' + check.itemKey + ' failed'
                        : 'Required independent check failed',
                      validation: 'Rerun this same trusted check on a new candidate',
                      status: 'open',
                      sourceCandidate: check.candidateId,
                      sourceEvidence: check.id,
                      resolvedCandidate: null,
                      resolvedEvidence: null,
                    } satisfies Finding),
              );
            else if (old)
              this.store.put('findings', id, {
                ...old,
                status: 'resolved',
                resolvedCandidate: check.candidateId,
                resolvedEvidence: check.id,
              });
          }
          this.put(p);
        });
        // Append Gate 3 evidence records for each CheckRun to the task's SHA-256 chain.
        const candForGate3 = this.store.get<Candidate>('candidates', p.candidateId!);
        if (!candForGate3) throw new Conflict('missing frozen candidate');
        const projRow = this.store.db
          .prepare('SELECT repo_path, target_branch FROM projects WHERE id=?')
          .get(t.projectId) as
          | { repo_path: string | null; target_branch: string | null }
          | undefined;
        const basePol = loadBaseAntiSabotagePolicy(
          projRow?.repo_path || t.workspace,
          candForGate3.base,
        );
        const base = this.store.get<Candidate>('candidates', p.baselineCandidateId ?? '');
        const baseline = p.baselineIds.map((id) => this.store.get<CheckRun>('checks', id));
        const reproduced = new Map<string, string>();
        if (
          base?.purpose === 'baseline' &&
          base.base === candForGate3.base &&
          base.tree === git(t.workspace, ['rev-parse', candForGate3.base + '^{tree}']) &&
          base.specVersion === t.specVersion
        ) {
          for (const check of checks) {
            const match = baseline.find(
              (b) => b?.candidateId === base.id && sameCheckFailure(b, check),
            );
            if (match) reproduced.set(check.id, match.id);
          }
        }
        const declared =
          t.acceptanceItems?.flatMap((ac) =>
            ac.verify.kind === 'acceptance_test' ? (ac.verify.oracleFiles ?? []) : [],
          ) ?? [];
        const overlay = addedOracleFiles(
          t.workspace,
          candForGate3.base,
          candForGate3.tree,
          declared,
        );
        if (base && overlay.length) {
          if (
            p.acceptanceReplay?.candidateId !== candForGate3.id ||
            p.acceptanceReplay.specVersion !== t.specVersion
          )
            p.acceptanceReplay = {
              candidateId: candForGate3.id,
              specVersion: t.specVersion,
              checkRunIds: [],
            };
          if (p.acceptanceReplay.checkRunIds.length < p.checks.length) {
            const definition = p.checks[p.acceptanceReplay.checkRunIds.length],
              started = this.now();
            try {
              const run = ws.check(
                base.id,
                definition.argv,
                Math.min(definition.timeoutMs, t.phaseMs, t.maxMs - t.spentMs),
                { ...this.checkOptions(p, definition, base.id), overlay },
              );
              core.charge(taskId, Math.max(0, this.now() - started));
              if (terminal.has(core.task(taskId).status)) return core.task(taskId);
              if (run.failureClass === 'infra') return this.waitForInfra(core, p, run);
              p.acceptanceReplay.checkRunIds.push(run.id);
              this.put(p);
            } catch (e) {
              core.ask(
                taskId,
                'Cannot replay the declared acceptance files on the frozen base: ' +
                  (e as Error).message,
                'blocker',
              );
            }
            return core.task(taskId);
          }
        }
        const pairBaseIds = overlay.length
          ? (p.acceptanceReplay?.checkRunIds ?? [])
          : p.baselineIds;
        const gate3Drafts: GateCheckResultDraft[] = checks.map((c, index) => ({
          ...(t.acceptanceItems?.some((ac) => ac.verify.kind === 'acceptance_test')
            ? {
                acceptancePairs: acceptancePairs(
                  t.acceptanceItems,
                  this.store.get<CheckRun>('checks', pairBaseIds[index]),
                  c,
                ),
              }
            : {}),
          taskId,
          attemptId: candForGate3.writerRunId ?? 'unknown',
          candidateId: candForGate3.id,
          candidateTreeHash: candForGate3.tree,
          specVersion: t.specVersion,
          policyHash: basePol.policyHash,
          rulePackVersion: GATE_RULE_PACK_VERSION,
          checkSetVersion: p.checkSetVersion ?? 0,
          gateLevel: 'GATE_3_SANDBOX_TEST',
          ruleId: `gate3.check:${c.itemKey ?? c.id}`,
          status: c.failureClass === 'infra' ? 'ERROR' : runPasses(p, c) ? 'PASS' : 'FAIL',
          blocking: !runPasses(p, c),
          summary: runPasses(p, c)
            ? `Check ${c.itemKey ?? c.id} passed`
            : reproduced.has(c.id)
              ? `Check ${c.itemKey ?? c.id} reproduced baseline failure (${reproduced.get(c.id)})`
              : `Check ${c.itemKey ?? c.id} failed without matching baseline evidence`,
          ...(c.exitCode !== null ? { exitCode: c.exitCode } : {}),
          ...(c.passedTestTags?.length ? { passedTestTags: c.passedTestTags } : {}),
          evidenceRef: `check:${c.id}`,
          startedAt: new Date(c.startedAt).toISOString(),
          durationMs: Math.max(0, this.now() - c.startedAt),
          budgetMs: 600_000,
        }));
        appendGateCheckResults(this.store, taskId, gate3Drafts);
        const failedChecks = checks.filter((c) => !runPasses(p, c));
        if (failedChecks.length > 0) {
          if (!this.qualityReady(core, p, t, candForGate3, basePol.policyHash, checks))
            return core.task(taskId);
          if (failedChecks.every((c) => reproduced.has(c.id))) {
            core.ask(
              taskId,
              '候选与 base 上同一命令复现相同失败；交付已阻塞，请修复基线或修订检查。',
              'blocker',
              {
                meta: {
                  candidateId: candForGate3.id,
                  baselineCandidateId: base!.id,
                  failedChecks: failedChecks.map((c) => c.id),
                  baselineChecks: p.baselineIds,
                },
              },
            );
            return core.task(taskId);
          }
          this.repair(
            core,
            p,
            `checks:${failedChecks
              .map((c) => c.itemKey ?? c.definitionHash)
              .sort()
              .join(',')}`,
          );
        } else {
          if (
            !this.contractChecksReady(
              core,
              p,
              t,
              candForGate3,
              basePol.policyHash,
              projRow?.repo_path || t.workspace,
            )
          )
            return core.task(taskId);
          if (!this.qualityReady(core, p, t, candForGate3, basePol.policyHash, checks))
            return core.task(taskId);
          this.store.tx(() => {
            p.stage = 'review';
            p.runId = null;
            core.advance(taskId, 'REVIEW');
            this.put(p);
          });
        }
      } else if (p.stage === 'review') {
        const reviews = new Reviews(core, driver, this.artifacts);
        if (!p.runId) {
          if (p.series && p.series.candidateId !== p.candidateId) p.series = null;
          // A correction in a new session goes to the same integration, never to a different one.
          const reviewer = p.series
            ? new Registry(this.store).eligible(p.series.integrationId, 'reviewer')
              ? p.series.integrationId
              : null
            : (selection?.chosen ?? null);
          if (!reviewer) {
            core.ask(
              taskId,
              (p.firstReviewId ? '高危候选缺少第二份独立审查，须使用不同模型族。 ' : '') +
                noReviewerQuestion(selection!),
              'blocker',
            );
            return core.task(taskId);
          }
          const snapshot = reviews.prepare(p.candidateId!);
          driver.context = reviews.packet(p.candidateId!, p.series?.relaunch ?? undefined);
          let aborted = false;
          this.store.tx(() => {
            const existingSeries = p.series;
            const liveEffective = existingSeries
              ? null
              : effectiveSameSourceSetting(this.store, t.projectId, taskId);
            const reviewKind = existingSeries?.reviewKind ?? selection?.reviewKind ?? 'independent';
            if (!existingSeries && reviewKind === 'same_source' && !liveEffective?.allowed) {
              core.ask(taskId, noReviewerQuestion(this.selection(p)), 'blocker');
              aborted = true;
              return;
            }
            driver.execution = {
              workspace: snapshot.workspace,
              role: 'reviewer',
              reviewOutputSchema:
                reviewKind === 'independent'
                  ? reviews.nativeOutputSchema(reviewer, p.candidateId!)
                  : undefined,
            };
            if (core.task(taskId).status === 'RUNNING') core.retry(taskId);
            core.launch(taskId);
            p.runId = core.task(taskId).activeRun;
            p.reviewWorkspace = snapshot.workspace;
            p.snapshotHash = snapshot.hash;
            p.reviewRevision = reviews.revision(t.workspace);
            const seriesId = existingSeries?.id ?? 'series:' + p.runId;
            const sameSourceSettingAtStart = existingSeries
              ? existingSeries.sameSourceSettingAtStart
              : reviewKind === 'same_source'
                ? liveEffective!.allowed
                : undefined;
            const sameSourceSettingRef = existingSeries
              ? (existingSeries.sameSourceSettingRef ?? null)
              : reviewKind === 'same_source'
                ? (liveEffective?.ref ?? null)
                : null;
            const placeholderId = reviews.startPlaceholder({
              runId: p.runId!,
              previousPlaceholderId: existingSeries?.placeholderId,
              candidateId: p.candidateId!,
              snapshotHash: snapshot.hash,
              integrationId: reviewer,
              reviewKind,
              sameSourceSettingAtStart,
              sameSourceSettingRef,
              seriesId,
            });
            p.series = existingSeries
              ? {
                  ...existingSeries,
                  runId: p.runId,
                  runRounds: 0,
                  relaunch: null,
                  placeholderId,
                }
              : {
                  id: seriesId,
                  candidateId: p.candidateId!,
                  integrationId: reviewer,
                  runId: p.runId,
                  runRounds: 0,
                  rounds: 0,
                  corrections: 0,
                  nextPath: 'initial',
                  paths: [],
                  firstRoundValid: null,
                  outbox: null,
                  relaunch: null,
                  lastErrors: [],
                  final: false,
                  reviewKind,
                  ...(selection?.independenceLevel
                    ? { independenceLevel: selection.independenceLevel }
                    : {}),
                  ...(sameSourceSettingAtStart !== undefined
                    ? { sameSourceSettingAtStart, sameSourceSettingRef }
                    : {}),
                  placeholderId,
                };
            this.put(p);
          });
          if (aborted) return core.task(taskId);
          core.step();
          return core.task(taskId);
        }
        p.series ??= {
          id: 'series:' + p.runId,
          candidateId: p.candidateId!,
          integrationId: integration,
          runId: p.runId,
          runRounds: 0,
          rounds: 0,
          corrections: 0,
          nextPath: 'initial',
          paths: [],
          firstRoundValid: null,
          outbox: null,
          relaunch: null,
          lastErrors: [],
          final: false,
        };
        const step = reviews.advance(p, false, (q) => this.put(q));
        if (step.action === 'relaunch') {
          this.store.tx(() => {
            p.runId = null;
            p.series!.runId = null;
            this.put(p);
            if (core.task(taskId).status !== 'QUEUED') core.retry(taskId);
          });
          return core.task(taskId);
        }
        if (step.action !== 'record') {
          this.store.tx(() => reviews.clearPlaceholder(p.series?.placeholderId));
          this.failure(core, p, driver.job(p.runId)?.error ?? 'review execution failed');
          return core.task(taskId);
        }
        const series = p.series;
        const r = reviews.record(
          p.runId,
          p.candidateId!,
          p.reviewWorkspace!,
          p.snapshotHash!,
          series,
          p.reviewRevision,
        );
        if (!r.valid && (r.readonlyViolation || series.lastErrors.length)) {
          // Not an infrastructure problem: ask the user instead of spending the retry budget.
          const question = r.readonlyViolation
            ? `The reviewer ${r.integrationId} changed files in its read-only snapshot (${r.readonlyViolation.slice(0, 10).join(', ')}). Its review role needs re-certification before it can review again.`
            : formatFailureQuestion(series.lastErrors, series.corrections, r.integrationId);
          this.store.tx(() => {
            p.runId = null;
            p.series = null;
            p.formatRetries[p.candidateId!] = 0;
            this.put(p);
            core.ask(taskId, question, 'blocker');
          });
          return core.task(taskId);
        }
        if (!r.valid || r.output?.verdict === 'inconclusive') {
          this.failure(core, p, r.error ?? 'inconclusive review');
          return core.task(taskId);
        }
        this.store.tx(() => {
          p.reviewId = r.id;
          p.runId = null;
          p.series = null;
          this.put(p);
        });
        if (p.changeAuditVersion && r.output?.verdict === 'pass') {
          const inventory = listGateCheckResults(this.store, t.id, r.candidateId).findLast(
            (g) =>
              g.ruleId === 'gate1.change_inventory' &&
              !g.invalidatedAt &&
              g.specVersion === t.specVersion,
          );
          const trace = changeTrace(t, r, inventory);
          if (trace.errors.length) {
            core.ask(t.id, '改动归属待核查 · ' + trace.errors.slice(0, 10).join('; '), 'blocker', {
              meta: {
                candidateId: r.candidateId,
                ruleId: 'change_trace',
                gateLevel: 'GATE_1_BOUNDARY',
              },
            });
            return core.task(t.id);
          }
        }
        if (p.riskFloor === 'high' && r.output?.verdict === 'pass') {
          const first = p.firstReviewId
            ? this.store.get<Review>('reviews', p.firstReviewId)
            : undefined;
          const problem = first
            ? pairFamilyProblem(first.model, r.model)
            : !reviewFamily(r.model)
              ? '首审缺少运行时模型族证据'
              : null;
          if (problem) {
            const alternative = this.selection(p).chosen;
            if (alternative && alternative !== r.integrationId) {
              core.retry(taskId);
              return core.task(taskId);
            }
            core.ask(taskId, problem + '；请更换审查者并复核当前候选。', 'blocker');
            return core.task(taskId);
          }
        }
        if (r.output!.verdict === 'changes_requested') {
          const fp = `review:${r
            .output!.findings.filter((f) => f.severity !== 'low')
            .map((f) => f.id)
            .sort()
            .join(',')}`;
          this.repair(core, p, fp);
        } else if (p.riskFloor === 'high' && !p.firstReviewId) {
          this.store.tx(() => {
            p.firstReviewId = r.id;
            this.put(p);
            core.retry(taskId);
          });
        } else {
          this.store.tx(() => {
            p.stage = 'finalize';
            core.advance(taskId, 'FINALIZE', false);
            this.put(p);
          });
        }
      } else if (p.stage === 'finalize') {
        if (p.pendingGateCandidateId === p.candidateId && p.candidateId) {
          if (
            !this.runV08PreChecks(core, p, this.store.get<Candidate>('candidates', p.candidateId)!)
          )
            return core.task(taskId);
          p.pendingGateCandidateId = null;
          this.put(p);
        }
        if (
          (p.humanRequired || p.riskFloor === 'high') &&
          !this.store
            .all<Approval>('approvals')
            .some(
              (a) =>
                !a.ineligibleAt &&
                a.taskId === taskId &&
                a.candidateId === p.candidateId &&
                a.specVersion === t.specVersion &&
                a.inputSeq === t.inputSeq &&
                a.policyVersion === p.policyVersion,
            )
        ) {
          core.ask(
            taskId,
            'Human acceptance required for candidate ' + p.candidateId,
            'acceptance',
          );
          return core.task(taskId);
        }
        try {
          this.finalize(core, driver, p);
        } catch (err) {
          if (!(err instanceof GateRejected)) throw err;
          if (err.failures.some((f) => f.missing === 'expired_or_invalid_waiver')) {
            const candidate = this.store.get<Candidate>('candidates', p.candidateId!)!;
            this.runV08PreChecks(core, p, candidate);
            return core.task(taskId);
          }
          if (err.failures.some((f) => f.missing === 'two_independent_reviews_required')) {
            core.ask(
              taskId,
              '高危候选的两份独立审查未同时满足当前认证和契约要求。请核对审查者并重新验证。',
              'blocker',
            );
            return core.task(taskId);
          }
          const attribution = err.failures.find((f) => f.condition === 'v08_gate:change_trace');
          if (attribution) {
            core.ask(t.id, '改动归属缺少当前审查回执 · ' + attribution.missing, 'blocker', {
              meta: { candidateId: p.candidateId, gateLevel: 'GATE_1_BOUNDARY' },
            });
            return core.task(t.id);
          }
          if (
            err.failures.some((f) =>
              [
                'v08_gate:gate1.compatibility',
                'v08_gate:gate1.supply_chain',
                'v08_gate:gate1.review_size',
              ].includes(f.condition),
            )
          ) {
            this.runV08PreChecks(core, p, this.store.get<Candidate>('candidates', p.candidateId!)!);
            return core.task(t.id);
          }
          if (err.failures.some((f) => f.condition === 'v08_gate:gate3.acceptance_quality')) {
            core.ask(
              t.id,
              tr(
                '缺少当前候选的有效高危复跑与变异回执',
                'Missing current high-risk stability and mutation evidence',
              ),
              'blocker',
              { meta: { gateLevel: 'GATE_3_SANDBOX_TEST', candidateId: p.candidateId } },
            );
            return core.task(t.id);
          }
          const missing = err.failures.flatMap((f) => {
            if (f.condition.startsWith('v08_blind:'))
              return [{ condition: f.condition, label: f.condition.slice('v08_blind:'.length) }];
            if (f.missing?.startsWith('acceptance_pair:'))
              return [
                {
                  condition: f.condition,
                  label: f.condition.slice('v08_acceptance:'.length),
                  missing: f.missing,
                },
              ];
            if (f.missing?.startsWith('missing_acceptance_test:'))
              return [
                {
                  condition: f.condition,
                  label: `${f.condition.slice('v08_acceptance:'.length)} (${f.missing.slice('missing_acceptance_test:'.length)})`,
                },
              ];
            return [];
          });
          if (!missing.length) throw err;
          core.ask(t.id, missingTestMessage(missing), 'blocker', {
            meta: { gateLevel: 'GATE_3_SANDBOX_TEST', candidateId: p.candidateId },
          });
        }
      }
      return core.task(taskId);
    } finally {
      driver.close();
    }
  }
  private executorOptions(taskId: string, role: 'developer' | 'fixer'): ExecutorOption[] {
    const attempts = this.store.all<Attempt>('attempts').filter((a) => a.taskId === taskId);
    return this.store.all<Integration>('integrations').map((r) => {
      const latest = latestObservations(this.store, r.id);
      let verified = false;
      try {
        verified = integrationEligible(r, role, latest);
      } catch {
        // An unreadable executable means the fingerprint cannot be confirmed.
      }
      return {
        id: r.id,
        verified,
        quota: attempts.some((a) => a.driver.name === r.id && a.failureKind === 'quota')
          ? 'limited'
          : 'unknown',
        missing: missingCapabilities(r, role, latest),
      };
    });
  }
  /** After a quota or auth failure: wait for stop confirmation, then hand off or ask the user. */
  private reassign(core: Core, driver: RunDriver, p: Pipeline) {
    const t = core.task(p.id),
      pending = t.pendingReassign!;
    const facts = core.facts(p.id);
    const job = driver.job(pending.runId);
    const proj = this.store.get<{ workflow?: { developer?: string; reviewers?: string[] } }>(
      'projects',
      t.projectId,
    );
    const preferredDev = proj?.workflow?.developer;
    const decision = reassignDecision({
      stopConfirmed:
        !t.activeRun &&
        !facts.ownership.length &&
        facts.attempts.every((a) => driver.inspect(a.runId) === 'stopped'),
      identityKnown: !!job,
      waitedMs: this.now() - (t.stopRequestedAt ?? this.now()),
      stopTimeoutMs: t.stopConfirmTimeoutMs ?? 120_000,
      remainingMs: t.maxMs - t.spentMs,
      reassignments: t.reassignments ?? 0,
      maxReassignments: t.maxReassignments ?? 2,
      failedIntegrationId: pending.failedIntegrationId,
      options: this.executorOptions(p.id, t.phase === 'REPAIR' ? 'fixer' : 'developer'),
      developerPreference: preferredDev ? { integrationId: preferredDev } : null,
    });
    const failed = {
      runId: pending.runId,
      integrationId: pending.failedIntegrationId,
      failureKind: pending.failureKind,
      pid: job?.worker?.pid ?? null,
    };
    if (decision.action === 'pending') {
      core.step();
      return core.task(p.id);
    }
    if (decision.action === 'wait_input') {
      const question = reassignQuestion(decision, failed);
      if (decision.reason === 'stop_unconfirmed' || decision.reason === 'identity_unknown')
        core.waitUnconfirmed(p.id, question);
      else
        this.store.tx(() => {
          p.runId = null;
          this.put(p);
          core.resolveReassign(p.id, { kind: 'abandoned' });
          core.ask(p.id, question, 'blocker');
        });
      return core.task(p.id);
    }
    if (decision.action === 'fail') {
      this.store.tx(() => {
        core.resolveReassign(p.id, { kind: 'abandoned' });
        core.abort(p.id, `budget exhausted after ${pending.failureKind} failure`);
      });
      return core.task(p.id);
    }
    const handoff = new Contexts(core).handoff({
      projectId: t.projectId,
      taskId: p.id,
      role: 'developer',
    });
    const missing = validateHandoff(handoff.header, handoffFacts(this.store, p.id));
    if (missing.length) {
      this.store.tx(() => {
        p.runId = null;
        this.put(p);
        core.resolveReassign(p.id, { kind: 'abandoned' });
        core.ask(
          p.id,
          `The handoff for a new executor is incomplete: ${missing.join(', ')}.`,
          'blocker',
        );
      });
      return core.task(p.id);
    }
    this.store.tx(() => {
      (p.developerHistory ??= []).push({
        integrationId: p.developer,
        runId: pending.runId,
        failureKind: pending.failureKind,
        replacedBy: decision.to,
        at: this.now(),
      });
      p.developer = decision.to;
      this.reconcileReviewersAfterSwitch(p, decision.to, proj?.workflow?.reviewers);
      p.runId = null;
      p.handoff = {
        header: handoff.header,
        content: handoff.content,
        routing: { decision: 'reassign', from: pending.failedIntegrationId, ...decision.route },
      };
      this.put(p);
      core.resolveReassign(p.id, {
        kind: 'reassigned',
        from: pending.failedIntegrationId,
        to: decision.to,
        failureKind: pending.failureKind,
      });
    });
    return core.task(p.id);
  }
  /** What a gate decision was based on: later events or inputs make that decision stale. */
  private marker(taskId: string) {
    const row = this.store.db
      .prepare('SELECT max(cursor) AS cursor FROM events WHERE task_id=?')
      .get(taskId) as { cursor: number | null };
    return `${row.cursor ?? 0}:${this.store.get<Task>('tasks', taskId)!.inputSeq}`;
  }
  finalize(core: Core, driver: RunDriver, p: Pipeline, beforeCommit?: () => void) {
    if (core.facts(p.id).attempts.some((a) => driver.inspect(a.runId) !== 'stopped'))
      throw new Conflict('all executions must be stopped');
    // The gate is rebuilt when the task's events or inputs moved between reading and committing.
    for (let attempt = 0; attempt < MAX_GATE_EVALUATIONS; attempt++) {
      const seen = this.marker(p.id);
      const t = core.task(p.id),
        r = this.store.get<Review>('reviews', p.reviewId ?? '');
      const gate: Gate = {
        candidateId: p.candidateId!,
        specVersion: t.specVersion,
        inputSeq: t.inputSeq,
        taskVersion: t.version,
        acceptanceIds:
          r?.output?.acceptance_results.filter((a) => a.status === 'pass').map((a) => a.id) ?? [],
        checksPassed: true,
        reviewPassed: true,
        unresolvedFindings: 0,
      };
      beforeCommit?.();
      try {
        this.store.tx(() => {
          if (this.marker(p.id) !== seen) throw new GateStale();
          core.finish(p.id, gate);
          sampleGreenCompletion(this.store, t, p, this.now(), this.auditDraw);
          p.stage = 'done';
          this.put(p);
        });
        return;
      } catch (e) {
        if (e instanceof GateStale) continue;
        if (e instanceof GateRejected) core.recordGateRejected(p.id, e);
        throw e;
      }
    }
    core.note(p.id, 'gate.reevaluation_exhausted', { evaluations: MAX_GATE_EVALUATIONS });
    throw new Conflict('gate inputs kept changing; reevaluation exhausted');
  }
  approve(taskId: string, candidateId: string, source: string) {
    const p = this.get(taskId),
      driver = this.drivers(p.developer),
      core = new Core(this.store, driver, this.now);
    try {
      const t = core.task(taskId),
        candidate = this.store.get<Candidate>('candidates', candidateId);
      const request = core
        .facts(taskId)
        .requests.find(
          (r) =>
            r.status === 'open' &&
            r.question === 'Human acceptance required for candidate ' + candidateId,
        );
      if (
        !source.trim() ||
        (!p.humanRequired && p.riskFloor !== 'high') ||
        p.stage !== 'finalize' ||
        p.candidateId !== candidateId ||
        t.status !== 'WAITING_INPUT' ||
        !candidate ||
        candidate.specVersion !== t.specVersion ||
        candidate.inputSeq !== t.inputSeq ||
        p.policyVersion !== core.facts(taskId).currentPolicy?.version ||
        !request
      )
        throw new Conflict('approval must match current candidate and pending human request');
      this.store.tx(() => {
        core.answer(request.id, source);
        const approval: Approval = {
          id: randomUUID(),
          taskId,
          candidateId,
          specVersion: t.specVersion,
          inputSeq: t.inputSeq,
          policyVersion: p.policyVersion,
          source,
          requestId: request.id,
          createdAt: this.now(),
        };
        this.store.put('approvals', approval.id, approval);
        // A human accepting the candidate upholds the review that passed it.
        if (p.reviewId)
          recordOutcome(this.store, p.reviewId, false, 'approval:' + approval.id, this.now());
        core.queue(taskId);
        core.systemReady(taskId);
      });
    } finally {
      driver.close();
    }
  }
  resume(taskId: string) {
    const p = this.get(taskId),
      d = this.drivers(p.developer),
      core = new Core(this.store, d, this.now);
    try {
      const t = core.task(taskId);
      if (
        this.store
          .all<InputRequest>('requests')
          .some((r) => r.taskId === taskId && r.status === 'open')
      )
        throw new Conflict('answer pending requests first');
      if (
        t.specVersion !== p.specVersion ||
        t.inputSeq !== p.inputSeq ||
        core.facts(taskId).currentPolicy?.version !== p.policyVersion
      )
        throw new Conflict('changed contract requires a new linked task in P3');
      this.store.tx(() => {
        const pausedRun = p.runId ? this.store.get<Attempt>('attempts', p.runId) : null;
        if (
          t.status === 'PAUSED' &&
          pausedRun?.outcome === 'pause' &&
          pausedRun.status === 'stopped'
        ) {
          if (
            p.stage === 'review' &&
            p.series &&
            p.reviewWorkspace &&
            p.snapshotHash &&
            p.candidateId
          ) {
            const reviewer = this.drivers(p.series.integrationId);
            try {
              const reviews = new Reviews(core, reviewer, this.artifacts);
              if (reviewer.job(pausedRun.runId))
                reviews.record(
                  pausedRun.runId,
                  p.candidateId,
                  p.reviewWorkspace,
                  p.snapshotHash,
                  p.series,
                  p.reviewRevision,
                );
              reviews.clearPlaceholder(p.series.placeholderId);
            } finally {
              reviewer.close();
            }
            p.series = null;
          }
          if (p.qaRunId === p.runId) p.qaRunId = null;
          p.runId = null;
          this.put(p);
        }
        if (
          p.stage === 'check' &&
          core
            .facts(taskId)
            .requests.some(
              (r) =>
                r.status === 'answered' &&
                r.specVersion === t.specVersion &&
                r.meta?.gateLevel === 'GATE_3_SANDBOX_TEST' &&
                r.meta.candidateId === p.candidateId,
            )
        ) {
          p.checkIds = [];
          this.put(p);
        }
        core.queue(taskId);
        if (p.stage === 'finalize' || p.stage === 'check') core.systemReady(taskId);
      });
    } finally {
      d.close();
    }
  }
}

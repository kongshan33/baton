import { randomUUID } from 'node:crypto';
import { Core } from '../core/core.js';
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
import { Workspaces, git, type CheckOptions } from '../workspace/workspace.js';
import { R20_MAX_TIMEOUT_MS } from '../workspace/offline-check.js';
import { extractFailures } from '../checks/failures.js';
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
import { latestPolicySnapshot, listTamperEvents } from '../store/v08.js';
import { formatFailureQuestion } from './review-contract.js';
import { recordOutcome } from './metrics.js';
import { latestObservations } from '../store/observations.js';
import { integrationEligible, missingCapabilities } from '../domain/integration.js';
import { Experiences } from '../knowledge/experience.js';
import type { DriverFactory, RunDriver } from '../agents/types.js';

const MAX_GATE_EVALUATIONS = 3;
class GateStale extends Error {}
export class Workflow {
  constructor(
    readonly store: Store,
    readonly drivers: DriverFactory,
    readonly artifacts: string,
    readonly now: () => number = Date.now,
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
    if (p.checkSetVersion == null || !d.itemKey) return {};
    return {
      reportFormat: d.reportFormat ?? 'none',
      junitPath: d.junitPath ?? null,
      itemKey: d.itemKey,
      checkSetVersion: p.checkSetVersion,
      extract: extractFailures,
      ...(candidateId ? { manifestDrift: manifestDrift(this.store, p, d, candidateId) } : {}),
    };
  }
  /**
   * The check command never ran (sandbox or dependency cache). This is not a candidate failure:
   * no repair round, no infraFailures budget. The task waits for the user; a ready cache
   * resolves the request and the same check reruns (R20.24–R20.26).
   */
  private waitForInfra(core: Core, p: Pipeline, check: CheckRun) {
    const reason = check.infraReason ?? 'sandbox_unavailable';
    if (reason === 'dependency_cache_missing')
      core.ask(
        p.id,
        `依赖缓存缺失（lockfile ${check.lockfileHash}）：构建依赖缓存后检查会自动重跑。`,
        'dependency_cache_missing',
        { lockfileHash: check.lockfileHash ?? null },
      );
    else
      core.ask(
        p.id,
        reason === 'sandbox_unavailable'
          ? '断网沙箱不可用（sandbox_unavailable）：检查没有运行。请在 macOS 上确认 sandbox-exec 自检通过后重试。'
          : `检查无法运行（${reason}）：请修正依赖声明或 lockfile 后重试。`,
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
      minReviewerIndependence: minLevel,
      sameSourceAllowed: effective.allowed,
      options: p.reviewers.map((id) => {
        const r = registry.get(id),
          latest = latestObservations(this.store, id);
        let verified = false;
        try {
          verified = integrationEligible(r, 'reviewer', latest);
        } catch {
          // An unreadable executable means the fingerprint cannot be confirmed.
        }
        return {
          id,
          kind: r.kind,
          executable: r.command[0],
          modelFamily: r.modelFamily ?? 'unknown',
          verified,
          missing: missingCapabilities(r, 'reviewer', latest),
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
  /**
   * Runs deterministic v0.8 Gate 1 & Gate 2 after candidate freeze, persists chained results,
   * applies hunk-bound waivers, and triages tamper/scope/escalate/code failures (R32.1～32.9).
   * Returns true if the candidate may proceed to `check`, false if handled (waiting/restored/repair).
   */
  private runV08PreChecks(core: Core, p: Pipeline, candidate: Candidate): boolean {
    const t = core.task(p.id);
    if (candidate.scopeViolations?.length) {
      this.store.tx(() => {
        p.candidateId = candidate.id;
        p.runId = null;
        this.put(p);
      });
      return false;
    }

    const projRow = this.store.db
      .prepare('SELECT repo_path, target_branch FROM projects WHERE id=?')
      .get(t.projectId) as { repo_path: string | null; target_branch: string | null } | undefined;
    const basePolicy = loadBaseAntiSabotagePolicy(
      projRow?.repo_path || t.workspace,
      projRow?.target_branch ?? candidate.base,
    );
    const trustedSnap = latestPolicySnapshot(this.store, t.projectId);
    if (basePolicy.present && trustedSnap?.policyHash !== basePolicy.policyHash) {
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

    let diffText = '';
    let changedPaths: string[] = [];
    try {
      diffText = git(t.workspace, [
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '-U3',
        candidate.base,
        candidate.tree,
        '--',
      ]);
      changedPaths = git(t.workspace, ['diff', '--name-only', candidate.base, candidate.tree])
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
    } catch {
      // Non-git workspace: run gate with empty diff.
    }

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
    const g2 = runGate2({ ctx, diffText });

    const waivers = listTaskWaivers(this.store, t.id);
    const draftsWithWaivers = applyWaiversToResults([...g1.results, ...g2], waivers);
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

    if (outcome.action === 'scope_waiting_input' || outcome.action === 'escalate_waiting_input') {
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
          driver.execution = { workspace: t.workspace, role: 'developer' };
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
              const baseline = ws.freeze(taskId, true);
              this.store.tx(() => {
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
          driver.execution = { workspace: t.workspace, role: 'developer' };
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
        const candidate = new Workspaces(core, this.artifacts).freeze(taskId);
        if (!this.runV08PreChecks(core, p, candidate)) {
          return core.task(taskId);
        }
        this.store.tx(() => {
          p.candidateId = candidate.id;
          p.checkIds = [];
          p.reviewId = null;
          p.runId = null;
          p.stage = 'check';
          core.advance(taskId, 'VERIFY', false);
          this.put(p);
        });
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
        if (candForGate3) {
          const projRow = this.store.db
            .prepare('SELECT repo_path, target_branch FROM projects WHERE id=?')
            .get(t.projectId) as
            | { repo_path: string | null; target_branch: string | null }
            | undefined;
          const basePol = loadBaseAntiSabotagePolicy(
            projRow?.repo_path || t.workspace,
            projRow?.target_branch ?? candForGate3.base,
          );
          const gate3Drafts: GateCheckResultDraft[] = checks.map((c) => ({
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
              : `Check ${c.itemKey ?? c.id} failed`,
            ...(c.exitCode !== null ? { exitCode: c.exitCode } : {}),
            evidenceRef: `check:${c.id}`,
            startedAt: new Date(c.startedAt).toISOString(),
            durationMs: Math.max(0, this.now() - c.startedAt),
            budgetMs: 600_000,
          }));
          appendGateCheckResults(this.store, taskId, gate3Drafts);
        }
        const failedChecks = checks.filter((c) => !runPasses(p, c));
        if (failedChecks.length > 0) {
          this.repair(
            core,
            p,
            `checks:${failedChecks
              .map((c) => c.itemKey ?? c.definitionHash)
              .sort()
              .join(',')}`,
          );
        } else {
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
            core.ask(taskId, noReviewerQuestion(selection!), 'blocker');
            return core.task(taskId);
          }
          const snapshot = reviews.prepare(p.candidateId!);
          driver.context = reviews.packet(p.candidateId!, p.series?.relaunch ?? undefined);
          driver.execution = { workspace: snapshot.workspace, role: 'reviewer' };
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
        if (r.output!.verdict === 'changes_requested') {
          const fp = `review:${r
            .output!.findings.filter((f) => f.severity !== 'low')
            .map((f) => f.id)
            .sort()
            .join(',')}`;
          this.repair(core, p, fp);
        } else {
          this.store.tx(() => {
            p.stage = 'finalize';
            core.advance(taskId, 'FINALIZE', false);
            this.put(p);
          });
        }
      } else if (p.stage === 'finalize') {
        if (
          p.humanRequired &&
          !this.store
            .all<Approval>('approvals')
            .some(
              (a) =>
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
        this.finalize(core, driver, p);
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
        !p.humanRequired ||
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
      core.queue(taskId);
      if (p.stage === 'finalize' || p.stage === 'check') core.systemReady(taskId);
    } finally {
      d.close();
    }
  }
}

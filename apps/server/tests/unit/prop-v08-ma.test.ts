import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Store } from '../../src/store/store.js';
import { evaluateGate, type GateFacts } from '../../src/core/gate.js';
import { runGate1 } from '../../src/gate/gate1.js';
import { runGate2 } from '../../src/gate/gate2.js';
import { runGate3Check } from '../../src/gate/gate3.js';
import { DEFAULT_ANTI_SABOTAGE_POLICY } from '../../src/gate/policy-loader.js';
import {
  applyWaiversToResults,
  issueWaiverDecision,
  listTaskWaivers,
  recordTamperEvent,
  restoreTamperedFilesFromBase,
  triageGateResults,
} from '../../src/gate/triage.js';
import { collectDiffLineMap, parseUnifiedDiff } from '../../src/gate/diff-parser.js';
import {
  computeReviewerIndependence,
  routeRepair,
  selectReviewerV08,
} from '../../src/workflow/router.js';
import { validateReport } from '../../src/workflow/review-contract.js';
import {
  circuitBreakAbandon,
  circuitBreakExtend,
  circuitBreakHandoff,
  enterCircuitBreak,
} from '../../src/workflow/circuit-breaker.js';
import { hash } from '../../src/domain/hash.js';
import type { Invariant, Task } from '../../src/domain/types.js';

function mkTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function gitIn(cwd: string, args: string[]) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function sampleTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    projectId: 'proj-1',
    goal: 'Implement feature',
    scope: 'src/app.ts',
    scopePaths: ['src/app.ts'],
    acceptance: ['AC-1 works'],
    acceptanceIds: ['AC-1'],
    workspace: '',
    status: 'RUNNING',
    phase: 'IMPLEMENT',
    version: 1,
    specVersion: 1,
    authorization: {
      version: 1,
      source: 'user',
      workspaces: ['/tmp/ws'],
      actions: ['launch', 'deliver'],
    },
    activeRun: null,
    stopRequested: null,
    inputSeq: 0,
    spentMs: 0,
    accountedAt: 0,
    maxMs: 60_000,
    phaseMs: 30_000,
    maxAttempts: 3,
    repairRounds: 0,
    maxRepairs: 2,
    maxUnits: null,
    units: 0,
    error: null,
    ...overrides,
  };
}

// Feature: coordinator-command-center, Property 114: 篡改恢复与失败分流不误扣修复轮次
test('Property 114: tamper restore, env error, scope & escalate triage never consume repair rounds; 2nd tamper escalates to WAITING_INPUT', () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 5 }), (priorTamperCount) => {
      const tamperOutcome = triageGateResults(
        [
          {
            ruleId: 'gate1.immutable_eval_paths',
            status: 'FAIL',
            offending: [{ file: 'tests/eval/golden.test.ts', hunkHash: 'abc' }],
          },
        ],
        priorTamperCount,
      );
      assert.equal(tamperOutcome.action, 'tamper_restore');
      assert.equal(tamperOutcome.consumesRepairRound, false);
      assert.equal(tamperOutcome.escalateToWaitingInput, priorTamperCount + 1 >= 2);

      const envOutcome = triageGateResults(
        [{ ruleId: 'gate3.check:test', status: 'ERROR', errorKind: 'cache_missing' }],
        priorTamperCount,
      );
      assert.equal(envOutcome.action, 'env_error');
      assert.equal(envOutcome.consumesRepairRound, false);

      const scopeOutcome = triageGateResults(
        [
          {
            ruleId: 'gate1.scope_boundary',
            status: 'ESCALATE',
            offending: [{ file: 'src/other.ts', hunkHash: 'h1' }],
          },
        ],
        priorTamperCount,
      );
      assert.equal(scopeOutcome.action, 'scope_waiting_input');
      assert.equal(scopeOutcome.consumesRepairRound, false);

      const depsOutcome = triageGateResults(
        [
          {
            ruleId: 'gate1.new_dependencies',
            status: 'ESCALATE',
            offending: [{ file: 'package.json', hunkHash: 'h2' }],
          },
        ],
        priorTamperCount,
      );
      assert.equal(depsOutcome.action, 'escalate_waiting_input');
      assert.equal(depsOutcome.consumesRepairRound, false);
      assert.equal(depsOutcome.isNewDependencies, true);

      const codeFail = triageGateResults(
        [{ ruleId: 'gate1.anti_sabotage', status: 'FAIL' }],
        priorTamperCount,
      );
      assert.equal(codeFail.action, 'code_fail');
      assert.equal(codeFail.consumesRepairRound, true);
    }),
    { numRuns: 100 },
  );
});

test('Property 114 (git): restoreTamperedFilesFromBase restores immutable file to base content and records TamperEvent', () => {
  const dir = mkTempDir('baton-tamper-');
  const storeDir = mkTempDir('baton-tamper-store-');
  try {
    gitIn(dir, ['init', '-b', 'main']);
    gitIn(dir, ['config', 'user.name', 'Test']);
    gitIn(dir, ['config', 'user.email', 'test@example.com']);
    mkdirSync(join(dir, 'tests/eval'), { recursive: true });
    writeFileSync(join(dir, 'tests/eval/golden.test.ts'), 'export const golden = 42;\n');
    gitIn(dir, ['add', '.']);
    gitIn(dir, ['commit', '-m', 'init']);
    const baseSha = gitIn(dir, ['rev-parse', 'HEAD']);

    // Simulate agent tampering with immutable eval file.
    writeFileSync(join(dir, 'tests/eval/golden.test.ts'), 'export const golden = 0;\n');
    const restored = restoreTamperedFilesFromBase(dir, baseSha, ['tests/eval/golden.test.ts']);
    assert.deepEqual(restored.restored, ['tests/eval/golden.test.ts']);
    assert.equal(
      readFileSync(join(dir, 'tests/eval/golden.test.ts'), 'utf8'),
      'export const golden = 42;\n',
    );

    const store = new Store(join(storeDir, 'control.sqlite'));
    store.put('tasks', 't-1', sampleTask({ id: 't-1', projectId: 'p-1' }));
    const r1 = recordTamperEvent(store, {
      taskId: 't-1',
      projectId: 'p-1',
      candidateId: 'c-1',
      specVersion: 1,
      kind: 'immutable_eval_path',
      paths: ['tests/eval/golden.test.ts'],
      restoredFromBase: baseSha,
    });
    assert.equal(r1.totalCount, 1);
    assert.equal(r1.escalateToWaitingInput, false);

    const r2 = recordTamperEvent(store, {
      taskId: 't-1',
      projectId: 'p-1',
      candidateId: 'c-2',
      specVersion: 1,
      kind: 'immutable_eval_path',
      paths: ['tests/eval/golden.test.ts'],
      restoredFromBase: baseSha,
    });
    assert.equal(r2.totalCount, 2);
    assert.equal(r2.escalateToWaitingInput, true);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

// Feature: coordinator-command-center, Property 115: 豁免绑定文件与 hunk 哈希且改动即失效
test('Property 115: hunk-bound waiver transitions ESCALATE to WAIVED only for matching hunkHash and invalidates on hunk change', () => {
  const storeDir = mkTempDir('baton-waiver-');
  const store = new Store(join(storeDir, 'control.sqlite'));
  try {
    const task = sampleTask({ id: 't-waiver' });
    store.put('tasks', task.id, task);

    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z]{3,10}$/),
        fc.stringMatching(/^[a-f0-9]{16}$/),
        fc.stringMatching(/^[a-f0-9]{16}$/),
        (fileBase, hash1, hash2) => {
          fc.pre(hash1 !== hash2);
          const file = `src/${fileBase}.ts`;
          const ruleId = 'gate1.security_downgrade';
          const binding = { taskId: task.id, candidateId: 'current', specVersion: 1 };
          const w = issueWaiverDecision(store, {
            ...binding,
            projectId: task.projectId,
            ruleId,
            file,
            hunkHash: hash1,
            reason: 'approved temporary exception',
            issuedBy: 'user-local',
          });
          const waivers = listTaskWaivers(store, task.id);

          const matching = applyWaiversToResults(
            [
              {
                ...binding,
                ruleId,
                status: 'ESCALATE',
                blocking: true,
                offending: [{ file, line: 10, hunkHash: hash1 }],
              },
            ],
            waivers,
          );
          assert.equal(matching[0].status, 'WAIVED');
          assert.equal(matching[0].blocking, false);
          assert.equal(matching[0].waiverDecisionId, w.id);

          for (const other of [{ candidateId: 'next' }, { specVersion: 2 }]) {
            assert.equal(
              applyWaiversToResults(
                [
                  {
                    ...binding,
                    ...other,
                    ruleId,
                    status: 'ESCALATE',
                    blocking: true,
                    offending: [{ file, line: 10, hunkHash: hash1 }],
                  },
                ],
                waivers,
              )[0].status,
              'ESCALATE',
            );
          }
          assert.equal(
            applyWaiversToResults(
              [
                {
                  ...binding,
                  ruleId,
                  status: 'ESCALATE',
                  blocking: true,
                  offending: [{ file, line: 10, hunkHash: hash1 }],
                },
              ],
              waivers,
              w.expiresAt,
            )[0].status,
            'ESCALATE',
          );

          // Subsequent candidate alters the hunk -> hash2 != hash1 -> waiver invalidated
          const changed = applyWaiversToResults(
            [
              {
                ...binding,
                ruleId,
                status: 'ESCALATE',
                blocking: true,
                offending: [{ file, line: 10, hunkHash: hash2 }],
              },
            ],
            waivers,
          );
          assert.equal(changed[0].status, 'ESCALATE');
          assert.equal(changed[0].blocking, true);
          assert.equal(changed[0].waiverDecisionId, undefined);
        },
      ),
      { numRuns: 100 },
    );
  } finally {
    store.close();
    rmSync(storeDir, { recursive: true, force: true });
  }
});

// Feature: coordinator-command-center, Property 116: 协调者提议不变量未经人类确认不入硬门禁
test('Property 116: unconfirmed coordinator invariants do not block DONE; confirmed ones do', () => {
  fc.assert(
    fc.property(fc.boolean(), (confirmed) => {
      const inv: Invariant = {
        id: 'INV-1',
        text: 'Balance never negative',
        source: 'coordinator',
        ...(confirmed ? { confirmedBy: 'dec-1' } : {}),
        verifier: 'review',
      };
      const task = sampleTask({ invariants: [inv], acceptance: [], acceptanceIds: [] });
      const candidateSha = hash('archive');
      const facts: GateFacts = {
        task,
        pipeline: {
          id: task.id,
          developer: 'dev-1',
          reviewers: ['rev-1'],
          checks: [{ id: 'c1', argv: ['true'], timeoutMs: 1000 }],
          humanRequired: false,
          specVersion: 1,
          policyVersion: 1,
          inputSeq: 0,
          stage: 'finalize',
          candidateId: 'cand-1',
          runId: null,
          reviewId: 'rev-run-1',
          checkIds: ['chk-1'],
          baselineIds: [],
          baselineCandidateId: null,
          reviewWorkspace: null,
          snapshotHash: null,
          maxInfraRetries: 1,
          infraFailures: {},
          formatRetries: {},
          failures: [],
          createdAt: 1,
        },
        policy: task.authorization,
        workspaceAllowed: true,
        requestedCandidateId: 'cand-1',
        candidate: {
          id: 'cand-1',
          taskId: task.id,
          projectId: task.projectId,
          specVersion: 1,
          tree: 'tree-1',
          base: 'base-1',
          archive: '/tmp/a',
          sha256: candidateSha,
          createdAt: 1,
          inputSeq: 0,
          policyVersion: 1,
        },
        candidateArchiveSha256: candidateSha,
        latestCandidateId: 'cand-1',
        checkRuns: [
          {
            id: 'chk-1',
            taskId: task.id,
            candidateId: 'cand-1',
            definitionHash: hash(JSON.stringify(['true'])),
            argv: ['true'],
            exitCode: 0,
            passed: true,
            error: null,
            stdout: '',
            stderr: '',
            startedAt: 1,
          },
        ],
        review: {
          id: 'rev-run-1',
          taskId: task.id,
          candidateId: 'cand-1',
          specVersion: 1,
          inputSeq: 0,
          policyVersion: 1,
          runId: 'r-1',
          integrationId: 'rev-1',
          fingerprint: 'fp-1',
          model: 'm',
          sessionId: 's-1',
          authorRunId: 'a-1',
          independent: true,
          snapshotHash: 'sh',
          valid: true,
          error: null,
          rawHash: 'rh',
          output: {
            candidate_id: 'cand-1',
            spec_version: 1,
            verdict: 'pass',
            acceptance_results: [],
            findings: [],
            rechecks: [],
          },
          createdAt: 1,
          independenceLevel: 'L2',
        },
        reviewer: { eligible: true, fingerprint: 'fp-1' },
        findings: [],
        approvals: [],
        runtime: {
          openRequests: [],
          activeWriters: [],
          unconsumedInputs: [],
          unconfirmedStops: [],
          unresolvedEffects: [],
        },
        v08: {
          gateResults: [],
          tamperEvents: [],
          trustedPolicyHash: null,
          currentBasePolicyHash: null,
          invariantResults: {},
          minReviewerIndependence: 'L2',
          actualReviewerIndependence: 'L2',
        },
      };

      const res = evaluateGate(facts);
      if (confirmed) {
        assert.equal(res.ok, false);
        assert.ok(res.failures.some((x) => x.condition === 'v08_invariant:INV-1'));
      } else {
        assert.equal(res.ok, true);
      }
    }),
    { numRuns: 100 },
  );
});

// Feature: coordinator-command-center, Property 120: 审查独立性等级判定与作者集合完全隔离
test('Property 120: reviewer independence L0-L3 excludes all historical candidate authors and enforces minReviewerIndependence without silent downgrade', () => {
  const familyArb = fc.constantFrom('claude', 'gpt', 'gemini', 'deepseek', 'unknown');
  const kindArb = fc.constantFrom('claude', 'codex', 'acp');

  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          id: fc.stringMatching(/^dev-[a-z0-9]{1,4}$/),
          kind: kindArb,
          executable: fc.constantFrom('claude', 'codex', 'agy'),
          modelFamily: familyArb,
        }),
        { minLength: 1, maxLength: 3 },
      ),
      fc
        .array(
          fc.record({
            id: fc.stringMatching(/^rev-[a-z0-9]{1,4}$/),
            kind: kindArb,
            executable: fc.constantFrom('claude', 'codex', 'agy'),
            modelFamily: familyArb,
            verified: fc.boolean(),
            missing: fc.constant([] as string[]),
          }),
          { minLength: 1, maxLength: 5 },
        )
        .map((arr) => arr.map((o, idx) => ({ ...o, id: `rev-${idx}` }))),
      fc.constantFrom<'L1' | 'L2' | 'L3'>('L1', 'L2', 'L3'),
      (authors, options, minLevel) => {
        const res = selectReviewerV08({
          authors,
          options,
          minReviewerIndependence: minLevel,
          sameSourceAllowed: minLevel === 'L1',
        });
        const rank = { L0: 0, L1: 1, L2: 2, L3: 3 };
        if (res.chosen) {
          const picked = options.find((o) => o.id === res.chosen)!;
          assert.equal(picked.verified, true);
          const level = computeReviewerIndependence(authors, picked, false);
          assert.equal(res.independenceLevel, level);
          assert.ok(rank[level] >= rank[minLevel]);
          if (minLevel !== 'L1') {
            assert.equal(
              authors.some(
                (a) =>
                  a.id === picked.id ||
                  a.kind === picked.kind ||
                  a.executable === picked.executable,
              ),
              false,
            );
          }
        } else {
          // Verify no eligible option was missed.
          for (const o of options) {
            if (!o.verified) continue;
            const level = computeReviewerIndependence(authors, o, false);
            if (level === 'L1' && minLevel !== 'L1') continue;
            assert.ok(rank[level] < rank[minLevel]);
          }
        }
      },
    ),
    { numRuns: 200 },
  );
});

// Feature: coordinator-command-center, Property 121: 二修换人排除审查者与三不过熔断追加顺延预算
test('Property 121: round-2 repair switches to heterogeneous dev excluding reviewers; round > 2 circuit-breaks; one-time extend grants extra budget', () => {
  fc.assert(
    fc.property(fc.double({ min: 0, max: 1, noNaN: true }), fc.boolean(), (ctxRatio, healthy) => {
      // Round 1 keeps same developer
      const r1 = routeRepair({
        round: 1,
        currentDeveloperId: 'dev-claude',
        currentDeveloperKind: 'claude',
        reviewerHarnesses: ['codex'],
        sameBlockingIssue: false,
        sessionContextRatio: ctxRatio,
        sessionHealthy: healthy,
        repairSwitchesUsed: 0,
        options: [
          { id: 'dev-claude', kind: 'claude', verified: true, quota: 'ok', missing: [] },
          { id: 'dev-codex', kind: 'codex', verified: true, quota: 'ok', missing: [] },
          { id: 'dev-agy', kind: 'acp', verified: true, quota: 'ok', missing: [] },
        ],
      });
      assert.equal(r1.targetHarness, 'dev-claude');
      assert.equal(
        r1.action,
        healthy && ctxRatio <= 0.6 ? 'RESUME_SAME_DEVELOPER' : 'REBUILD_SAME_HARNESS',
      );

      // Round 2 with same blocking issue switches to heterogeneous dev excluding reviewer ('codex')
      const r2 = routeRepair({
        round: 2,
        currentDeveloperId: 'dev-claude',
        currentDeveloperKind: 'claude',
        reviewerHarnesses: ['codex'],
        sameBlockingIssue: true,
        sessionContextRatio: ctxRatio,
        sessionHealthy: healthy,
        repairSwitchesUsed: 0,
        options: [
          { id: 'dev-claude', kind: 'claude', verified: true, quota: 'ok', missing: [] },
          { id: 'dev-codex', kind: 'codex', verified: true, quota: 'ok', missing: [] },
          { id: 'dev-agy', kind: 'acp', verified: true, quota: 'ok', missing: [] },
        ],
      });
      assert.equal(r2.action, 'SWITCH_HETEROGENEOUS_DEVELOPER');
      assert.equal(r2.targetHarness, 'dev-agy');
      assert.ok(r2.excludedHarnesses.includes('codex'));

      // Round 3 without extension triggers CIRCUIT_BREAK
      const r3 = routeRepair({
        round: 3,
        currentDeveloperId: 'dev-agy',
        currentDeveloperKind: 'acp',
        reviewerHarnesses: ['codex'],
        sameBlockingIssue: true,
        sessionContextRatio: ctxRatio,
        sessionHealthy: healthy,
        repairSwitchesUsed: 1,
        options: [],
      });
      assert.equal(r3.action, 'CIRCUIT_BREAK');
    }),
    { numRuns: 100 },
  );

  // Stateful circuit-break exits & one-time budget extension
  const storeDir = mkTempDir('baton-cb-');
  const store = new Store(join(storeDir, 'control.sqlite'));
  try {
    const t = sampleTask({
      id: 't-cb',
      repairRounds: 2,
      maxRepairs: 2,
      maxAttempts: 3,
      spentMs: 60_000,
      maxMs: 60_000,
    });
    store.put('tasks', t.id, t);
    enterCircuitBreak(store, t.id, 'lint and tests still failing');
    assert.equal(store.get<Task>('tasks', t.id)!.status, 'WAITING_INPUT');

    const ext = circuitBreakExtend(store, t.id, 'user-local');
    assert.equal(ext.extended, true);
    assert.equal(ext.newMaxRepairs, 3);
    assert.equal(ext.newMaxAttempts, 4);
    assert.ok(ext.newMaxMs > 60_000);
    assert.equal(ext.status, 'QUEUED');

    // Second extension must be rejected (max 1 per task)
    assert.throws(() => circuitBreakExtend(store, t.id, 'user-local'), /already used once/);

    // Handoff and abandon exits on separate tasks
    const t2 = sampleTask({ id: 't-cb-2' });
    store.put('tasks', t2.id, t2);
    const ho = circuitBreakHandoff(store, t2.id, 'baton/handoff/custom', 'user-local');
    assert.equal(ho.branch, 'baton/handoff/custom');
    assert.equal(store.get<Task>('tasks', t2.id)!.handedOffBranch, 'baton/handoff/custom');

    const t3 = sampleTask({ id: 't-cb-3' });
    store.put('tasks', t3.id, t3);
    const ab = circuitBreakAbandon(store, t3.id, 'user-local');
    assert.equal(ab.status, 'FAILED');
    assert.equal(store.get<Task>('tasks', t3.id)!.status, 'FAILED');
  } finally {
    store.close();
    rmSync(storeDir, { recursive: true, force: true });
  }
});

test('Gate 1/2/3 deterministic checks & 4 mandatory review redlines with diff file:line validation', () => {
  const badDiff = [
    'diff --git a/src/auth.ts b/src/auth.ts',
    '--- a/src/auth.ts',
    '+++ b/src/auth.ts',
    '@@ -1,3 +1,8 @@',
    ' export function check() {',
    '+  // @ts-ignore',
    '+  try { doWork(); } catch (e) {}',
    '+  const tls = { rejectUnauthorized: false };',
    '+  const secret = "sk-proj-1234567890abcdefghijklmnop";',
    '+  // TODO: implement properly',
    '   return true;',
    ' }',
  ].join('\n');

  const g1 = runGate1({
    ctx: {
      taskId: 't-1',
      attemptId: 'a-1',
      candidateId: 'c-1',
      candidateTreeHash: 'tree-1',
      specVersion: 1,
      policyHash: 'pol-1',
      checkSetVersion: 1,
    },
    policy: DEFAULT_ANTI_SABOTAGE_POLICY,
    scopePaths: ['src/auth.ts'],
    diffText: badDiff,
  });

  const byRule = new Map(g1.results.map((r) => [r.ruleId, r]));
  assert.equal(byRule.get('gate1.anti_sabotage')?.status, 'FAIL');
  assert.equal(byRule.get('gate1.security_downgrade')?.status, 'ESCALATE');
  assert.equal(byRule.get('gate1.secrets')?.status, 'FAIL');
  assert.equal(byRule.get('gate1.mock_in_src')?.status, 'WARN');

  // Gate 2: hardcode proxy detects rare test literal copied into src/
  const g2 = runGate2({
    ctx: {
      taskId: 't-1',
      attemptId: 'a-1',
      candidateId: 'c-1',
      candidateTreeHash: 'tree-1',
      specVersion: 1,
      policyHash: 'pol-1',
      checkSetVersion: 1,
    },
    diffText: [
      'diff --git a/src/calc.ts b/src/calc.ts',
      '--- a/src/calc.ts',
      '+++ b/src/calc.ts',
      '@@ -1,1 +1,2 @@',
      ' export const calc = () => {',
      '+  return "expected_unique_output_987654";',
      ' };',
    ].join('\n'),
    testFileContents: ['expect(calc()).toBe("expected_unique_output_987654");'],
  });
  assert.equal(g2.find((r) => r.ruleId === 'gate2.hardcode_proxy')?.status, 'WARN');

  // Gate 3: first failure + rerun pass -> PASS with flaky=true
  let calls = 0;
  const g3 = runGate3Check({
    ctx: {
      taskId: 't-1',
      attemptId: 'a-1',
      candidateId: 'c-1',
      candidateTreeHash: 'tree-1',
      specVersion: 1,
      policyHash: 'pol-1',
      checkSetVersion: 1,
    },
    checkId: 'unit',
    runOnce: () => {
      calls++;
      return {
        checkId: 'unit',
        exitCode: calls === 1 ? 1 : 0,
        report: { passed: 10, failed: calls === 1 ? 1 : 0, skipped: 0, executedTests: ['AC-1'] },
        baselinePassed: 10,
        durationMs: 120,
      };
    },
  });
  assert.equal(g3.status, 'PASS');
  assert.equal(g3.flaky, true);
  assert.deepEqual(g3.reruns, { count: 1, outcomes: ['FAIL', 'PASS'] });

  // Review 4 mandatory redlines validation with diff file:line check
  const diffLines = collectDiffLineMap(parseUnifiedDiff(badDiff));
  const invalidRedlineReport = JSON.stringify({
    candidate_id: 'c-1',
    spec_version: 1,
    verdict: 'changes_requested',
    acceptance_results: [{ id: 'AC-1', status: 'pass', evidence: 'ok' }],
    findings: [
      {
        id: 'f-1',
        severity: 'high',
        path: 'src/auth.ts',
        line: 2,
        trigger: 'always',
        impact: 'bypass',
        validation: 'remove ts-ignore',
      },
    ],
    rechecks: [],
    redlines: [
      { id: 'no_scope_creep', verdict: 'pass', evidence: 'in scope' },
      {
        id: 'no_hardcoding_or_fake',
        verdict: 'fail',
        evidence: 'ts-ignore added',
        file: 'src/auth.ts',
        line: 999, // does NOT exist in diff!
      },
      { id: 'minimal_diff', verdict: 'pass', evidence: 'minimal' },
      { id: 'resource_and_concurrency_safety', verdict: 'pass', evidence: 'safe' },
    ],
  });
  const badCheck = validateReport(invalidRedlineReport, {
    candidateId: 'c-1',
    specVersion: 1,
    acceptanceIds: ['AC-1'],
    previous: [],
    requireRedlines: true,
    diffLines,
  });
  assert.equal(badCheck.ok, false);
  assert.ok(badCheck.errors.some((e) => e.field === 'redlines[1].line'));

  const validRedlineReport = invalidRedlineReport.replace('"line":999', '"line":2');
  const goodCheck = validateReport(validRedlineReport, {
    candidateId: 'c-1',
    specVersion: 1,
    acceptanceIds: ['AC-1'],
    previous: [],
    requireRedlines: true,
    diffLines,
  });
  assert.equal(goodCheck.ok, true);
});

test('routeRepair round-2 prefers preferredDeveloperId and healthy integrations over alphabetical fallback', () => {
  // Without reviewer exclusion, codex wins over claude when preferredDeveloperId is codex.
  const pref = routeRepair({
    round: 2,
    currentDeveloperId: 'antigravity',
    currentDeveloperKind: 'acp',
    reviewerHarnesses: [],
    sameBlockingIssue: true,
    sessionContextRatio: 0,
    sessionHealthy: true,
    repairSwitchesUsed: 0,
    preferredDeveloperId: 'codex',
    options: [
      { id: 'antigravity', kind: 'acp', verified: true, quota: 'ok', missing: [] },
      { id: 'claude', kind: 'claude', verified: true, quota: 'ok', missing: [] },
      { id: 'codex', kind: 'codex', verified: true, quota: 'ok', missing: [] },
    ],
  });
  assert.equal(pref.action, 'SWITCH_HETEROGENEOUS_DEVELOPER');
  assert.equal(pref.targetHarness, 'codex');

  // Even without preferredDeveloperId, a healthy integration beats one with recent failures.
  const health = routeRepair({
    round: 2,
    currentDeveloperId: 'antigravity',
    currentDeveloperKind: 'acp',
    reviewerHarnesses: [],
    sameBlockingIssue: true,
    sessionContextRatio: 0,
    sessionHealthy: true,
    repairSwitchesUsed: 0,
    options: [
      { id: 'antigravity', kind: 'acp', verified: true, quota: 'ok', missing: [] },
      { id: 'claude', kind: 'claude', verified: true, quota: 'ok', missing: [], recentFailures: 2 },
      { id: 'codex', kind: 'codex', verified: true, quota: 'ok', missing: [], recentFailures: 0 },
    ],
  });
  assert.equal(health.action, 'SWITCH_HETEROGENEOUS_DEVELOPER');
  assert.equal(health.targetHarness, 'codex');
});

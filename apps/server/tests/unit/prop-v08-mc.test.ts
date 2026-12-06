import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../../src/store/store.js';
import { Core } from '../../src/core/core.js';
import { integrationSignature } from '../../src/domain/integration.js';
import { verifyEvidenceChain } from '../../src/domain/evidence-chain.js';
import { listGateCheckResults } from '../../src/store/v08.js';
import type {
  BlindCheckRef,
  CapabilityObservation,
  Driver,
  Integration,
  Pipeline,
  RiskLevel,
  Task,
} from '../../src/domain/types.js';
import {
  classifyRedTestFailure,
  DEFAULT_ACCEPTANCE_TEST_PATHS,
  partitionDeveloperTests,
  resolveAcceptanceTestPaths,
  verifyLockedAcceptanceTests,
  verifyQaWriteBoundary,
} from '../../src/gate/red-test.js';
import { validateAuthorTestsPreconditions } from '../../src/workflow/contract.js';
import { shouldRunAuthorTests, verifyAndLockAuthorTests } from '../../src/workflow/author-tests.js';
import {
  blindChecksDir,
  checkBlindCheckHardGate,
  collectBlindSecrets,
  evaluateBlindCheckHardGate,
  loadBlindCheck,
  redactBlindCheckFailure,
  registerBlindCheck,
  validateBlindCheckBinding,
  validateBlindCheckRef,
  type BlindCheckCandidateStatus,
  type BlindCheckDefinition,
} from '../../src/checks/blind.js';
import { runGate3BlindChecks } from '../../src/gate/gate3.js';
import { hash } from '../../src/domain/hash.js';

function mkTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeIntegration(
  id: string,
  kind: Integration['kind'] = 'claude',
  version = '2.1.0',
): Integration {
  const base: Omit<Integration, 'fingerprint'> = {
    id,
    kind,
    environment: 'builtin',
    command: [process.execPath],
    version,
    declared: ['execute', 'stop', 'developer', 'qa_author', 'qa_write_scope', 'filesystem_sandbox'],
  };
  return { ...base, fingerprint: integrationSignature(base) };
}

function makeObservation(
  integration: Integration,
  capability: string,
  evidenceLevel: CapabilityObservation['evidenceLevel'],
  result: CapabilityObservation['result'],
  overrides: Partial<CapabilityObservation> = {},
): CapabilityObservation {
  return {
    id: `obs-${integration.id}-${capability}-${Math.random().toString(36).slice(2, 8)}`,
    integrationId: integration.id,
    capability,
    evidenceLevel,
    result,
    harness: integration.kind,
    provider: null,
    model: null,
    harnessVersion: integration.version,
    envFingerprint: integration.fingerprint,
    evidenceRef: 'work/p0/evidence.json',
    observedAt: Date.now(),
    ...overrides,
  };
}

function insertObservation(store: Store, obs: CapabilityObservation): void {
  store.sql(
    `INSERT INTO capability_observations(
      id, integration_id, capability, evidence_level, result,
      harness, provider, model, harness_version, env_fingerprint,
      evidence_ref, observed_at, doc
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    obs.id,
    obs.integrationId,
    obs.capability,
    obs.evidenceLevel,
    obs.result,
    obs.harness,
    obs.provider ?? null,
    obs.model ?? null,
    obs.harnessVersion,
    obs.envFingerprint,
    obs.evidenceRef,
    obs.observedAt,
    JSON.stringify(obs),
  );
}

function makeHighRiskTask(workspace: string, overrides: Partial<Task> = {}): Task {
  return {
    id: 'task-mc',
    projectId: 'proj-mc',
    goal: 'Implement payment ledger invariant',
    scope: 'src/ledger.ts',
    scopePaths: ['src/ledger.ts'],
    acceptance: ['AC-1: debit rejects overdraft'],
    acceptanceIds: ['AC-1'],
    acceptanceItems: [
      {
        id: 'AC-1',
        text: 'debit rejects overdraft',
        verify: { kind: 'acceptance_test', testTag: 'AC-1' },
      },
    ],
    riskLevel: 'high',
    authorTestsEnabled: true,
    interfaceSignatures: ['export function debit(balance: number, amount: number): number;'],
    workspace,
    status: 'RUNNING',
    phase: 'AUTHOR_TESTS',
    version: 1,
    specVersion: 1,
    authorization: {
      version: 1,
      source: 'user',
      workspaces: [workspace],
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

// Feature: coordinator-command-center, Property 122: 高危先红测试锁定范围与契约修订失效
test('Property 122: AUTHOR_TESTS write boundary, assertion-level red verification, lock, and spec_version invalidation', () => {
  const safeSegmentArb = fc.stringMatching(/^[a-z][a-z0-9_-]{1,10}$/);

  // 1. Preconditions: AUTHOR_TESTS requires riskLevel === 'high' and non-empty interfaceSignatures.
  fc.assert(
    fc.property(
      fc.constantFrom<RiskLevel>('standard', 'high'),
      fc.boolean(),
      fc.array(fc.string({ minLength: 0, maxLength: 32 }), { minLength: 0, maxLength: 3 }),
      (riskLevel, authorTestsEnabled, rawSigs) => {
        const hasNonEmptySig = rawSigs.some((s) => s.trim().length > 0);
        const pre = validateAuthorTestsPreconditions({
          riskLevel,
          authorTestsEnabled,
          interfaceSignatures: rawSigs,
        });
        const shouldRun = shouldRunAuthorTests({ riskLevel, authorTestsEnabled });
        assert.equal(shouldRun, riskLevel === 'high' && authorTestsEnabled);

        if (!authorTestsEnabled) {
          assert.equal(pre.ok, true);
        } else if (riskLevel !== 'high') {
          assert.equal(pre.ok, false);
        } else {
          assert.equal(pre.ok, hasNonEmptySig);
        }
      },
    ),
    { numRuns: 100 },
  );

  // 2. Write restriction to acceptanceTestPaths (default & custom) + developer test partitioning.
  fc.assert(
    fc.property(
      fc.option(fc.array(safeSegmentArb, { minLength: 1, maxLength: 2 }), { nil: undefined }),
      fc.array(safeSegmentArb, { minLength: 1, maxLength: 3 }),
      fc.array(safeSegmentArb, { minLength: 0, maxLength: 3 }),
      (customDirs, inNames, outNames) => {
        const acceptanceTestPaths = customDirs
          ? resolveAcceptanceTestPaths({
              acceptanceTestPaths: customDirs.map((d) => `custom_${d}/**`),
            })
          : resolveAcceptanceTestPaths(null);
        if (!customDirs) {
          assert.deepEqual(acceptanceTestPaths, [...DEFAULT_ACCEPTANCE_TEST_PATHS]);
        }

        const basePrefix = customDirs ? `custom_${customDirs[0]}` : 'tests/acceptance';
        const inPaths = [...new Set(inNames)].map((n) => `${basePrefix}/${n}.test.ts`);
        const outPaths = [...new Set(outNames)].map((n) => `src/${n}.ts`);

        const okRes = verifyQaWriteBoundary(inPaths, acceptanceTestPaths);
        assert.equal(okRes.ok, true);
        assert.deepEqual(okRes.violations, []);
        assert.equal(okRes.allowedPaths.length, inPaths.length);

        if (outPaths.length > 0) {
          const badRes = verifyQaWriteBoundary([...inPaths, ...outPaths], acceptanceTestPaths);
          assert.equal(badRes.ok, false);
          assert.deepEqual(badRes.violations.sort(), [...outPaths].sort());
        }

        // Developer may add unit tests outside locked acceptanceTestPaths (not counted as locked red set).
        const devUnitTest = `tests/unit/${inNames[0]}.test.ts`;
        const part = partitionDeveloperTests(
          [inPaths[0], devUnitTest, `src/${inNames[0]}.ts`],
          acceptanceTestPaths,
        );
        assert.deepEqual(part.lockedAcceptanceViolations, [inPaths[0]]);
        assert.deepEqual(part.developerAddedTests, [devUnitTest]);
        assert.deepEqual(part.nonTestPaths, [`src/${inNames[0]}.ts`]);
      },
    ),
    { numRuns: 120 },
  );

  // 3. Assertion-level initial-red vs syntax / module_not_found / import / compile / type / pass / env errors.
  const assertionSamples = [
    'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n1 !== 2',
    'Expected: 42\nReceived: 0',
    'FAIL tests/acceptance/ledger.test.ts\n  expect(result).toBe(100)',
    '  assert.strictEqual(actual, expected)',
    'E   assert debit(10, 20) == -10',
  ];
  const nonAssertionSamples: Array<{ text: string; expectedKind: string }> = [
    { text: 'SyntaxError: Unexpected token }', expectedKind: 'syntax_error' },
    {
      text: 'Error [ERR_MODULE_NOT_FOUND]: Cannot find module ./ledger.js',
      expectedKind: 'module_not_found',
    },
    { text: 'ModuleNotFoundError: No module named ledger', expectedKind: 'module_not_found' },
    {
      text: "SyntaxError: The requested module './ledger.js' does not provide an export named 'debit'",
      expectedKind: 'syntax_error',
    },
    {
      text: "The requested module './ledger.js' does not provide an export named 'debit'",
      expectedKind: 'import_error',
    },
    { text: 'ImportError: cannot import name debit', expectedKind: 'import_error' },
    { text: 'src/ledger.ts(4,5): error TS2307: Cannot find module', expectedKind: 'compile_error' },
    { text: 'ReferenceError: debit is not defined', expectedKind: 'compile_error' },
    { text: 'TypeError: debit is not a function', expectedKind: 'type_error' },
  ];

  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 125 }),
      fc.constantFrom(...assertionSamples),
      fc.constantFrom(...nonAssertionSamples),
      fc.boolean(),
      (exitCode, assertionText, badSample, mixWithAssertion) => {
        // Pure assertion failure with non-zero exit code -> verified.
        const good = classifyRedTestFailure({
          exitCode,
          stdout: assertionText,
          stderr: '',
        });
        assert.equal(good.assertionRedVerified, true);
        assert.equal(good.failureKind, 'assertion_failure');

        // Zero exit code -> rejected even if output contains assertion keywords.
        const passed = classifyRedTestFailure({
          exitCode: 0,
          stdout: assertionText,
          stderr: '',
        });
        assert.equal(passed.assertionRedVerified, false);
        assert.equal(passed.failureKind, 'passed_unexpectedly');

        // Non-assertion error (even if mixed with assertion text) -> rejected.
        const combined = mixWithAssertion ? `${badSample.text}\n${assertionText}` : badSample.text;
        const bad = classifyRedTestFailure({
          exitCode,
          stdout: '',
          stderr: combined,
        });
        assert.equal(bad.assertionRedVerified, false);
        assert.notEqual(bad.failureKind, 'assertion_failure');

        // Environment error -> rejected.
        const envErr = classifyRedTestFailure({
          exitCode,
          stdout: assertionText,
          stderr: '',
          errorKind: 'sandbox',
        });
        assert.equal(envErr.assertionRedVerified, false);
        assert.equal(envErr.failureKind, 'env_error');
      },
    ),
    { numRuns: 100 },
  );

  // 4. End-to-end lock before IMPLEMENT + spec_version increment invalidation of lock, red evidence, and blind results.
  const scratchRoot = mkTempDir('baton-prop122-');
  try {
    fc.assert(
      fc.property(
        safeSegmentArb,
        fc.option(safeSegmentArb, { nil: undefined }),
        fc.integer({ min: 1, max: 4 }),
        fc.boolean(),
        (fileStem, customDir, blindCount, quiescent) => {
          const iterDir = mkdtempSync(join(scratchRoot, 'run-'));
          const ws = join(iterDir, 'ws');
          const stateDir = join(iterDir, 'state');
          mkdirSync(ws, { recursive: true });
          mkdirSync(stateDir, { recursive: true });

          const acceptanceTestPaths = customDir
            ? [`specs_${customDir}/**`]
            : [...DEFAULT_ACCEPTANCE_TEST_PATHS];
          const relTestPath = customDir
            ? `specs_${customDir}/${fileStem}.test.ts`
            : `tests/acceptance/${fileStem}.test.ts`;
          const absTestPath = join(ws, relTestPath);
          mkdirSync(dirname(absTestPath), { recursive: true });
          writeFileSync(
            absTestPath,
            `// AC-1\nimport assert from 'node:assert/strict';\nassert.strictEqual(1, 2);\n`,
            'utf8',
          );

          const task = makeHighRiskTask(ws);
          const verifyRes = verifyAndLockAuthorTests({
            task,
            workspace: ws,
            qaIntegrationId: 'qa-1',
            qaRunId: 'run-qa-1',
            acceptanceTestPaths,
            changedPaths: [relTestPath],
            quiescentConfirmed: quiescent,
            redTestRun: {
              argv: ['node', '--test', relTestPath],
              exitCode: 1,
              stdout: 'AssertionError [ERR_ASSERTION]: 1 !== 2',
              stderr: '',
            },
            now: 1000,
          });

          if (!quiescent) {
            assert.equal(verifyRes.ok, false);
            assert.equal(verifyRes.code, 'stop_unconfirmed');
            // File must NOT be locked read-only when stop-write is unconfirmed.
            assert.notEqual(statSync(absTestPath).mode & 0o777, 0o444);
            return;
          }

          assert.equal(verifyRes.ok, true);
          // Locked read-only (0o444) before IMPLEMENT.
          assert.equal(statSync(absTestPath).mode & 0o777, 0o444);
          assert.equal(verifyLockedAcceptanceTests(ws, verifyRes.lock).ok, true);
          assert.equal(verifyLockedAcceptanceTests(ws, verifyRes.lock, [relTestPath]).ok, false);

          // Persist task, pipeline, certified developer, and blind check results in Store; then revise spec_version.
          const store = new Store(join(stateDir, 'control.sqlite'));
          try {
            const dev = makeIntegration('dev-1', 'claude', '2.1.0');
            store.put('integrations', dev.id, dev);
            insertObservation(
              store,
              makeObservation(dev, 'filesystem_sandbox', 'verified', 'pass'),
            );

            const storedTask: Task = {
              ...task,
              phase: 'IMPLEMENT',
              authorTestsLock: verifyRes.lock,
              redTestEvidence: verifyRes.evidence,
            };
            store.put('tasks', storedTask.id, storedTask);

            const pipeline: Pipeline = {
              id: storedTask.id,
              developer: dev.id,
              reviewers: ['rev-1'],
              checks: [],
              humanRequired: false,
              specVersion: storedTask.specVersion,
              policyVersion: 1,
              inputSeq: 0,
              stage: 'develop',
              candidateId: 'cand-1',
              runId: null,
              reviewId: null,
              checkIds: [],
              baselineIds: [],
              baselineCandidateId: null,
              reviewWorkspace: null,
              snapshotHash: null,
              maxInfraRetries: 1,
              infraFailures: {},
              formatRetries: {},
              failures: [],
              createdAt: 1000,
              authorTestsLock: verifyRes.lock,
              redTestEvidence: verifyRes.evidence,
            };
            store.put('pipelines', pipeline.id, pipeline);

            // Register and run `blindCount` host blind checks at specVersion 1.
            const blindRefs: BlindCheckRef[] = [];
            for (let i = 0; i < blindCount; i++) {
              const reg = registerBlindCheck(
                stateDir,
                storedTask.projectId,
                {
                  id: `blind-${i}`,
                  argv: ['node', '-e', 'process.exit(0)'],
                  cases: [{ category: 'boundary', input: `sec-in-${i}`, expected: `sec-exp-${i}` }],
                },
                { repoPath: ws },
              );
              blindRefs.push(reg.ref);
            }
            const batch = runGate3BlindChecks({
              ctx: {
                taskId: storedTask.id,
                attemptId: 'att-1',
                candidateId: 'cand-1',
                candidateTreeHash: hash('tree-1'),
                specVersion: storedTask.specVersion,
                policyHash: hash('policy-1'),
                checkSetVersion: 1,
              },
              projectId: storedTask.projectId,
              stateDir,
              repoPath: ws,
              riskLevel: 'high',
              refs: blindRefs,
              store,
              candidateDeveloperIds: [dev.id],
              execute: () => ({ exitCode: 0, durationMs: 5 }),
              recordEvidence: true,
              skipFlakyRerun: true,
            });
            assert.equal(batch.allPassed, true);
            assert.equal(batch.recorded.length, blindCount);

            // Increment spec_version via Core.revise -> MUST invalidate lock, red evidence, AND blind results.
            const stubDriver: Driver = {
              identity: { name: 'stub', version: '1.0.0', provider: null, model: null },
              execute: () => {
                throw new Error('unexpected execute');
              },
              query: () => {
                throw new Error('unexpected query');
              },
              inspect: () => {
                throw new Error('unexpected inspect');
              },
            };
            const core = new Core(store, stubDriver, () => 2000);
            core.revise(storedTask.id, `${storedTask.goal} (revised)`);

            const afterTask = store.get<Task>('tasks', storedTask.id)!;
            assert.equal(afterTask.specVersion, 2);
            assert.equal(afterTask.phase, 'AUTHOR_TESTS');
            assert.equal(afterTask.authorTestsLock?.invalidatedBySpecVersion, 2);
            assert.ok(afterTask.authorTestsLock?.invalidatedAt != null);
            assert.equal(afterTask.redTestEvidence?.invalidatedBySpecVersion, 2);
            assert.ok(afterTask.redTestEvidence?.invalidatedAt != null);

            // Locked file was unlocked (0o644) and verifyLockedAcceptanceTests now rejects the invalidated lock.
            assert.equal(statSync(absTestPath).mode & 0o777, 0o644);
            assert.equal(verifyLockedAcceptanceTests(ws, afterTask.authorTestsLock!).ok, false);

            // Pipeline reset back to author_tests stage.
            const afterPipe = store.get<Pipeline>('pipelines', storedTask.id)!;
            assert.equal(afterPipe.stage, 'author_tests');
            assert.equal(afterPipe.specVersion, 2);
            assert.equal(afterPipe.authorTestsLock?.invalidatedBySpecVersion, 2);
            assert.equal(afterPipe.redTestEvidence?.invalidatedBySpecVersion, 2);

            // All prior blind check GateCheckResults invalidated, while evidence chain integrity holds.
            const gateResults = listGateCheckResults(store, storedTask.id);
            assert.equal(gateResults.length, blindCount);
            for (const gr of gateResults) {
              assert.ok(gr.ruleId.startsWith('gate3.blind:'));
              assert.equal(gr.invalidatedBySpecVersion, 2);
              assert.ok(gr.invalidatedAt != null);
            }
            assert.equal(verifyEvidenceChain(gateResults).ok, true);
          } finally {
            store.close();
            // Ensure cleanup can remove any read-only file.
            try {
              chmodSync(absTestPath, 0o644);
            } catch {
              /* ignore */
            }
          }
        },
      ),
      { numRuns: 100 },
    );
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
});

// Feature: coordinator-command-center, Property 123: 盲测沙箱认证硬门槛与失败回传脱敏
test('Property 123: blind-check uncertified-sandbox hard gate, host storage hash check, and zero-leakage redaction', () => {
  // 1. Pure & Store-backed R35.6 hard gate: ANY candidate developer harness lacking verified filesystem_sandbox -> REJECT.
  const obsModeArb = fc.constantFrom<
    | 'verified_pass'
    | 'declared_pass'
    | 'verified_fail'
    | 'verified_inconclusive'
    | 'missing'
    | 'stale_version'
    | 'stale_fingerprint'
  >(
    'verified_pass',
    'declared_pass',
    'verified_fail',
    'verified_inconclusive',
    'missing',
    'stale_version',
    'stale_fingerprint',
  );

  fc.assert(
    fc.property(
      fc.constantFrom<RiskLevel>('standard', 'high'),
      fc.array(obsModeArb, { minLength: 0, maxLength: 5 }),
      (riskLevel, modes) => {
        const candidates: BlindCheckCandidateStatus[] = modes.map((m, idx) => ({
          id: `dev-${idx}`,
          kind: idx % 2 === 0 ? 'claude' : 'codex',
          version: '2.1.0',
          certified: m === 'verified_pass',
          missing: m === 'verified_pass' ? [] : ['filesystem_sandbox'],
        }));
        const pureRes = evaluateBlindCheckHardGate({ riskLevel, candidates });
        const expectedAllowed =
          riskLevel === 'high' && modes.length > 0 && modes.every((m) => m === 'verified_pass');
        assert.equal(pureRes.allowed, expectedAllowed);
        if (!expectedAllowed) {
          assert.ok(pureRes.code);
          assert.ok(pureRes.error && pureRes.error.length > 0);
        }

        // Verify live SQLite Store evaluation matches the same hard-gate invariant.
        const dir = mkTempDir('baton-prop123-gate-');
        try {
          const store = new Store(join(dir, 'control.sqlite'));
          try {
            const devIds: string[] = [];
            for (let i = 0; i < modes.length; i++) {
              const m = modes[i];
              const integ = makeIntegration(`dev-${i}`, i % 2 === 0 ? 'claude' : 'codex', '2.1.0');
              store.put('integrations', integ.id, integ);
              devIds.push(integ.id);

              if (m === 'verified_pass') {
                insertObservation(
                  store,
                  makeObservation(integ, 'filesystem_sandbox', 'verified', 'pass'),
                );
              } else if (m === 'declared_pass') {
                insertObservation(
                  store,
                  makeObservation(integ, 'filesystem_sandbox', 'declared', 'pass'),
                );
              } else if (m === 'verified_fail') {
                insertObservation(
                  store,
                  makeObservation(integ, 'filesystem_sandbox', 'verified', 'fail'),
                );
              } else if (m === 'verified_inconclusive') {
                insertObservation(
                  store,
                  makeObservation(integ, 'filesystem_sandbox', 'verified', 'inconclusive'),
                );
              } else if (m === 'stale_version') {
                insertObservation(
                  store,
                  makeObservation(integ, 'filesystem_sandbox', 'verified', 'pass', {
                    harnessVersion: '1.0.0-old',
                  }),
                );
              } else if (m === 'stale_fingerprint') {
                insertObservation(
                  store,
                  makeObservation(integ, 'filesystem_sandbox', 'verified', 'pass', {
                    envFingerprint: '0'.repeat(64),
                  }),
                );
              }
            }

            const storeRes = checkBlindCheckHardGate(store, {
              projectId: 'proj-mc',
              riskLevel,
              candidateDeveloperIds: devIds.length > 0 ? devIds : undefined,
            });
            assert.equal(storeRes.allowed, expectedAllowed);
            if (riskLevel === 'high' && modes.some((m) => m !== 'verified_pass')) {
              assert.equal(storeRes.code, 'uncertified_developer_sandbox');
              assert.equal(
                storeRes.uncertifiedHarnesses.length,
                modes.filter((m) => m !== 'verified_pass').length,
              );
            }
          } finally {
            store.close();
          }
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    ),
    { numRuns: 100 },
  );

  // 2. Host-external storage, contentHash verification, plaintext ref rejection, and zero-leakage redaction.
  const secretTokenArb = fc.stringMatching(/^[A-Za-z0-9]{10,24}$/).map((s) => `BLIND_SECRET_${s}`);
  const categoryArb = fc.constantFrom(
    'boundary',
    'overflow',
    'idempotency',
    'concurrency',
    'precision',
  );
  const forbiddenKeyArb = fc.constantFrom(
    'argv',
    'command',
    'script',
    'input',
    'inputs',
    'expected',
    'cases',
    'secretLiterals',
  );

  const scratchRoot = mkTempDir('baton-prop123-redaction-');
  try {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[a-z][a-z0-9_-]{2,12}$/),
        fc.array(
          fc.record({
            category: categoryArb,
            input: secretTokenArb,
            expected: secretTokenArb,
          }),
          { minLength: 1, maxLength: 4 },
        ),
        secretTokenArb,
        forbiddenKeyArb,
        fc.boolean(),
        (checkId, cases, extraSecret, forbiddenKey, injectSecretInCategory) => {
          const iterDir = mkdtempSync(join(scratchRoot, 'run-'));
          const repoPath = join(iterDir, 'repo');
          const stateDir = join(iterDir, 'host-state');
          mkdirSync(repoPath, { recursive: true });
          mkdirSync(stateDir, { recursive: true });

          // Host storage inside repoPath MUST fail closed.
          assert.throws(() => blindChecksDir(join(repoPath, '.baton'), 'proj-mc', repoPath));

          const script = `// hidden script ${extraSecret}\nprocess.exit(1);`;
          const def: BlindCheckDefinition = {
            id: checkId,
            argv: ['node', '-e', script],
            script,
            cases,
            secretLiterals: [extraSecret],
            perturbation: { seedPolicy: 'recorded' },
          };

          const reg = registerBlindCheck(stateDir, 'proj-mc', def, { repoPath });
          // Verify host file permissions (0700 dir, 0600 file).
          assert.equal(statSync(dirname(reg.filePath)).mode & 0o777, 0o700);
          assert.equal(statSync(reg.filePath).mode & 0o777, 0o600);
          // Repo-safe ref never includes plaintext secrets.
          assert.deepEqual(Object.keys(reg.ref).sort(), [
            'contentHash',
            'id',
            'perturbation',
            'visibility',
          ]);
          assert.equal(validateBlindCheckRef(reg.ref).ok, true);

          // Any ref carrying forbidden plaintext keys is rejected.
          const poisonedRef = { ...reg.ref, [forbiddenKey]: cases[0].input };
          assert.equal(validateBlindCheckRef(poisonedRef).ok, false);

          // Valid hash loads cleanly; wrong ref hash fails closed with hash_mismatch.
          assert.equal(loadBlindCheck(stateDir, 'proj-mc', reg.ref, { repoPath }).ok, true);
          const wrongHash = reg.ref.contentHash.startsWith('0')
            ? `1${reg.ref.contentHash.slice(1)}`
            : `0${reg.ref.contentHash.slice(1)}`;
          const badLoad = loadBlindCheck(
            stateDir,
            'proj-mc',
            { ...reg.ref, contentHash: wrongHash },
            { repoPath },
          );
          assert.equal(badLoad.ok, false);
          if (!badLoad.ok) assert.equal(badLoad.code, 'hash_mismatch');

          // Hostile stdout/stderr containing ALL blind secrets + filePath.
          const allSecrets = collectBlindSecrets(def);
          const hostileOutput = [
            `Host path: ${reg.filePath}`,
            ...cases.map((c) => `AssertionError: input=${c.input} expected=${c.expected}`),
            `extra=${extraSecret}`,
          ].join('\n');

          const failedCategories = injectSecretInCategory
            ? [`leaked_${cases[0].input}`, cases[0].category]
            : undefined;

          // Direct redaction check.
          const redacted = redactBlindCheckFailure(def, {
            exitCode: 1,
            failedCaseIndices: injectSecretInCategory ? undefined : cases.map((_, i) => i),
            failedCategories,
            stdout: hostileOutput,
            stderr: hostileOutput,
            seed: 'seed-42',
          });
          assert.equal(redacted.status, 'FAIL');
          assert.ok(redacted.failedCount >= 1);

          // Full Gate 3 execution + evidence chain recording + binding validation.
          const store = new Store(join(stateDir, 'control.sqlite'));
          try {
            const dev = makeIntegration('dev-1', 'claude', '2.1.0');
            store.put('integrations', dev.id, dev);
            insertObservation(
              store,
              makeObservation(dev, 'filesystem_sandbox', 'verified', 'pass'),
            );
            store.put(
              'tasks',
              'task-mc-blind',
              makeHighRiskTask(repoPath, { id: 'task-mc-blind' }),
            );

            const bindRes = validateBlindCheckBinding(store, stateDir, {
              projectId: 'proj-mc',
              repoPath,
              riskLevel: 'high',
              blindChecks: [reg.ref],
              candidateDeveloperIds: [dev.id],
            });
            assert.equal(bindRes.valid, true);

            const batch = runGate3BlindChecks({
              ctx: {
                taskId: 'task-mc-blind',
                attemptId: 'att-1',
                candidateId: 'cand-1',
                candidateTreeHash: hash('tree-blind'),
                specVersion: 1,
                policyHash: hash('policy-blind'),
                checkSetVersion: 1,
              },
              projectId: 'proj-mc',
              stateDir,
              repoPath,
              riskLevel: 'high',
              refs: [reg.ref],
              store,
              candidateDeveloperIds: [dev.id],
              execute: () => ({
                exitCode: 1,
                failedCaseIndices: injectSecretInCategory ? undefined : cases.map((_, i) => i),
                failedCategories,
                stdout: hostileOutput,
                stderr: hostileOutput,
                seed: 'seed-42',
                durationMs: 12,
              }),
              recordEvidence: true,
              skipFlakyRerun: true,
            });

            assert.equal(batch.allPassed, false);
            assert.equal(batch.recorded.length, 1);
            const rec = batch.recorded[0];
            assert.equal(rec.ruleId, `gate3.blind:${checkId}`);
            assert.equal(rec.candidateId, 'cand-1');
            assert.equal(rec.specVersion, 1);
            assert.equal(rec.status, 'FAIL');
            assert.equal(verifyEvidenceChain(batch.recorded).ok, true);

            // ZERO leakage guarantee across all developer-facing outputs and persisted summaries.
            const surfaces = [
              redacted.developerSummary,
              batch.outcomes[0].draft.summary,
              batch.outcomes[0].draft.redactedSummary ?? '',
              rec.summary,
              rec.redactedSummary ?? '',
              batch.developerHandoffContext ?? '',
            ];
            for (const surface of surfaces) {
              assert.ok(!surface.includes(reg.filePath), 'leaked host blind-check file path');
              for (const secret of allSecrets) {
                assert.ok(
                  !surface.includes(secret),
                  `leaked blind secret "${secret}" into developer surface: ${surface}`,
                );
              }
            }

            // Tampering the host file on disk MUST fail closed with hash_mismatch.
            const diskObj = JSON.parse(readFileSync(reg.filePath, 'utf8'));
            diskObj.definition.argv = ['node', '-e', 'process.exit(0)'];
            writeFileSync(reg.filePath, JSON.stringify(diskObj), 'utf8');
            const tamperedLoad = loadBlindCheck(stateDir, 'proj-mc', reg.ref, { repoPath });
            assert.equal(tamperedLoad.ok, false);
            if (!tamperedLoad.ok) assert.equal(tamperedLoad.code, 'hash_mismatch');
          } finally {
            store.close();
          }
        },
      ),
      { numRuns: 100 },
    );
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
});

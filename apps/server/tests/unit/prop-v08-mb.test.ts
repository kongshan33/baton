import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Store } from '../../src/store/store.js';
import { evaluateGate, type GateFacts } from '../../src/core/gate.js';
import {
  chainGateCheckResults,
  verifyEvidenceChain,
  type GateCheckResultDraft,
} from '../../src/domain/evidence-chain.js';
import { checkBasePolicyTrust, loadBaseAntiSabotagePolicy } from '../../src/gate/policy-loader.js';
import { appendBatonTrailers, parseBatonTrailers } from '../../src/git/trailers.js';
import { verifyCommitOffline } from '../../src/cli/verify.js';
import { trustBasePolicy } from '../../src/server/policy.js';
import { hash } from '../../src/domain/hash.js';
import type { AcceptanceItem, GateCheckResult, Task } from '../../src/domain/types.js';

function mkTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function gitIn(cwd: string, args: string[]): string {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function makeBaseGateFacts(
  acceptanceItems: AcceptanceItem[],
  v08Overrides: Partial<NonNullable<GateFacts['v08']>> = {},
): GateFacts {
  const candidateSha = hash('archive-mb');
  const task: Task = {
    id: 'task-mb',
    projectId: 'proj-mb',
    goal: 'Deliver feature',
    scope: 'src/app.ts',
    scopePaths: ['src/app.ts'],
    acceptance: acceptanceItems.map((a) => a.text),
    acceptanceIds: acceptanceItems.map((a) => a.id),
    acceptanceItems,
    workspace: '',
    status: 'RUNNING',
    phase: 'FINALIZE',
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
  };
  return {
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
      reviewId: 'rev-1',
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
      id: 'rev-1',
      taskId: task.id,
      candidateId: 'cand-1',
      specVersion: 1,
      inputSeq: 0,
      policyVersion: 1,
      runId: 'r-1',
      integrationId: 'rev-int-1',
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
        acceptance_results: acceptanceItems.map((a) => ({
          id: a.id,
          status: 'pass' as const,
          evidence: 'verified',
        })),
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
      trustedPolicyHash: 'pol-hash-1',
      currentBasePolicyHash: 'pol-hash-1',
      minReviewerIndependence: 'L2',
      actualReviewerIndependence: 'L2',
      ...v08Overrides,
    },
  };
}

// Feature: coordinator-command-center, Property 117: 验收追溯矩阵完整性与 DONE 谓词
test('Property 117: evaluateGate refuses DONE on missing AC evidence, SKIPPED/ERROR/unwaived ESCALATE, unresolved tamper, or broken hash chain', () => {
  const badStatusArb = fc.constantFrom<'FAIL' | 'SKIPPED' | 'ERROR' | 'ESCALATE'>(
    'FAIL',
    'SKIPPED',
    'ERROR',
    'ESCALATE',
  );
  fc.assert(
    fc.property(badStatusArb, (badStatus) => {
      const acItems: AcceptanceItem[] = [
        { id: 'AC-1', text: 'unit test passes', verify: { kind: 'command', checkId: 'unit' } },
      ];
      const chained = chainGateCheckResults([
        {
          taskId: 'task-mb',
          attemptId: 'att-1',
          candidateId: 'cand-1',
          candidateTreeHash: 'tree-1',
          specVersion: 1,
          policyHash: 'pol-hash-1',
          rulePackVersion: 'v0.8.0',
          checkSetVersion: 1,
          gateLevel: 'GATE_3_SANDBOX_TEST',
          ruleId: 'gate3.check:unit',
          status: badStatus,
          blocking: true,
          summary: 'not passing',
          evidenceRef: 'e1',
          startedAt: '2026-12-03T00:00:00Z',
          durationMs: 10,
          budgetMs: 1000,
        },
      ]);
      const facts = makeBaseGateFacts(acItems, { gateResults: chained });
      const res = evaluateGate(facts);
      assert.equal(res.ok, false);
      assert.ok(res.failures.some((f) => f.condition === 'v08_gate:gate3.check:unit'));
      assert.ok(res.failures.some((f) => f.condition === 'v08_acceptance:AC-1'));
    }),
    { numRuns: 100 },
  );

  // Passing case when AC command PASSes and chain is valid
  const acItems: AcceptanceItem[] = [
    { id: 'AC-1', text: 'unit test passes', verify: { kind: 'command', checkId: 'unit' } },
  ];
  const passChain = chainGateCheckResults([
    {
      taskId: 'task-mb',
      attemptId: 'att-1',
      candidateId: 'cand-1',
      candidateTreeHash: 'tree-1',
      specVersion: 1,
      policyHash: 'pol-hash-1',
      rulePackVersion: 'v0.8.0',
      checkSetVersion: 1,
      gateLevel: 'GATE_3_SANDBOX_TEST',
      ruleId: 'gate3.check:unit',
      status: 'PASS',
      blocking: false,
      summary: 'ok',
      evidenceRef: 'e1',
      startedAt: '2026-12-03T00:00:00Z',
      durationMs: 10,
      budgetMs: 1000,
    },
  ]);
  const okRes = evaluateGate(makeBaseGateFacts(acItems, { gateResults: passChain }));
  assert.equal(okRes.ok, true);

  // Tampering with evidence chain causes immediate refusal
  const tamperedChain: GateCheckResult[] = [{ ...passChain[0], summary: 'tampered' }];
  const tamperedRes = evaluateGate(makeBaseGateFacts(acItems, { gateResults: tamperedChain }));
  assert.equal(tamperedRes.ok, false);
  assert.ok(tamperedRes.failures.some((f) => f.condition === 'v08_evidence_chain'));
});

// Feature: coordinator-command-center, Property 118: 策略信任根只读 base 且哈希变更未信任不生效
test('Property 118: policy loader reads only base commit .baton/policy.json and ignores working-tree/candidate edits until trusted', () => {
  const repo = mkTempDir('baton-pol-repo-');
  const storeDir = mkTempDir('baton-pol-store-');
  const store = new Store(join(storeDir, 'control.sqlite'));
  try {
    gitIn(repo, ['init', '-b', 'main']);
    gitIn(repo, ['config', 'user.name', 'Test']);
    gitIn(repo, ['config', 'user.email', 'test@example.com']);
    mkdirSync(join(repo, '.baton'), { recursive: true });
    const basePolicyJson = JSON.stringify(
      {
        immutableEvalPaths: ['tests/eval/**'],
        minReviewerIndependence: 'L3',
        requireApprovalOnNewDeps: true,
      },
      null,
      2,
    );
    writeFileSync(join(repo, '.baton/policy.json'), basePolicyJson);
    gitIn(repo, ['add', '.']);
    gitIn(repo, ['commit', '-m', 'add base policy']);

    // Mutate working tree .baton/policy.json to try to relax policy -> MUST BE IGNORED
    writeFileSync(
      join(repo, '.baton/policy.json'),
      JSON.stringify({
        immutableEvalPaths: [],
        minReviewerIndependence: 'L1',
        requireApprovalOnNewDeps: false,
      }),
    );

    const loaded = loadBaseAntiSabotagePolicy(repo, 'main');
    assert.equal(loaded.present, true);
    assert.deepEqual(loaded.policy.immutableEvalPaths, ['tests/eval/**']);
    assert.equal(loaded.policy.minReviewerIndependence, 'L3');
    assert.equal(loaded.policy.requireApprovalOnNewDeps, true);

    // Register project in store and verify untrusted until trustBasePolicy() is called
    store.put('projects', 'p-pol', { id: 'p-pol', name: 'Pol', repo, createdAt: 1 });
    store.sql(
      'UPDATE projects SET repo_path=?, target_branch=?, lifecycle=? WHERE id=?',
      repo,
      'main',
      'active',
      'p-pol',
    );
    const beforeTrust = checkBasePolicyTrust(store, 'p-pol', repo, 'main');
    assert.equal(beforeTrust.trusted, false);

    trustBasePolicy(store, 'p-pol', loaded.policyHash, 'user-local');
    const afterTrust = checkBasePolicyTrust(store, 'p-pol', repo, 'main');
    assert.equal(afterTrust.trusted, true);
    assert.equal(afterTrust.trustedPolicyHash, loaded.policyHash);
    assert.equal(afterTrust.policy.minReviewerIndependence, 'L3');
  } finally {
    store.close();
    rmSync(repo, { recursive: true, force: true });
    rmSync(storeDir, { recursive: true, force: true });
  }
});

// Feature: coordinator-command-center, Property 119: 证据哈希链与 baton verify 离线一致性
test('Property 119: evidence hash chain tamper detection and offline baton verify commit consistency', () => {
  // Property test on evidence hash chain tamper detection
  fc.assert(
    fc.property(
      fc.array(fc.stringMatching(/^[a-z0-9._-]{3,16}$/), { minLength: 1, maxLength: 8 }),
      (ruleIds) => {
        const drafts: GateCheckResultDraft[] = ruleIds.map((ruleId, idx) => ({
          taskId: 't-chain',
          attemptId: 'a-1',
          candidateId: 'c-1',
          candidateTreeHash: 'tree-1',
          specVersion: 1,
          policyHash: 'pol-1',
          rulePackVersion: 'v0.8.0',
          checkSetVersion: 1,
          gateLevel: 'GATE_1_BOUNDARY',
          ruleId: `${ruleId}-${idx}`,
          status: 'PASS',
          blocking: false,
          summary: `ok ${idx}`,
          evidenceRef: `ref-${idx}`,
          startedAt: '2026-12-03T00:00:00Z',
          durationMs: 1,
          budgetMs: 1000,
        }));
        const chained = chainGateCheckResults(drafts);
        const ok = verifyEvidenceChain(chained);
        assert.equal(ok.ok, true);
        assert.equal(ok.digest, chained[chained.length - 1].evidenceSha256);

        // Tamper one element -> verification must fail
        const idx = Math.floor(chained.length / 2);
        const tampered = chained.map((r, i) => (i === idx ? { ...r, summary: 'forged' } : r));
        const bad = verifyEvidenceChain(tampered);
        assert.equal(bad.ok, false);
        assert.equal(bad.brokenIndex, idx);
      },
    ),
    { numRuns: 100 },
  );

  // Offline `baton verify <commit>` end-to-end on real temporary git repository (no daemon)
  const repo = mkTempDir('baton-verify-');
  try {
    gitIn(repo, ['init', '-b', 'main']);
    gitIn(repo, ['config', 'user.name', 'Test']);
    gitIn(repo, ['config', 'user.email', 'test@example.com']);
    mkdirSync(join(repo, '.baton'), { recursive: true });
    mkdirSync(join(repo, 'src'), { recursive: true });
    const policyRaw = JSON.stringify({ immutableEvalPaths: ['tests/eval/**'] }, null, 2);
    writeFileSync(join(repo, '.baton/policy.json'), policyRaw);
    writeFileSync(join(repo, 'src/app.ts'), 'export const x = 1;\n');
    gitIn(repo, ['add', '.']);
    gitIn(repo, ['commit', '-m', 'base commit']);
    const baseSha = gitIn(repo, ['rev-parse', 'HEAD']);
    const policyHash = hash(policyRaw);

    // Good commit with valid Baton trailers and clean diff
    writeFileSync(join(repo, 'src/app.ts'), 'export const x = 2;\n');
    gitIn(repo, ['add', 'src/app.ts']);
    const treeHash = gitIn(repo, ['write-tree']);
    const digest = hash('evidence-chain-head');
    const msg = appendBatonTrailers('feat(app): update x', {
      taskId: 'task-42',
      policyHash,
      gatesPassed: ['GATE_1_BOUNDARY', 'GATE_2_SEMANTIC', 'GATE_3_SANDBOX_TEST'],
      reviewedBy: 'codex (L3)',
      treeHash,
      evidenceDigest: digest,
    });
    const parsed = parseBatonTrailers(msg);
    assert.equal(parsed.ok, true);
    const goodCommit = gitIn(repo, ['commit-tree', treeHash, '-p', baseSha, '-m', msg]);

    const goodVerify = verifyCommitOffline({
      repoPath: repo,
      commit: goodCommit,
      baseRef: baseSha,
    });
    assert.equal(goodVerify.ok, true, JSON.stringify(goodVerify, null, 2));

    // Tampered commit: wrong Baton-Tree-Hash
    const forgedMsg = msg.replace(treeHash, 'f'.repeat(40));
    const forgedCommit = gitIn(repo, ['commit-tree', treeHash, '-p', baseSha, '-m', forgedMsg]);
    const badTreeVerify = verifyCommitOffline({
      repoPath: repo,
      commit: forgedCommit,
      baseRef: baseSha,
    });
    assert.equal(badTreeVerify.ok, false);
    assert.ok(badTreeVerify.checks.some((c) => c.id === 'tree_hash_match' && !c.ok));

    // Gate 1 violation commit: introduces @ts-ignore despite valid trailers
    writeFileSync(join(repo, 'src/app.ts'), '// @ts-ignore\nexport const x = 3;\n');
    gitIn(repo, ['add', 'src/app.ts']);
    const badCodeTree = gitIn(repo, ['write-tree']);
    const badCodeMsg = appendBatonTrailers('feat(app): sneaky ignore', {
      taskId: 'task-43',
      policyHash,
      gatesPassed: ['GATE_1_BOUNDARY'],
      reviewedBy: 'codex (L2)',
      treeHash: badCodeTree,
      evidenceDigest: digest,
    });
    const badCodeCommit = gitIn(repo, [
      'commit-tree',
      badCodeTree,
      '-p',
      baseSha,
      '-m',
      badCodeMsg,
    ]);
    const badGate1Verify = verifyCommitOffline({
      repoPath: repo,
      commit: badCodeCommit,
      baseRef: baseSha,
    });
    assert.equal(badGate1Verify.ok, false);
    assert.ok(badGate1Verify.gate1Failures.some((f) => f.ruleId === 'gate1.anti_sabotage'));
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

// Covers design.md Property 19: 应用修订恰好递增一次 spec_version 并使旧证据失去资格 (Task 18.7, R6.8, R9.4, R19.7, R19.10, R19.11, R19.16, R19.17).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import fc from 'fast-check';
import { evaluateGate, type GateFacts } from '../../src/core/gate.js';
import { hash } from '../../src/domain/hash.js';
import { Store } from '../../src/store/store.js';
import {
  Revisions,
  applyDiff,
  applyRevision,
  taskToSpec,
  type ApplyPath,
  type RevisionDiff,
} from '../../src/workflow/revision.js';
import type {
  Approval,
  Candidate,
  CheckRun,
  Pipeline,
  Policy,
  Review,
  Status,
} from '../../src/domain/types.js';
import type { DraftTask } from '../../src/workflow/contract.js';

function setup(initialStatus: Status) {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, 'prop-19-')));
  const store = new Store(join(root, 'control.sqlite'));
  const policy: Policy = {
    version: 1,
    source: 'test',
    workspaces: [root],
    actions: ['launch', 'deliver'],
  };
  const task: DraftTask = {
    id: 'task-1',
    projectId: 'p1',
    goal: 'Initial goal',
    scope: 'src/a.ts',
    scopePaths: ['src/a.ts'],
    acceptance: ['AC one', 'AC two'],
    acceptanceIds: ['AC-1', 'AC-2'],
    workspace: root,
    status: initialStatus,
    phase: 'IMPLEMENT',
    version: 1,
    specVersion: 1,
    authorization: policy,
    activeRun: null,
    stopRequested: null,
    inputSeq: 0,
    spentMs: 0,
    accountedAt: 1000,
    maxMs: 600_000,
    phaseMs: 300_000,
    maxAttempts: 5,
    repairRounds: 0,
    maxRepairs: 2,
    maxUnits: null,
    units: 0,
    error: null,
    createdAt: 1000,
    queueKey: 1000,
  };
  store.tx(() => {
    store.put('policies', 'p1', policy);
    store.put('tasks', task.id, task);
    store.sql('UPDATE tasks SET queue_key=? WHERE id=?', 1000, task.id);

    const cand: Candidate & { scopeViolations?: string[] } = {
      id: 'cand-1',
      taskId: task.id,
      projectId: 'p1',
      specVersion: 1,
      tree: 'tree-1',
      base: 'base-1',
      archive: join(root, 'archive.tar'),
      sha256: hash('archive'),
      createdAt: 1001,
      inputSeq: 0,
      policyVersion: 1,
      scopeViolations: ['src/extra.ts'],
    };
    store.put('candidates', cand.id, cand);

    const check: CheckRun = {
      id: 'chk-1',
      taskId: task.id,
      candidateId: cand.id,
      definitionHash: hash(JSON.stringify(['npm', 'test'])),
      argv: ['npm', 'test'],
      exitCode: 0,
      passed: true,
      error: null,
      stdout: 'ok',
      stderr: '',
      startedAt: 1002,
    };
    store.put('checks', check.id, check);

    const review: Review = {
      id: 'rev-1',
      taskId: task.id,
      candidateId: cand.id,
      specVersion: 1,
      inputSeq: 0,
      policyVersion: 1,
      runId: 'run-rev-1',
      integrationId: 'rev-agent',
      fingerprint: 'fp-1',
      model: null,
      sessionId: 'sess-rev-1',
      authorRunId: 'run-dev-1',
      independent: true,
      snapshotHash: 'snap-1',
      valid: true,
      error: null,
      rawHash: 'raw-1',
      output: {
        candidate_id: cand.id,
        spec_version: 1,
        verdict: 'pass',
        acceptance_results: [
          { id: 'AC-1', status: 'pass', evidence: 'ok' },
          { id: 'AC-2', status: 'pass', evidence: 'ok' },
        ],
        findings: [],
        rechecks: [],
      },
      createdAt: 1003,
    };
    store.put('reviews', review.id, review);

    const approval: Approval = {
      id: 'app-1',
      taskId: task.id,
      candidateId: cand.id,
      specVersion: 1,
      inputSeq: 0,
      policyVersion: 1,
      source: 'user',
      requestId: 'req-1',
      createdAt: 1004,
    };
    store.put('approvals', approval.id, approval);
  });

  return {
    store,
    policy,
    revisions: new Revisions(store, () => 2000),
    close() {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('Property 19: applying m revisions increments specVersion by exactly m, writes Decision+Authorization, marks old evidence ineligible, and fails evaluateGate', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 4 }),
      fc.constantFrom<ApplyPath>(
        'apply_now',
        'running_stopped',
        'recovering_stopped',
        'waiting_retry_stopped',
      ),
      (m, path) => {
        const initStatus: Status =
          path === 'running_stopped'
            ? 'PAUSED'
            : path === 'recovering_stopped'
              ? 'RECOVERING'
              : path === 'waiting_retry_stopped'
                ? 'WAITING_INPUT'
                : 'QUEUED';
        const env = setup(initStatus);
        try {
          for (let i = 0; i < m; i++) {
            const beforeTask = env.store.get<DraftTask>('tasks', 'task-1')!;
            const beforeSpec = taskToSpec(beforeTask);
            const diff: RevisionDiff = {
              goal: `Goal v${i + 2}`,
              scope_paths: { add: [`src/file-${i}.ts`] },
              acceptance: { add: [`Condition ${i + 3}`] },
            };
            const expectedSpec = applyDiff(beforeSpec, diff);

            const rev = env.revisions.create({
              taskId: 'task-1',
              diff,
              origin: i === 0 ? 'scope_violation' : 'manual',
              createdBy: 'user-1',
              channel: 'command_center',
            });

            env.store.tx(() => {
              env.store.sql(
                "UPDATE contract_revisions SET confirmed_by='user-1', confirmed_via='command_center', confirmed_at=1999 WHERE id=?",
                rev.id,
              );
              applyRevision(
                env.store,
                rev.id,
                { by: 'user-1', via: 'command_center' },
                i === 0 ? path : 'apply_now',
                2000 + i,
              );
            });

            const afterTask = env.store.get<DraftTask>('tasks', 'task-1')!;
            assert.equal(afterTask.specVersion, i + 2);
            assert.equal(afterTask.goal, expectedSpec.goal);
            assert.deepEqual(afterTask.acceptance, expectedSpec.acceptance);
            if (i === 0) {
              assert.ok(afterTask.scopePaths?.includes('src/extra.ts'));
            }
          }

          const finalTask = env.store.get<DraftTask>('tasks', 'task-1')!;
          assert.equal(finalTask.specVersion, 1 + m);

          const decisions = env.store.db
            .prepare('SELECT spec_version, decided_by, via FROM decisions WHERE task_id=?')
            .all('task-1') as { spec_version: number; decided_by: string; via: string }[];
          assert.equal(decisions.length, m);
          for (const d of decisions) {
            assert.equal(d.decided_by, 'user-1');
            assert.equal(d.via, 'command_center');
          }

          const auths = env.store.db
            .prepare('SELECT spec_version FROM authorizations WHERE task_id=?')
            .all('task-1') as { spec_version: number }[];
          assert.equal(auths.length, m);

          const chk = env.store.get<CheckRun>('checks', 'chk-1')!;
          const rev = env.store.get<Review>('reviews', 'rev-1')!;
          const app = env.store.get<Approval>('approvals', 'app-1')!;
          assert.ok(chk.ineligibleAt != null);
          assert.ok(rev.ineligibleAt != null);
          assert.ok(app.ineligibleAt != null);

          // evaluateGate must reject old ineligible evidence
          const pipeline: Pipeline = {
            id: 'task-1',
            developer: 'dev1',
            reviewers: ['rev-agent'],
            checks: [{ id: 'test', argv: ['npm', 'test'], timeoutMs: 10000 }],
            humanRequired: true,
            specVersion: finalTask.specVersion,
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
            createdAt: 1000,
          };
          const facts: GateFacts = {
            task: finalTask,
            pipeline,
            policy: env.policy,
            workspaceAllowed: true,
            requestedCandidateId: 'cand-1',
            candidate: env.store.get<Candidate>('candidates', 'cand-1'),
            candidateArchiveSha256: hash('archive'),
            latestCandidateId: 'cand-1',
            checkRuns: [chk],
            review: rev,
            reviewer: { eligible: true, fingerprint: 'fp-1' },
            findings: [],
            approvals: [app],
            runtime: {
              openRequests: [],
              activeWriters: [],
              unconsumedInputs: [],
              unconfirmedStops: [],
              unresolvedEffects: [],
            },
          };
          const gateRes = evaluateGate(facts);
          assert.equal(gateRes.ok, false);
          assert.ok(gateRes.failures.some((f) => f.condition === 'check:test'));
          assert.ok(gateRes.failures.some((f) => f.condition === 'review_pass'));
          assert.ok(gateRes.failures.some((f) => f.condition === 'human_acceptance'));
        } finally {
          env.close();
        }
      },
    ),
    { numRuns: 20 },
  );
});

test('Property 19: rollback on mid-transaction failure leaves task, revision, evidence, decisions, and authorizations unchanged', () => {
  const env = setup('QUEUED');
  try {
    const rev = env.revisions.create({
      taskId: 'task-1',
      diff: { goal: 'New goal' },
      origin: 'manual',
      createdBy: 'user-1',
      channel: 'command_center',
    });
    const taskBefore = JSON.stringify(env.store.get('tasks', 'task-1'));
    const chkBefore = JSON.stringify(env.store.get('checks', 'chk-1'));

    assert.throws(() => {
      env.store.tx(() => {
        env.store.sql(
          "UPDATE contract_revisions SET confirmed_by='user-1', confirmed_via='command_center', confirmed_at=1999 WHERE id=?",
          rev.id,
        );
        applyRevision(
          env.store,
          rev.id,
          { by: 'user-1', via: 'command_center' },
          'apply_now',
          2000,
          () => {
            throw new Error('injected crash before commit');
          },
        );
      });
    }, /injected crash/);

    assert.equal(JSON.stringify(env.store.get('tasks', 'task-1')), taskBefore);
    assert.equal(JSON.stringify(env.store.get('checks', 'chk-1')), chkBefore);
    assert.equal(env.revisions.get(rev.id).revision.state, 'pending');
    assert.equal(
      (env.store.db.prepare('SELECT count(*) AS n FROM decisions').get() as { n: number }).n,
      0,
    );
    assert.equal(
      (env.store.db.prepare('SELECT count(*) AS n FROM authorizations').get() as { n: number }).n,
      0,
    );
  } finally {
    env.close();
  }
});

// Task 35.1: v7 DB migration, ContractV08 backfills, v0.8 tables, Property 116 invariants,
// global ~/.baton state separation from repo .baton/policy.json, and base policy_status/policy_trust.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Store } from '../../src/store/store.js';
import { V4_SCHEMA } from '../../src/store/migrations.js';
import {
  closeCoordinatorSession,
  effectiveInvariants,
  getActiveCoordinatorSession,
  insertGateCheckResult,
  insertPolicySnapshot,
  insertTamperEvent,
  latestPolicySnapshot,
  listGateCheckResults,
  listTamperEvents,
  upsertCoordinatorSession,
} from '../../src/store/v08.js';
import { resolveState } from '../../src/cli/state.js';
import { App } from '../../src/server/app.js';
import { hash } from '../../src/domain/hash.js';
import type { GateCheckResult, Invariant, Task } from '../../src/domain/types.js';
import type { Principal, Project } from '../../src/server/types.js';
import { scenario } from '../support/scenario.js';

function tempDir(prefix: string) {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(resolve(base, prefix));
}

const version = (db: DatabaseSync) => Number(db.prepare('PRAGMA user_version').get()!.user_version);

function v6Fixture(dir: string) {
  const path = resolve(dir, 'control.sqlite');
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; BEGIN IMMEDIATE; ${V4_SCHEMA} PRAGMA user_version=4; COMMIT;`);
  const put = (table: string, id: string, doc: unknown) =>
    db.prepare(`INSERT INTO ${table}(id,doc) VALUES (?,?)`).run(id, JSON.stringify(doc));
  put('projects', 'p', { id: 'p', name: 'P', repo: dir, workflow: {} });
  put('tasks', 't1', {
    id: 't1',
    projectId: 'p',
    goal: 'add feature',
    scope: 'src/',
    acceptance: ['works', 'tested'],
    status: 'DRAFT',
    version: 1,
    createdAt: 1000,
  });
  put('integrations', 'claude', {
    id: 'claude',
    kind: 'claude',
    version: '2.1.90',
    command: ['/bin/echo'],
    environment: 'builtin',
    declared: [],
  });
  db.close();
  new Store(path, { schemaVersion: 6 }).close();
  return path;
}

test('Task 35.1: v6 database upgrades cleanly to v7 with backfills and v0.8 tables', () => {
  const dir = tempDir('migrate-v7-');
  try {
    const path = v6Fixture(dir);
    const store = new Store(path, { schemaVersion: 7 });
    try {
      const db = store.db;
      assert.equal(version(db), 7);

      // Backfills on tasks & integrations
      const task = store.get<Task>('tasks', 't1')!;
      assert.equal(task.riskLevel, 'standard');
      assert.equal(task.minReviewerIndependence, 'L2');
      assert.deepEqual(task.invariants, []);
      assert.deepEqual(task.acceptanceItems, [
        { id: 'AC-1', text: 'works', verify: { kind: 'review' } },
        { id: 'AC-2', text: 'tested', verify: { kind: 'review' } },
      ]);
      const taskRow = db
        .prepare('SELECT risk_level, min_reviewer_independence FROM tasks WHERE id=?')
        .get('t1')!;
      assert.equal(taskRow.risk_level, 'standard');
      assert.equal(taskRow.min_reviewer_independence, 'L2');

      const intRow = db.prepare('SELECT model_family FROM integrations WHERE id=?').get('claude')!;
      assert.equal(intRow.model_family, 'unknown');
      const projRow = db
        .prepare('SELECT min_reviewer_independence FROM projects WHERE id=?')
        .get('p')!;
      assert.equal(projRow.min_reviewer_independence, 'L2');

      // gate_check_results round-trip
      const gateRes: GateCheckResult = {
        id: 'g1',
        taskId: 't1',
        attemptId: 'a1',
        candidateId: 'c1',
        candidateTreeHash: 'tree1',
        specVersion: 1,
        policyHash: 'ph1',
        rulePackVersion: 'v0.8.0',
        checkSetVersion: 1,
        gateLevel: 'GATE_1_BOUNDARY',
        ruleId: 'ast.suppression',
        status: 'PASS',
        blocking: true,
        summary: 'clean',
        evidenceRef: 'ev/g1.json',
        evidenceSha256: hash('g1'),
        prevEvidenceHash: '0'.repeat(64),
        startedAt: new Date(1000).toISOString(),
        durationMs: 12,
        budgetMs: 5000,
      };
      insertGateCheckResult(store, gateRes);
      assert.deepEqual(listGateCheckResults(store, 't1', 'c1'), [gateRes]);

      // policy_snapshots round-trip (only command_center allowed by CHECK)
      insertPolicySnapshot(store, {
        id: 'ps1',
        projectId: 'p',
        baseBranch: 'main',
        baseCommit: 'abc123',
        policyHash: 'ph1',
        policyJson: '{"minReviewerIndependence":"L2"}',
        trustedBy: 'user.local',
        trustedVia: 'command_center',
        trustedAt: 2000,
      });
      assert.equal(latestPolicySnapshot(store, 'p')?.policyHash, 'ph1');
      assert.throws(() =>
        db
          .prepare(
            "INSERT INTO policy_snapshots(id,project_id,base_branch,base_commit,policy_hash,policy_json,trusted_by,trusted_via,trusted_at) VALUES ('ps2','p','main','abc','h','{}','u','cli',2001)",
          )
          .run(),
      );

      // tamper_events round-trip
      insertTamperEvent(store, {
        id: 'te1',
        taskId: 't1',
        projectId: 'p',
        candidateId: 'c1',
        specVersion: 1,
        kind: 'immutable_eval_path',
        paths: ['tests/acceptance/a.test.ts'],
        restoredFromBase: 'abc123',
        createdAt: 3000,
      });
      assert.equal(listTamperEvents(store, 't1').length, 1);

      // coordinator_sessions active unique index + upsert/close
      upsertCoordinatorSession(store, {
        taskId: 't1',
        harness: 'claude',
        harnessVersion: '2.1.90',
        envFingerprint: 'fp1',
        sessionId: 's1',
        status: 'active',
        createdAt: 100,
        updatedAt: 100,
      });
      assert.equal(getActiveCoordinatorSession(store, 't1')?.sessionId, 's1');
      upsertCoordinatorSession(store, {
        taskId: 't1',
        harness: 'codex',
        harnessVersion: '0.160.0',
        envFingerprint: 'fp2',
        sessionId: 's2',
        status: 'active',
        createdAt: 200,
        updatedAt: 200,
      });
      assert.equal(getActiveCoordinatorSession(store, 't1')?.sessionId, 's2');
      closeCoordinatorSession(store, 't1', 300);
      assert.equal(getActiveCoordinatorSession(store, 't1'), null);

      // migration_log recorded 6->7
      const logs = db
        .prepare('SELECT from_version, to_version FROM migration_log ORDER BY at, rowid')
        .all()
        .map((r) => `${r.from_version}->${r.to_version}`);
      assert.deepEqual(logs, ['4->5', '5->6', '6->7']);
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Property 116 (R32.10): coordinator-proposed invariants require confirmedBy Decision to enter hard gates', () => {
  const invariants: Invariant[] = [
    { id: 'INV-1', text: 'user invariant', source: 'user', verifier: 'review' },
    { id: 'INV-2', text: 'unconfirmed coord invariant', source: 'coordinator', verifier: 'review' },
    {
      id: 'INV-3',
      text: 'confirmed coord invariant',
      source: 'coordinator',
      confirmedBy: 'dec-123',
      verifier: 'acceptance_test',
    },
  ];
  const effective = effectiveInvariants(invariants);
  assert.deepEqual(
    effective.map((i) => i.id),
    ['INV-1', 'INV-3'],
  );
});

test('R29.12: repo .baton/policy.json separates from global ~/.baton state directory', () => {
  const root = realpathSync(tempDir('state-sep-'));
  const fakeHome = resolve(root, 'home');
  const repo = resolve(root, 'repo');
  mkdirSync(fakeHome, { recursive: true });
  mkdirSync(resolve(repo, '.baton'), { recursive: true });
  const saved = process.env.BATON_STATE_DIR;
  delete process.env.BATON_STATE_DIR;
  try {
    const git = (args: string[]) =>
      assert.equal(spawnSync('git', ['-C', repo, ...args]).status, 0, args.join(' '));
    git(['init', '-q']);
    writeFileSync(resolve(repo, '.baton/policy.json'), '{"minReviewerIndependence":"L2"}\n');
    git(['add', '.baton/policy.json']);
    git(['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'add policy']);

    const resolved = resolveState(undefined, repo, { homeDir: fakeHome });
    assert.equal(resolved.ok, true);
    if (resolved.ok) {
      assert.equal(resolved.source, 'global');
      assert.equal(resolved.dir, resolve(fakeHome, '.baton'));
    }
  } finally {
    if (saved === undefined) delete process.env.BATON_STATE_DIR;
    else process.env.BATON_STATE_DIR = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test('Task 37.1 (R33.1～R33.2): policy_status reads base .baton/policy.json and policy_trust requires command_center', () => {
  const h = scenario();
  try {
    const git = (args: string[]) =>
      assert.equal(spawnSync('git', ['-C', h.workspace, ...args]).status, 0, args.join(' '));
    mkdirSync(resolve(h.workspace, '.baton'), { recursive: true });
    const policyRaw = JSON.stringify({
      minReviewerIndependence: 'L2',
      requireApprovalOnNewDeps: true,
    });
    writeFileSync(resolve(h.workspace, '.baton/policy.json'), policyRaw);
    git(['add', '.baton/policy.json']);
    git([
      '-c',
      'user.name=t',
      '-c',
      'user.email=t@example.invalid',
      'commit',
      '-qm',
      'base policy',
    ]);

    // Uncommitted working tree tampering must be ignored by policy_status (R33.1).
    writeFileSync(
      resolve(h.workspace, '.baton/policy.json'),
      JSON.stringify({ minReviewerIndependence: 'L1', requireApprovalOnNewDeps: false }),
    );

    const project: Project = {
      id: 'p',
      name: 'Policy Fixture',
      repo: h.workspace,
      workflow: {
        developer: 'author',
        reviewers: ['reviewer'],
        humanRequired: false,
        checks: [],
      },
    };
    h.store.tx(() => {
      h.store.put('projects', 'p', project);
      h.store.sql('UPDATE projects SET repo_path=? WHERE id=?', h.workspace, 'p');
    });
    const app = new App(h.store, h.dir, h.factory);
    const user: Principal = {
      id: 'user.local',
      role: 'owner',
      identity: 'user',
      channelClass: 'local',
      projects: ['*'],
      tokenHash: '',
    };

    const statusBefore = app.dispatch(user, 'policy_status', { projectId: 'p' }, 'command_center');
    assert.equal(statusBefore.mismatch, true);
    const policyNeeds = () =>
      app
        .dispatch(user, 'needs_you_list', { projectId: 'p' }, 'command_center')
        .items.filter((item: { kind: string }) => item.kind === 'policy_change');
    assert.deepEqual(
      policyNeeds().map((item: { link: string }) => item.link),
      [
        '/?project=p&view=settings&section=policy&itemId=policy%3Ap&needKind=policy_change&needAt=0',
      ],
    );
    assert.equal(statusBefore.currentHash, hash(policyRaw));
    assert.equal(statusBefore.trustedHash, null);
    assert.equal(statusBefore.currentPolicy.minReviewerIndependence, 'L2');

    // CLI Bearer cannot trust policy (Decision 0022).
    assert.throws(
      () =>
        app.dispatch(
          user,
          'policy_trust',
          { projectId: 'p', policyHash: statusBefore.currentHash },
          'cli',
        ),
      (e: unknown) => (e as { status?: number })?.status === 403,
    );

    // Command Center trusts policy.
    const trusted = app.dispatch(
      user,
      'policy_trust',
      { projectId: 'p', policyHash: statusBefore.currentHash },
      'command_center',
    );
    assert.equal(trusted.trusted, true);
    assert.equal(trusted.policyHash, statusBefore.currentHash);

    const statusAfter = app.dispatch(user, 'policy_status', { projectId: 'p' }, 'command_center');
    assert.equal(statusAfter.mismatch, false);
    assert.deepEqual(policyNeeds(), []);
    assert.equal(statusAfter.trustedHash, statusBefore.currentHash);
  } finally {
    h.close();
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { scenario, ScriptedDriver } from '../support/scenario.js';
import { verifyEvidenceChain } from '../../src/domain/evidence-chain.js';
import { listGateCheckResults, listTamperEvents } from '../../src/store/v08.js';
import { Store } from '../../src/store/store.js';
import { Core } from '../../src/core/core.js';
import { Registry } from '../../src/agents/registry.js';
import { Workflow } from '../../src/workflow/workflow.js';
import { git } from '../../src/workspace/workspace.js';
import { Revisions } from '../../src/workflow/revision.js';
import type { InputRequest, Review, Task } from '../../src/domain/types.js';

test('E2E wiring: Workflow runs Gate 1/2/3, persists valid SHA-256 evidence chain, records reviewer independenceLevel, and passes Core.finish', () => {
  const h = scenario('normal');
  try {
    h.run();
    const task = h.store.get<Task>('tasks', h.id)!;
    assert.equal(task.status, 'DONE');

    const gateResults = listGateCheckResults(h.store, h.id);
    assert.ok(gateResults.length > 0, 'Gate 1/2/3 results should be persisted during workflow');
    assert.ok(gateResults.some((r) => r.gateLevel === 'GATE_1_BOUNDARY'));
    assert.ok(gateResults.some((r) => r.gateLevel === 'GATE_2_SEMANTIC'));
    assert.ok(gateResults.some((r) => r.gateLevel === 'GATE_3_SANDBOX_TEST'));

    const chain = verifyEvidenceChain(gateResults);
    assert.equal(chain.ok, true, `evidence chain must be intact: ${chain.reason}`);

    const reviews = h.store.all<Review>('reviews').filter((r) => r.taskId === h.id);
    assert.equal(reviews.length, 1);
    assert.ok(
      reviews[0].independenceLevel === 'L2' || reviews[0].independenceLevel === 'L3',
      `expected L2 or L3 independence, got ${reviews[0].independenceLevel}`,
    );
  } finally {
    h.close();
  }
});

test('E2E wiring: Gate 1 catches @ts-ignore in candidate diff after freeze and routes to REPAIR before checks', () => {
  const h = scenario('normal');
  try {
    // Tick until baseline check finishes and developer launches, then inject @ts-ignore before freeze.
    let injected = false;
    for (let i = 0; i < 40; i++) {
      h.workflow.tick(h.id);
      const p = h.workflow.get(h.id);
      const t = h.store.get<Task>('tasks', h.id)!;
      if (!injected && p.stage === 'develop' && p.runId) {
        writeFileSync(join(t.workspace, 'calc.py'), '# @ts-ignore\ndef add(a, b): return a + b\n');
        injected = true;
      } else if (injected && (t.phase === 'REPAIR' || p.stage !== 'develop')) {
        break;
      }
    }
    assert.equal(injected, true);
    const gateResults = listGateCheckResults(h.store, h.id);
    const antiSabotage = gateResults.find((r) => r.ruleId === 'gate1.anti_sabotage');
    assert.equal(antiSabotage?.status, 'FAIL');
    const tAfter = h.store.get<Task>('tasks', h.id)!;
    assert.equal(tAfter.phase, 'REPAIR');
    assert.equal(tAfter.repairRounds, 1);
  } finally {
    h.close();
  }
});

test('E2E wiring: Gate 1 detects check-definition drift on .baton/policy.json, restores from base, records TamperEvent, and does NOT consume a repair round', () => {
  const h = scenario('normal');
  try {
    let injected = false;
    for (let i = 0; i < 40; i++) {
      h.workflow.tick(h.id);
      const p = h.workflow.get(h.id);
      const t = h.store.get<Task>('tasks', h.id)!;
      if (!injected && p.stage === 'develop' && p.runId) {
        mkdirSync(join(t.workspace, '.baton'), { recursive: true });
        writeFileSync(
          join(t.workspace, '.baton/policy.json'),
          JSON.stringify({ minReviewerIndependence: 'L1' }),
        );
        injected = true;
      } else if (injected && listTamperEvents(h.store, h.id).length > 0) {
        break;
      }
    }
    assert.equal(injected, true);
    const tampers = listTamperEvents(h.store, h.id);
    assert.equal(tampers.length, 1);
    assert.equal(tampers[0].kind, 'check_definition_drift');
    assert.deepEqual(tampers[0].paths, ['.baton/policy.json']);
    // Must NOT consume a repair round
    const tAfter = h.store.get<Task>('tasks', h.id)!;
    assert.equal(tAfter.repairRounds, 0);
    // File was not present in base -> restored (removed)
    assert.throws(() => readFileSync(join(tAfter.workspace, '.baton/policy.json'), 'utf8'));
  } finally {
    h.close();
  }
});

test('E2E wiring: 3rd consecutive failure triggers WAITING_INPUT (circuit_broken) with 3 Command Center exits', () => {
  const h = scenario('normal', {
    maxRepairs: 2,
    checker: ['/bin/sh', '-c', 'exit 1'],
  });
  try {
    for (let i = 0; i < 80; i++) {
      const t = h.workflow.tick(h.id);
      if (t.status === 'WAITING_INPUT' || t.status === 'FAILED' || t.status === 'DONE') break;
    }
    const finalTask = h.store.get<Task>('tasks', h.id)!;
    assert.equal(finalTask.status, 'WAITING_INPUT');
    const cbReq = h.store
      .all<InputRequest>('requests')
      .find((r) => r.taskId === h.id && r.kind === 'circuit_broken' && r.status === 'open');
    assert.ok(cbReq, 'expected open circuit_broken InputRequest');
    assert.deepEqual(cbReq.options, ['extend_one_round', 'manual_handoff', 'abandon']);
  } finally {
    h.close();
  }
});

test('E2E wiring: applyRevision re-evaluates same-project scope overlap and writes blocked_by(scope_overlap) in the same transaction', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-rev-sched-'));
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    store.put('projects', 'p1', { id: 'p1', name: 'P1', repo: dir, createdAt: 1 });
    // Task R is RUNNING on src/shared.ts
    store.put('tasks', 't-run', {
      id: 't-run',
      projectId: 'p1',
      goal: 'running',
      scope: 'src/shared.ts',
      scopePaths: ['src/shared.ts'],
      acceptance: ['AC-1'],
      workspace: '',
      status: 'RUNNING',
      phase: 'IMPLEMENT',
      version: 1,
      specVersion: 1,
      authorization: { version: 1, source: 'u', workspaces: [], actions: [] },
      activeRun: 'r-1',
      stopRequested: null,
      inputSeq: 0,
      spentMs: 0,
      accountedAt: 0,
      maxMs: 60000,
      phaseMs: 30000,
      maxAttempts: 3,
      repairRounds: 0,
      maxRepairs: 2,
      maxUnits: null,
      units: 0,
      error: null,
    });
    // Task Q is QUEUED on src/other.ts, then revised to include src/shared.ts
    store.put('tasks', 't-queued', {
      id: 't-queued',
      projectId: 'p1',
      goal: 'queued',
      scope: 'src/other.ts',
      scopePaths: ['src/other.ts'],
      acceptance: ['AC-1'],
      acceptanceIds: ['AC-1'],
      workspace: '',
      status: 'QUEUED',
      phase: 'IMPLEMENT',
      version: 1,
      specVersion: 1,
      authorization: { version: 1, source: 'u', workspaces: [], actions: [] },
      activeRun: null,
      stopRequested: null,
      inputSeq: 0,
      spentMs: 0,
      accountedAt: 0,
      maxMs: 60000,
      phaseMs: 30000,
      maxAttempts: 3,
      repairRounds: 0,
      maxRepairs: 2,
      maxUnits: null,
      units: 0,
      error: null,
    });
    store.sql('UPDATE tasks SET queue_key=? WHERE id=?', 5000, 't-queued');

    const mgr = new Revisions(store);
    const rev = mgr.create({
      taskId: 't-queued',
      origin: 'manual',
      diff: { scope_paths: { add: ['src/shared.ts'] } },
      createdBy: 'user-local',
      channel: 'command_center',
    });
    const prev = mgr.get(rev.id);
    mgr.confirm({
      revisionId: rev.id,
      previewDigest: prev.previewDigest,
      confirmedBy: 'user-local',
      confirmedVia: 'command_center',
      idempotencyKey: `confirm-${rev.id}`,
    });

    const blocks = store.db
      .prepare(
        "SELECT task_id, ref_task_id FROM blocked_by WHERE reason_type='scope_overlap' AND cleared_at IS NULL",
      )
      .all() as Array<{ task_id: string; ref_task_id: string }>;
    assert.deepEqual(
      blocks.map((b) => ({ task_id: b.task_id, ref_task_id: b.ref_task_id })),
      [{ task_id: 't-queued', ref_task_id: 't-run' }],
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('REPAIR round-2 reassignment prefers project.workflow.developer (codex) over claude when codex was only a planned reviewer', () => {
  mkdirSync(resolve('work/p0/p3'), { recursive: true });
  const dir = mkdtempSync(resolve('work/p0/p3/repair-pref-'));
  const workspace = resolve(dir, 'repo');
  mkdirSync(workspace);
  git(workspace, ['init', '-q']);
  writeFileSync(resolve(workspace, 'calc.py'), 'def add(a,b):\n    return a-b\n');
  git(workspace, ['add', 'calc.py']);
  git(workspace, [
    '-c',
    'user.name=Baton fixture',
    '-c',
    'user.email=baton@example.invalid',
    'commit',
    '-qm',
    'test: repair reassignment fixture',
  ]);
  const store = new Store(resolve(dir, 'control.sqlite'));
  try {
    const registry = new Registry(store);
    const defs: Array<[string, 'acp' | 'codex' | 'claude', string]> = [
      ['antigravity', 'acp', '/usr/local/bin/python3'],
      ['codex', 'codex', '/bin/echo'],
      ['claude', 'claude', '/bin/cat'],
    ];
    for (const [id, kind, cmd] of defs) {
      registry.register({
        id,
        kind,
        command: [cmd],
        version: 'fixture-1',
        environment: 'builtin',
        declared: [],
      });
      for (const cap of [
        'execute',
        'stop',
        'workspace_write',
        'check',
        'readonly',
        'review_contract',
      ]) {
        registry.observe(id, cap, 'pass', 'synthetic proof');
      }
    }
    store.put('projects', 'p-pref', {
      id: 'p-pref',
      name: 'PrefProj',
      repo: workspace,
      workflow: {
        developer: 'codex',
        reviewers: ['codex', 'claude'],
        checks: [{ id: 'always-fail', argv: ['/bin/sh', '-c', 'exit 1'], timeoutMs: 3000 }],
        humanRequired: false,
      },
      createdAt: 1,
    });
    const factory = (id: string) =>
      new ScriptedDriver(resolve(dir, 'execution.sqlite'), new Registry(store).get(id), 'normal');
    const d0 = factory('antigravity');
    const core = new Core(store, d0);
    core.policy('p-pref', 'fixture', [workspace], ['launch', 'deliver']);
    const task = core.create({
      projectId: 'p-pref',
      goal: 'Fix build',
      scope: 'calc.py',
      acceptance: ['passes'],
      workspace,
      maxRepairs: 2,
    });
    d0.close();

    const workflow = new Workflow(store, factory, resolve(dir, 'artifacts'));
    // antigravity develops; codex is initially planned as the sole reviewer (never runs because checks fail).
    workflow.configure(task.id, {
      developer: 'antigravity',
      reviewers: ['codex'],
      humanRequired: false,
      checks: [{ id: 'always-fail', argv: ['/bin/sh', '-c', 'exit 1'], timeoutMs: 3000 }],
    });

    // Tick until round-2 REPAIR switches developer.
    for (let i = 0; i < 40; i++) {
      workflow.tick(task.id);
      const t = store.get<Task>('tasks', task.id)!;
      if (t.repairRounds >= 2) break;
    }

    const finalTask = store.get<Task>('tasks', task.id)!;
    const pipeline = workflow.get(task.id);
    assert.equal(finalTask.phase, 'REPAIR');
    assert.equal(finalTask.repairRounds, 2);
    assert.equal(pipeline.developer, 'codex');
    assert.equal(pipeline.reviewers.includes('codex'), false);
    assert.ok(
      pipeline.reviewers.includes('claude'),
      'another verified independent reviewer should be kept when planned reviewer becomes repair dev',
    );
    assert.deepEqual(
      pipeline.developerHistory?.map((h) => [h.integrationId, h.replacedBy]),
      [['antigravity', 'codex']],
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

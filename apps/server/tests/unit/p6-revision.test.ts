// Covers Task 18.13 (R19.3, R19.6–19.19, R6.14–6.18, R20.35–36): Contract Builder, Developer Model Selection, and Post-Start Contract Revision.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { Core } from '../../src/core/core.js';
import { Registry } from '../../src/agents/registry.js';
import { interventionCount } from '../../src/store/interventions.js';
import { Store } from '../../src/store/store.js';
import { ContractBuilder, ContractError, validateModelId } from '../../src/workflow/contract.js';
import {
  REVISION_STOP_IN_PROGRESS_MESSAGE,
  REVISION_VOID_NOTICE,
  Revisions,
  RevisionError,
  applyRevision,
} from '../../src/workflow/revision.js';
import { buildModelLaunchArgs, route } from '../../src/workflow/router.js';
import type { Driver, Effect, InputRequest, Task } from '../../src/domain/types.js';

function makeEnv() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, 'p6-rev-')));
  const repo = join(root, 'repo');
  const artifacts = join(root, 'artifacts');
  mkdirSync(repo);
  mkdirSync(artifacts);
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  writeFileSync(join(repo, 'README.md'), '# baton\n');
  execFileSync('git', ['-C', repo, 'add', '.']);
  execFileSync('git', [
    '-C',
    repo,
    '-c',
    'user.name=t',
    '-c',
    'user.email=t@example.invalid',
    'commit',
    '-qm',
    'init',
  ]);

  const store = new Store(join(root, 'control.sqlite'));
  let now = 50_000;
  const driverState = {
    stopSucceeds: true,
    inspect: 'running' as 'running' | 'stopped',
  };
  const driver: Driver = {
    identity: { name: 'dev1', version: '1.0', provider: null, model: null },
    execute(effect) {
      if (effect.kind === 'launch') return { sessionId: 'sess-1', proof: 'launch-ok' };
      if (effect.kind === 'cancel') {
        if (driverState.stopSucceeds) {
          driverState.inspect = 'stopped';
          return { stopped: true, proof: 'stop-ok' };
        }
        return { stopped: false, proof: 'not-stopped' };
      }
      return { proof: 'ok' };
    },
    query: () => ({ status: 'unknown' }),
    inspect: () => driverState.inspect,
  };

  const revisions = new Revisions(store, () => now);
  const core = new Core(
    store,
    driver,
    () => now,
    (t, revId, path) => {
      const rev = revisions.openForTask(t.id);
      if (rev) {
        applyRevision(
          store,
          revId,
          { by: rev.confirmedBy ?? 'user-1', via: rev.confirmedVia ?? 'command_center' },
          path,
          now,
        );
      }
    },
  );
  core.policy('p1', 'test', [root], ['launch', 'deliver']);

  return {
    root,
    repo,
    artifacts,
    store,
    core,
    revisions,
    contracts: new ContractBuilder(store, artifacts, () => now),
    driverState,
    getNow: () => now,
    advance(ms: number) {
      now += ms;
    },
    close() {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('R19.6–19.7: RUNNING stop confirmation emits RUNNING->PAUSED->QUEUED in exact order and applies revision', () => {
  const env = makeEnv();
  try {
    const task = env.core.create({
      projectId: 'p1',
      goal: 'Initial goal',
      scope: 'src/a.ts',
      acceptance: ['AC one'],
      workspace: env.root,
    });
    env.core.queue(task.id);
    env.core.launch(task.id);
    env.core.step(); // launch -> running

    const rev = env.revisions.create({
      taskId: task.id,
      diff: { goal: 'Updated goal', acceptance: { add: ['AC two'] } },
      origin: 'manual',
      createdBy: 'user-1',
      channel: 'command_center',
    });
    const { preview, previewDigest } = env.revisions.get(rev.id);
    assert.equal(preview.voidNotice, REVISION_VOID_NOTICE);
    assert.equal(preview.requiresStop, true);

    const conf = env.revisions.confirm({
      revisionId: rev.id,
      previewDigest,
      idempotencyKey: 'idem-run-1',
      confirmedBy: 'user-1',
      confirmedVia: 'command_center',
      requestStop: (t, reuse) => env.core.requestRevisionStop(t.id, reuse),
    });
    assert.equal(conf.revision.state, 'applying');
    assert.equal(env.core.task(task.id).status, 'RUNNING');
    assert.equal(env.core.task(task.id).stopRequested, 'contract_revision');
    assert.equal(env.core.task(task.id).specVersion, 1);

    // Step executes cancel Effect -> stop confirmed -> RUNNING->PAUSED->QUEUED + applyRevision
    env.core.step();

    const after = env.core.task(task.id);
    assert.equal(after.status, 'QUEUED');
    assert.equal(after.specVersion, 2);
    assert.equal(after.goal, 'Updated goal');
    assert.deepEqual(after.acceptance, ['AC one', 'AC two']);
    assert.equal(after.nextLaunch?.reason, 'contract_revision');
    assert.equal(after.nextLaunch?.revisionId, rev.id);
    assert.equal(env.revisions.get(rev.id).revision.state, 'applied');

    const kinds = (
      env.store.db
        .prepare('SELECT kind FROM events WHERE task_id=? ORDER BY cursor ASC')
        .all(task.id) as { kind: string }[]
    ).map((r) => r.kind);
    const stopReqIdx = kinds.indexOf('stop.requested');
    const stoppedIdx = kinds.indexOf('execution.stopped');
    const ineligibleIdx = kinds.indexOf('evidence.ineligible');
    const appliedIdx = kinds.indexOf('contract_revision.applied');
    assert.ok(stopReqIdx < stoppedIdx);
    assert.ok(stoppedIdx < ineligibleIdx);
    assert.ok(ineligibleIdx < appliedIdx);
  } finally {
    env.close();
  }
});

test('R19.14: duplicate confirm with same idempotencyKey counts only 1 intervention', () => {
  const env = makeEnv();
  try {
    const task = env.core.create({
      projectId: 'p1',
      goal: 'Goal 1',
      scope: 'src/a.ts',
      acceptance: ['AC 1'],
      workspace: env.root,
    });
    env.core.queue(task.id);

    const rev = env.revisions.create({
      taskId: task.id,
      diff: { goal: 'Goal 2' },
      origin: 'manual',
      createdBy: 'user-1',
      channel: 'command_center',
    });
    const { previewDigest } = env.revisions.get(rev.id);

    env.revisions.confirm({
      revisionId: rev.id,
      previewDigest,
      idempotencyKey: 'dup-key-1',
      confirmedBy: 'user-1',
      confirmedVia: 'command_center',
    });
    env.revisions.confirm({
      revisionId: rev.id,
      previewDigest,
      idempotencyKey: 'dup-key-1',
      confirmedBy: 'user-1',
      confirmedVia: 'command_center',
    });
    assert.equal(interventionCount(env.store, task.id), 1);
  } finally {
    env.close();
  }
});

test('R19.10 & R19.18: 120s timeout creates revision_stop_unconfirmed, cancel works after timeout (blocked during stop window), and recover sets stop_path=recovery', () => {
  const env = makeEnv();
  try {
    env.driverState.stopSucceeds = false;
    const task = env.core.create({
      projectId: 'p1',
      goal: 'Goal 1',
      scope: 'src/a.ts',
      acceptance: ['AC 1'],
      workspace: env.root,
    });
    env.core.queue(task.id);
    env.core.launch(task.id);
    env.core.step();

    const rev = env.revisions.create({
      taskId: task.id,
      diff: { goal: 'Goal 2' },
      origin: 'manual',
      createdBy: 'user-1',
      channel: 'command_center',
    });
    const { previewDigest } = env.revisions.get(rev.id);
    env.revisions.confirm({
      revisionId: rev.id,
      previewDigest,
      idempotencyKey: 'idem-timeout-1',
      confirmedBy: 'user-1',
      confirmedVia: 'command_center',
      requestStop: (t, reuse) => env.core.requestRevisionStop(t.id, reuse),
    });

    // Crash/restart during applying -> Core.recover() sets stop_path='recovery'
    env.core.recover();
    assert.equal(env.revisions.get(rev.id).revision.stopPath, 'recovery');

    // Inside stop window: cancel returns 409 with exact message
    assert.throws(
      () => env.revisions.cancel({ revisionId: rev.id }),
      (err: unknown) =>
        err instanceof RevisionError &&
        err.status === 409 &&
        err.code === 'revision_stop_in_progress' &&
        err.details.message === REVISION_STOP_IN_PROGRESS_MESSAGE,
    );

    // Past 120s -> timeout
    env.advance(125_000);
    env.revisions.checkStopTimeouts(env.getNow());
    assert.equal(env.core.task(task.id).status, 'WAITING_INPUT');
    const reqs = env.store
      .all<InputRequest>('requests')
      .filter((r) => r.taskId === task.id && r.kind === 'revision_stop_unconfirmed');
    assert.equal(reqs.length, 1);

    const retry = env.revisions.retryStop({
      revisionId: rev.id,
      actor: { by: 'user-1', via: 'command_center' },
    });
    assert.equal(retry.revision.stopStatus, 'requested');
    assert.equal(env.store.get<InputRequest>('requests', reqs[0].id)?.answer, 'retry_stop');
    env.advance(125_000);
    env.revisions.checkStopTimeouts(env.getNow());
    const openRequest = env.store
      .all<InputRequest>('requests')
      .find(
        (r) =>
          r.taskId === task.id && r.kind === 'revision_stop_unconfirmed' && r.status === 'open',
      );
    assert.ok(openRequest);
    assert.notEqual(openRequest.id, reqs[0].id);

    // After timeout: cancel succeeds with cancel_reason='stop_timeout'
    const cancelled = env.revisions.cancel({ revisionId: rev.id });
    assert.equal(cancelled.state, 'cancelled');
    assert.equal(cancelled.cancelReason, 'stop_timeout');
    const answered = env.store.get<InputRequest>('requests', openRequest.id);
    assert.equal(answered?.status, 'answered');
    assert.equal(answered.answer, 'cancel_revision');
    assert.equal(env.core.task(task.id).status, 'WAITING_INPUT');
    assert.equal(env.core.task(task.id).specVersion, 1);
  } finally {
    env.close();
  }
});

test('R19.16: RECOVERING reuses existing recovery stop without adding a duplicate cancel Effect', () => {
  const env = makeEnv();
  try {
    const task = env.core.create({
      projectId: 'p1',
      goal: 'Goal 1',
      scope: 'src/a.ts',
      acceptance: ['AC 1'],
      workspace: env.root,
    });
    env.core.queue(task.id);
    env.core.launch(task.id);
    env.core.step();
    env.core.requestReassign(task.id, 'quota');
    assert.equal(env.core.task(task.id).status, 'RECOVERING');

    const cancelCountBefore = env.store
      .all<Effect>('effects')
      .filter((e) => e.taskId === task.id && e.kind === 'cancel').length;

    const rev = env.revisions.create({
      taskId: task.id,
      diff: { goal: 'Goal 2' },
      origin: 'manual',
      createdBy: 'user-1',
      channel: 'command_center',
    });
    const { previewDigest } = env.revisions.get(rev.id);
    const conf = env.revisions.confirm({
      revisionId: rev.id,
      previewDigest,
      idempotencyKey: 'idem-rec-1',
      confirmedBy: 'user-1',
      confirmedVia: 'command_center',
    });
    assert.equal(conf.plan.kind, 'reuse_recovery_stop');
    assert.equal(conf.revision.stopPath, 'recovery');

    const cancelCountAfter = env.store
      .all<Effect>('effects')
      .filter((e) => e.taskId === task.id && e.kind === 'cancel').length;
    assert.equal(cancelCountAfter, cancelCountBefore);
  } finally {
    env.close();
  }
});

test('R6.14–6.17, R20.35, v0.8 invariants: developerPreference validation, model launch args, checkSetGate, and invariant confirmation', () => {
  const env = makeEnv();
  try {
    assert.equal(validateModelId('claude-sonnet-4-6'), true);
    assert.equal(validateModelId('-bad-flag'), false);
    assert.equal(validateModelId('has space'), false);
    assert.equal(validateModelId(''), false);

    // Model launch args omit parameter when null
    assert.deepEqual(buildModelLaunchArgs('claude', null), { argv: [], configOption: null });
    assert.deepEqual(buildModelLaunchArgs('claude', 'claude-sonnet-4-6'), {
      argv: ['--model', 'claude-sonnet-4-6'],
      configOption: null,
    });
    assert.deepEqual(buildModelLaunchArgs('codex', 'o4-mini'), {
      argv: ['-m', 'o4-mini'],
      configOption: null,
    });
    assert.deepEqual(buildModelLaunchArgs('acp', 'custom-m'), {
      argv: [],
      configOption: { configId: 'model', value: 'custom-m' },
    });

    // Router honors developerPreference, clears model on cross-tool reassignment, ignores in REVIEW
    const rPreferred = route({
      phase: 'IMPLEMENT',
      developerPreference: { integrationId: 'dev-b', model: 'claude-opus-4-6' },
      options: [
        { id: 'dev-a', verified: true, quota: 'ok', missing: [] },
        { id: 'dev-b', verified: true, quota: 'ok', missing: [] },
      ],
    });
    assert.equal(rPreferred.chosen, 'dev-b');
    assert.equal(rPreferred.effectiveModel, 'claude-opus-4-6');
    assert.equal(rPreferred.deviatedFromUserChoice, false);

    const rFallback = route({
      phase: 'IMPLEMENT',
      developerPreference: { integrationId: 'dev-b', model: 'claude-opus-4-6' },
      options: [
        { id: 'dev-a', verified: true, quota: 'ok', missing: [] },
        { id: 'dev-b', verified: true, quota: 'limited', missing: [] },
      ],
    });
    assert.equal(rFallback.chosen, 'dev-a');
    assert.equal(rFallback.effectiveModel, null);
    assert.equal(rFallback.deviatedFromUserChoice, true);

    const rReview = route({
      phase: 'REVIEW',
      developerPreference: { integrationId: 'dev-b', model: 'claude-opus-4-6' },
      options: [
        { id: 'dev-a', verified: true, quota: 'ok', missing: [] },
        { id: 'dev-b', verified: true, quota: 'ok', missing: [] },
      ],
    });
    assert.equal(rReview.chosen, 'dev-a');
    assert.equal(rReview.effectiveModel, null);

    // Register & certify a developer integration
    const reg = new Registry(env.store);
    const fakeBin = join(env.root, 'fake-dev');
    writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    reg.register({
      id: 'dev-claude',
      kind: 'claude',
      command: [fakeBin],
      version: '1.0',
      environment: 'builtin',
      declared: ['execute', 'stop', 'workspace_write', 'check'],
    });

    const draft = env.contracts.submitDraft({
      projectId: 'p1',
      goal: 'Ship v0.8',
      scope: 'src/app.ts',
      acceptance: ['passes'],
      inputId: 'draft-v08',
      riskLevel: 'high',
      invariants: [
        {
          id: 'INV-1',
          text: 'Never bypass gate',
          source: 'coordinator',
          confirmedBy: 'should-be-stripped',
          verifier: 'review',
        },
      ],
    });
    // Coordinator invariant must NOT have confirmedBy until user confirms (Property 116)
    assert.equal(draft.invariants?.[0].confirmedBy, undefined);

    const confirmedInv = env.contracts.confirmInvariant({
      taskId: draft.id,
      invariantId: 'INV-1',
      decidedBy: 'user-1',
      via: 'command_center',
    });
    assert.equal(confirmedInv.task.invariants?.[0].confirmedBy, confirmedInv.decision.id);

    // Unverified integration is rejected for developerPreference
    assert.throws(
      () =>
        env.contracts.setDeveloperPreference({
          taskId: draft.id,
          integrationId: 'dev-claude',
          model: 'claude-sonnet-4-6',
        }),
      (err: unknown) =>
        err instanceof ContractError &&
        err.status === 409 &&
        err.code === 'developer_integration_unverified',
    );

    // Certify developer capabilities
    for (const cap of ['execute', 'stop', 'workspace_write', 'check']) {
      reg.observe('dev-claude', cap, 'pass', 'ev-1');
    }
    const updated = env.contracts.setDeveloperPreference({
      taskId: draft.id,
      integrationId: 'dev-claude',
      model: 'claude-sonnet-4-6',
    });
    assert.deepEqual(updated.developerPreference, {
      integrationId: 'dev-claude',
      model: 'claude-sonnet-4-6',
    });
    assert.equal(interventionCount(env.store, draft.id), 0);

    // Read-only integration_models_list
    const models = env.contracts.listIntegrationModels();
    assert.equal(models.length, 1);
    assert.equal(models[0].developerVerified, true);
    assert.equal(models[0].models[0].id, null);

    // tasks_draft_start fails 409 check_set_unconfirmed when project has no check_set
    assert.throws(
      () =>
        env.contracts.startDraft({
          taskId: draft.id,
          mode: 'confirm',
          decidedBy: 'user-1',
          via: 'command_center',
        }),
      (err: unknown) =>
        err instanceof ContractError && err.status === 409 && err.code === 'check_set_unconfirmed',
    );
    assert.equal(env.store.get<Task>('tasks', draft.id)!.status, 'DRAFT');

    // Seed confirmed check_set version 1 -> startDraft succeeds and locks developerPreference
    env.store.sql(
      "INSERT INTO check_sets(project_id, version, created_at, created_by, channel) VALUES ('p1', 1, 1000, 'user-1', 'command_center')",
    );
    const started = env.contracts.startDraft({
      taskId: draft.id,
      mode: 'confirm',
      decidedBy: 'user-1',
      via: 'command_center',
    });
    assert.equal(started.task.status, 'QUEUED');
    assert.equal(started.checkSetVersion, 1);

    // Cannot change developerPreference after leaving DRAFT
    assert.throws(
      () =>
        env.contracts.setDeveloperPreference({
          taskId: draft.id,
          integrationId: null,
        }),
      (err: unknown) =>
        err instanceof ContractError && err.status === 409 && err.code === 'task_not_draft',
    );
  } finally {
    env.close();
  }
});

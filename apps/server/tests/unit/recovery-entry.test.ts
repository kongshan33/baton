import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { FakeDriver } from '../../src/agents/fake-driver.js';
import { Registry } from '../../src/agents/registry.js';
import type { Effect, ResolveCommand, ResolveReceipt } from '../../src/domain/types.js';
import { resetCredential } from '../../src/server/auth.js';
import { serve } from '../../src/server/server.js';
import type { ResolveAction, TaskStopReceipt } from '../../src/server/types.js';
import { holdRun, routingPeer } from '../acceptance/trusted-delivery.js';
import {
  blockedReview,
  expectDispatches,
  missingDependency,
  originalItem,
  probeCommand,
  readReceipt,
  recoveryCard,
  recoveryEntry,
  waitForLaunch,
} from '../fixtures/recovery-entry.js';

// A4 publishes the contract. Exercise I4 through App and its scheduler without
// installing a workflow in the tests or skipping when an option is missing.
test('42.5.1 42.8.1 an opted-in reviewer requeues once on the original candidate across restart', async (t) => {
  const { f, original, card, unchanged } = await blockedReview(t);
  const command = probeCommand(card, 'reviewer', true, 'continue');
  assert.equal(card.canContinueAfterPass, true);
  const started: ResolveReceipt = f.rpc('resolve_action_set', command);
  assert.ok(started.attemptId);
  assert.equal(started.certification, 'certifying');
  assert.equal(started.continuation, 'pending');
  assert.equal(recoveryCard(f.rpc, original).blockedBy, 'certifying');
  assert.deepEqual(f.rpc('resolve_action_set', command), { ...started, duplicate: true });
  assert.throws(() => f.rpc('resolve_action_set', { ...command, idempotencyKey: 'second' }), {
    status: 409,
  });
  assert.throws(() => f.rpc('resolve_action_set', { ...command, continueAfterPass: false }), {
    status: 409,
  });
  await f.drain();
  assert.deepEqual(f.calls, ['reviewer/reviewer']);
  const ready = readReceipt(f.rpc, command);
  assert.equal(ready.certification, 'ready');
  assert.equal(ready.continuation, 'pending');
  assert.throws(() => f.rpc('tasks_resume', { taskId: f.taskId, requestId: original.requestId }), {
    status: 409,
  });
  expectDispatches(f, f.taskId, 'author');
  f.reopen();
  assert.deepEqual(readReceipt(f.rpc, command), ready);
  f.tick();
  const consumed = readReceipt(f.rpc, command);
  assert.deepEqual(consumed, { ...ready, continuation: 'requeued' });
  await waitForLaunch(f);
  const run = f.task(f.taskId).activeRun;
  assert.equal(f.app.flow.get(f.taskId).series?.runId, run);
  assert.equal(f.app.flow.get(f.taskId).series?.candidateId, card.candidateId);
  f.reopen();
  assert.deepEqual(f.rpc('resolve_action_set', command), { ...consumed, duplicate: true });
  assert.throws(() => recoveryCard(f.rpc, original, card.returnId), { status: 409 });
  f.tick();
  f.tick();
  unchanged();
  assert.equal(f.task(f.taskId).activeRun, run);
  expectDispatches(f, f.taskId, 'author', 'reviewer');
  assert.deepEqual(f.calls, ['reviewer/reviewer']);
});

test('42.5.1 failed and manual probes keep distinct receipts until explicit retry', async (t) => {
  const { f, original, card, unchanged } = await blockedReview(t);
  f.failProbe();
  const failed = probeCommand(card, 'reviewer', true, 'failed');
  f.rpc('resolve_action_set', failed);
  await f.drain();
  f.tick();
  const prior = readReceipt(f.rpc, failed);
  assert.equal(prior.certification, 'certification_failed');
  assert.equal(prior.continuation, 'invalidated');
  unchanged();
  expectDispatches(f, f.taskId, 'author');
  const next = recoveryCard(f.rpc, original, card.returnId);
  const manual = probeCommand(next, 'reviewer', false, 'manual');
  // Simulate losing the response. Read the original key before considering any new write.
  f.rpc('resolve_action_set', manual);
  await f.drain();
  f.reopen();
  f.tick();
  const passed = readReceipt(f.rpc, manual);
  assert.equal(passed.certification, 'ready');
  assert.equal(passed.continuation, 'manual');
  assert.notEqual(passed.attemptId, prior.attemptId);
  assert.deepEqual(readReceipt(f.rpc, failed), prior);
  assert.deepEqual(f.calls, ['reviewer/reviewer', 'reviewer/reviewer']);
  assert.equal(f.task(f.taskId).status, 'WAITING_INPUT');
  unchanged();
  expectDispatches(f, f.taskId, 'author');
  const fresh = recoveryCard(f.rpc, original, card.returnId);
  assert.equal(fresh.canRetryRouting, true);
  assert.notEqual(fresh.version, manual.version);
  const retry = {
    ...original,
    action: 'retry_routing',
    version: fresh.version,
    idempotencyKey: 'retry',
  } satisfies ResolveCommand;
  assert.throws(() => f.rpc('resolve_action_set', { ...retry, version: manual.version }), {
    status: 409,
  });
  const queued: ResolveReceipt = f.rpc('resolve_action_set', retry);
  assert.equal(queued.continuation, 'requeued');
  assert.equal(f.task(f.taskId).status, 'QUEUED');
  expectDispatches(f, f.taskId, 'author');
  assert.deepEqual(f.rpc('resolve_action_set', retry), { ...queued, duplicate: true });
  assert.throws(() => f.rpc('resolve_action_set', { ...retry, idempotencyKey: 'extra' }), {
    status: 409,
  });
  await waitForLaunch(f);
  unchanged();
  expectDispatches(f, f.taskId, 'author', 'reviewer');
});

test('42.5.1 42.8.1 a launcher changed after a successful probe invalidates continuation', async (t) => {
  const f = await recoveryEntry(t);
  const launcher = join(f.dir, 'fixture-launcher');
  writeFileSync(launcher, 'fixture one', { mode: 0o755 });
  const registry = new Registry(f.store);
  registry.register({ ...registry.get('author'), command: [launcher], launcher });
  f.tick();
  const original = originalItem(f.rpc, f.taskId);
  const card = recoveryCard(f.rpc, original);
  const command = probeCommand(card, 'author', true, 'drift');
  f.rpc('resolve_action_set', command);
  await f.drain();
  assert.equal(readReceipt(f.rpc, command).certification, 'ready');
  writeFileSync(launcher, 'fixture two with different bytes');
  f.reopen();
  f.tick();
  const result = readReceipt(f.rpc, command);
  assert.equal(result.certification, 'ready');
  assert.equal(result.continuation, 'invalidated');
  const current = recoveryCard(f.rpc, original, card.returnId);
  assert.equal(current.roles.find((r) => r.integrationId === 'author')?.reason, 'identity_changed');
  assert.throws(() => f.rpc('resolve_action_set', { ...command, idempotencyKey: 'stale' }), {
    status: 409,
  });
  // Even restoring the exact old binary cannot revive a consumed intent.
  writeFileSync(launcher, 'fixture one');
  f.tick();
  assert.equal(recoveryCard(f.rpc, original, card.returnId).canRetryRouting, true);
  assert.equal(f.task(f.taskId).status, 'WAITING_INPUT');
  assert.deepEqual(f.calls, ['author/developer']);
  expectDispatches(f, f.taskId);
});

test('42.5.1 a replacement request rejects the old settings link and late retry', async (t) => {
  const f = await recoveryEntry(t);
  const registry = new Registry(f.store);
  const author = registry.get('author');
  registry.observe('author', 'check', 'fail', 'synthetic');
  f.tick();
  const original = originalItem(f.rpc, f.taskId);
  const card = recoveryCard(f.rpc, original);
  const command = probeCommand(card, 'author', false, 'manual');
  f.rpc('resolve_action_set', command);
  await f.drain();
  const retryCard = recoveryCard(f.rpc, original, card.returnId);
  assert.equal(retryCard.canRetryRouting, true);
  const retry = {
    ...original,
    version: retryCard.version,
    action: 'retry_routing',
    idempotencyKey: 'resume',
  } satisfies ResolveCommand;
  f.rpc('resolve_action_set', retry);
  // Eligibility changes between a valid requeue and the next scheduling transaction.
  f.store.put('integrations', 'author', { ...author, quotaSnapshot: { state: 'limited' } });
  f.tick();
  const replacement = originalItem(f.rpc, f.taskId);
  assert.equal(replacement.itemId, original.itemId);
  assert.notEqual(replacement.requestId, original.requestId);
  f.reopen();
  const late = readReceipt(f.rpc, command);
  assert.equal(late.requestId, original.requestId);
  assert.equal(late.certification, 'ready');
  assert.equal(f.rpc('resolve_action_set', retry).duplicate, true);
  assert.throws(() => recoveryCard(f.rpc, original, card.returnId), { status: 409 });
  assert.throws(() => recoveryCard(f.rpc, replacement, card.returnId), { status: 409 });
  assert.throws(() => f.rpc('resolve_action_set', { ...retry, idempotencyKey: 'stale' }), {
    status: 409,
  });
  for (const [state, reason] of [
    ['limited', 'quota'],
    ['auth_failed', 'login'],
  ] as const) {
    f.store.put('integrations', 'author', { ...author, quotaSnapshot: { state } });
    const view = recoveryCard(f.rpc, replacement);
    const role = view.roles.find((r) => r.integrationId === 'author');
    assert.equal(role?.reason, reason);
    assert.equal(role.canRetry, false);
    assert.equal(view.canRetryRouting, false);
    assert.throws(() => f.rpc('resolve_action_set', probeCommand(view, 'author', false, state)), {
      status: 409,
    });
  }
  f.store.put('integrations', 'author', author);
  f.tick();
  assert.deepEqual(originalItem(f.rpc, f.taskId), replacement);
  assert.equal(recoveryCard(f.rpc, replacement).canRetryRouting, true);
  assert.deepEqual(f.calls, ['author/developer']);
  expectDispatches(f, f.taskId);
});

test('42.5.1 42.8.1 a revised contract supersedes a ready but unconsumed request', async (t) => {
  const f = await recoveryEntry(t);
  const { taskId, rpc } = f;
  const registry = new Registry(f.store);
  registry.observe('author', 'check', 'fail', 'synthetic');
  f.tick();
  const original = originalItem(rpc, taskId);
  const card = recoveryCard(rpc, original);
  const command = probeCommand(card, 'author', true, 'before-revision');
  rpc('resolve_action_set', command);
  await f.drain();
  const ready = readReceipt(rpc, command);
  assert.equal(ready.certification, 'ready');
  assert.equal(ready.continuation, 'pending');
  const { id: revisionId } = rpc('contract_revision_create', {
    taskId,
    diff: { goal: 'Implement multiply for the revised contract' },
  });
  const { previewDigest } = rpc('contract_revision_get', { revisionId });
  rpc('contract_revision_confirm', { revisionId, previewDigest, idempotencyKey: 'revision' });
  // A separately authorized revision queues the new spec. Make it open its own
  // routing request, then restore eligibility without authorizing a new retry.
  const author = registry.get('author');
  f.store.put('integrations', 'author', { ...author, quotaSnapshot: { state: 'limited' } });
  f.tick();
  const replacement = originalItem(rpc, taskId);
  assert.notEqual(replacement.requestId, original.requestId);
  f.store.put('integrations', 'author', author);
  f.reopen();
  f.tick();
  assert.deepEqual(readReceipt(rpc, command), { ...ready, continuation: 'invalidated' });
  assert.throws(() => recoveryCard(rpc, original, card.returnId), { status: 409 });
  assert.equal(recoveryCard(rpc, replacement).canRetryRouting, true);
  assert.equal(f.task(taskId).status, 'WAITING_INPUT');
  expectDispatches(f, taskId);
});

test('42.5.1 Web settings returns and recovery writes cannot cross projects or sessions', async (t) => {
  const f = await recoveryEntry(t);
  const peer = await routingPeer(f, 'p2');
  new Registry(f.store).observe('author', 'check', 'fail', 'synthetic');
  f.tick();
  const original = originalItem(f.rpc, f.taskId);
  const other = originalItem(f.rpc, peer, 'p2');
  const server = await serve(f.app);
  try {
    const session = await fetch(server.url + '/session', {
      method: 'POST',
      headers: { origin: server.url },
    });
    assert.equal(session.status, 200);
    const cookie = session.headers.get('set-cookie')?.split(';')[0];
    assert.ok(cookie);
    await session.text();
    const post = async (method: string, params: object, status: number) => {
      const response = await fetch(server.url + '/api', {
        method: 'POST',
        headers: { cookie, origin: server.url, 'content-type': 'application/json' },
        body: JSON.stringify({ method, params }),
      });
      assert.equal(response.status, status, method);
      return response.json();
    };
    const card = (await post('resolve_action_get', original, 200)) as ResolveAction;
    const command = probeCommand(card, 'author', false, 'one');
    await post(
      'resolve_action_get',
      { ...original, projectId: 'p2', returnId: card.returnId },
      403,
    );
    await post('resolve_action_get', { ...other, returnId: card.returnId }, 409);
    await post('resolve_action_set', { ...command, projectId: 'p2' }, 403);
    await post('resolve_action_set', { ...command, ...other }, 409);
    const lookup = { projectId: 'p', taskId: f.taskId, idempotencyKey: command.idempotencyKey };
    await post('resolve_receipt_get', lookup, 404);
    for (const via of ['cli', 'mcp'] as const) {
      assert.throws(() => f.app.dispatch(f.owner, 'resolve_action_set', command, via), {
        status: 403,
      });
    }
    assert.throws(
      () =>
        f.app.dispatch(
          { ...f.owner, taskIds: [] },
          'resolve_action_set',
          command,
          'command_center',
          'session',
        ),
      { status: 403 },
    );
    assert.deepEqual(f.calls, []);
    await post('resolve_action_set', command, 200);
    await f.drain();
    const receipt = (await post('resolve_receipt_get', lookup, 200)) as ResolveReceipt;
    assert.equal(receipt.certification, 'ready');
    await post(
      'resolve_receipt_get',
      { projectId: 'p2', taskId: peer, idempotencyKey: 'one' },
      409,
    );
    resetCredential(f.dir, f.owner.id);
    await post('resolve_action_get', original, 401);
    assert.deepEqual(f.calls, ['author/developer']);
    expectDispatches(f, f.taskId);
    expectDispatches(f, peer);
  } finally {
    await server.close();
  }
});

test('42.5.1 a revoked owner cannot resume through a ready attempt after restart', async (t) => {
  const f = await recoveryEntry(t);
  new Registry(f.store).observe('author', 'check', 'fail', 'synthetic');
  f.tick();
  const original = originalItem(f.rpc, f.taskId);
  const card = recoveryCard(f.rpc, original);
  const command = probeCommand(card, 'author', true, 'revoked');
  const started: ResolveReceipt = f.rpc('resolve_action_set', command);
  resetCredential(f.dir, f.owner.id);
  await f.drain();
  f.reopen();
  f.tick();
  const current = f.auth.localOwner()!;
  assert.throws(
    () =>
      f.app.dispatch(
        current,
        'resolve_action_get',
        { ...original, returnId: card.returnId },
        'command_center',
        'new',
      ),
    { status: 409 },
  );
  assert.throws(
    () =>
      f.app.dispatch(
        current,
        'resolve_receipt_get',
        {
          projectId: original.projectId,
          taskId: original.taskId,
          idempotencyKey: command.idempotencyKey,
        },
        'command_center',
        'new',
      ),
    { status: 404 },
  );
  const row = f.store.get<{ receipt: ResolveReceipt }>('submissions', 'resolve:' + started.ticket);
  assert.equal(row?.receipt.continuation, 'invalidated');
  assert.equal(f.task(f.taskId).status, 'WAITING_INPUT');
  expectDispatches(f, f.taskId);
});

test('42.5.2 declining the proposed dependency never starts a build, even after replay', async (t) => {
  const f = missingDependency(t);
  const card = recoveryCard(f.rpc, f.original);
  assert.equal(card.kind, 'dependency');
  assert.equal(card.blockedBy, null);
  const preview = card.dependency;
  assert.ok(preview);
  assert.equal(preview.ecosystem, 'npm');
  assert.equal(preview.scope, 'one_cache_build');
  assert.equal(preview.lockfileHash, f.lockfileHash);
  assert.equal(preview.scripts, false);
  assert.equal(preview.network, true);
  assert.ok(preview.files.includes('package-lock.json'));
  assert.ok(
    preview.changes.some((c) => c.name === 'fixture-lib' && c.from === null && c.to === '2.0.0'),
  );
  const command = {
    ...f.original,
    version: card.version,
    action: 'reject_dependency',
    previewDigest: preview.digest,
    idempotencyKey: 'reject',
  } satisfies ResolveCommand;
  const approve = { ...command, action: 'approve_dependency' };
  assert.throws(() => f.rpc('resolve_action_set', { ...approve, previewDigest: 'different' }), {
    status: 409,
  });
  assert.throws(() => f.rpc('resolve_action_set', { ...approve, scripts: true }), { status: 400 });
  f.noBuild();
  const rejected: ResolveReceipt = f.rpc('resolve_action_set', command);
  assert.equal(rejected.dependency, 'rejected');
  assert.equal(rejected.buildJobId, null);
  assert.throws(
    () =>
      f.rpc('deps_cache_build', {
        projectId: 'p',
        ecosystem: 'npm',
        lockfileHash: f.lockfileHash,
        idempotencyKey: 'unscoped',
      }),
    { status: 409 },
  );
  f.tick();
  f.noBuild();
  await f.restart();
  assert.deepEqual(readReceipt(f.rpc, command), rejected);
  assert.deepEqual(f.rpc('resolve_action_set', command), { ...rejected, duplicate: true });
  assert.throws(() => f.rpc('resolve_action_set', approve), { status: 409 });
  f.tick();
  f.noBuild();
});

test('42.5.2 a scoped build resumes only its original request across restart', async (t) => {
  const f = missingDependency(t, true);
  const peer = f.peer();
  const card = recoveryCard(f.rpc, f.original);
  assert.ok(card.dependency);
  const command = {
    ...f.original,
    version: card.version,
    action: 'approve_dependency',
    previewDigest: card.dependency.digest,
    idempotencyKey: 'allow-one',
  } satisfies ResolveCommand;
  const accepted: ResolveReceipt = f.rpc('resolve_action_set', command);
  assert.equal(accepted.dependency, 'approved');
  assert.equal(accepted.buildJobId, null);
  f.tick();
  assert.equal(await f.drainBuild(), 1);
  const job = readReceipt(f.rpc, command).buildJobId;
  assert.ok(job);
  assert.equal(f.answer(f.original.requestId), job);
  assert.equal(f.answer(peer.requestId), null);
  await f.restart();
  assert.equal(readReceipt(f.rpc, command).buildJobId, job);
  assert.equal(f.answer(peer.requestId), null);
  assert.equal(await f.drainBuild(), 1);
});

test('42.5.2 a generic answer cannot authorize or consume a dependency decision', (t) => {
  const f = missingDependency(t);
  const { taskId, requestId } = f.original;
  assert.throws(() => f.rpc('tasks_answer', { taskId, requestId, text: 'approve_dependency' }), {
    status: 409,
  });
  f.tick();
  assert.deepEqual(originalItem(f.rpc, taskId), f.original);
  f.noBuild();
});

test('42.5.2 a late certification receipt cannot restart a cancelled task', async (t) => {
  const f = await recoveryEntry(t);
  new Registry(f.store).observe('author', 'check', 'fail', 'synthetic');
  f.tick();
  const original = originalItem(f.rpc, f.taskId);
  const command = probeCommand(recoveryCard(f.rpc, original), 'author', true, 'cancelled');
  const pending: ResolveReceipt = f.rpc('resolve_action_set', command);
  assert.equal(pending.certification, 'certifying');
  const target = { projectId: 'p', taskId: f.taskId };
  const version = f.rpc('task_stop_get', target).version;
  assert.equal(
    f.rpc('task_stop_request', { ...target, version, idempotencyKey: 'cancel' }).accepted,
    true,
  );
  await f.drain();
  f.reopen();
  f.tick();
  const late = readReceipt(f.rpc, command);
  assert.equal(late.attemptId, pending.attemptId);
  assert.equal(late.certification, 'ready');
  assert.equal(late.continuation, 'invalidated');
  assert.equal(f.task(f.taskId).status, 'CANCELLED');
  assert.throws(() => recoveryCard(f.rpc, original), { status: 409 });
  expectDispatches(f, f.taskId);
});

test('42.5.2 42.8.1 an unconfirmed stop retains the workspace and blocks a peer through restart', async (t) => {
  const f = await recoveryEntry(t);
  const run = await holdRun(f, 'author');
  const taskId = f.taskId;
  const peer = await routingPeer(f, 'p');
  const workspace = f.task(taskId).workspace;
  const execute = FakeDriver.prototype.execute;
  t.mock.method(FakeDriver.prototype, 'execute', function (this: FakeDriver, e: Effect) {
    if (e.kind === 'cancel' && e.runId === run) this.stopConfirmed = false;
    return execute.call(this, e);
  });
  const target = { projectId: 'p', taskId };
  const read = { ...target, idempotencyKey: 'stop' };
  const before: TaskStopReceipt = f.rpc('task_stop_get', target);
  assert.equal(before.canCancel, true);
  assert.equal(before.attemptId, run);
  const command = { ...read, version: before.version };
  assert.throws(() => f.app.dispatch(f.owner, 'task_stop_request', command, 'mcp'), {
    status: 403,
  });
  assert.throws(() => f.rpc('task_stop_request', { ...command, version: 'obsolete' }), {
    status: 409,
  });
  assert.throws(() => f.rpc('task_stop_get', read), { status: 404 });
  const accepted: TaskStopReceipt = f.rpc('task_stop_request', command);
  assert.equal(accepted.state, 'requested');
  const held = () => {
    const receipt: TaskStopReceipt = f.rpc('task_stop_get', read);
    assert.equal(receipt.attemptId, run);
    assert.equal(receipt.operationId, before.operationId);
    assert.equal(receipt.accepted, true);
    assert.equal(receipt.stopConfirmed, false);
    assert.equal(receipt.executionHeld, true);
    assert.equal(receipt.canCancel, false);
    assert.equal(f.task(taskId).activeRun, run);
    assert.equal(f.task(taskId).workspace, workspace);
    assert.equal(
      f.store.db
        .prepare('SELECT run_id FROM ownership WHERE task_id=? AND workspace=?')
        .get(taskId, workspace)?.run_id,
      run,
    );
    assert.equal(f.app.flow.get(taskId).candidateId, null);
    assert.equal(f.task(peer).status, 'QUEUED');
    expectDispatches(f, taskId, 'author');
    expectDispatches(f, peer);
  };
  held();
  f.tick();
  held();
  assert.equal(f.store.get<Effect>('effects', 'cancel:' + run)?.status, 'unknown');
  f.reopen();
  f.tick();
  held();
  assert.equal(f.rpc('task_stop_request', command).duplicate, true);
  assert.throws(() => f.rpc('task_stop_get', { ...read, taskId: peer }), { status: 409 });
  // Only a late executor stop, reconciled by the normal loop, can release this owner.
  f.release('author', run);
  f.reopen();
  await f.until(() => f.task(taskId).status === 'CANCELLED');
  const stopped: TaskStopReceipt = f.rpc('task_stop_get', read);
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.attemptId, run);
  assert.equal(stopped.accepted, true);
  assert.equal(stopped.stopConfirmed, true);
  assert.equal(stopped.executionHeld, false);
  assert.equal(
    f.store.db.prepare('SELECT 1 FROM ownership WHERE task_id=?').get(taskId),
    undefined,
  );
  assert.equal(f.app.flow.get(taskId).candidateId, null);
  await waitForLaunch(f, peer);
  const driver = f.app.drivers('author');
  try {
    assert.ok(driver instanceof FakeDriver);
    assert.deepEqual(
      driver.operations('cancel').map((row) => row.key),
      ['cancel:' + run],
    );
  } finally {
    driver.close();
  }
  expectDispatches(f, taskId, 'author');
  expectDispatches(f, peer, 'author');
});

import { Core } from '../../src/core/core.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { setup } from '../support/helpers.js';
import { start, routingFixture } from './trusted-delivery.js';
import { activeOperation, intentOf, operationDir } from '../../src/core/operations.js';
import { DispatchCommitError } from '../../src/workflow/dispatch.js';
import type { CheckRun, Pipeline } from '../../src/domain/types.js';
import type { Store } from '../../src/store/store.js';

const windows = ['pending', 'running', 'external'] as const;
const outcomes = ['normal', 'cancel', 'stale'] as const;

async function waitFor(predicate: () => boolean) {
  const deadline = Date.now() + 20000;
  while (!predicate()) {
    if (Date.now() > deadline) assert.fail('missing execution evidence');
    await delay(20);
  }
}

function interrupt(
  store: Store,
  owner: string,
  window: 'before_commit' | 'after_commit' | 'after_claim',
) {
  store.fault = (point) => {
    if (point !== window || !activeOperation(store, owner)) return;
    store.fault = undefined;
    throw new DispatchCommitError('interrupted at ' + point);
  };
}
function trace(store: Store, id: string) {
  return store.db
    .prepare(
      `SELECT id,state,created_at,claimed_at,finished_at,consumed_at,result_hash,
    json_extract(doc,'$.action') action,json_extract(doc,'$.attempt') attempt FROM operations WHERE id=?`,
    )
    .get(id)!;
}

for (const window of windows)
  for (const outcome of outcomes) {
    test('41.3.8 A ' + window + ' restart ' + outcome + ' with old and duplicate receipts', (t) => {
      const h = setup();
      t.after(() => h.close());
      const { id } = h.task();
      h.core.queue(id);
      h.core.launch(id);
      const effect = h.effect('launch');
      if (window === 'running') h.core.step();
      if (window === 'external') {
        h.store.fault = (point) => {
          if (point === 'after_external') throw new Error('lost ack');
        };
        assert.throws(() => h.core.step(), /lost ack/);
        assert.equal(h.effect('launch').status, 'sending');
      }
      h.restart();
      const task = () => h.core.task(id);
      assert.equal(h.core.facts(id).ownership.length, 1);
      if (outcome === 'cancel') h.core.cancel(id);
      if (outcome === 'stale') h.core.revise(id, 'change the contract');
      const before = h.driver.operations('launch').length;
      h.core.recover();
      h.core.step();
      h.core.recover();
      assert.equal(h.core.ack(effect.key, effect.generation - 1, { proof: 'old' }), false);
      assert.equal(
        h.core.ack(effect.key, effect.generation, { sessionId: 'duplicate', proof: 'late' }),
        false,
      );
      if (outcome === 'normal') {
        assert.equal(task().activeRun, effect.runId);
        assert.equal(h.effect('launch').status, 'done');
        h.finishAttempt(task());
      } else {
        assert.equal(task().activeRun, null);
        assert.equal(task().status, outcome === 'cancel' ? 'CANCELLED' : 'QUEUED');
      }
      assert.equal(h.core.facts(id).ownership.length, 0);
      const launches = h.driver.operations('launch').length;
      assert.equal(launches, window === 'pending' && outcome !== 'normal' ? 0 : 1);
      t.diagnostic(
        JSON.stringify({
          executor: 'A',
          window,
          outcome,
          operation: effect.key,
          before,
          launches,
          events: h.core.facts(id).events.map((e) => e.kind),
          state: task().status,
        }),
      );
    });

    test(
      '41.3.8 C ' + window + ' restart ' + outcome + ' with old and duplicate receipts',
      async (t) => {
        const f = await routingFixture(t);
        const id = f.taskId,
          owner = 'task:' + id;
        const view = () => f.rpc('tasks_get', { taskId: id });
        if (window === 'pending') {
          interrupt(f.store, owner, 'after_commit');
          assert.throws(() => f.tick(), /interrupted/);
        } else f.tick();
        const op = activeOperation(f.store, owner)!;
        const i = intentOf(op);
        assert.equal(i.action, 'check');
        assert.ok(i.binding.tree);
        assert.equal(i.binding.checkSetVersion, 1);
        const result = join(operationDir(f.store, op.id), 'result.json');
        if (window === 'running') {
          await waitFor(() => existsSync(join(operationDir(f.store, op.id), 'claim-' + i.attempt)));
          assert.ok(!existsSync(result));
        }
        if (window === 'external') {
          await waitFor(() => existsSync(result));
          assert.equal(f.store.all<CheckRun>('checks').filter((c) => c.taskId === id).length, 0);
        }
        f.restart();
        assert.equal(view().execution.operationId, op.id);
        if (outcome === 'cancel') {
          for (let n = 0; n < 2; n++) f.rpc('tasks_cancel', { taskId: id });
          assert.equal(view().execution.stopRequested, true);
          assert.equal(view().execution.stopConfirmed, false);
          assert.deepEqual(view().execution.allowedActions, []);
        }
        if (outcome === 'stale')
          f.store.put('tasks', id, { ...f.task(id), specVersion: f.task(id).specVersion + 1 });
        if (window === 'pending' && outcome === 'normal') f.tick();
        if (outcome === 'normal') {
          await waitFor(() => existsSync(result));
          const charge = t.mock.method(Core.prototype, 'charge');
          const raw = readFileSync(result, 'utf8');
          writeFileSync(result, JSON.stringify({ ...JSON.parse(raw), attempt: 'other' }));
          f.tick();
          assert.equal(view().execution.state, 'unknown');
          assert.equal(f.store.get<Pipeline>('pipelines', id)!.baselineIds.length, 0);
          writeFileSync(result, raw);
          f.tick();
          const p = f.store.get<Pipeline>('pipelines', id)!;
          assert.equal(p.baselineIds.length, 1);
          assert.equal(trace(f.store, op.id).state, 'applied');
          assert.equal(charge.mock.callCount(), 1);
          assert.equal(f.task(id).spentMs, JSON.parse(raw).elapsedMs);
          writeFileSync(result, raw);
          f.tick();
          assert.equal(charge.mock.callCount(), 1);
          assert.deepEqual(f.store.get<Pipeline>('pipelines', id)!.baselineIds, p.baselineIds);
        } else {
          await f.until(() => !activeOperation(f.store, owner));
          assert.equal(trace(f.store, op.id).state, outcome === 'cancel' ? 'cancelled' : 'stale');
          assert.equal(f.store.get<Pipeline>('pipelines', id)!.baselineIds.length, 0);
          const runs = f.store.all<CheckRun>('checks').filter((c) => c.taskId === id);
          assert.equal(runs.length, window === 'pending' ? 0 : 1);
          assert.ok(runs.every((r) => r.ineligibleAt && !r.passed));
          assert.equal(f.task(id).activeRun, null);
          if (outcome === 'cancel') assert.equal(f.task(id).status, 'CANCELLED');
        }
        t.diagnostic(
          JSON.stringify({
            executor: 'C',
            window,
            outcome,
            ...trace(f.store, op.id),
            status: f.task(id).status,
          }),
        );
      },
    );

    test(
      '41.3.8 W ' + window + ' restart ' + outcome + ' with old and duplicate receipts',
      async (t) => {
        const f = await start(t),
          q = await f.enqueue();
        const owner = 'merge:' + q.entryId;
        const view = () =>
          f
            .rpc('merge_queue_list', { projectId: 'p' })
            .queue.find((v: { id: string }) => v.id === q.entryId);
        if (window === 'pending') interrupt(f.store, owner, 'after_commit');
        if (window === 'running') f.hook('pre-commit', 'sleep 0.6');
        f.tick();
        const op = activeOperation(f.store, owner)!;
        const i = intentOf(op);
        assert.equal(i.action, 'hooks');
        assert.equal(i.binding.target?.target_revision_at_start, q.target);
        const dir = operationDir(f.store, op.id),
          result = join(dir, 'result.json');
        if (window === 'pending') assert.equal(op.state, 'pending');
        if (window === 'running') {
          await waitFor(() => existsSync(join(dir, 'pre-commit')));
          assert.ok(!existsSync(result));
        }
        if (window === 'external') await waitFor(() => existsSync(result));
        f.restart();
        assert.equal(view().execution.operationId, op.id);
        if (outcome === 'cancel') {
          assert.equal(view().canCancel, true);
          assert.equal(view().cancelDisabledReason, null);
          assert.deepEqual(view().execution.allowedActions, ['merge_cancel']);
          for (let n = 0; n < 2; n++) {
            const ack = f.rpc('merge_cancel', { entryId: q.entryId });
            assert.equal(ack.stopRequested, true);
            assert.equal(ack.cancelled, false);
          }
          const waiting = view();
          assert.equal(waiting.canCancel, false);
          assert.equal(waiting.cancelDisabledReason, 'stop_requested');
          assert.deepEqual(waiting.execution.allowedActions, []);
          assert.equal(waiting.execution.stopRequested, true);
          assert.equal(waiting.execution.stopConfirmed, false);
          await f.until(() => q.row().state === 'cancelled');
          assert.equal(view(), undefined);
          assert.equal(f.head(), q.target);
          assert.equal(trace(f.store, op.id).state, 'cancelled');
        } else if (outcome === 'stale') {
          f.commit('limits.py', 'CAP = 7\n', 'test(merge): move target while suspended');
          const next = f.head();
          await f.until(() => q.row().state === 'rebasing');
          assert.equal(q.row().squash_revision, null);
          assert.equal(f.head(), next);
        } else {
          if (window === 'pending') f.tick();
          await waitFor(() => existsSync(result));
          const raw = readFileSync(result, 'utf8');
          writeFileSync(result, JSON.stringify({ ...JSON.parse(raw), bindingHash: 'old' }));
          f.tick();
          assert.equal(view().execution.state, 'unknown');
          assert.equal(q.row().squash_revision, null);
          writeFileSync(result, raw);
          f.tick();
          await f.until(() => q.row().state === 'merged');
          const sha = f.head();
          writeFileSync(result, raw);
          f.restart();
          f.tick();
          assert.equal(f.head(), sha);
          assert.equal(f.g(['rev-parse', 'HEAD^']), q.target);
          assert.deepEqual(
            f.store.db
              .prepare(
                "SELECT json_extract(doc,'$.action') a FROM operations WHERE owner=? ORDER BY rowid",
              )
              .all(owner)
              .map((r) => r.a),
            ['hooks', 'sign', 'sync'],
          );
        }
        t.diagnostic(
          JSON.stringify({
            executor: 'W',
            window,
            outcome,
            ...trace(f.store, op.id),
            status: q.row().state,
            sha: f.head(),
          }),
        );
      },
    );
  }

test('merge cancellation protects signing, push and local sync even after a previous grant', async (t) => {
  const f = await start(t, 'clean');
  const q = await f.enqueue();
  const list = () => f.rpc('merge_queue_list', { projectId: 'p' });
  assert.equal(list().queue[0].canCancel, true);
  const seen = new Set<string>();
  await f.until(() => {
    const op = activeOperation(f.store, 'merge:' + q.entryId);
    if (op) {
      const { action } = intentOf(op);
      if (['sign', 'push', 'sync'].includes(action) && !seen.has(action)) {
        seen.add(action);
        const entry = list().queue[0];
        assert.equal(entry.execution.operationId, op.id);
        assert.equal(entry.canCancel, false);
        assert.equal(entry.cancelDisabledReason, 'protected_state');
        assert.deepEqual(entry.execution.allowedActions, []);
        assert.throws(() => f.rpc('merge_cancel', { entryId: q.entryId }), /cannot cancel/);
        assert.equal(activeOperation(f.store, op.owner)?.cancel_by, null);
      }
    }
    return ['merged', 'failed'].includes(String(q.row().state));
  });
  assert.deepEqual([...seen], ['sign', 'push', 'sync']);
  const entry = list().merged[0];
  assert.equal(entry.id, q.entryId);
  assert.equal(entry.pushStatus, 'pushed');
  assert.equal(f.remoteHead(), q.row().merged_revision);
  assert.equal(f.head(), f.remoteHead());
});

test('41.3.3 check intent rollback leaves neither the candidate cursor nor a worker', async (t) => {
  const f = await routingFixture(t);
  interrupt(f.store, 'task:' + f.taskId, 'before_commit');
  assert.throws(() => f.tick(), /interrupted/);
  assert.equal(f.store.get<Pipeline>('pipelines', f.taskId)?.baselineCandidateId, null);
  assert.equal(f.store.db.prepare('SELECT count(*) n FROM operations').get()?.n, 0);
  assert.ok(!existsSync(f.store.path + '.operations'));
});

test('41.3.3 fence a late starter after claim before spawn', async (t) => {
  const f = await routingFixture(t);
  const owner = 'task:' + f.taskId;
  interrupt(f.store, owner, 'after_claim');
  assert.throws(() => f.tick(), /interrupted/);
  const original = activeOperation(f.store, owner)!;
  const old = intentOf(original);
  assert.equal(original.state, 'running');
  f.restart();
  await f.until(() => !!f.store.get<Pipeline>('pipelines', f.taskId)?.baselineIds.length);
  const path = join(operationDir(f.store, original.id), 'claim-' + old.attempt);
  assert.equal(readFileSync(path, 'utf8'), 'revoked');
  assert.throws(() => writeFileSync(path, 'late', { flag: 'wx' }), { code: 'EEXIST' });
  const row = trace(f.store, original.id);
  assert.equal(row.state, 'applied');
  assert.notEqual(row.attempt, old.attempt);
  assert.deepEqual(f.store.get<Pipeline>('pipelines', f.taskId)?.baselineIds, [row.attempt]);
});

for (const change of ['candidate', 'check version'])
  test('41.3.5 stale ' + change + ' cannot count towards the gate', async (t) => {
    const f = await routingFixture(t);
    const id = f.taskId,
      owner = 'task:' + id;
    f.tick();
    const op = activeOperation(f.store, owner)!;
    await waitFor(() => existsSync(join(operationDir(f.store, op.id), 'result.json')));
    const p = f.store.get<Pipeline>('pipelines', id)!;
    assert.ok(p.baselineCandidateId);
    if (change === 'candidate') p.baselineCandidateId = null;
    else p.checkSetVersion = 2;
    f.store.put('pipelines', id, p);
    f.restart();
    f.app.draining = true;
    f.tick();
    assert.equal(trace(f.store, op.id).state, 'stale');
    const old = f.store.get<CheckRun>('checks', intentOf(op).attempt)!;
    assert.ok(old.ineligibleAt && !old.passed);
    assert.deepEqual(f.store.get<Pipeline>('pipelines', id)?.baselineIds, []);
    assert.equal(f.task(id).spentMs, 0);
  });

test('41.3.5 a revision during a queued baseline waits for confirmed stop', async (t) => {
  const f = await routingFixture(t);
  const taskId = f.taskId;
  f.tick();
  const before = f.task(taskId);
  assert.equal(before.status, 'QUEUED');
  const op = activeOperation(f.store, 'task:' + taskId)!;
  const rev = f.rpc('contract_revision_create', {
    taskId,
    diff: { goal: 'Implement a product and check the bound' },
  });
  const view = f.rpc('contract_revision_get', { revisionId: rev.id });
  assert.equal(view.preview.requiresStop, true);
  const confirmed = f.rpc('contract_revision_confirm', {
    revisionId: rev.id,
    previewDigest: view.previewDigest,
    idempotencyKey: 'stop-before-update',
  });
  assert.equal(confirmed.revision.state, 'applying');
  assert.equal(f.task(taskId).specVersion, before.specVersion);
  assert.equal(f.task(taskId).stopRequested, 'contract_revision');
  f.restart();
  await f.until(() => f.task(taskId).specVersion > before.specVersion);
  assert.equal(f.task(taskId).specVersion, before.specVersion + 1);
  assert.equal(trace(f.store, op.id).state, 'cancelled');
  assert.equal(f.task(taskId).activeRun, null);
  assert.equal(f.store.get<Pipeline>('pipelines', taskId)?.baselineIds.length, 0);
});

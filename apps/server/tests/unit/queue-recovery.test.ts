import { reportVersions } from '../support/draft-rpc.js';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type {
  CheckRun,
  MergeRecoveryAction,
  MergeRecoveryBinding,
} from '../../src/domain/types.js';
import { activeOperation, intentOf } from '../../src/core/operations.js';
import { recoverMergeEntry, type MergeQueueListResult } from '../../src/workflow/merge.js';
import type { DesktopNoticePayload, NoticeDeliveryDoc } from '../../src/server/notify.js';
import type { NeedsYouItem } from '../../src/server/types.js';
import { SAMPLE_PERCENT } from '../../src/store/delivery-audits.js';
import { routingPeer, start } from '../acceptance/trusted-delivery.js';

type Fixture = Awaited<ReturnType<typeof start>>;

function queue(f: Fixture, projectId = 'p'): MergeQueueListResult {
  return f.rpc('merge_queue_list', { projectId });
}

function needs(f: Fixture): NeedsYouItem[] {
  const items: NeedsYouItem[] = f
    .rpc('needs_you_list', { projectId: 'p' })
    .items.filter((n: NeedsYouItem) => n.taskId === f.taskId);
  // Completion can independently select the task for a green audit. It must survive recovery.
  const sampled = f.store.db
    .prepare('SELECT 1 FROM green_samples WHERE task_id=? AND draw<?')
    .get(f.taskId, SAMPLE_PERCENT);
  assert.equal(items.filter((n) => n.kind === 'green_sample').length, sampled ? 1 : 0);
  return items.filter((n) => n.kind !== 'green_sample');
}

function recover(f: Fixture, binding: MergeRecoveryBinding, action: MergeRecoveryAction) {
  return f.rpc('merge_recover', { ...binding, action });
}

function settle(f: Fixture, entryId: string) {
  return f.until(
    () =>
      !f.store.db
        .prepare(
          "SELECT 1 FROM operations WHERE owner=? AND state IN ('pending','running','unknown','ready')",
        )
        .get('merge:' + entryId),
  );
}

test('42.1.1 a missing target then identity blocks just the original FIFO head across restart', async (t) => {
  const f = await start(t);
  await f.run();
  const nextRequest = await f.competingTask();
  const peer = await routingPeer(f, 'p2');
  await f.until(() => ['DONE', 'WAITING_INPUT', 'FAILED'].includes(f.task(peer).status));
  assert.equal(f.task(peer).status, 'DONE');
  const q = await f.enqueue();
  const next = f.rpc('merge_enqueue', nextRequest);
  const other = f.rpc('merge_enqueue', {
    projectId: 'p2',
    taskId: peer,
    candidateId: f.app.flow.get(peer).candidateId,
    specVersion: f.task(peer).specVersion,
    ...reportVersions(f.rpc('task_report_get', { taskId: peer })),
    idempotencyKey: 'other-entry',
  });
  assert.equal(f.store.hasMergeBlocks, true);
  const desktop = () =>
    f.app
      .serviceEvents(f.owner)
      .filter(
        (e) =>
          e.kind === 'notice.deliver' &&
          'itemId' in e &&
          String(e.itemId).startsWith('merge:' + q.entryId + ':'),
      ) as unknown as DesktopNoticePayload[];
  const observe = () => {
    f.tick();
    const [first, second] = queue(f).queue;
    assert.equal(first.id, q.entryId);
    assert.equal(second.id, next.id);
    assert.equal(second.state, 'queued');
    assert.equal(f.task(f.taskId).status, 'DONE');
    assert.equal(q.row().squash_revision, null);
    assert.equal(f.head(), q.target);
    const items = needs(f);
    const block = first.recovery?.block;
    if (block) {
      assert.equal(block.targetRef, f.branch);
      assert.deepEqual(first.recovery?.allowedActions, ['recheck', 'withdraw']);
      assert.deepEqual(items[0]?.mergeBlock, block);
      assert.equal(items[0].itemId, 'merge:' + q.entryId + ':' + block.generation);
      assert.equal(items[0].createdAt, block.firstSeen);
      const notices: NoticeDeliveryDoc[] = f.rpc('notices_list', { projectId: 'p' }).notices;
      const deliveries = notices.filter((d) => d.todoId === items[0].itemId);
      assert.deepEqual(deliveries.map((d) => d.channel).sort(), ['desktop', 'in_app']);
      assert.equal(deliveries.find((d) => d.channel === 'in_app')?.state, 'sent');
      assert.equal(
        f.store.db
          .prepare("SELECT count(*) n FROM events WHERE kind='merge_blocked' AND task_id=?")
          .get(f.taskId)?.n,
        block.generation,
      );
    }
    return { reason: block?.reason, generation: block?.generation, items: items.length };
  };
  f.g(['branch', '-m', 'parked']);
  const absent = observe();
  const [notice] = desktop();
  assert.equal(notice.itemId, needs(f)[0].itemId);
  assert.equal(f.app.resolveExchangeTarget(f.owner, notice).redirectTo, notice.target);
  const stale = queue(f).queue[0].recovery!.binding;
  assert.deepEqual(observe(), absent);
  assert.deepEqual(queue(f).queue[0].recovery!.binding, stale);
  await f.until(() => queue(f, 'p2').merged.some((entry) => entry.id === other.id));
  assert.throws(() => f.rpc('merge_process_next', { entryId: next.id }), /FIFO/);
  f.restart();
  assert.deepEqual(observe(), absent);
  f.g(['branch', '-m', f.branch]);
  f.g(['config', '--local', 'user.email', '']);
  const identity = observe();
  assert.match(f.app.resolveExchangeTarget(f.owner, notice).redirectTo, /needKind=expired/);
  assert.equal(
    desktop().some((n) => n.itemId === notice.itemId),
    false,
  );
  const current = queue(f).queue[0].recovery!.binding;
  assert.equal(current.generation, 2);
  assert.equal(queue(f).queue[0].recovery!.block?.expectedHead, q.target);
  f.restart();
  assert.deepEqual(observe(), identity);
  assert.deepEqual(
    [absent, identity],
    [
      { reason: 'target_missing', generation: 1, items: 1 },
      { reason: 'identity_missing', generation: 2, items: 1 },
    ],
  );
  const request = { ...current, action: 'withdraw' };
  for (const via of ['cli', 'mcp', 'agent'] as const) {
    assert.throws(() => f.app.dispatch(f.owner, 'merge_recover', request, via), { status: 403 });
    assert.deepEqual(
      f.app.dispatch(f.owner, 'merge_queue_list', { projectId: 'p' }, via).queue[0].recovery
        .allowedActions,
      [],
    );
  }
  const revoked = { ...f.owner, taskIds: [nextRequest.taskId] };
  assert.throws(() => f.app.dispatch(revoked, 'merge_recover', request, 'command_center'), {
    status: 403,
  });
  assert.throws(() => f.app.resolveExchangeTarget(revoked, notice), { status: 403 });
  assert.ok(
    !f.app
      .dispatch(revoked, 'notices_list', {})
      .notices.some((d: NoticeDeliveryDoc) => d.taskId === f.taskId),
  );
  assert.deepEqual(
    f.app
      .dispatch(revoked, 'merge_queue_list', { projectId: 'p' })
      .queue.map((e: { id: string }) => e.id),
    [next.id],
  );
  assert.throws(() => f.rpc('merge_recover', { ...request, autoPush: true }), { status: 400 });
  const before = f.store.db.prepare('SELECT total_changes() n').get()!.n;
  assert.throws(() => recover(f, stale, 'withdraw'), { status: 409, message: /stale/ });
  assert.throws(() => recover(f, { ...current, operationId: 'foreign' }, 'recheck'), /stale/);
  assert.throws(
    () =>
      recoverMergeEntry(f.store, { ...current, action: 'withdraw' }, () => {
        throw new Error('scope revoked');
      }),
    /scope revoked/,
  );
  assert.equal(f.store.db.prepare('SELECT total_changes() n').get()!.n, before);
  for (const method of ['merge_cancel', 'merge_process_next'])
    assert.throws(() => f.rpc(method, { entryId: q.entryId }), /blocked|recover|过期/);
  assert.deepEqual(recover(f, current, 'withdraw'), { entryId: q.entryId, accepted: true });
  assert.throws(() => recover(f, current, 'recheck'), /stale/);
  f.g(['config', '--local', 'user.email', 'test@example.invalid']);
  f.restart();
  await f.until(() => queue(f).merged.some((e) => e.id === next.id));
  assert.equal(f.rpc('merge_enqueue', q.request).state, 'cancelled');
  assert.equal(q.row().squash_revision, null);
  assert.equal(f.g(['rev-parse', 'HEAD^']), q.target);
  assert.deepEqual(needs(f), []);
});

test('42.1.1 a pushed squash syncs from its intermediate parent without a second push', async (t) => {
  const f = await start(t, 'clean');
  const q = await f.enqueue();
  const other = f.otherClone();
  other.push();
  const log = join(f.dir, 'push-count');
  f.hook('pre-push', 'echo pushed >> "' + log + '"');
  const path = join(f.repo, 'limits.py');
  writeFileSync(path, '# user edit\n');
  await f.until(() => ['merged', 'failed'].includes(String(q.row().state)));
  const sha = f.remoteHead();
  assert.equal(q.row().push_status, 'pushed');
  assert.equal(q.row().local_sync, 'pending');
  assert.equal(f.head(), q.target);
  assert.equal(readFileSync(path, 'utf8'), '# user edit\n');
  assert.equal(f.g(['rev-parse', sha + '^']), other.sha);
  writeFileSync(path, 'CAP = 6\n');
  f.g(['merge', '--ff-only', other.sha]);
  assert.equal(f.head(), other.sha);
  f.restart();
  // Let one recheck settle even on the broken baseline, without sleeping for another timer.
  await settle(f, q.entryId);
  assert.equal(f.remoteHead(), sha);
  assert.equal(readFileSync(log, 'utf8'), 'pushed\n');
  assert.equal(readFileSync(path, 'utf8'), 'CAP = 7\n');
  assert.deepEqual({ sync: q.row().local_sync, head: f.head() }, { sync: 'synced', head: sha });
  assert.match(readFileSync(join(f.repo, 'calc.py'), 'utf8'), /return a\*b/);
  assert.equal(f.g(['status', '--porcelain']), '');
});

test('42.1.2 recheck holds for changed authorization and replays an advanced target once', async (t) => {
  const f = await start(t);
  const q = await f.enqueue();
  f.g(['branch', '-m', 'parked']);
  f.tick();
  const original = queue(f).queue[0].recovery!;
  f.g(['branch', '-m', f.branch]);
  f.commit('limits.py', 'CAP = 7\n', 'test(merge): raise the target limit');
  const parent = f.head();
  const settings = f.store.db.prepare('SELECT push_after_merge FROM projects WHERE id=?').get('p')!;
  f.store.sql("UPDATE projects SET push_after_merge=1-push_after_merge WHERE id='p'");
  recover(f, original.binding, 'recheck');
  assert.equal(queue(f).queue[0].recovery?.block?.reason, 'verification_unavailable');
  assert.equal(activeOperation(f.store, 'merge:' + q.entryId), undefined);
  assert.equal(f.head(), parent);
  f.store.sql("UPDATE projects SET push_after_merge=? WHERE id='p'", settings.push_after_merge);
  f.g(['branch', '-m', 'parked']);
  f.tick();
  const current = queue(f).queue[0].recovery!;
  assert.equal(current.block?.reason, 'target_missing');
  assert.equal(current.binding.generation, 3);
  f.g(['branch', '-m', f.branch]);
  recover(f, current.binding, 'recheck');
  assert.throws(() => recover(f, current.binding, 'withdraw'), /stale/);
  assert.equal(queue(f).queue[0].recovery?.block, null);
  await f.until(() => ['merged', 'failed'].includes(String(q.row().state)));
  assert.equal(q.row().state, 'merged');
  assert.notEqual(q.row().resulting_candidate_id, q.original.id);
  assert.ok(
    f.store
      .all<CheckRun>('checks')
      .some((r) => r.candidateId === q.row().resulting_candidate_id && r.passed),
  );
  assert.equal(f.g(['rev-parse', 'HEAD^']), parent);
  assert.equal(f.task(f.taskId).status, 'DONE');
  assert.deepEqual(needs(f), []);
});

test('42.1.3 collisions, divergence and interrupted checkout never authorize another push', async (t) => {
  const f = await start(t, 'clean');
  const q = await f.enqueue();
  const other = f.otherClone(true);
  other.push();
  const log = join(f.dir, 'received');
  f.hook('post-receive', 'echo received >> "' + log + '"', true);
  const file = join(f.repo, 'generated');
  writeFileSync(file, 'mine\n');
  await f.until(() => q.row().state === 'merged');
  const sha = f.remoteHead();
  const view = () => queue(f).merged.find((e) => e.id === q.entryId)!.recovery!;
  const first = view();
  assert.equal(first.receipt.push, 'pushed');
  assert.equal(first.receipt.localSync, 'pending');
  assert.deepEqual(first.allowedActions, ['sync_local']);
  assert.throws(() => f.rpc('merge_process_next', { entryId: q.entryId, autoPush: true }), {
    status: 409,
  });
  assert.throws(() => recover(f, first.binding, 'retry_push'), /unavailable/);
  assert.match(String(q.row().wait_detail), /path_collision/);
  writeFileSync(join(f.repo, '.git/info/exclude'), 'generated\n');
  recover(f, first.binding, 'sync_local');
  assert.deepEqual(view().allowedActions, []);
  await settle(f, q.entryId);
  assert.equal(f.head(), q.target);
  assert.equal(readFileSync(file, 'utf8'), 'mine\n');
  assert.throws(() => recover(f, first.binding, 'sync_local'), /stale/);
  rmSync(file);
  f.commit('note.txt', 'my work\n', 'test(merge): create a divergent commit');
  const divergent = f.head();
  recover(f, view().binding, 'sync_local');
  await settle(f, q.entryId);
  assert.equal(f.head(), divergent);
  assert.equal(view().receipt.localSync, 'pending');
  assert.equal(readFileSync(join(f.repo, 'note.txt'), 'utf8'), 'my work\n');

  // Keep the divergent history on its own branch. Simulate a stop between CAS
  // and read-tree on the original branch, with the index at the intermediate parent.
  f.g(['branch', '-m', 'saved']);
  f.g(['switch', '-c', f.branch, other.sha]);
  const owner = 'merge:' + q.entryId;
  f.store.fault = (point) => {
    if (point === 'after_commit' && activeOperation(f.store, owner)?.state === 'pending')
      throw new Error('stop before checkout');
  };
  assert.throws(() => recover(f, view().binding, 'sync_local'), /stop before checkout/);
  assert.equal(intentOf(activeOperation(f.store, owner)!).syncBase, other.sha);
  f.g(['update-ref', 'refs/heads/' + f.branch, sha, other.sha]);
  const calc = join(f.repo, 'calc.py');
  const before = readFileSync(calc, 'utf8');
  writeFileSync(calc, 'my edit\n');
  f.restart();
  await settle(f, q.entryId);
  assert.equal(view().receipt.localSync, 'pending');
  assert.equal(readFileSync(calc, 'utf8'), 'my edit\n');
  writeFileSync(calc, before);
  recover(f, view().binding, 'sync_local');
  await settle(f, q.entryId);
  assert.equal(view().receipt.localSync, 'synced');
  assert.deepEqual(view().allowedActions, []);
  assert.equal(f.head(), sha);
  assert.equal(f.remoteHead(), sha);
  assert.equal(f.g(['rev-parse', 'saved']), divergent);
  assert.equal(f.g(['status', '--porcelain']), '');
  assert.match(readFileSync(calc, 'utf8'), /return a\*b/);
  assert.equal(readFileSync(log, 'utf8'), 'received\n');
});

test('42.1.3 only a proven rejection permits retry and ambiguous receipts stay proof-only', async (t) => {
  const f = await start(t, 'clean');
  const q = await f.enqueue();
  const log = join(f.dir, 'push-count');
  f.hook('pre-push', 'echo pushed >> "' + log + '"');
  const remove = f.hook('pre-receive', 'exit 1', true);
  await f.until(() => q.row().state === 'merged');
  const sha = f.head();
  const view = () => queue(f).merged[0].recovery!;
  const rejected = view();
  assert.equal(rejected.receipt.push, 'failed');
  assert.deepEqual(rejected.allowedActions, ['retry_push']);
  recover(f, rejected.binding, 'retry_push');
  assert.throws(() => recover(f, rejected.binding, 'retry_push'), /stale/);
  await settle(f, q.entryId);
  remove();
  assert.equal(view().receipt.revision, sha);
  assert.equal(view().receipt.push, 'failed');
  assert.equal(readFileSync(log, 'utf8'), 'pushed\npushed\n');
  for (const error of ['awaiting_remote_proof', 'unconfirmed', 'timeout', 'network', 'unknown']) {
    // Fault injection on the persisted outcome, leaving the original destination unchanged.
    f.store.sql('UPDATE merge_entries SET push_error=? WHERE id=?', error, q.entryId);
    const pending = view();
    assert.equal(pending.receipt.push, 'unknown');
    assert.equal(needs(f)[0]?.kind, 'push_unknown');
    assert.throws(() => f.rpc('merge_process_next', { entryId: q.entryId, autoPush: true }), {
      status: 409,
    });
    assert.deepEqual(pending.allowedActions, []);
    assert.throws(() => recover(f, pending.binding, 'retry_push'), /unavailable/);
    assert.throws(() => recover(f, rejected.binding, 'retry_push'), /stale/);
  }
  f.restart();
  await settle(f, q.entryId);
  assert.equal(view().receipt.push, 'unknown');
  assert.equal(f.remoteHead(), f.beforePush);
  assert.equal(f.head(), sha);
  assert.equal(readFileSync(log, 'utf8'), 'pushed\npushed\n');
  // A later observation of the exact original revision permits reconciliation only.
  f.g(['-C', join(f.dir, 'receiver.git'), 'fetch', f.repo, 'refs/heads/' + f.branch]);
  f.g([
    '-C',
    join(f.dir, 'receiver.git'),
    'update-ref',
    'refs/heads/' + f.branch,
    sha,
    f.beforePush,
  ]);
  f.restart();
  await settle(f, q.entryId);
  assert.equal(view().receipt.push, 'pushed');
  assert.deepEqual(view().allowedActions, []);
  assert.equal(f.remoteHead(), sha);
  assert.equal(readFileSync(log, 'utf8'), 'pushed\npushed\n');
});

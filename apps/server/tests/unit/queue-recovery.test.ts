import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { MergeQueueListResult } from '../../src/workflow/merge.js';
import type { NeedsYouItem } from '../../src/server/types.js';
import { routingPeer, start } from '../acceptance/trusted-delivery.js';

type Fixture = Awaited<ReturnType<typeof start>>;

function queue(f: Fixture, projectId = 'p'): MergeQueueListResult {
  return f.rpc('merge_queue_list', { projectId });
}

function needs(f: Fixture): NeedsYouItem[] {
  return f
    .rpc('needs_you_list', { projectId: 'p' })
    .items.filter((n: NeedsYouItem) => n.taskId === f.taskId);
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
    reportVersion: f.rpc('task_report_get', { taskId: peer }).reportVersion,
    idempotencyKey: 'other-entry',
  });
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
    }
    return { reason: block?.reason, generation: block?.generation, items: items.length };
  };
  f.g(['branch', '-m', 'parked']);
  const absent = observe();
  await f.until(() => queue(f, 'p2').merged.some((entry) => entry.id === other.id));
  assert.throws(() => f.rpc('merge_process_next', { entryId: next.id }), /FIFO/);
  f.restart();
  assert.deepEqual(observe(), absent);
  f.g(['branch', '-m', f.branch]);
  f.g(['config', '--local', 'user.email', '']);
  const identity = observe();
  f.restart();
  assert.deepEqual(observe(), identity);
  assert.deepEqual(
    [absent, identity],
    [
      { reason: 'target_missing', generation: 1, items: 1 },
      { reason: 'identity_missing', generation: 2, items: 1 },
    ],
  );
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
  await f.until(
    () =>
      !f.store.db
        .prepare(
          "SELECT 1 FROM operations WHERE owner=? AND state IN ('pending','running','unknown','ready')",
        )
        .get('merge:' + q.entryId),
  );
  assert.equal(f.remoteHead(), sha);
  assert.equal(readFileSync(log, 'utf8'), 'pushed\n');
  assert.equal(readFileSync(path, 'utf8'), 'CAP = 7\n');
  assert.deepEqual({ sync: q.row().local_sync, head: f.head() }, { sync: 'synced', head: sha });
  assert.match(readFileSync(join(f.repo, 'calc.py'), 'utf8'), /return a\*b/);
  assert.equal(f.g(['status', '--porcelain']), '');
});

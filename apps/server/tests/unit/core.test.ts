import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { setup } from '../support/helpers.js';
import { Store } from '../../src/store/store.js';
import type { Delivery, Notice } from '../../src/domain/types.js';

for (const point of ['before_commit', 'after_commit', 'after_claim', 'after_external'])
  test(`P1-01 actual process crash: ${point}`, () => {
    const h = setup();
    try {
      const t = h.task();
      h.core.queue(t.id);
      if (['after_claim', 'after_external'].includes(point)) h.core.launch(t.id);
      h.driver.close();
      h.store.close();
      const child = spawnSync(
        process.execPath,
        [
          resolve('apps/server/build/tests/fixtures/crash-worker.js'),
          h.dir,
          t.id,
          point,
          ['before_commit', 'after_commit'].includes(point) ? 'launch' : 'step',
        ],
        { timeout: 10_000 },
      );
      assert.equal(child.signal, 'SIGKILL', child.stderr?.toString());
      // Re-open manually after closing the previous handles for the child.
      const s = new Store(resolve(h.dir, 'control.sqlite'));
      s.close();
      // setup.restart expects open handles, so use new instances for this isolated check.
      const result = JSON.parse(
        spawnSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            `
      import {Store} from './apps/server/build/src/store/store.js';import {Core} from './apps/server/build/src/core/core.js';import {FakeDriver} from './apps/server/build/src/agents/fake-driver.js';
      const s=new Store(${JSON.stringify(resolve(h.dir, 'control.sqlite'))});const d=new FakeDriver(${JSON.stringify(resolve(h.dir, 'fake.sqlite'))});const c=new Core(s,d,()=>1000000);
      c.recover();if(c.task(${JSON.stringify(t.id)}).status==='QUEUED')c.launch(${JSON.stringify(t.id)});c.step();
      const f=c.facts(${JSON.stringify(t.id)});console.log(JSON.stringify({status:f.task.status,count:d.operations('launch').length,attempts:f.attempts.length,owners:f.ownership.length,events:f.events.length}));d.close();s.close();
    `,
          ],
          { encoding: 'utf8', timeout: 10_000 },
        ).stdout,
      );
      assert.equal(result.status, 'RUNNING');
      assert.equal(result.count, 1);
      assert.equal(result.attempts, 1);
      assert.equal(result.owners, 1);
      assert.ok(result.events > 0);
      // Validate counts from the durable external world, not a controller mock.
      const { FakeDriver } = requireFake();
      const d = new FakeDriver(resolve(h.dir, 'fake.sqlite'));
      assert.equal(d.operations('launch').length, 1);
      d.close();
    } finally {
      h.close();
    }
  });
// Static import alias keeps the fixture helper free from process-control behavior.
import { FakeDriver } from '../../src/agents/fake-driver.js';
function requireFake() {
  return { FakeDriver };
}

test('P1-01 transaction rollback has no partial task/event/effect/owner', () => {
  const h = setup();
  try {
    const t = h.task();
    h.core.queue(t.id);
    const before = h.core.facts(t.id);
    h.store.fault = (p) => {
      if (p === 'before_commit') throw Error('crash');
    };
    assert.throws(() => h.core.launch(t.id));
    h.store.fault = undefined;
    const after = h.core.facts(t.id);
    assert.deepEqual(after, before);
    assert.equal(h.driver.operations().length, 0);
  } finally {
    h.close();
  }
});
test('P1-01 single controller and workspace ownership survive expired lease', () => {
  const h = setup();
  try {
    assert.throws(() => new Store(resolve(h.dir, 'control.sqlite')), /already running/);
    const t = h.start();
    h.advanceTime(31_000);
    h.restart();
    h.core.recover();
    const other = h.task();
    h.core.queue(other.id);
    assert.throws(() => h.core.launch(other.id), /workspace still owned/);
    assert.equal(h.core.facts(t.id).ownership.length, 1);
    assert.equal(h.driver.operations('launch').length, 1);
  } finally {
    h.close();
  }
});
test('P1-01 unknown launch outcome holds ownership and never blindly replays', () => {
  const h = setup();
  try {
    const t = h.task();
    h.core.queue(t.id);
    h.core.launch(t.id);
    h.driver.failAfter = 1;
    h.core.step();
    h.restart();
    h.driver.queryable = false;
    h.core.recover();
    for (let i = 0; i < 3; i++) h.core.step();
    assert.equal(h.core.task(t.id).status, 'RECOVERING');
    assert.equal(h.driver.operations('launch').length, 1);
    assert.equal(h.core.facts(t.id).ownership.length, 1);
    h.driver.queryable = true;
    h.core.recover();
    assert.equal(h.core.task(t.id).status, 'RUNNING');
    assert.equal(h.driver.operations('launch').length, 1);
  } finally {
    h.close();
  }
});
test('P1-02 durable dedup, attribution conflict and sequential delivery', () => {
  const h = setup();
  try {
    const t = h.start();
    const a = h.core.input(t.id, 'cli', '1', 'first');
    assert.equal(h.core.input(t.id, 'cli', '1', 'first').id, a.id);
    const other = h.task();
    assert.throws(() => h.core.input(other.id, 'cli', '1', 'first'), /identity reused/);
    assert.throws(() => h.core.input(t.id, 'cli', '1', 'changed'), /identity reused/);
    h.core.input(t.id, 'cli', '2', 'second');
    h.core.step();
    h.restart();
    h.core.recover();
    h.core.step();
    assert.deepEqual(
      h.driver.operations('deliver').map((o) => JSON.parse(String(o.payload)).seq),
      [1, 2],
    );
    assert.deepEqual(
      h.core.facts(t.id).deliveries.map((d) => d.status),
      ['consumed', 'consumed'],
    );
  } finally {
    h.close();
  }
});
test('P1-02 receipt lost after delivery is reconciled without replay', () => {
  const h = setup();
  try {
    const t = h.start();
    h.core.input(t.id, 'cli', '1', 'one');
    h.driver.failAfter = 1;
    h.core.step();
    assert.equal(h.core.facts(t.id).deliveries[0].status, 'unknown');
    h.restart();
    h.core.recover();
    h.core.step();
    assert.equal(h.core.facts(t.id).deliveries[0].status, 'consumed');
    assert.equal(h.driver.operations('deliver').length, 1);
  } finally {
    h.close();
  }
});
test('P1-02 delivered is not consumed; later durable consumed evidence is accepted', () => {
  const h = setup();
  try {
    const t = h.start();
    h.driver.consumeAck = false;
    h.core.input(t.id, 'cli', '1', 'one');
    h.core.step();
    assert.equal(h.core.facts(t.id).deliveries[0].status, 'delivered');
    const e = h.effect('deliver');
    h.restart();
    h.core.recover();
    assert.equal(h.core.facts(t.id).deliveries[0].status, 'delivered');
    h.driver.consume(e);
    h.core.recover();
    assert.equal(h.core.facts(t.id).deliveries[0].status, 'consumed');
  } finally {
    h.close();
  }
});
test('P1-02 unsupported consumed ack blocks following input; reconciliation preserves unknown', () => {
  const h = setup();
  try {
    const t = h.start();
    h.driver.consumeAck = undefined;
    h.core.input(t.id, 'cli', '1', 'one');
    h.core.input(t.id, 'cli', '2', 'two');
    h.core.step();
    h.core.step();
    const d = h.core.facts(t.id).deliveries[0];
    assert.equal(d.status, 'unknown');
    assert.equal(h.driver.operations('deliver').length, 1);
    assert.throws(
      () => h.core.reconcileDelivery(d.id, 'satisfied', 'verified file result'),
      /stop old/,
    );
    h.finishAttempt(t);
    h.core.reconcileDelivery(d.id, 'satisfied', 'fixture artifact hash:123');
    const updated = h.store.get<Delivery>('deliveries', d.id)!;
    assert.equal(updated.status, 'unknown');
    assert.equal(updated.reconciliation?.outcome, 'satisfied');
  } finally {
    h.close();
  }
});
test('P1-03 duplicate and old-run completion never advances current attempt', () => {
  const h = setup();
  try {
    const t = h.start();
    h.driver.finish(t.activeRun!);
    assert.equal(h.core.completed('e1', t.activeRun!, 1), true);
    assert.equal(h.core.completed('e1', t.activeRun!, 1), false);
    assert.notEqual(h.core.task(t.id).status, 'DONE');
    h.core.advance(t.id, 'IMPLEMENT');
    h.core.launch(t.id);
    h.core.step();
    const next = h.core.task(t.id);
    assert.equal(h.core.completed('late', t.activeRun!, 1), false);
    assert.deepEqual(h.core.task(t.id), next);
  } finally {
    h.close();
  }
});
test('P1-03 old generation callback cannot overwrite new cancel intent', () => {
  const h = setup();
  try {
    const t = h.start();
    h.core.pause(t.id);
    const old = h.effect('cancel');
    h.core.cancel(t.id);
    const current = h.effect('cancel');
    assert.ok(current.generation > old.generation);
    assert.equal(h.core.ack(old.key, old.generation, { stopped: true, proof: 'old' }), false);
    assert.equal(h.effect('cancel').status, 'pending');
    assert.equal(h.core.facts(t.id).ownership.length, 1);
    h.core.step();
    assert.equal(h.core.task(t.id).status, 'CANCELLED');
  } finally {
    h.close();
  }
});
test('P1-03 revised spec invalidates completion and stops before replacement', () => {
  const h = setup();
  try {
    const t = h.start();
    h.core.revise(t.id, 'new requirement');
    assert.equal(h.core.completed('old-spec', t.activeRun!, 1), false);
    assert.throws(() => h.core.launch(t.id));
    h.core.step();
    assert.equal(h.core.task(t.id).status, 'QUEUED');
    h.core.launch(t.id);
    h.core.step();
    assert.equal(h.core.task(t.id).specVersion, 2);
    assert.equal(h.core.facts(t.id).ownership.length, 1);
  } finally {
    h.close();
  }
});
test('P1-04 cancellation is durable, has priority, and waits for stop evidence', () => {
  const h = setup();
  try {
    const t = h.start();
    h.core.input(t.id, 'cli', '1', 'pending');
    h.core.cancel(t.id);
    h.restart();
    h.driver.stopConfirmed = false;
    h.core.step();
    assert.notEqual(h.core.task(t.id).status, 'CANCELLED');
    assert.equal(h.core.task(t.id).stopRequested, 'cancel');
    assert.equal(h.core.facts(t.id).ownership.length, 1);
    assert.equal(h.driver.operations('deliver').length, 0);
    h.driver.finish(t.activeRun!);
    h.core.recover();
    assert.equal(h.core.task(t.id).status, 'CANCELLED');
    assert.equal(h.core.facts(t.id).ownership.length, 0);
    assert.equal(h.core.completed('late-after-cancel', t.activeRun!, 1), false);
  } finally {
    h.close();
  }
});
test('P1-04 time and phase budgets survive restart; FAILED retains writer until stopped', () => {
  const h = setup();
  try {
    const t = h.start({ maxMs: 5000, phaseMs: 4000 });
    h.advanceTime(3000);
    h.restart();
    h.core.recover();
    assert.equal(h.core.task(t.id).spentMs, 3000);
    h.advanceTime(1100);
    h.driver.stopConfirmed = false;
    h.core.step();
    assert.equal(h.core.task(t.id).status, 'FAILED');
    assert.equal(h.core.facts(t.id).ownership.length, 1);
    h.driver.finish(t.activeRun!);
    h.core.recover();
    assert.equal(h.core.facts(t.id).ownership.length, 0);
    assert.ok(h.core.task(t.id).spentMs >= 4100);
  } finally {
    h.close();
  }
});
test('P1-04 usage is cumulative and duplicate reports cannot double-charge', () => {
  const h = setup();
  try {
    const t = h.start({ maxUnits: 10 });
    h.core.usage(t.activeRun!, 6);
    h.core.usage(t.activeRun!, 6);
    assert.equal(h.core.task(t.id).units, 6);
    h.restart();
    h.core.usage(t.activeRun!, 10);
    assert.equal(h.core.task(t.id).status, 'FAILED');
    h.core.step();
    assert.equal(h.core.facts(t.id).ownership.length, 0);
  } finally {
    h.close();
  }
});
test('P1-04 retry count and backoff survive restart and exhaust finitely', () => {
  const h = setup();
  try {
    const t = h.task();
    h.core.queue(t.id);
    h.core.launch(t.id);
    h.driver.failBefore = 1;
    h.core.step();
    assert.equal(h.effect('launch').tries, 1);
    h.restart();
    h.core.recover();
    assert.equal(h.core.step(), false);
    assert.equal(h.effect('launch').tries, 1);
    h.advanceTime(1000);
    h.driver.failBefore = 1;
    h.core.step();
    assert.equal(h.effect('launch').status, 'failed');
    assert.equal(h.core.task(t.id).status, 'FAILED');
    h.core.step();
    assert.equal(h.core.facts(t.id).ownership.length, 0);
  } finally {
    h.close();
  }
});
test('P1-04 pause, input waiting, answers and excluded waiting time survive restart', () => {
  const h = setup();
  try {
    const t = h.start();
    h.core.ask(t.id, 'Choose acceptance detail');
    h.core.step();
    const request = h.core.facts(t.id).requests[0];
    h.advanceTime(500_000);
    h.restart();
    h.core.recover();
    assert.equal(h.core.task(t.id).status, 'WAITING_INPUT');
    assert.equal(h.core.task(t.id).spentMs, 0);
    assert.throws(() => h.core.queue(t.id), /input still pending/);
    h.core.answer(request.id, 'Use exact integers');
    h.core.queue(t.id);
    h.core.launch(t.id);
    h.core.step();
    h.core.pause(t.id);
    h.core.step();
    assert.equal(h.core.task(t.id).status, 'PAUSED');
    h.restart();
    h.core.queue(t.id);
    assert.equal(h.core.task(t.id).status, 'QUEUED');
  } finally {
    h.close();
  }
});
test('P1-05 facts reconstruct goal, phase, input and pending decision without summaries', () => {
  const h = setup();
  try {
    const t = h.start();
    h.core.input(t.id, 'cli', '1', 'remember exact requirement');
    h.core.ask(t.id, 'Clarify interface');
    h.core.step();
    const summary = resolve(h.dir, 'summary.json');
    writeFileSync(summary, '{"goal":"wrong stale goal"}');
    unlinkSync(summary);
    h.restart();
    h.core.recover();
    const f = h.core.facts(t.id);
    assert.equal(f.task.goal, 'add numbers');
    assert.equal(f.task.phase, 'PLAN');
    assert.equal(f.inputs[0].text, 'remember exact requirement');
    assert.equal(f.requests[0].answer, null);
    assert.ok(f.events.length > 0);
  } finally {
    h.close();
  }
});
test('P1-05 current tightened policy supersedes historical authorization', () => {
  const h = setup();
  try {
    const t = h.start();
    h.core.policy('p', 'user revoked execution', [], []);
    h.restart();
    h.core.recover();
    h.core.step();
    const f = h.core.facts(t.id);
    assert.equal(f.task.status, 'WAITING_INPUT');
    assert.equal(f.task.authorization.version, 1);
    assert.equal(f.currentPolicy!.version, 2);
    h.core.answer(f.requests[0].id, 'continue');
    h.core.queue(t.id);
    assert.equal(h.core.task(t.id).status, 'WAITING_INPUT');
    assert.equal(h.driver.operations('launch').length, 1);
  } finally {
    h.close();
  }
});
test('P1-06 final gate rejects stale/new input; completion creates exactly one local notice', () => {
  const h = setup();
  try {
    const t = h.finalizable();
    const stale = h.gate(t);
    h.core.input(t.id, 'cli', 'late', 'new acceptance detail');
    assert.throws(() => h.core.finish(t.id, stale), /stale gate/);
    const current = h.core.task(t.id);
    assert.throws(() => h.core.finish(t.id, h.gate(current)), /unresolved inputs/);
    // Separate completed task without the extra input is required, rather than discarding it.
    const t2 = h.finalizable();
    h.core.finish(t2.id, h.gate(t2));
    assert.throws(() => h.core.finish(t2.id, h.gate(t2)));
    h.core.step();
    h.restart();
    h.core.recover();
    h.core.step();
    assert.equal(h.core.facts(t2.id).notices.filter((n) => n.reason === 'DONE').length, 1);
    assert.equal(h.driver.db.prepare('SELECT count(*) AS n FROM inbox').get()!.n, 1);
    assert.equal(h.core.facts(t.id).notices.length, 0);
  } finally {
    h.close();
  }
});
test('P1-06 lost notify receipt reconciles to one inbox item and stable notice id', () => {
  const h = setup();
  try {
    const t = h.finalizable();
    h.core.finish(t.id, h.gate(t));
    const id = h.core.facts(t.id).notices[0].id;
    h.driver.failAfter = 1;
    h.core.step();
    h.restart();
    h.core.recover();
    h.core.step();
    assert.equal(h.core.facts(t.id).notices[0].id, id);
    assert.equal(h.core.facts(t.id).notices[0].status, 'sent');
    assert.equal(h.driver.operations('notify').length, 1);
  } finally {
    h.close();
  }
});
test('P1-06 notify retries are bounded and unknown receipt is never sent', () => {
  const h = setup();
  try {
    const t = h.finalizable();
    h.core.finish(t.id, h.gate(t));
    h.driver.failBefore = 1;
    h.core.step();
    h.restart();
    h.advanceTime(1000);
    h.driver.failBefore = 1;
    h.core.step();
    assert.equal(h.store.all<Notice>('notices')[0].status, 'dropped');
    assert.equal(h.core.task(t.id).status, 'DONE');
    const t2 = h.finalizable();
    h.core.finish(t2.id, h.gate(t2));
    h.driver.notifyAck = false;
    h.core.step();
    h.restart();
    h.core.recover();
    h.core.step();
    assert.equal(h.core.facts(t2.id).notices[0].status, 'unknown');
    assert.equal(h.driver.operations('notify').length, 1);
  } finally {
    h.close();
  }
});
test('P1-03 finalization requires current checks, review and acceptance evidence', () => {
  const h = setup();
  try {
    const t = h.finalizable();
    for (const patch of [
      { checksPassed: false },
      { reviewPassed: false },
      { unresolvedFindings: 1 },
      { acceptanceIds: [] },
      { specVersion: 0 },
    ])
      assert.throws(() => h.core.finish(t.id, { ...h.gate(t), ...patch }));
    h.core.finish(t.id, h.gate(t));
    assert.equal(h.core.task(t.id).status, 'DONE');
    assert.throws(() => h.core.input(t.id, 'cli', 'new', 'new work'), /terminal/);
  } finally {
    h.close();
  }
});
test('P1-03 illegal status and phase transitions fail without mutation', () => {
  const h = setup();
  try {
    const t = h.task();
    assert.throws(() => h.core.launch(t.id));
    assert.throws(() => h.core.advance(t.id, 'REVIEW'));
    h.core.cancel(t.id);
    assert.equal(h.core.task(t.id).status, 'CANCELLED');
    assert.throws(() => h.core.queue(t.id));
  } finally {
    h.close();
  }
});

test('P1-04 duplicate cancellation does not reset generation, retry count or deadline', () => {
  const h = setup();
  try {
    const t = h.start();
    h.core.cancel(t.id);
    h.driver.failBefore = 1;
    h.core.step();
    const before = h.effect('cancel');
    h.core.cancel(t.id);
    h.restart();
    h.core.cancel(t.id);
    const after = h.effect('cancel');
    assert.deepEqual(after, before);
    h.advanceTime(1000);
    h.core.step();
    assert.equal(h.core.task(t.id).status, 'CANCELLED');
  } finally {
    h.close();
  }
});
test('P1-04 cumulative task budget does not reset on a new attempt', () => {
  const h = setup();
  try {
    const t = h.start({ maxMs: 5000, phaseMs: 10_000 });
    h.advanceTime(3000);
    h.finishAttempt(t);
    assert.equal(h.core.task(t.id).spentMs, 3000);
    h.core.advance(t.id, 'IMPLEMENT');
    h.core.launch(t.id);
    h.core.step();
    h.advanceTime(2001);
    h.core.step();
    assert.equal(h.core.task(t.id).status, 'FAILED');
  } finally {
    h.close();
  }
});
test('P1-04 allocated but not launched cancellation never creates an external writer', () => {
  const h = setup();
  try {
    const t = h.task();
    h.core.queue(t.id);
    h.core.launch(t.id);
    h.core.cancel(t.id);
    h.restart();
    h.core.recover();
    h.core.step();
    h.core.step();
    assert.equal(h.core.task(t.id).status, 'CANCELLED');
    assert.equal(h.driver.operations('launch').length, 0);
    assert.equal(h.core.facts(t.id).ownership.length, 0);
    assert.ok(
      h.core
        .facts(t.id)
        .effects.filter((e) => e.kind !== 'notify')
        .every((e) => ['done', 'superseded'].includes(e.status)),
    );
  } finally {
    h.close();
  }
});
for (const kind of ['deliver', 'notify'])
  test(`P1-01 process killed after external ${kind} before receipt commit`, () => {
    const h = setup();
    try {
      const t = kind === 'deliver' ? h.start() : h.finalizable();
      if (kind === 'deliver') h.core.input(t.id, 'cli', 'crash-input', 'execute once');
      else h.core.finish(t.id, h.gate(t));
      h.driver.close();
      h.store.close();
      const child = spawnSync(
        process.execPath,
        [
          resolve('apps/server/build/tests/fixtures/crash-worker.js'),
          h.dir,
          t.id,
          'after_external',
          'step',
        ],
        { timeout: 10_000 },
      );
      assert.equal(child.signal, 'SIGKILL', child.stderr?.toString());
      h.restart();
      h.core.recover();
      h.core.step();
      assert.equal(h.driver.operations(kind).length, 1);
      if (kind === 'deliver') assert.equal(h.core.facts(t.id).deliveries[0].status, 'consumed');
      else assert.equal(h.core.facts(t.id).notices[0].status, 'sent');
    } finally {
      h.close();
    }
  });
test('P1-03 old run receipt cannot change a new run after reconciliation', () => {
  const h = setup();
  try {
    const t = h.start();
    h.driver.consumeAck = undefined;
    h.core.input(t.id, 'cli', 'old-input', 'old');
    h.core.step();
    const old = h.effect('deliver');
    h.finishAttempt(t);
    h.core.reconcileDelivery(
      String(old.payload.deliveryId),
      'satisfied',
      'verified immutable artifact',
    );
    h.core.advance(t.id, 'IMPLEMENT');
    h.core.launch(t.id);
    h.core.step();
    const before = h.core.task(t.id);
    assert.equal(
      h.core.ack(old.key, old.generation, {
        received: true,
        consumed: true,
        proof: 'late-old-run',
      }),
      false,
    );
    assert.deepEqual(h.core.task(t.id), before);
  } finally {
    h.close();
  }
});
test('P1-02 unknown consumption blocks DONE even after writer stops', () => {
  const h = setup();
  try {
    const t = h.finalizable();
    h.core.input(t.id, 'cli', 'unknown', 'unverified requirement');
    // Resume a new FINALIZE attempt through the explicit pause/queue lifecycle.
    h.core.pause(t.id);
    h.core.queue(t.id);
    h.core.launch(t.id);
    h.driver.consumeAck = undefined;
    h.core.step();
    h.core.step();
    h.finishAttempt(t);
    const current = h.core.task(t.id);
    assert.throws(() => h.core.finish(t.id, h.gate(current)), /unresolved inputs/);
    const d = h.core.facts(t.id).deliveries[0];
    h.core.reconcileDelivery(d.id, 'satisfied', 'independent fake-check:123');
    h.core.finish(t.id, h.gate(h.core.task(t.id)));
    assert.equal(h.core.task(t.id).status, 'DONE');
    assert.equal(h.core.facts(t.id).deliveries[0].status, 'unknown');
  } finally {
    h.close();
  }
});
test('P1-04 repair rounds remain bounded across restart', () => {
  const h = setup();
  try {
    const t = h.start({ maxRepairs: 1 });
    for (const phase of ['IMPLEMENT', 'VERIFY', 'REPAIR', 'VERIFY'] as const) {
      h.finishAttempt(t);
      h.core.advance(t.id, phase);
      h.core.launch(t.id);
      h.core.step();
    }
    h.finishAttempt(t);
    h.restart();
    h.core.advance(t.id, 'REPAIR');
    assert.equal(h.core.task(t.id).status, 'FAILED');
    assert.equal(h.core.task(t.id).repairRounds, 1);
  } finally {
    h.close();
  }
});
test('P1-03 revised requirement supersedes old questions without inventing answers', () => {
  const h = setup();
  try {
    const t = h.start();
    h.core.ask(t.id, 'Old decision');
    h.core.step();
    const q = h.core.facts(t.id).requests[0];
    h.core.revise(t.id, 'Changed requirement');
    assert.throws(() => h.core.answer(q.id, 'stale answer'));
    const changed = h.core.facts(t.id).requests[0];
    assert.equal(changed.status, 'superseded');
    assert.equal(changed.answer, null);
    h.core.queue(t.id);
    assert.equal(h.core.task(t.id).status, 'QUEUED');
  } finally {
    h.close();
  }
});

test('P1-01 stopped execution without completion evidence requires recovery, not phase success', () => {
  const h = setup();
  try {
    const t = h.start();
    h.driver.finish(t.activeRun!);
    h.restart();
    h.core.recover();
    assert.equal(h.core.task(t.id).status, 'RECOVERING');
    assert.equal(h.core.facts(t.id).attempts[0].outcome, 'recovered_stop');
    assert.equal(h.core.facts(t.id).ownership.length, 0);
    assert.throws(() => h.core.advance(t.id, 'IMPLEMENT'));
    h.core.queue(t.id);
    h.core.launch(t.id);
    h.core.step();
    assert.equal(h.core.task(t.id).phase, 'PLAN');
    assert.equal(h.driver.operations('launch').length, 2);
  } finally {
    h.close();
  }
});

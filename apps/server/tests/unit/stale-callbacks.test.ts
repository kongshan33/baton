// Covers design.md Property 14 (was tests/prop-14.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { setup } from '../support/helpers.js';
import type { Effect } from '../../src/domain/types.js';
import type { Store } from '../../src/store/store.js';

/** Every table except events, as sorted row strings. */
function dump(store: Store) {
  const names = (
    store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all() as {
      name: string;
    }[]
  )
    .map((t) => t.name)
    .filter((n) => n !== 'events' && !n.startsWith('sqlite_'));
  return Object.fromEntries(
    names.map((n) => [
      n,
      (store.db.prepare(`SELECT * FROM ${n}`).all() as object[])
        .map((r) => JSON.stringify(r))
        .sort(),
    ]),
  );
}
type Noise =
  | { op: 'stale_run_completion'; id: number }
  | { op: 'duplicate_ack' }
  | { op: 'stale_generation'; by: number }
  | { op: 'old_run_ack' };
const noise: fc.Arbitrary<Noise> = fc.oneof(
  fc.record({
    op: fc.constant('stale_run_completion' as const),
    id: fc.integer({ min: 0, max: 3 }),
  }),
  fc.record({ op: fc.constant('duplicate_ack' as const) }),
  fc.record({ op: fc.constant('stale_generation' as const), by: fc.integer({ min: 1, max: 5 }) }),
  fc.record({ op: fc.constant('old_run_ack' as const) }),
);

test('Property 14: duplicate, stale-run and stale-generation callbacks do not change state', () => {
  fc.assert(
    fc.property(fc.array(noise, { minLength: 1, maxLength: 25 }), (ops) => {
      const h = setup();
      try {
        const t = h.start();
        h.finishAttempt(t);
        h.core.advance(t.id, 'IMPLEMENT');
        h.core.launch(t.id);
        h.core.step();
        const facts = h.core.facts(t.id);
        const [oldRun, newRun] = facts.attempts.map((a) => a.runId);
        assert.ok(oldRun && newRun && h.core.task(t.id).activeRun === newRun);
        const effect = (runId: string) => h.store.get<Effect>('effects', `launch:${runId}`)!;
        const receipt = { proof: 'native-session', sessionId: 'session-x' };
        const before = dump(h.store);
        for (const n of ops) {
          if (n.op === 'stale_run_completion')
            h.core.completed(`replay-${n.id}`, oldRun, h.core.task(t.id).specVersion);
          if (n.op === 'duplicate_ack')
            h.core.ack(effect(newRun).key, effect(newRun).generation, receipt);
          if (n.op === 'stale_generation')
            h.core.ack(effect(newRun).key, effect(newRun).generation + n.by, receipt);
          if (n.op === 'old_run_ack')
            h.core.ack(effect(oldRun).key, effect(oldRun).generation, receipt);
        }
        assert.deepEqual(dump(h.store), before);
        assert.equal(h.core.task(t.id).activeRun, newRun);
        // Ignored callbacks leave a bounded trail: one counted event per distinct reason and key.
        const ignored = h.store.db
          .prepare("SELECT count(*) AS n FROM events WHERE kind='event.ignored'")
          .get() as { n: number };
        assert.ok(Number(ignored.n) <= 4, `${ignored.n} ignored events`);
      } finally {
        h.close();
      }
    }),
    { numRuns: 40 },
  );
});

test('an ignored callback records its reason', () => {
  const h = setup();
  try {
    const t = h.start();
    const e = h.effect('launch');
    h.core.ack(e.key, e.generation + 1, { proof: 'x', sessionId: 's' });
    h.core.ack(e.key, e.generation, { proof: 'x', sessionId: 's' });
    h.core.ack(e.key, e.generation, { proof: 'x', sessionId: 's' });
    const rows = h.store.db
      .prepare("SELECT body, repeat_count FROM events WHERE task_id=? AND kind='event.ignored'")
      .all(t.id) as { body: string; repeat_count: number }[];
    const reasons = rows.map((r) => JSON.parse(r.body).reason).sort();
    assert.deepEqual(reasons, ['duplicate', 'stale_generation']);
    assert.equal(rows.find((r) => JSON.parse(r.body).reason === 'duplicate')!.repeat_count, 1);
  } finally {
    h.close();
  }
});

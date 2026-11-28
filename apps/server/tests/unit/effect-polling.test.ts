// Covers design.md Property 16 (was tests/prop-16.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { setup } from '../support/helpers.js';

const unknownEvents = (h: ReturnType<typeof setup>, taskId: string) =>
  h.store.db
    .prepare(
      "SELECT cursor, kind, repeat_count, last_seen_at FROM events WHERE task_id=? AND kind IN ('effect.unknown','execution.unknown') ORDER BY cursor",
    )
    .all(taskId) as {
    cursor: number;
    kind: string;
    repeat_count: number;
    last_seen_at: number | null;
  }[];

test('Property 16: polling an unresolved effect writes one unknown event and counts the rest', () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 60 }), fc.integer({ min: 0, max: 3 }), (polls, steps) => {
      const h = setup();
      try {
        const t = h.task();
        h.core.queue(t.id);
        h.core.launch(t.id);
        h.driver.failAfter = 1;
        h.core.step();
        h.restart();
        h.driver.queryable = false;
        for (let i = 0; i < polls; i++) {
          h.core.recover();
          for (let j = 0; j < steps; j++) h.core.step();
        }
        const rows = unknownEvents(h, t.id);
        // One status change (RUNNING to RECOVERING) means at most two events for the effect.
        const effectRows = rows.filter((r) => r.kind === 'effect.unknown');
        assert.ok(effectRows.length >= 1 && effectRows.length <= 2, JSON.stringify(rows));
        // Every poll after the first sighting is counted on the one event, none is lost.
        const sightings = effectRows.reduce((n, r) => n + 1 + r.repeat_count, 0);
        assert.ok(sightings >= polls, `${sightings} sightings for ${polls} polls`);
        assert.equal(h.core.task(t.id).status, 'RECOVERING');
        // The version only moved for the state change, not for each poll.
        const versionAfterFirst = h.core.task(t.id).version;
        for (let i = 0; i < 5; i++) h.core.recover();
        assert.equal(h.core.task(t.id).version, versionAfterFirst);
        assert.equal(unknownEvents(h, t.id).length, rows.length);
      } finally {
        h.close();
      }
    }),
    { numRuns: 25 },
  );
});

test('the last unknown event counts exactly the polls since the state last changed', () => {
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
    // The lost receipt and the failed reconciliation are two different reasons: two events.
    const first = unknownEvents(h, t.id).filter((r) => r.kind === 'effect.unknown');
    assert.equal(first.length, 2);
    assert.equal(first.at(-1)!.repeat_count, 0);
    for (let i = 0; i < 7; i++) h.core.recover();
    const after = unknownEvents(h, t.id).filter((r) => r.kind === 'effect.unknown');
    assert.equal(after.length, 2);
    assert.equal(after.at(-1)!.repeat_count, 7);
    assert.ok(after.at(-1)!.last_seen_at !== null);
    // The state changes: reconciliation succeeds and the task runs again.
    h.driver.queryable = true;
    h.core.recover();
    assert.equal(h.core.task(t.id).status, 'RUNNING');
    assert.equal(unknownEvents(h, t.id).filter((r) => r.kind === 'effect.unknown').length, 2);
  } finally {
    h.close();
  }
});

test('1000 polls of a stuck effect add no events after the first', () => {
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
    const count = () => Number(h.store.db.prepare('SELECT count(*) AS n FROM events').get()!.n);
    const before = count();
    for (let i = 0; i < 1000; i++) h.core.recover();
    assert.equal(count(), before);
    const row = unknownEvents(h, t.id)
      .filter((r) => r.kind === 'effect.unknown')
      .at(-1)!;
    assert.equal(row.repeat_count, 1000);
  } finally {
    h.close();
  }
});

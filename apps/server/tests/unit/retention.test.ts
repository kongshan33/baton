// Covers design.md Property 25 (was tests/prop-25.test.ts).
import test from 'node:test';
import { App } from '../../src/server/app.js';
import { ApiError, type Principal } from '../../src/server/types.js';
import assert from 'node:assert/strict';
import { readdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { runRetention, retentionState, setRetention } from '../../src/store/retention.js';
import { NOW, stateWith, type Row } from '../support/retention-fixture.js';
import type { Status } from '../../src/domain/types.js';

const row: fc.Arbitrary<Row> = fc.record({
  kind: fc.constantFrom<Row['kind']>('check', 'message', 'review'),
  ageDays: fc.integer({ min: 0, max: 400 }),
  taskStatus: fc.constantFrom<Status>('DONE', 'FAILED', 'CANCELLED', 'RUNNING', 'WAITING_INPUT'),
  project: fc.constantFrom<'p' | 'q'>('p', 'q'),
});
const LIMIT = { check: 180, review: 180, message: 90 };
const ended = (s: Status) => ['DONE', 'FAILED', 'CANCELLED'].includes(s);
const id = (r: Row, i: number) =>
  r.kind === 'check' ? `check:c${i}` : r.kind === 'review' ? `review:r${i}` : `message:m${i}`;

test('Property 25: exactly the expired data of ended tasks is removed, each item all or nothing', () => {
  fc.assert(
    fc.property(
      fc.array(row, { minLength: 1, maxLength: 12 }),
      fc.array(fc.boolean(), { minLength: 12, maxLength: 12 }),
      (rows, failures) => {
        const h = stateWith(rows);
        try {
          const failing = new Set(
            rows.map((r, i) => (failures[i] ? id(r, i) : '')).filter(Boolean),
          );
          const runs = runRetention(h.store, {
            now: NOW,
            reason: 'test',
            directory: h.dir,
            fault: (_c, itemId) => {
              if (failing.has(itemId)) throw new Error('injected');
            },
          });
          rows.forEach((r, i) => {
            const due = r.ageDays >= LIMIT[r.kind] && ended(r.taskStatus);
            const removed = due && !failing.has(id(r, i));
            if (r.kind === 'check') {
              const c = h.store.get<{ stdout: string; purgedAt?: number }>('checks', `c${i}`)!;
              assert.equal(!!c.purgedAt, removed);
              assert.equal(c.stdout === '', removed);
              assert.equal(h.exists(i), !removed, 'log file must follow its row');
            } else if (r.kind === 'review') {
              const v = h.store.get<{ output: unknown; purgedAt?: number }>('reviews', `r${i}`)!;
              assert.equal(!!v.purgedAt, removed);
              assert.equal(v.output === null, removed);
            } else {
              const m = h.store.get<{ text: string; purgedAt?: number }>('messages', `m${i}`)!;
              assert.equal(m.text === '', removed);
            }
          });
          // Counts add up and no run record carries content.
          const due = rows.filter((r) => r.ageDays >= LIMIT[r.kind]);
          const total = runs.reduce((n, r) => n + r.deleted + r.skipped + r.failed, 0);
          assert.equal(total, due.length);
          const stored = JSON.stringify(h.store.db.prepare('SELECT * FROM retention_runs').all());
          assert.ok(!/stdout|message \d|check output/.test(stored));
          // Nothing is left behind in the trash.
          const trash = resolve(h.dir, 'trash');
          assert.ok(!existsSync(trash) || readdirSync(trash).length === 0);
        } finally {
          h.close();
        }
      },
    ),
    { numRuns: 60 },
  );
});

test('three failed runs in a row mark retention as needing attention', () => {
  const h = stateWith([{ kind: 'message', ageDays: 200, taskStatus: 'DONE', project: 'p' }]);
  try {
    const fail = () => {
      throw new Error('disk');
    };
    for (let i = 0; i < 3; i++)
      runRetention(h.store, { now: NOW + i, reason: 'test', directory: h.dir, fault: fail });
    assert.equal(retentionState(h.store).needsAttention, true);
    runRetention(h.store, { now: NOW + 9, reason: 'test', directory: h.dir });
    assert.equal(retentionState(h.store).needsAttention, false);
  } finally {
    h.close();
  }
});

test('retention periods are configurable within 1-3650 days', () => {
  const h = stateWith([{ kind: 'message', ageDays: 10, taskStatus: 'DONE', project: 'p' }]);
  try {
    assert.throws(() => setRetention(h.store, 'conversation', 0));
    assert.throws(() => setRetention(h.store, 'conversation', 3651));
    setRetention(h.store, 'conversation', 5);
    runRetention(h.store, { now: NOW, reason: 'test', directory: h.dir });
    assert.equal(h.store.get<{ text: string }>('messages', 'm0')!.text, '');
  } finally {
    h.close();
  }
});

test('retention_get reads persisted global periods and cleanup state without running cleanup', () => {
  const h = stateWith([]);
  try {
    const app = new App(h.store, h.dir, () => {
      throw new Error('no driver');
    });
    const owner: Principal = { id: 'user', role: 'owner', projects: ['*'], tokenHash: '' };
    const initial = app.dispatch(owner, 'retention_get');
    assert.deepEqual(initial.days, {
      conversation: 90,
      log: 30,
      evidence: 180,
      knowledge: null,
      backup: 30,
    });
    app.dispatch(owner, 'retention_set', { category: 'backup', days: 45 }, 'command_center');
    app.dispatch(owner, 'retention_set', { category: 'log', days: null }, 'command_center');
    assert.deepEqual(app.dispatch(owner, 'retention_get'), {
      ...initial,
      days: { ...initial.days, backup: 45, log: null },
    });
    assert.equal(h.store.db.prepare('SELECT count(*) AS n FROM retention_runs').get()?.n, 0);
    assert.throws(
      () => app.dispatch({ ...owner, role: 'developer' }, 'retention_get'),
      (e: unknown) => e instanceof ApiError && e.status === 403,
    );
  } finally {
    h.close();
  }
});

// Covers design.md Property 38 (was tests/prop-38.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { Store } from '../../src/store/store.js';
import {
  memoryAB,
  parseStatsRange,
  statsExport,
  type TaskMetrics,
} from '../../src/workflow/metrics.js';
import { App } from '../../src/server/app.js';
import { ApiError } from '../../src/server/types.js';
import type { Principal } from '../../src/server/types.js';

const DAY = 86_400_000;
const T0 = Date.parse('2026-01-01T00:00:00Z');
const metric: fc.Arbitrary<TaskMetrics> = fc.record({
  id: fc.uuid(),
  projectId: fc.constantFrom('p', 'q'),
  status: fc.constantFrom<'DONE' | 'FAILED'>('DONE', 'FAILED'),
  finishedAt: fc.integer({ min: T0, max: T0 + 400 * DAY }),
  interventions: fc.integer({ min: 0, max: 6 }),
  totalSeconds: fc.option(fc.integer({ min: 0, max: 100_000 }), { nil: null }),
  repairRounds: fc.integer({ min: 0, max: 2 }),
  reassignments: fc.integer({ min: 0, max: 2 }),
  failureKind: fc.constantFrom('quota', 'auth', 'infra', 'unknown', null),
});
function open() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(resolve(base, 'stats-'));
  return { dir, store: new Store(resolve(dir, 'control.sqlite')) };
}
const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

test('Property 38: export figures equal a naive count; unknown durations are excluded and counted', () => {
  fc.assert(
    fc.property(
      fc.uniqueArray(metric, { selector: (m) => m.id, maxLength: 30 }),
      fc.integer({ min: 0, max: 200 }),
      fc.integer({ min: 0, max: 366 }),
      (ms, startDay, span) => {
        const { dir, store } = open();
        try {
          store.tx(() => {
            for (const m of ms) store.put('task_metrics', m.id, m);
          });
          const from = T0 + startDay * DAY,
            to = from + span * DAY;
          const r = statsExport(store, 'p', from, to);
          const rows = ms.filter(
            (m) => m.projectId === 'p' && m.finishedAt >= from && m.finishedAt <= to,
          );
          const done = rows.filter((m) => m.status === 'DONE');
          const failed = rows.filter((m) => m.status === 'FAILED');
          const known = rows.map((m) => m.totalSeconds).filter((x): x is number => x !== null);
          assert.equal(r.terminalTasks, rows.length);
          assert.deepEqual(r.waiverUsage, {
            used: 0,
            assessedDone: 0,
            unknownDone: done.length,
            rate: null,
          });
          assert.equal(
            r.interventions.total,
            rows.reduce((n, m) => n + m.interventions, 0),
          );
          assert.deepEqual(
            r.interventions.perDoneTask,
            done.length ? done.reduce((n, m) => n + m.interventions, 0) / done.length : 'unknown',
          );
          assert.equal(
            r.totalSeconds.sum,
            known.reduce((a, b) => a + b, 0),
          );
          assert.equal(r.totalSeconds.unknown, rows.length - known.length);
          assert.deepEqual(r.totalSeconds.median, known.length ? median(known) : 'unknown');
          assert.deepEqual(
            r.successRate,
            done.length + failed.length ? done.length / (done.length + failed.length) : 'unknown',
          );
          assert.equal(
            Object.values(r.failedByKind).reduce((a, b) => a + b, 0),
            failed.length,
          );
        } finally {
          store.close();
          rmSync(dir, { recursive: true, force: true });
        }
      },
    ),
    { numRuns: 100 },
  );
});

test('Property 38: invalid ranges are refused as a whole', () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 1000 }), (days) => {
      const from = '2026-01-01T00:00:00Z';
      const later = new Date(T0 + days * DAY).toISOString();
      const r = parseStatsRange(from, later);
      assert.equal('error' in r, days > 366);
      assert.ok('error' in parseStatsRange(later, from));
    }),
    { numRuns: 200 },
  );
  for (const bad of ['yesterday', '2026-13-01', '', 42, null, '2026/01/01'])
    assert.ok('error' in parseStatsRange(bad, '2026-02-01'), String(bad));
  const ok = parseStatsRange('2026-01-01', '2026-01-01');
  assert.ok(!('error' in ok));
});

test('stats_export rejects a project outside the caller identity and returns nothing partial', () => {
  const { dir, store } = open();
  try {
    store.tx(() => {
      store.put('projects', 'p', { id: 'p', name: 'p', repo: dir, workflow: {} });
      store.put('projects', 'q', { id: 'q', name: 'q', repo: dir, workflow: {} });
    });
    const app = new App(store, dir, () => {
      throw new Error('no driver');
    });
    const user: Principal = { id: 'u', role: 'owner', projects: ['p'], tokenHash: '' };
    const range = { from: '2026-01-01', to: '2026-02-01' };
    assert.throws(
      () => app.dispatch(user, 'stats_export', { projectId: 'q', ...range }),
      (e: unknown) => e instanceof ApiError && e.status === 403,
    );
    assert.throws(
      () =>
        app.dispatch(user, 'stats_export', {
          projectId: 'p',
          from: '2026-02-01',
          to: '2026-01-01',
        }),
      (e: unknown) => e instanceof ApiError && e.status === 400,
    );
    const result = app.dispatch(user, 'stats_export', { projectId: 'p', ...range });
    assert.equal(result.terminalTasks, 0);
    assert.equal(result.successRate, 'unknown');
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('P5-02 counts each finished task once and refuses overlapping knowledge groups', (t) => {
  const { dir, store } = open();
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  function run(id: string, status: TaskMetrics['status']) {
    store.put('task_metrics', id, {
      id,
      projectId: 'p',
      status,
      finishedAt: T0,
      interventions: 2,
      totalSeconds: status === 'DONE' ? 45 : null,
      repairRounds: 0,
      reassignments: 0,
      failureKind: status === 'DONE' ? null : 'quota',
    } satisfies TaskMetrics);
    return id;
  }
  const withKnowledge = Array.from({ length: 10 }, (_, i) => run('with-' + i, 'DONE'));
  const factsOnly = Array.from({ length: 10 }, (_, i) => run('without-' + i, 'FAILED'));
  const a = withKnowledge[0];
  const b = factsOnly[0];
  const single = memoryAB(store, { with: [a], without: [b] });
  const repeated = memoryAB(store, {
    with: [...Array(10).fill(a), 'unfinished'],
    without: Array(10).fill(b),
  });
  assert.deepEqual(repeated, single);
  assert.equal(repeated.with.n, 1);
  assert.equal(repeated.without.n, 1);
  assert.equal(repeated.with.interventions.sum, 2);
  assert.equal(repeated.without.seconds.unknown, 1);
  assert.equal(repeated.without.usage.unknown, 1);
  assert.equal(repeated.insufficientSamples, true);
  assert.equal(repeated.claim, 'no_claim');
  assert.throws(() => memoryAB(store, { with: [a], without: [b, a] }), /both knowledge groups/);

  const compare = (without: string[]) => memoryAB(store, { with: withKnowledge, without });
  assert.equal(compare(factsOnly.slice(0, 9)).claim, 'no_claim');
  const distinct = compare(factsOnly);
  assert.equal(distinct.insufficientSamples, false);
  assert.ok(distinct.with.success.ci![0] > distinct.without.success.ci![1]);
  assert.equal(distinct.claim, 'benefit');
  const overlap = compare([
    ...factsOnly.slice(0, 2),
    ...Array.from({ length: 8 }, (_, i) => run('successful-control-' + i, 'DONE')),
  ]);
  assert.ok(overlap.with.success.ci![0] <= overlap.without.success.ci![1]);
  assert.equal(overlap.claim, 'no_claim');
});

// Covers design.md Property 6 (was tests/prop-06.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { Store } from '../../src/store/store.js';
import { clopperPearson } from '../../src/domain/stats.js';
import { recordOutcome, reviewMetrics } from '../../src/workflow/metrics.js';
import type { Attempt, Review } from '../../src/domain/types.js';

interface Spec {
  harness: string | undefined;
  provider: string | null;
  model: string | null;
  real: boolean;
  kind: 'independent' | 'same_source' | undefined;
  corrections: number;
  path: 'none' | 'same_session' | 'new_session_fallback';
  first: boolean;
  final: boolean;
  outcome: 'none' | 'adopted' | 'overturned';
}
const spec: fc.Arbitrary<Spec> = fc.record({
  harness: fc.constantFrom('codex', 'claude', 'dsh', undefined),
  provider: fc.constantFrom('OpenAI', 'DeepSeek', null),
  model: fc.constantFrom('m1', 'm2', null),
  real: fc.boolean(),
  kind: fc.constantFrom('independent', 'same_source', undefined),
  corrections: fc.integer({ min: 0, max: 2 }),
  path: fc.constantFrom('none', 'same_session', 'new_session_fallback'),
  first: fc.boolean(),
  final: fc.boolean(),
  outcome: fc.constantFrom('none', 'adopted', 'overturned'),
});

function load(specs: Spec[]) {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(resolve(base, 'metrics-'));
  const store = new Store(resolve(dir, 'control.sqlite'));
  specs.forEach((s, i) => {
    const runId = `run-${i}`;
    store.put('attempts', runId, {
      runId,
      driver: { name: 'x', version: '1', provider: s.provider, model: null },
    } as unknown as Attempt);
    store.put('reviews', `review:${runId}`, {
      id: `review:${runId}`,
      runId,
      harness: s.harness,
      model: s.model,
      real: s.real,
      reviewKind: s.kind,
      corrections: s.corrections,
      correctionPath: s.path,
      firstRoundValid: s.first,
      finalValid: s.final,
    } as unknown as Review);
    if (s.outcome !== 'none')
      recordOutcome(store, `review:${runId}`, s.outcome === 'overturned', 'test', 1);
  });
  return { store, close: () => (store.close(), rmSync(dir, { recursive: true, force: true })) };
}
const expectRate = (
  actual: { n: number; k: number; rate: number | null; ci: number[] | null },
  k: number,
  n: number,
) => {
  assert.equal(actual.n, n);
  assert.equal(actual.k, k);
  if (n === 0) assert.deepEqual([actual.rate, actual.ci], [null, null]);
  else {
    assert.equal(actual.rate, k / n);
    assert.deepEqual(actual.ci, clopperPearson(k, n));
  }
};
const key = (v: string | null | undefined) => v ?? 'unknown';

test('Property 6: every metric equals a naive count over the stored reviews', () => {
  fc.assert(
    fc.property(fc.array(spec, { maxLength: 40 }), (specs) => {
      const h = load(specs);
      try {
        const m = reviewMetrics(h.store);
        // Only real, independent reviews count toward the contract rate; legacy (undefined) kind is independent.
        const ind = specs.filter((s) => s.real && s.kind !== 'same_source');
        expectRate(m.reviewContract.overall, ind.filter((s) => s.first).length, ind.length);
        for (const [name, field] of [
          ['byHarness', 'harness'],
          ['byProvider', 'provider'],
          ['byModel', 'model'],
        ] as const) {
          const names = new Set(ind.map((s) => key(s[field])));
          assert.deepEqual(new Set(Object.keys(m.reviewContract[name])), names);
          for (const n of names) {
            const rows = ind.filter((s) => key(s[field]) === n);
            expectRate(m.reviewContract[name][n], rows.filter((s) => s.first).length, rows.length);
          }
        }
        for (const path of ['same_session', 'new_session_fallback'] as const) {
          const rows = ind.filter((s) => s.path === path && s.corrections >= 1);
          expectRate(m.correctionSuccess[path], rows.filter((s) => s.final).length, rows.length);
        }
        const decided = ind.filter((s) => s.outcome !== 'none');
        expectRate(
          m.reviewAdoption.overall,
          decided.filter((s) => s.outcome === 'adopted').length,
          decided.length,
        );
        // Same-source samples appear only in their own statistic.
        const same = specs.filter((s) => s.real && s.kind === 'same_source');
        expectRate(
          m.sameSource.overall.firstRoundValid,
          same.filter((s) => s.first).length,
          same.length,
        );
        const sameDecided = same.filter((s) => s.outcome !== 'none');
        expectRate(
          m.sameSource.overall.adoption,
          sameDecided.filter((s) => s.outcome === 'adopted').length,
          sameDecided.length,
        );
      } finally {
        h.close();
      }
    }),
    { numRuns: 60 },
  );
});

test('fake-driver and same-source samples never reach the independent contract metric', () => {
  const h = load([
    {
      harness: 'claude',
      provider: null,
      model: null,
      real: false,
      kind: 'independent',
      corrections: 0,
      path: 'none',
      first: true,
      final: true,
      outcome: 'adopted',
    },
    {
      harness: 'claude',
      provider: null,
      model: null,
      real: true,
      kind: 'same_source',
      corrections: 0,
      path: 'none',
      first: true,
      final: true,
      outcome: 'none',
    },
  ]);
  try {
    const m = reviewMetrics(h.store);
    assert.equal(m.reviewContract.overall.n, 0);
    assert.equal(m.reviewAdoption.overall.n, 0);
    assert.equal(m.sameSource.overall.firstRoundValid.n, 1);
  } finally {
    h.close();
  }
});

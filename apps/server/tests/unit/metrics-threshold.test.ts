// Covers design.md Property 8 (was tests/prop-08.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { clopperPearson } from '../../src/domain/stats.js';
import { MIN_SAMPLES, contractStatus, rate } from '../../src/workflow/metrics.js';

test('Property 8: n < 17 is insufficient; otherwise the lower bound against 80% decides', () => {
  fc.assert(
    fc.property(
      fc
        .integer({ min: 0, max: 200 })
        .chain((n) => fc.tuple(fc.constant(n), fc.integer({ min: 0, max: n }))),
      ([n, k]) => {
        const status = contractStatus(rate(k, n));
        if (n < MIN_SAMPLES) assert.equal(status, 'insufficient_samples');
        else assert.equal(status, clopperPearson(k, n)[0] >= 0.8 ? 'pass' : 'below_target');
      },
    ),
    { numRuns: 500 },
  );
});

test('boundaries: 17 of 17 passes, 16 of 16 is insufficient, 16 of 17 is below target', () => {
  assert.equal(contractStatus(rate(17, 17)), 'pass');
  assert.equal(contractStatus(rate(16, 16)), 'insufficient_samples');
  assert.equal(contractStatus(rate(16, 17)), 'below_target');
  assert.equal(contractStatus(rate(0, 0)), 'insufficient_samples');
});

test('a rate always carries n, k and both interval bounds', () => {
  const r = rate(8, 10);
  assert.deepEqual([r.n, r.k, r.rate], [10, 8, 0.8]);
  assert.equal(r.ci!.length, 2);
  assert.ok(Math.abs(r.ci![0] - 0.4439) < 1e-4 && Math.abs(r.ci![1] - 0.9748) < 1e-4);
  assert.deepEqual(rate(0, 0), { n: 0, k: 0, rate: null, ci: null });
});

// Covers design.md Property 7 (was tests/prop-07.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { clopperPearson, lnGamma } from '../../src/domain/stats.js';

/** P(X >= k) for X ~ Binomial(n, p), by direct summation in log space (independent of ibeta). */
function upperTail(k: number, n: number, p: number) {
  if (p <= 0) return k === 0 ? 1 : 0;
  if (p >= 1) return 1;
  let sum = 0;
  for (let i = k; i <= n; i++)
    sum += Math.exp(
      lnGamma(n + 1) -
        lnGamma(i + 1) -
        lnGamma(n - i + 1) +
        i * Math.log(p) +
        (n - i) * Math.log1p(-p),
    );
  return sum;
}
const lowerTail = (k: number, n: number, p: number) => 1 - upperTail(k + 1, n, p);

const sample = fc
  .integer({ min: 1, max: 2000 })
  .chain((n) => fc.tuple(fc.constant(n), fc.integer({ min: 0, max: n })));

test('Property 7: the interval brackets k/n and puts 2.5% in each tail', () => {
  fc.assert(
    fc.property(sample, ([n, k]) => {
      const [lo, hi] = clopperPearson(k, n);
      assert.ok(0 <= lo && lo <= k / n + 1e-12 && k / n <= hi + 1e-12 && hi <= 1);
      if (k > 0) assert.ok(Math.abs(upperTail(k, n, lo) - 0.025) < 1e-7, `lower tail at ${k}/${n}`);
      if (k < n) assert.ok(Math.abs(lowerTail(k, n, hi) - 0.025) < 1e-7, `upper tail at ${k}/${n}`);
    }),
    { numRuns: 1000 },
  );
});

test('Property 7: symmetry, monotonicity and the k = n closed form', () => {
  fc.assert(
    fc.property(sample, ([n, k]) => {
      const [lo, hi] = clopperPearson(k, n);
      const [mlo, mhi] = clopperPearson(n - k, n);
      assert.ok(Math.abs(mlo - (1 - hi)) < 1e-9 && Math.abs(mhi - (1 - lo)) < 1e-9);
      if (k < n) {
        const [nlo, nhi] = clopperPearson(k + 1, n);
        assert.ok(nlo >= lo - 1e-12 && nhi >= hi - 1e-12);
      }
      if (k === n) assert.ok(Math.abs(lo - 0.025 ** (1 / n)) < 1e-9);
    }),
    { numRuns: 1000 },
  );
});

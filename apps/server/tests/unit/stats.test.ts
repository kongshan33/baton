// Covers P5 task 4 (was tests/p5-stats.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { clopperPearson, ibeta, lnGamma } from '../../src/domain/stats.js';

const near = (actual: number, expected: number, tolerance = 1e-4) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${actual} is not within ${tolerance} of ${expected}`,
  );

// Reference values from the design (DD-5); tolerance 1e-4.
const VECTORS: [number, number, number, number][] = [
  [8, 10, 0.4439, 0.9748],
  [17, 17, 0.8049, 1],
  [16, 16, 0.7941, 1],
  [1, 6, 0.0042, 0.6412],
  [0, 10, 0, 0.3085],
  [50, 100, 0.3983, 0.6017],
  [1, 1, 0.025, 1],
];
for (const [k, n, lo, hi] of VECTORS)
  test(`clopperPearson(${k}, ${n}) matches the reference interval`, () => {
    const [a, b] = clopperPearson(k, n);
    near(a, lo);
    near(b, hi);
  });

test('closed forms at k = n and k = 0', () => {
  for (const n of [1, 2, 5, 17, 100, 1000]) {
    near(clopperPearson(n, n)[0], 0.025 ** (1 / n), 1e-9);
    near(clopperPearson(0, n)[1], 1 - 0.025 ** (1 / n), 1e-9);
  }
});

test('17 of 17 is the smallest all-valid sample whose lower bound reaches 80%', () => {
  assert.ok(clopperPearson(17, 17)[0] >= 0.8);
  assert.ok(clopperPearson(16, 16)[0] < 0.8);
});

test('special functions against known values', () => {
  near(lnGamma(1), 0, 1e-12);
  near(lnGamma(5), Math.log(24), 1e-12);
  near(lnGamma(0.5), Math.log(Math.sqrt(Math.PI)), 1e-12);
  near(ibeta(0.5, 2, 2), 0.5, 1e-12);
  near(ibeta(0.25, 1, 1), 0.25, 1e-12);
  assert.equal(ibeta(0, 3, 4), 0);
  assert.equal(ibeta(1, 3, 4), 1);
});

test('invalid input is rejected', () => {
  assert.throws(() => clopperPearson(1, 0), RangeError);
  assert.throws(() => clopperPearson(-1, 5), RangeError);
  assert.throws(() => clopperPearson(6, 5), RangeError);
  assert.throws(() => clopperPearson(1.5, 5), RangeError);
  assert.throws(() => clopperPearson(1, 5, 0), RangeError);
});

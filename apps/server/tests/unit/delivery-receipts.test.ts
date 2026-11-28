// Covers design.md Property 15 (was tests/prop-15.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { setup } from '../support/helpers.js';
import type { Effect, Receipt } from '../../src/domain/types.js';

const receipt: fc.Arbitrary<Receipt> = fc.record(
  {
    proof: fc.constantFrom('', 'native-queue:1', 'native-turn:7'),
    received: fc.boolean(),
    consumed: fc.boolean(),
  },
  { requiredKeys: ['proof'] },
);
/** The first receipt that carries proof settles the delivery; later ones are duplicates. */
function expected(sequence: Receipt[]) {
  const settled = sequence.find((r) => r.proof);
  if (!settled) return 'unknown';
  if (settled.consumed === true) return 'consumed';
  if (settled.received === true && settled.consumed === false) return 'delivered';
  return 'unknown';
}

test('Property 15: a delivery is consumed exactly when a receipt with proof says so', () => {
  fc.assert(
    fc.property(fc.array(receipt, { minLength: 1, maxLength: 6 }), (sequence) => {
      const h = setup();
      try {
        const t = h.start();
        h.driver.failAfter = 1; // the effect runs, its receipt is lost: the effect is unknown
        h.core.input(t.id, 'cli', '1', 'one');
        h.core.step();
        const e = h.effect('deliver');
        assert.equal(h.core.facts(t.id).deliveries[0].status, 'unknown');
        for (const r of sequence) {
          // Reconciliation re-binds the effect to the current task version before judging a receipt.
          const current = h.store.get<Effect>('effects', e.key)!;
          h.store.put('effects', e.key, { ...current, expectedVersion: h.core.task(t.id).version });
          h.core.ack(e.key, e.generation, r);
        }
        const status = h.core.facts(t.id).deliveries[0].status;
        assert.equal(status, expected(sequence), JSON.stringify(sequence));
        // Only consumed evidence lets the task finish: anything else keeps the input unresolved.
        assert.equal(status === 'consumed', sequence.find((r) => r.proof)?.consumed === true);
      } finally {
        h.close();
      }
    }),
    { numRuns: 80 },
  );
});

test('a receipt without a consumed field never means consumed', () => {
  const h = setup();
  try {
    const t = h.start();
    h.driver.consumeAck = undefined;
    h.core.input(t.id, 'cli', '1', 'one');
    h.core.step();
    assert.equal(h.core.facts(t.id).deliveries[0].status, 'unknown');
  } finally {
    h.close();
  }
});

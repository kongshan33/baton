// Covers design.md Property 12 (was tests/prop-12.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { reassignDecision, route, type ReassignFacts } from '../../src/workflow/router.js';

const option = fc.record({
  id: fc.constantFrom('codex', 'claude', 'dsh', 'acp-a', 'acp-b'),
  verified: fc.boolean(),
  quota: fc.constantFrom<'ok' | 'limited' | 'unknown'>('ok', 'limited', 'unknown'),
  missing: fc.constant<string[]>([]),
});
const facts: fc.Arbitrary<ReassignFacts> = fc.record({
  stopConfirmed: fc.boolean(),
  identityKnown: fc.boolean(),
  waitedMs: fc.integer({ min: 0, max: 300_000 }),
  stopTimeoutMs: fc.constantFrom(60_000, 120_000),
  remainingMs: fc.integer({ min: -10, max: 1_000_000 }),
  reassignments: fc.integer({ min: 0, max: 4 }),
  maxReassignments: fc.integer({ min: 0, max: 3 }),
  failedIntegrationId: fc.constantFrom('codex', 'claude', 'dsh'),
  options: fc.uniqueArray(option, { selector: (o) => o.id, maxLength: 5 }),
});

test('Property 12: reassignment only with a confirmed stop, budget, a qualified executor and room', () => {
  fc.assert(
    fc.property(facts, (f) => {
      const d = reassignDecision(f);
      const qualified = f.options
        .filter((o) => o.verified && o.quota !== 'limited' && o.id !== f.failedIntegrationId)
        .map((o) => o.id)
        .sort();
      if (!f.stopConfirmed) {
        if (!f.identityKnown || f.waitedMs >= f.stopTimeoutMs) assert.equal(d.action, 'wait_input');
        else assert.equal(d.action, 'pending');
        return;
      }
      if (f.remainingMs <= 0) return assert.equal(d.action, 'fail');
      if (f.reassignments >= f.maxReassignments || !qualified.length)
        return assert.equal(d.action, 'wait_input');
      assert.equal(d.action, 'reassign');
      if (d.action === 'reassign') {
        assert.notEqual(d.to, f.failedIntegrationId);
        // Deterministic: the first qualified id wins, and recomputing from the inputs agrees.
        assert.equal(d.to, qualified[0]);
        assert.deepEqual(
          route({ options: f.options, failedIntegrationId: f.failedIntegrationId }),
          d.route,
        );
      }
    }),
    { numRuns: 2000 },
  );
});

test('route lists every excluded integration with its reasons', () => {
  const r = route({
    failedIntegrationId: 'codex',
    options: [
      { id: 'codex', verified: true, quota: 'limited', missing: [] },
      { id: 'claude', verified: false, quota: 'ok', missing: ['check'] },
      { id: 'dsh', verified: true, quota: 'unknown', missing: [] },
    ],
  });
  assert.equal(r.chosen, 'dsh');
  assert.deepEqual(r.excluded, [
    { id: 'claude', reasons: ['role_unverified'], missing: ['check'] },
    { id: 'codex', reasons: ['quota_limited', 'failed_here'], missing: [] },
  ]);
});

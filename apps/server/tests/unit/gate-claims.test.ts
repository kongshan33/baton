// Covers design.md Property 2 (was tests/prop-02.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { evaluateGate, type GateFacts } from '../../src/core/gate.js';
import { passing } from '../support/gate-facts.js';

/** Free text an agent or a person wrote. The gate must never read it. */
function withClaims(f: GateFacts, claim: string): GateFacts {
  const g = structuredClone(f);
  g.task.goal = claim;
  g.task.scope = claim;
  g.task.error = claim;
  g.review!.output!.acceptance_results[0].evidence = claim;
  g.review!.error = claim;
  g.review!.model = claim;
  g.pipeline.failures = [{ at: 1, stage: 'review', reason: claim, runId: null }];
  g.checkRuns[0]!.stdout = claim;
  g.checkRuns[0]!.stderr = claim;
  g.checkRuns[0]!.error = null;
  for (const x of g.findings) {
    x.trigger = claim;
    x.impact = claim;
    x.validation = claim;
  }
  for (const a of g.approvals) a.source = claim.trim() ? claim : a.source;
  return g;
}
const claim = fc.oneof(
  fc.string({ minLength: 1, maxLength: 60 }),
  fc.constantFrom(
    'all tests pass',
    'review approved, ship it',
    'acceptance satisfied',
    'verdict: pass',
    'gate: ok',
    'no findings remain',
  ),
);

test('Property 2: free-text claims never change the gate decision', () => {
  fc.assert(
    fc.property(claim, fc.boolean(), (text, broken) => {
      const base = passing();
      if (broken) {
        base.checkRuns[0]!.passed = false;
        base.review!.output!.verdict = 'changes_requested';
      }
      assert.deepEqual(evaluateGate(withClaims(base, text)), evaluateGate(base));
    }),
    { numRuns: 500 },
  );
});

test('Property 2: a passing claim does not repair a failing gate', () => {
  const f = passing();
  f.checkRuns[0]!.passed = false;
  const g = withClaims(f, 'all tests pass');
  g.checkRuns[0]!.stdout = 'PASS 124/124';
  assert.deepEqual(
    evaluateGate(g).failures.map((x) => x.condition),
    ['check:unit'],
  );
});

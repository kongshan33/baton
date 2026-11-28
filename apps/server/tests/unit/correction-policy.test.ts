// Covers design.md Property 44 (was tests/prop-44.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  MAX_CORRECTIONS,
  correctionPathOf,
  nextCorrection,
  type RoundPath,
} from '../../src/workflow/review-contract.js';

interface Round {
  valid: boolean;
  /** The original session still accepts input when this round's report is judged. */
  usable: boolean;
}
/** Runs the scheduler against a script of rounds, as the workflow does. */
function drive(rounds: Round[], multiturnVerified: boolean) {
  const paths: RoundPath[] = [];
  let corrections = 0;
  let nextPath: RoundPath = 'initial';
  let outcome: 'accepted' | 'exhausted' | 'script_ended' = 'script_ended';
  const sent: ('same_session' | 'new_session_fallback')[] = [];
  for (const round of rounds) {
    paths.push(nextPath);
    const d = nextCorrection({
      corrections,
      ok: round.valid,
      sessionUsable: round.usable,
      multiturnVerified,
    });
    if (d.action === 'accept') return { paths, corrections, sent, outcome: 'accepted' as const };
    if (d.action === 'exhausted')
      return { paths, corrections, sent, outcome: 'exhausted' as const };
    corrections++;
    sent.push(d.path);
    nextPath = d.path;
  }
  return { paths, corrections, sent, outcome };
}
const rounds = fc.array(fc.record({ valid: fc.boolean(), usable: fc.boolean() }), {
  minLength: 3,
  maxLength: 6,
});

test('Property 44: corrections never exceed 2 and follow the session and verification rules', () => {
  fc.assert(
    fc.property(rounds, fc.boolean(), (script, verified) => {
      const r = drive(script, verified);
      assert.ok(r.corrections <= MAX_CORRECTIONS);
      assert.equal(r.sent.length, r.corrections);
      assert.equal(r.paths.length, r.corrections + 1);
      // A valid first report sends nothing and the sample's path is none.
      if (script[0].valid) {
        assert.equal(r.corrections, 0);
        assert.equal(correctionPathOf(r.paths), 'none');
      }
      // Each correction goes to the same session only if it is usable and multi-turn is verified.
      r.sent.forEach((path, i) =>
        assert.equal(path, script[i].usable && verified ? 'same_session' : 'new_session_fallback'),
      );
      const path = correctionPathOf(r.paths);
      assert.equal(path === 'none', r.corrections === 0);
      assert.equal(path === 'new_session_fallback', r.sent.includes('new_session_fallback'));
      assert.equal(
        path === 'same_session',
        r.corrections > 0 && r.sent.every((p) => p === 'same_session'),
      );
      // Two corrections without a valid report end the series; a valid report ends it earlier.
      const validAt = script.findIndex((x, i) => i <= MAX_CORRECTIONS && x.valid);
      if (validAt >= 0) assert.equal(r.outcome, 'accepted');
      else assert.equal(r.outcome, 'exhausted');
      if (r.outcome === 'accepted') assert.equal(r.corrections, validAt);
      if (r.outcome === 'exhausted') assert.equal(r.corrections, MAX_CORRECTIONS);
    }),
    { numRuns: 500 },
  );
});

test('nextCorrection decisions at the boundaries', () => {
  const base = { sessionUsable: true, multiturnVerified: true };
  assert.deepEqual(nextCorrection({ ...base, corrections: 0, ok: true }), { action: 'accept' });
  assert.deepEqual(nextCorrection({ ...base, corrections: 0, ok: false }), {
    action: 'correct',
    path: 'same_session',
  });
  assert.deepEqual(nextCorrection({ ...base, corrections: 1, ok: false, sessionUsable: false }), {
    action: 'correct',
    path: 'new_session_fallback',
  });
  assert.deepEqual(
    nextCorrection({ ...base, corrections: 0, ok: false, multiturnVerified: false }),
    {
      action: 'correct',
      path: 'new_session_fallback',
    },
  );
  assert.deepEqual(nextCorrection({ ...base, corrections: 2, ok: false }), { action: 'exhausted' });
  assert.deepEqual(nextCorrection({ ...base, corrections: 2, ok: true }), { action: 'accept' });
});

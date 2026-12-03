// Feature: coordinator-command-center, Property 10: 路由确定性与可重放
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { routeFull, type IntegrationSnapshot } from '../../src/workflow/router.js';

const integrationArb = (idx: number): fc.Arbitrary<IntegrationSnapshot> =>
  fc.record({
    id: fc.constant(`int-${idx}`),
    kind: fc.constantFrom<'claude' | 'codex' | 'dsh' | 'acp'>('claude', 'codex', 'dsh', 'acp'),
    executable: fc.constantFrom('claude', 'codex', 'dsh', 'agy'),
    roleVerified: fc.boolean(),
    quota: fc.constantFrom<'ok' | 'limited' | 'unknown'>('ok', 'limited', 'unknown'),
    runtimeStatus: fc.constantFrom<'idle' | 'busy' | 'offline'>('idle', 'busy', 'offline'),
    maxConcurrency: fc.integer({ min: 1, max: 4 }),
    activeRuns: fc.integer({ min: 0, max: 4 }),
    recentVerifiedSuccesses: fc.integer({ min: 0, max: 50 }),
    sessionId: fc.constantFrom(null, 's-1', 's-2'),
  });

const integrationsArb = fc
  .integer({ min: 1, max: 6 })
  .chain((n) => fc.tuple(...Array.from({ length: n }, (_, i) => integrationArb(i))));

test('Property 10: routeFull is deterministic, invariant to integration list permutation, and replayable from inputSnapshot', () => {
  fc.assert(
    fc.property(
      integrationsArb,
      fc.constantFrom<'IMPLEMENT' | 'REPAIR' | 'REVIEW'>('IMPLEMENT', 'REPAIR', 'REVIEW'),
      fc.integer({ min: 0, max: 100 }),
      (integrations, phase, seed) => {
        const input = {
          task: {
            id: 't-det',
            phase,
            authorIntegrationId: 'int-0',
            authorKind: integrations[0].kind,
            authorExecutable: integrations[0].executable,
            authorSessionId: 's-1',
            preference: ['int-2', 'int-1'],
            developerPreference: { integrationId: 'int-1', model: 'gpt-6.2-astra' },
            sameSourceAllowed: seed % 2 === 0,
          },
          integrations,
        };

        const r1 = routeFull(input);
        const r2 = routeFull(input);
        assert.deepEqual(r1, r2);

        // Permute integrations list using deterministic Fisher-Yates from seed
        const shuffled = [...integrations];
        let s = seed + 1;
        for (let i = shuffled.length - 1; i > 0; i--) {
          s = (s * 1664525 + 1013904223) >>> 0;
          const j = s % (i + 1);
          [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
        }
        const rShuffled = routeFull({ ...input, integrations: shuffled });
        assert.equal(rShuffled.chosen, r1.chosen);
        assert.equal(rShuffled.inputDigest, r1.inputDigest);
        assert.deepEqual(rShuffled.candidates, r1.candidates);

        // Replay from saved inputSnapshot
        const replayed = routeFull(r1.inputSnapshot);
        assert.equal(replayed.chosen, r1.chosen);
        assert.equal(replayed.inputDigest, r1.inputDigest);
        assert.deepEqual(replayed.candidates, r1.candidates);
      },
    ),
    { numRuns: 1000 },
  );
});

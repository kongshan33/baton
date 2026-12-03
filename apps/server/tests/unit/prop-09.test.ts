// Feature: coordinator-command-center, Property 9: 路由选择规则
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { routeFull, type IntegrationSnapshot } from '../../src/workflow/router.js';

const kindArb = fc.constantFrom<'claude' | 'codex' | 'dsh' | 'acp'>(
  'claude',
  'codex',
  'dsh',
  'acp',
);

const integrationArb = (idx: number): fc.Arbitrary<IntegrationSnapshot> =>
  fc.record({
    id: fc.constant(`int-${idx}`),
    kind: kindArb,
    executable: kindArb,
    roleVerified: fc.boolean(),
    quota: fc.constantFrom<'ok' | 'limited' | 'unknown'>('ok', 'limited', 'unknown'),
    runtimeStatus: fc.constantFrom<'idle' | 'busy' | 'offline'>('idle', 'busy', 'offline'),
    maxConcurrency: fc.integer({ min: 1, max: 3 }),
    activeRuns: fc.integer({ min: 0, max: 3 }),
    recentVerifiedSuccesses: fc.integer({ min: 0, max: 20 }),
    sessionId: fc.constantFrom(null, 'sess-author', 'sess-other'),
  });

const integrationsArb = fc
  .integer({ min: 1, max: 5 })
  .chain((n) => fc.tuple(...Array.from({ length: n }, (_, i) => integrationArb(i))));

test('Property 9: routeFull enforces filtering, reviewer independence, Claude non-Claude preference, sameSource and rejection reasons', () => {
  fc.assert(
    fc.property(
      integrationsArb,
      fc.constantFrom<'IMPLEMENT' | 'REPAIR' | 'REVIEW'>('IMPLEMENT', 'REPAIR', 'REVIEW'),
      kindArb,
      fc.boolean(),
      (integrations, phase, authorKind, sameSourceAllowed) => {
        const res = routeFull({
          task: {
            id: 't-1',
            phase,
            authorIntegrationId: 'int-0',
            authorKind,
            authorExecutable: authorKind,
            authorSessionId: 'sess-author',
            sameSourceAllowed,
          },
          integrations,
        });

        // Every excluded candidate has at least one rejection reason; every eligible candidate has none.
        for (const c of res.candidates) {
          if (c.eligible) assert.equal(c.rejected.length, 0);
          else assert.ok(c.rejected.length >= 1);
        }

        if (res.chosen) {
          const picked = integrations.find((i) => i.id === res.chosen)!;
          assert.equal(picked.roleVerified, true);
          assert.notEqual(picked.quota, 'limited');
          assert.notEqual(picked.runtimeStatus, 'offline');
          assert.ok(picked.activeRuns < picked.maxConcurrency);

          if (phase === 'REVIEW') {
            assert.notEqual(picked.sessionId, 'sess-author');
            const isSame = (i: IntegrationSnapshot) =>
              i.id === 'int-0' || i.kind === authorKind || i.executable === authorKind;
            const hasIndependent = integrations.some(
              (i) =>
                i.roleVerified &&
                i.quota !== 'limited' &&
                i.runtimeStatus !== 'offline' &&
                i.activeRuns < i.maxConcurrency &&
                i.sessionId !== 'sess-author' &&
                !isSame(i),
            );
            if (hasIndependent) {
              assert.equal(res.reviewKind, 'independent');
              assert.equal(isSame(picked), false);
              if (authorKind === 'claude') {
                const hasNonClaude = integrations.some(
                  (i) =>
                    i.roleVerified &&
                    i.quota !== 'limited' &&
                    i.runtimeStatus !== 'offline' &&
                    i.activeRuns < i.maxConcurrency &&
                    i.sessionId !== 'sess-author' &&
                    !isSame(i) &&
                    i.kind !== 'claude',
                );
                if (hasNonClaude) assert.notEqual(picked.kind, 'claude');
              }
            } else {
              assert.equal(sameSourceAllowed, true);
              assert.equal(res.reviewKind, 'same_source');
              assert.equal(isSame(picked), true);
            }
          }
        } else if (phase === 'REVIEW' && !sameSourceAllowed) {
          // No independent eligible reviewer exists.
          const isSame = (i: IntegrationSnapshot) =>
            i.id === 'int-0' || i.kind === authorKind || i.executable === authorKind;
          for (const i of integrations) {
            const eligible =
              i.roleVerified &&
              i.quota !== 'limited' &&
              i.runtimeStatus !== 'offline' &&
              i.activeRuns < i.maxConcurrency &&
              i.sessionId !== 'sess-author' &&
              !isSame(i);
            assert.equal(eligible, false);
          }
        }
      },
    ),
    { numRuns: 1000 },
  );
});

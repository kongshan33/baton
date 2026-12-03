// Feature: coordinator-command-center, Property 113: 开发工具与模型指定的生效、校验、改派回退与独立审查隔离
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  buildModelLaunchArgs,
  routeFull,
  type IntegrationSnapshot,
} from '../../src/workflow/router.js';
import { validateModelId } from '../../src/workflow/contract.js';

const validModelArb = fc.stringMatching(/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,30}$/);
const invalidModelArb = fc.oneof(
  fc.constant(''),
  fc.constant('   '),
  fc.constant('-bad-leading-dash'),
  fc.constant('model with spaces'),
  fc.constant('model\nnewline'),
  fc.constant('model;rm -rf /'),
);

const integrationArb = (
  id: string,
  kind: 'claude' | 'codex' | 'dsh' | 'acp',
): fc.Arbitrary<IntegrationSnapshot> =>
  fc.record({
    id: fc.constant(id),
    kind: fc.constant(kind),
    executable: fc.constant(kind),
    roleVerified: fc.boolean(),
    quota: fc.constantFrom<'ok' | 'limited' | 'unknown'>('ok', 'limited', 'unknown'),
    runtimeStatus: fc.constantFrom<'idle' | 'busy' | 'offline'>('idle', 'busy', 'offline'),
    maxConcurrency: fc.integer({ min: 1, max: 3 }),
    activeRuns: fc.integer({ min: 0, max: 3 }),
    recentVerifiedSuccesses: fc.integer({ min: 0, max: 10 }),
  });

test('Property 113: developerPreference applies only on dev/repair, never leaks model across tools on fallback, is ignored in REVIEW, and validates model ids', () => {
  fc.assert(
    fc.property(
      fc.tuple(
        integrationArb('int-claude', 'claude'),
        integrationArb('int-codex', 'codex'),
        integrationArb('int-acp', 'acp'),
      ),
      fc.constantFrom<'IMPLEMENT' | 'REPAIR' | 'REVIEW'>('IMPLEMENT', 'REPAIR', 'REVIEW'),
      fc.constantFrom('int-claude', 'int-codex', 'int-acp'),
      fc.option(validModelArb, { nil: null }),
      (integrations, phase, prefId, prefModel) => {
        const res = routeFull({
          task: {
            id: 't-113',
            phase,
            authorIntegrationId: 'int-claude',
            authorKind: 'claude',
            authorExecutable: 'claude',
            developerPreference: { integrationId: prefId, model: prefModel },
          },
          integrations,
        });

        if (phase === 'REVIEW') {
          // Completely ignored in REVIEW
          assert.equal(res.requestedPreference, null);
          assert.equal(res.effectiveModel, null);
          assert.equal(res.deviatedFromUserChoice, false);
        } else {
          const prefSnapshot = integrations.find((i) => i.id === prefId)!;
          const prefEligible =
            prefSnapshot.roleVerified &&
            prefSnapshot.quota !== 'limited' &&
            prefSnapshot.runtimeStatus !== 'offline' &&
            prefSnapshot.activeRuns < prefSnapshot.maxConcurrency;

          if (prefEligible) {
            assert.equal(res.chosen, prefId);
            assert.equal(res.effectiveModel, prefModel);
            assert.equal(res.deviatedFromUserChoice, false);
          } else if (res.chosen !== null) {
            // Reassigned to another tool: NEVER leak preferred model across tools!
            assert.notEqual(res.chosen, prefId);
            assert.equal(res.effectiveModel, null);
            assert.equal(res.deviatedFromUserChoice, true);
            assert.ok(res.deviationReason && res.deviationReason.length > 0);
          } else {
            assert.equal(res.effectiveModel, null);
          }
        }

        // Launch args never pass model when effectiveModel is null; always argv array or configOption
        const chosenKind = (integrations.find((i) => i.id === res.chosen)?.kind ?? 'codex') as
          | 'claude'
          | 'codex'
          | 'dsh'
          | 'acp';
        const args = buildModelLaunchArgs(chosenKind, res.effectiveModel);
        if (!res.effectiveModel) {
          assert.deepEqual(args.argv, []);
          assert.equal(args.configOption, null);
        } else if (chosenKind === 'claude') {
          assert.deepEqual(args.argv, ['--model', res.effectiveModel]);
        } else if (chosenKind === 'codex') {
          assert.deepEqual(args.argv, ['-m', res.effectiveModel]);
        } else {
          assert.deepEqual(args.configOption, { configId: 'model', value: res.effectiveModel });
        }
      },
    ),
    { numRuns: 1000 },
  );

  // Model ID validation rejects malformed strings and accepts valid ones
  fc.assert(
    fc.property(validModelArb, (m) => {
      assert.equal(validateModelId(m), true);
    }),
    { numRuns: 200 },
  );
  fc.assert(
    fc.property(invalidModelArb, (m) => {
      assert.equal(validateModelId(m), false);
    }),
    { numRuns: 100 },
  );
});

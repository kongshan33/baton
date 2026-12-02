// P6 task 23.8: Property 92 — buildRoundContext size is bounded by CONTEXT_MAX_BYTES and independent of history length.
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  buildRoundContext,
  CONTEXT_MAX_BYTES,
  type DraftAssumptionItem,
  type DraftDecisionItem,
  type DraftMessageItem,
  type GitContextInfo,
} from '../../src/coordinator/context.js';
import type { DraftNote } from '../../src/workflow/propose.js';
import type { RecordIndexEntry } from '../../src/coordinator/records.js';

const messageArb = fc.record({
  seq: fc.integer({ min: 1, max: 100_000 }),
  author: fc.constantFrom('user', 'coordinator'),
  text: fc.string({ minLength: 0, maxLength: 6000 }),
  at: fc.integer({ min: 1_700_000_000_000, max: 1_800_000_000_000 }),
});

const decisionArb: fc.Arbitrary<DraftDecisionItem> = fc.record({
  id: fc.uuid(),
  kind: fc.constantFrom('answer', 'suggestion_accept', 'rejected_alternative'),
  decidedBy: fc.constantFrom('user', 'ext'),
  via: fc.constantFrom('command_center', 'mcp'),
  specVersion: fc.constant(1),
  createdAt: fc.integer({ min: 1, max: 10_000_000 }),
  summary: fc.string({ minLength: 1, maxLength: 500 }),
});

const assumptionArb: fc.Arbitrary<DraftAssumptionItem> = fc.record({
  id: fc.uuid(),
  text: fc.string({ minLength: 1, maxLength: 200 }),
  target: fc.constantFrom('goal', 'scope', 'other'),
});

const noteArb: fc.Arbitrary<DraftNote> = fc.record({
  id: fc.uuid(),
  text: fc.string({ minLength: 1, maxLength: 300 }),
  source: fc.constantFrom('coordinator', 'user', 'imported', 'default'),
  refs: fc.array(fc.constant('src/a.ts'), { maxLength: 2 }),
});

test('Property 92: buildRoundContext never exceeds CONTEXT_MAX_BYTES and keeps only last N messages in order', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 20 }),
      fc.array(messageArb, { minLength: 0, maxLength: 40 }),
      fc.array(messageArb, { minLength: 1, maxLength: 25 }),
      fc.array(decisionArb, { maxLength: 20 }),
      fc.array(assumptionArb, { maxLength: 15 }),
      fc.array(noteArb, { maxLength: 15 }),
      (maxMessages, recentMsgs, olderPrefix, decisions, assumptions, notes) => {
        const draft = {
          goal: 'Implement feature X cleanly',
          scope: [{ path: 'src/a.ts', new: false }],
          acceptance: ['npm test passes'],
          fieldSources: {
            goal: 'user' as const,
            scope: 'coordinator' as const,
            acceptance: 'coordinator' as const,
          },
          fieldRefs: { goal: [], scope: ['src/a.ts'], acceptance: [] },
        };
        const recordIndex: RecordIndexEntry[] = [
          { relPath: 'drafts/t-1/messages.md', bytes: 12345, summary: 'messages.md · 46 条' },
        ];
        const git: GitContextInfo = {
          branch: 'main',
          commits: Array.from({ length: 25 }, (_, i) => `abc${i}\tcommit message ${i}`),
        };

        // Ensure recentMsgs has at least maxMessages entries when testing prefix invariance.
        const baseMessages: DraftMessageItem[] = recentMsgs.map((m, i) => ({
          ...m,
          seq: 10_000 + i,
        }));
        const withPrefix: DraftMessageItem[] = [
          ...olderPrefix.map((m, i) => ({ ...m, seq: i + 1 })),
          ...baseMessages,
        ];

        const ctxBase = buildRoundContext(
          draft,
          notes,
          decisions,
          assumptions,
          baseMessages,
          recordIndex,
          git,
          { maxMessages },
        );

        assert.ok(
          ctxBase.totalBytes <= CONTEXT_MAX_BYTES,
          `totalBytes ${ctxBase.totalBytes} > ${CONTEXT_MAX_BYTES}`,
        );
        assert.equal(Buffer.byteLength(ctxBase.rendered, 'utf8'), ctxBase.totalBytes);
        assert.ok(ctxBase.includedMessages.length <= Math.min(maxMessages, baseMessages.length));

        // Message order is preserved.
        for (let i = 1; i < ctxBase.includedMessages.length; i++) {
          assert.ok(ctxBase.includedMessages[i].seq > ctxBase.includedMessages[i - 1].seq);
        }

        // Prepending arbitrary older messages does NOT change output when baseMessages.length >= maxMessages.
        if (baseMessages.length >= maxMessages) {
          const ctxPrefixed = buildRoundContext(
            draft,
            notes,
            decisions,
            assumptions,
            withPrefix,
            recordIndex,
            git,
            { maxMessages },
          );
          assert.equal(ctxPrefixed.rendered, ctxBase.rendered);
          assert.equal(ctxPrefixed.totalBytes, ctxBase.totalBytes);
        }
      },
    ),
    { numRuns: 100 },
  );
});

test('Property 92: extreme oversized inputs still obey CONTEXT_MAX_BYTES (144 KiB)', () => {
  const huge = '🚀中文数据'.repeat(20_000); // > 200 KiB
  const ctx = buildRoundContext(
    {
      goal: huge,
      scope: [{ path: 'src/a.ts', new: false }],
      acceptance: [huge],
      fieldSources: { goal: 'user', scope: 'coordinator', acceptance: 'coordinator' },
      fieldRefs: { goal: [], scope: [], acceptance: [] },
    },
    Array.from({ length: 30 }, (_, i) => ({
      id: `n-${i}`,
      text: huge.slice(0, 2000),
      source: 'coordinator' as const,
      refs: [],
    })),
    Array.from({ length: 100 }, (_, i) => ({
      id: `d-${i}`,
      kind: 'answer',
      decidedBy: 'user',
      via: 'command_center',
      specVersion: 1,
      createdAt: i,
      summary: huge.slice(0, 2000),
    })),
    [],
    Array.from({ length: 100 }, (_, i) => ({
      seq: i + 1,
      author: 'user',
      text: huge.slice(0, 10_000),
      at: 1_700_000_000_000 + i,
    })),
    [{ relPath: 'drafts/t1/messages.md', bytes: 999999, summary: huge.slice(0, 5000) }],
    { branch: huge.slice(0, 1000), commits: Array.from({ length: 30 }, () => huge.slice(0, 1000)) },
  );
  assert.ok(ctx.totalBytes <= CONTEXT_MAX_BYTES);
  assert.ok(ctx.omittedDecisionsCount > 0);
  assert.ok(ctx.sections.decisionsAndAssumptions.includes('另有'));
});

// Feature: coordinator-command-center, Property 36: 撤销请求的资格与后续重叠
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { checkRevertEligibility, laterOverlaps } from '../../src/workflow/merge.js';

const fileArb = fc.constantFrom<string>('src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts');

test('Property 36: revert eligibility requires merged non-reverted entry, and laterOverlaps finds exactly later merged overlapping entries', () => {
  fc.assert(
    fc.property(
      fc.constantFrom('queued', 'merged', 'reverted', 'failed', 'conflict'),
      fc.option(fc.constant('sha-1'), { nil: null }),
      fc.option(fc.constant('rev-task'), { nil: null }),
      (state, mergedRevision, revertedByTaskId) => {
        const res = checkRevertEligibility({ state, mergedRevision, revertedByTaskId });
        const expectedOk =
          state === 'merged' && mergedRevision !== null && revertedByTaskId === null;
        assert.equal(res.ok, expectedOk);
      },
    ),
    { numRuns: 100 },
  );

  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 5 }),
      fc.array(fileArb, { minLength: 1, maxLength: 3 }),
      fc
        .array(
          fc.record({
            id: fc.stringMatching(/^e-[0-9]{1,2}$/),
            position: fc.integer({ min: 1, max: 10 }),
            state: fc.constantFrom('merged', 'reverted', 'queued'),
            changedFiles: fc.array(fileArb, { minLength: 0, maxLength: 3 }),
          }),
          { maxLength: 8 },
        )
        .map((arr) => arr.map((e, idx) => ({ ...e, id: `e-${idx}` }))),
      (pos, files, allEntries) => {
        const overlaps = laterOverlaps({ position: pos, changedFiles: files }, allEntries);
        for (const o of overlaps) {
          const matched = allEntries.find((e) => e.id === o.entryId)!;
          assert.equal(matched.state, 'merged');
          assert.ok(matched.position > pos);
          for (const f of o.overlappingFiles) {
            assert.ok(files.includes(f));
            assert.ok(matched.changedFiles.includes(f));
          }
        }
      },
    ),
    { numRuns: 100 },
  );
});

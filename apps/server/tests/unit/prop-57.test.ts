// Covers design.md Property 57: 已知失败判定 (Task 16.6, R20.9, R1.1).
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { checkVerdict } from '../../src/domain/check-verdict.js';
import type { InfraReason } from '../../src/domain/types.js';

const idArb = fc.constantFrom(
  'tap:a.test.js::one',
  'tap:a.test.js::two',
  'tap:b.test.js::three',
  'pytest:tests/test_x.py::test_y',
);

const infraArb = fc.constantFrom<InfraReason>(
  'worktree_failed',
  'dependency_cache_missing',
  'lockfile_missing',
  'lockfile_unsupported',
  'sandbox_unavailable',
);

const runArb = fc.record({
  failureClass: fc.constantFrom<'infra' | null>('infra', null),
  infraReason: fc.option(infraArb, { nil: undefined }),
  exitCode: fc.constantFrom<number | null>(0, 1, 2, null),
  error: fc.constantFrom<string | null>(null, 'timeout', 'output_limit'),
  quiescent: fc.boolean(),
  extraction: fc.record({
    complete: fc.boolean(),
    ids: fc.array(idArb, { maxLength: 4 }),
  }),
});

const knownArb = fc.option(fc.uniqueArray(idArb, { maxLength: 3 }), { nil: null });

test('Property 57: checkVerdict follows the exact ordered decision table of design 15.4', () => {
  fc.assert(
    fc.property(knownArb, runArb, (knownFailures, run) => {
      const res = checkVerdict({ knownFailures }, run);

      if (run.failureClass === 'infra') {
        assert.deepEqual(res, { ok: false, kind: 'infra' });
        return;
      }
      if (run.exitCode === 0 && run.error === null && run.quiescent) {
        assert.deepEqual(res, { ok: true, kind: 'pass' });
        return;
      }
      if (knownFailures === null) {
        assert.deepEqual(res, { ok: false, kind: 'fail' });
        return;
      }
      if (
        run.exitCode === null ||
        run.error !== null ||
        !run.quiescent ||
        !run.extraction.complete ||
        run.extraction.ids.length === 0
      ) {
        assert.deepEqual(res, { ok: false, kind: 'failure_ids_unavailable' });
        return;
      }
      const extra = [
        ...new Set(run.extraction.ids.filter((id) => !knownFailures.includes(id))),
      ].sort();
      if (extra.length === 0) {
        assert.deepEqual(res, { ok: true, kind: 'known_failures_only' });
      } else {
        assert.deepEqual(res, { ok: false, kind: 'new_failures', newIds: extra });
      }
    }),
    { numRuns: 1000 },
  );
});

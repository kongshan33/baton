// Feature: coordinator-command-center, Property 28: 备份保留提示
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { retentionNotice } from '../../src/store/retention.js';

const DAY_MS = 86_400_000;

test('Property 28: retentionNotice(N, d) contains N and expectedClearDate equals d + N days', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 3650 }),
      // Date timestamps from 2020-01-01 to 2035-12-31
      fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2035, 11, 31) }),
      (backupDays, deletedAt) => {
        const notice = retentionNotice(backupDays, deletedAt);
        assert.equal(notice.days, backupDays);
        assert.ok(notice.text.includes(String(backupDays)), `text must include ${backupDays}`);
        const expectedAt = deletedAt + backupDays * DAY_MS;
        const expectedDate = new Date(expectedAt).toISOString().slice(0, 10);
        assert.equal(notice.expectedClearAt, expectedAt);
        assert.equal(notice.expectedClearDate, expectedDate);
        assert.ok(
          notice.text.includes(expectedDate),
          `text must include expected clear date ${expectedDate}`,
        );
      },
    ),
    { numRuns: 200 },
  );
});

test('Property 28: retentionNotice(null, d) reports unlimited retention cleanly', () => {
  const notice = retentionNotice(null, Date.UTC(2026, 5, 1));
  assert.equal(notice.days, null);
  assert.equal(notice.expectedClearAt, null);
  assert.equal(notice.expectedClearDate, null);
  assert.ok(notice.text.includes('不自动清除'));
});

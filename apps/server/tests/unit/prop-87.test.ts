import test from 'node:test';
import assert from 'node:assert/strict';
import { rankRecent } from '../../src/projects/recent.js';
test('Property 87: permutations, activity ties and duplicate roots give the same eight', () => {
  for (let offset = 0; offset < 40; offset++) {
    const rows = Array.from({ length: 40 }, (_, n) => ({
      name: 'r',
      root: '/' + (n % 17),
      activity: (n + offset) % 6,
      gitCommonDir: '/git',
      head: { unknown: true as const },
    }));
    const expected = rows
      .toSorted(
        (a, b) =>
          b.activity - a.activity || Buffer.compare(Buffer.from(a.root), Buffer.from(b.root)),
      )
      .filter((r, i, all) => !all.slice(0, i).some((p) => p.root === r.root))
      .slice(0, 8);
    assert.deepEqual(rankRecent(rows), expected);
    assert.deepEqual(rankRecent(rows.reverse()), expected);
  }
});

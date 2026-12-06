import test from 'node:test';
import assert from 'node:assert/strict';
import { formatHeadRef, parseHeadRef } from '../../src/projects/recent.js';
test('Property 90: bounded branch and detached HEAD metadata round trip', () => {
  for (let n = 1; n <= 120; n++) {
    for (const h of [{ branch: 'feature/修复-' + n }, { detached: 'ab'.repeat(n % 2 ? 20 : 32) }]) {
      assert.deepEqual(parseHeadRef(formatHeadRef(h)), h);
    }
  }
  for (const text of [
    'x',
    'ref: refs/remotes/origin/x',
    'ref: refs/heads/a..b',
    'ref: refs/heads/a/.b',
    'ref: refs/heads/main.lock',
    'ref: refs/heads/a\nb',
    'x'.repeat(257),
    Buffer.from([255]),
  ])
    assert.deepEqual(parseHeadRef(text), { unknown: true });
});

// Covers design.md Property 63: 检查运行没有网络，只写受控目录并经 parseProfile 往返 (Task 16.9, R20.23).
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { checkProfile, sbplString } from '../../src/domain/sandbox.js';
import { parseProfile } from '../sbpl.js';

const pathChar = fc.constantFrom(
  'a',
  'b',
  'Z',
  '9',
  ' ',
  '(',
  ')',
  '"',
  '\\',
  ';',
  '-',
  '_',
  '.',
  '测',
  'é',
  '/',
);
const pathArb = fc
  .array(pathChar, { minLength: 1, maxLength: 28 })
  .map((chars) => '/' + chars.join(''));

test('Property 63: checkProfile denies all non-localhost network, restricts writes to exact writable paths, and round-trips through parseProfile', () => {
  fc.assert(
    fc.property(
      fc.array(pathArb, { minLength: 1, maxLength: 5 }),
      fc.array(pathArb, { maxLength: 2 }),
      (writable, denyRead) => {
        const profile = checkProfile({
          writable: ['/dev/null', ...writable, writable[0]!],
          ...(denyRead.length ? { denyRead } : {}),
        });
        const parsed = parseProfile(profile);
        const expectedSubpaths = [...new Set(writable.filter((p) => p && p !== '/dev/null'))];

        assert.equal(parsed.version, 1);
        assert.equal(parsed.allowDefault, true);
        assert.equal(parsed.denyNetworkAll, true);
        assert.equal(parsed.networkPolicy, 'deny_all_except_localhost');
        assert.ok(
          parsed.networkAllows.every((r) => r.proto === 'ip' && r.target === 'localhost:*'),
        );
        assert.equal(parsed.denyFileWriteAll, true);
        assert.deepEqual(parsed.writableLiterals, ['/dev/null']);
        assert.deepEqual(parsed.writableSubpaths, expectedSubpaths);
        assert.deepEqual(parsed.writablePaths, ['/dev/null', ...expectedSubpaths]);
        assert.deepEqual(parsed.deniedReadSubpaths, denyRead);
      },
    ),
    { numRuns: 1000 },
  );
});

test('Property 63b: sbplString rejects NUL bytes', () => {
  assert.throws(() => sbplString('/tmp/bad\0path'), /NUL/);
  assert.throws(() => checkProfile({ writable: ['/tmp/bad\0path'] }), /NUL/);
});

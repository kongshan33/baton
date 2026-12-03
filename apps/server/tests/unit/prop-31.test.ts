// Feature: coordinator-command-center, Property 31: 范围重叠判定保守且对称
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { covers, normalize, overlap } from '../../src/workflow/scope.js';

const segArb = fc.constantFrom(
  'src',
  'apps',
  'packages',
  'tests',
  'a',
  'b',
  'c',
  'foo.ts',
  'bar.ts',
  'index.ts',
);
const patSegArb = fc.constantFrom(
  'src',
  'apps',
  'a',
  'b',
  'foo.ts',
  'bar.ts',
  '*',
  '**',
  '*.ts',
  '?.ts',
);

const concreteFileArb = fc
  .array(segArb, { minLength: 1, maxLength: 4 })
  .map((segs) => segs.join('/'));

const scopePatternArb = fc
  .tuple(fc.array(patSegArb, { minLength: 1, maxLength: 4 }), fc.boolean())
  .map(([segs, slash]) => {
    const joined = segs.join('/');
    return slash && !joined.includes('.') ? `${joined}/` : joined;
  });

const scopeListArb = fc.array(scopePatternArb, { minLength: 0, maxLength: 4 });

test('Property 31: overlap(a, b) is symmetric and conservative over any shared concrete file', () => {
  fc.assert(
    fc.property(scopeListArb, scopeListArb, concreteFileArb, (a, b, file) => {
      const ab = overlap(a, b);
      const ba = overlap(b, a);
      assert.deepEqual(ab, ba, 'overlap must be strictly symmetric');
      if (covers(a, file) && covers(b, file)) {
        assert.equal(
          ab.overlap,
          true,
          `shared file ${file} covered by both ${a} and ${b} must overlap`,
        );
      }
    }),
    { numRuns: 1000 },
  );
});

test('normalize rejects parent traversal, absolute paths and empty strings', () => {
  assert.throws(() => normalize('../secret.ts'));
  assert.throws(() => normalize('src/../../etc/passwd'));
  assert.throws(() => normalize('/etc/passwd'));
  assert.throws(() => normalize('   '));
  assert.equal(normalize('./src//a/./b.ts'), 'src/a/b.ts');
  assert.equal(normalize('src\\a\\'), 'src/a/');
  // Unsupported glob syntax is conservatively overlapping
  assert.equal(overlap(['src/{a,b}.ts'], ['docs/readme.md']).overlap, true);
});

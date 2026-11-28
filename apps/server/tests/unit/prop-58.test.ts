// Covers design.md Property 58: 失败标识提取往返与 Node 24.15 真实 TAP 对照 (Task 16.6, R20.9).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import fc from 'fast-check';
import { extractFailures } from '../../src/checks/failures.js';

function tapEscape(s: string) {
  return s.replace(/\\/g, '\\\\').replace(/#/g, '\\#');
}

function xmlEscape(s: string) {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const relFileArb = fc
  .tuple(
    fc.constantFrom('src', 'tests', 'apps/server/tests'),
    fc.constantFrom('alpha', 'beta-1', 'gamma_2'),
    fc.constantFrom('.test.js', '.spec.ts', '.py'),
  )
  .map(([dir, base, ext]) => `${dir}/${base}${ext}`);

const rootArb = fc.constantFrom(
  '/tmp/trial-wt',
  '/private/tmp/trial-wt',
  '/var/folders/ab/cd/T/cand-1',
  '/Users/dev/baton/state/trials/p/1/wt',
);

const testNameArb = fc.constantFrom(
  'handles simple case',
  'escapes # hash and \\ backslash',
  'supports "quotes" and > arrows',
  'unicode 名前 校验',
);

test('Property 58a: TAP failure extraction round-trips relative paths and escaped names across roots', () => {
  fc.assert(
    fc.property(
      rootArb,
      fc.boolean(),
      fc.uniqueArray(fc.tuple(relFileArb, testNameArb, testNameArb), {
        minLength: 1,
        maxLength: 4,
        selector: ([f, suite, leaf]) => `${f}::${suite} > ${leaf}`,
      }),
      (root, flipPrivate, items) => {
        const locationRoot =
          flipPrivate && root.startsWith('/tmp/')
            ? `/private${root}`
            : flipPrivate && root.startsWith('/private/tmp/')
              ? root.slice('/private'.length)
              : root;

        const lines: string[] = ['TAP version 13'];
        items.forEach(([file, suite, leaf], idx) => {
          lines.push(`# Subtest: ${tapEscape(suite)}`);
          lines.push(`    # Subtest: ${tapEscape(leaf)}`);
          lines.push(`    not ok 1 - ${tapEscape(leaf)}`);
          lines.push('      ---');
          lines.push(`      location: '${locationRoot}/${file}:12:5'`);
          lines.push("      failureType: 'testCodeFailure'");
          lines.push('      ...');
          lines.push('    1..1');
          lines.push(`not ok ${idx + 1} - ${tapEscape(suite)}`);
          lines.push('  ---');
          lines.push(`  location: '${locationRoot}/${file}:1:1'`);
          lines.push("  failureType: 'subtestsFailed'");
          lines.push('  ...');
        });
        lines.push(`1..${items.length}`);
        lines.push(`# fail ${items.length}`);

        const res = extractFailures('tap', lines.join('\n'), root);
        const expected = items
          .map(([file, suite, leaf]) => `tap:${file}::${suite} > ${leaf}`)
          .sort();
        assert.deepEqual(res, { complete: true, ids: expected });

        // Truncated summary or duplicate top-level TAP header makes extraction incomplete.
        assert.equal(extractFailures('tap', lines.slice(0, -1).join('\n'), root).complete, false);
        assert.equal(
          extractFailures('tap', ['TAP version 13', ...lines].join('\n'), root).complete,
          false,
        );
      },
    ),
    { numRuns: 300 },
  );
});

test('Property 58b: JUnit, pytest, ESLint stylish and Ruff round-trip and reject incomplete outputs', () => {
  fc.assert(
    fc.property(
      rootArb,
      fc.uniqueArray(fc.tuple(relFileArb, fc.integer({ min: 1, max: 500 })), {
        minLength: 1,
        maxLength: 4,
        selector: ([f, line]) => `${f}:${line}`,
      }),
      (root, entries) => {
        // JUnit XML
        const xmlCases = entries
          .map(
            ([file, line], i) =>
              `<testcase classname="${xmlEscape(`${root}/${file}`)}" name="case_${i}_${line}"><failure message="boom"/></testcase>`,
          )
          .join('');
        const xml = `<?xml version="1.0"?><testsuites><testsuite name="s">${xmlCases}<testcase classname="ok" name="pass"/></testsuite></testsuites>`;
        assert.deepEqual(extractFailures('junit', xml, root), {
          complete: true,
          ids: entries.map(([file, line], i) => `junit:${file}::case_${i}_${line}`).sort(),
        });
        assert.equal(extractFailures('junit', xml.slice(0, -15), root).complete, false);

        // pytest short summary
        const pyLines = entries.map(
          ([file, line], i) =>
            `${i % 2 === 0 ? 'FAILED' : 'ERROR'} ${root}/${file}::test_${line} - AssertionError: bad`,
        );
        const failed = entries.filter((_, i) => i % 2 === 0).length;
        const errors = entries.length - failed;
        const summaryParts = [
          ...(failed ? [`${failed} failed`] : []),
          ...(errors ? [`${errors} error`] : []),
          '2 passed',
        ];
        pyLines.push(`=== ${summaryParts.join(', ')} in 0.42s ===`);
        assert.deepEqual(extractFailures('pytest', pyLines.join('\n'), root), {
          complete: true,
          ids: entries.map(([file, line]) => `pytest:${file}::test_${line}`).sort(),
        });
        assert.equal(
          extractFailures('pytest', pyLines.slice(0, -1).join('\n'), root).complete,
          false,
        );

        // ESLint stylish
        const eslintLines: string[] = [];
        for (const [file, line] of entries) {
          eslintLines.push(`${root}/${file}`);
          eslintLines.push(`  ${line}:4  error  Unexpected var  no-var`);
          eslintLines.push(`  ${line + 1}:2  warning  Console statement  no-console`);
        }
        eslintLines.push(
          `\n✖ ${entries.length * 2} problems (${entries.length} errors, ${entries.length} warnings)`,
        );
        assert.deepEqual(extractFailures('eslint', eslintLines.join('\n'), root), {
          complete: true,
          ids: entries.map(([file, line]) => `eslint:no-var:${file}:${line}`).sort(),
        });

        // Ruff concise
        const ruffLines = entries.map(
          ([file, line]) => `${root}/${file}:${line}:8: F401 [*] \`os\` imported but unused`,
        );
        ruffLines.push(`Found ${entries.length} error${entries.length === 1 ? '' : 's'}.`);
        assert.deepEqual(extractFailures('ruff', ruffLines.join('\n'), root), {
          complete: true,
          ids: entries.map(([file, line]) => `ruff:F401:${file}:${line}`).sort(),
        });

        // Format 'none' is always incomplete.
        assert.deepEqual(extractFailures('none', 'anything', root), { complete: false, ids: [] });
      },
    ),
    { numRuns: 300 },
  );
});

test('Property 58c: real Node 24.15 TAP fixture extracts only non-TODO leaf failures with file disambiguation', () => {
  const sample = readFileSync(resolve('apps/server/tests/fixtures/node-24.15-tap.txt'), 'utf8');
  const res = extractFailures('tap', sample, '/tmp/baton-tap');
  assert.deepEqual(res, {
    complete: true,
    ids: [
      'tap:sample.test.mjs::outer suite > fails with # hash',
      'tap:sample.test.mjs::outer suite > inner > group > deep "quoted" 名前',
      'tap:sample.test.mjs::top level fail',
      'tap:second.test.mjs::parent via t.test > child back\\slash # and > arrow',
      'tap:second.test.mjs::top level fail',
    ],
  });
});

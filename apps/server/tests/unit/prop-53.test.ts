// Covers design.md Property 53: 识别器确定且只输出合规候选 (Task 16.2, R20.1～20.3).
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { compareCodePoints, detectProject, type PyprojectDoc } from '../../src/checks/detect.js';

const HARNESS = ['claude', 'codex', 'dsh', 'custom-agent'];
const LIFECYCLE_NAMES = [
  'preinstall',
  'install',
  'postinstall',
  'prepare',
  'prepublishOnly',
  'prepack',
  'postpack',
  'publish',
];

const scriptEntryArb = fc.oneof(
  fc.record({
    name: fc.constantFrom('test', 'test:unit', 'spec', 'check', 'typecheck', 'lint', 'build'),
    cmd: fc.constantFrom(
      'node --test build/*.test.js',
      'vitest run',
      'tsc --noEmit',
      'eslint src',
      'prettier --check .',
      'tsc -p tsconfig.build.json',
      'vite build',
    ),
  }),
  fc.record({
    name: fc.constantFrom('format', 'fmt', 'lint:fix', 'style'),
    cmd: fc.constantFrom('prettier --write .', 'eslint --fix src', 'biome check --write .'),
  }),
  fc.record({
    name: fc.constantFrom('start', 'dev', 'serve', 'preview', 'watch', 'cli'),
    cmd: fc.constantFrom('vite', 'node dist/index.js', 'tsc -w', 'vitest --watch', 'next dev'),
  }),
  fc.record({
    name: fc.constantFrom('live:e2e', 'test:real', 'agent:run', 'probe'),
    cmd: fc.constantFrom(
      'node build/tests/live/run.js',
      'claude --print hi',
      'custom-agent exec',
      'node --test tests/live/check.test.js',
    ),
  }),
  fc.record({
    name: fc.constantFrom(...LIFECYCLE_NAMES),
    cmd: fc.constantFrom('echo ok', 'patch-package'),
  }),
  fc.record({
    name: fc.constantFrom('misc', 'clean', 'release'),
    cmd: fc.constantFrom('rm -rf dist', 'echo hello || true', 'FOO=1 bar'),
  }),
);

const rootFileArb = fc.constantFrom(
  'README.md',
  'tsconfig.json',
  '.prettierrc.json',
  'eslint.config.js',
  'pytest.ini',
  'ruff.toml',
  'mypy.ini',
  'src/index.ts',
  'apps/a/package.json',
);

const pyTaskArb = fc.constantFrom(
  ['test', 'pytest -q'] as const,
  ['lint', 'ruff check .'] as const,
  ['fmt', 'ruff format .'] as const,
  ['types', 'mypy src'] as const,
  ['live_eval', 'pytest tests/live/test_agent.py'] as const,
  ['agent', 'codex --help'] as const,
);

function isSorted(keys: string[]): boolean {
  for (let i = 1; i < keys.length; i++) {
    if (compareCodePoints(keys[i - 1]!, keys[i]!) >= 0) return false;
  }
  return true;
}

test('Property 53: detectProject is deterministic across key/file permutations and outputs only compliant candidates', () => {
  fc.assert(
    fc.property(
      fc.uniqueArray(scriptEntryArb, { selector: (s) => s.name, maxLength: 10 }),
      fc.uniqueArray(rootFileArb, { maxLength: 7 }),
      fc.boolean(),
      fc.uniqueArray(pyTaskArb, { selector: (t) => t[0], maxLength: 5 }),
      fc.infiniteStream(fc.boolean()),
      (scripts, files, includePy, pyTasks, flips) => {
        const forwardObj: Record<string, string> = {};
        for (const s of scripts) forwardObj[s.name] = s.cmd;
        const reverseScripts = [...scripts].reverse();
        const reverseObj: Record<string, string> = {};
        for (const s of reverseScripts) reverseObj[s.name] = s.cmd;

        const shuffledFiles = [...files].sort(
          (a, b) => (flips.next().value ? 1 : -1) || a.localeCompare(b),
        );

        const pyForward: PyprojectDoc | null = includePy
          ? {
              tool: {
                poe: {
                  tasks: Object.fromEntries(pyTasks),
                },
              },
              project: {
                scripts: { mycli: 'pkg.cli:main' },
              },
            }
          : null;
        const pyReverse: PyprojectDoc | null = includePy
          ? {
              project: {
                scripts: { mycli: 'pkg.cli:main' },
              },
              tool: {
                poe: {
                  tasks: Object.fromEntries([...pyTasks].reverse()),
                },
              },
            }
          : null;

        const manifestsA: Record<string, string> = {
          'package.json': JSON.stringify({ name: 'pkg', scripts: forwardObj }),
          ...(includePy ? { 'pyproject.toml': '[tool.poe.tasks]\n' } : {}),
        };
        const manifestsB: Record<string, string> = {
          ...(includePy ? { 'pyproject.toml': '[tool.poe.tasks]\n' } : {}),
          // Same JSON content for package.json? Wait: manifestDigest hashes raw package.json text,
          // while candidates/excluded/skipped/warnings must be identical regardless of JSON key order!
          'package.json': JSON.stringify({ scripts: reverseObj, name: 'pkg' }),
        };

        const d1 = detectProject(manifestsA, files, {
          harnessExecutables: HARNESS,
          pyproject: pyForward,
        });
        const d2 = detectProject(manifestsA, [...files].reverse(), {
          harnessExecutables: [...HARNESS].reverse(),
          pyproject: pyReverse,
        });
        assert.deepEqual(d1, d2);

        const dReorderedJson = detectProject(manifestsB, shuffledFiles, {
          harnessExecutables: HARNESS,
          pyproject: pyReverse,
        });
        assert.deepEqual(d1.candidates, dReorderedJson.candidates);
        assert.deepEqual(d1.excluded, dReorderedJson.excluded);
        assert.deepEqual(d1.skipped, dReorderedJson.skipped);
        assert.deepEqual(d1.warnings, dReorderedJson.warnings);

        const candKeys = d1.candidates.map((c) => c.key);
        const exclKeys = d1.excluded.map((e) => e.key);
        const skipKeys = d1.skipped.map((s) => s.key);
        assert.ok(isSorted(candKeys), 'candidates sorted by code point');
        assert.ok(isSorted(exclKeys), 'excluded sorted by code point');
        assert.ok(isSorted(skipKeys), 'skipped sorted by code point');

        const allKeys = [...candKeys, ...exclKeys, ...skipKeys];
        assert.equal(new Set(allKeys).size, allKeys.length, 'buckets are disjoint');

        for (const c of d1.candidates) {
          assert.ok(['build', 'typecheck', 'lint', 'test'].includes(c.use));
          assert.ok(c.covers.includes(c.use));
          assert.ok(isSorted(c.covers));
          assert.ok(!LIFECYCLE_NAMES.map((n) => `npm:${n}`).includes(c.key));
          assert.notEqual(c.key, 'pyproject:project.scripts:mycli');
          for (const tok of ['live', 'real']) {
            const rawName = c.key.replace(/^(?:npm|pyproject:[^:]+|default):/, '');
            assert.ok(
              !rawName
                .toLowerCase()
                .split(/[:\-_.]/)
                .includes(tok),
            );
          }
        }
        const hasTest = d1.candidates.some((c) => c.covers.includes('test'));
        assert.deepEqual(d1.warnings, hasTest ? [] : ['no_test_check']);
      },
    ),
    { numRuns: 1000 },
  );
});

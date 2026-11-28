// Covers design.md Property 55: 技术栈默认检查只在工具已配置且用途未覆盖时补充 (Task 16.4, R20.4, R20.5).
import assert from 'node:assert/strict';
import test from 'node:test';
import fc from 'fast-check';
import { stackDefaults, type PyprojectDoc } from '../../src/checks/defaults.js';
import type { CheckCandidate, Use } from '../../src/domain/check-verdict.js';

interface ConfigFlags {
  tsc: boolean;
  eslintFile: boolean;
  eslintPkg: boolean;
  prettierFile: boolean;
  prettierPkg: boolean;
  pytestFile: boolean;
  pytestDep: boolean;
  ruffFile: boolean;
  ruffPy: boolean;
  mypyFile: boolean;
  mypyCfg: boolean;
  coveredUses: Use[];
}

const configArb: fc.Arbitrary<ConfigFlags> = fc.record({
  tsc: fc.boolean(),
  eslintFile: fc.boolean(),
  eslintPkg: fc.boolean(),
  prettierFile: fc.boolean(),
  prettierPkg: fc.boolean(),
  pytestFile: fc.boolean(),
  pytestDep: fc.boolean(),
  ruffFile: fc.boolean(),
  ruffPy: fc.boolean(),
  mypyFile: fc.boolean(),
  mypyCfg: fc.boolean(),
  coveredUses: fc.subarray(['build', 'typecheck', 'lint', 'test'] as Use[]),
});

test('Property 55: stackDefaults adds a tool iff configured and its use is uncovered; build never gets a default', () => {
  fc.assert(
    fc.property(configArb, (cfg) => {
      const files: string[] = ['src/index.ts'];
      if (cfg.tsc) files.push('tsconfig.json');
      if (cfg.eslintFile) files.push('eslint.config.mjs');
      if (cfg.prettierFile) files.push('.prettierrc.yaml');
      if (cfg.pytestFile) files.push('conftest.py');
      if (cfg.ruffFile) files.push('ruff.toml');
      if (cfg.mypyFile) files.push('mypy.ini');
      // Subdirectory configs must not count as root configs.
      files.push('packages/sub/tsconfig.json', 'packages/sub/pytest.ini');

      const pkg: Record<string, unknown> = { name: 'demo' };
      if (cfg.eslintPkg) pkg.eslintConfig = { rules: {} };
      if (cfg.prettierPkg) pkg.prettier = { singleQuote: true };

      const manifests: Record<string, string> = {
        'package.json': JSON.stringify(pkg),
        ...(cfg.mypyCfg ? { 'setup.cfg': '[mypy]\nstrict = True\n' } : {}),
      };

      const py: PyprojectDoc = {
        ...(cfg.pytestDep ? { 'dependency-groups': { dev: ['pytest>=8.0'] } } : {}),
        tool: {
          ...(cfg.ruffPy ? { ruff: { 'line-length': 100 } } : {}),
        },
      };

      const existing: CheckCandidate[] = cfg.coveredUses.map((u, idx) => ({
        key: `npm:c${idx}`,
        use: u,
        covers: [u],
        source: 'package_json',
        command: 'cmd',
        resolvedCommand: 'cmd',
        reportFormat: 'none',
      }));

      const out = stackDefaults({ candidates: existing }, files, manifests, py);
      const covered = new Set(cfg.coveredUses);

      const want: string[] = [];
      if (!covered.has('typecheck') && cfg.tsc) want.push('default:tsc');
      if (!covered.has('lint') && (cfg.eslintFile || cfg.eslintPkg)) want.push('default:eslint');
      if (!covered.has('lint') && (cfg.prettierFile || cfg.prettierPkg))
        want.push('default:prettier');
      if (!covered.has('test') && (cfg.pytestFile || cfg.pytestDep)) want.push('default:pytest');
      if (!covered.has('lint') && (cfg.ruffFile || cfg.ruffPy)) want.push('default:ruff');
      if (!covered.has('typecheck') && (cfg.mypyFile || cfg.mypyCfg)) want.push('default:mypy');

      assert.deepEqual(
        out.map((c) => c.key),
        want,
      );
      for (const c of out) {
        assert.equal(c.source, 'stack_default');
        assert.notEqual(c.use, 'build');
        assert.deepEqual(c.covers, [c.use]);
      }
    }),
    { numRuns: 1000 },
  );
});

// Covers Task 16.3: Baton monorepo golden detection test (design 15.1–15.3, R20.1～20.5, R20.11).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { detectProject } from '../../src/checks/detect.js';

function repoSnapshot() {
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' })
    .split('\0')
    .filter(Boolean);
  const manifests: Record<string, string> = {
    'package.json': readFileSync(resolve('package.json'), 'utf8'),
    'apps/server/package.json': readFileSync(resolve('apps/server/package.json'), 'utf8'),
    'apps/web/package.json': readFileSync(resolve('apps/web/package.json'), 'utf8'),
  };
  return { files, manifests };
}

test('Baton monorepo golden check detection matches expected candidates, excluded and skipped scripts', () => {
  const { files, manifests } = repoSnapshot();
  const d = detectProject(manifests, files, { harnessExecutables: ['claude', 'codex', 'dsh'] });

  assert.deepEqual(
    d.candidates.map((c) => ({
      key: c.key,
      use: c.use,
      covers: c.covers,
      source: c.source,
      reportFormat: c.reportFormat,
    })),
    [
      {
        key: 'npm:build',
        use: 'build',
        covers: ['build'],
        source: 'package_json',
        reportFormat: 'none',
      },
      {
        key: 'npm:build:test',
        use: 'build',
        covers: ['build'],
        source: 'package_json',
        reportFormat: 'none',
      },
      {
        key: 'npm:check',
        use: 'typecheck',
        covers: ['lint', 'typecheck'],
        source: 'package_json',
        reportFormat: 'none',
      },
      {
        key: 'npm:test',
        use: 'test',
        covers: ['build', 'test'],
        source: 'package_json',
        reportFormat: 'none',
      },
      {
        key: 'npm:test:harness',
        use: 'test',
        covers: ['test'],
        source: 'package_json',
        reportFormat: 'none',
      },
    ],
  );

  assert.deepEqual(
    d.excluded.map((e) => [e.key, e.reason]),
    [
      ['npm:live:certify', 'live_agent_or_quota'],
      ['npm:live:native', 'live_agent_or_quota'],
      ['npm:live:p5', 'live_agent_or_quota'],
      ['npm:live:workflow', 'live_agent_or_quota'],
    ],
  );

  const skippedByKey = new Map(d.skipped.map((s) => [s.key, s]));
  assert.equal(skippedByKey.get('npm:format')?.reason, 'writes_files');
  assert.equal(skippedByKey.get('npm:dev:web')?.reason, 'launcher');
  for (const cli of ['baton', 'fake', 'native', 'workflow', 'ui', 'serve', 'mcp']) {
    assert.equal(skippedByKey.get(`npm:${cli}`)?.reason, 'launcher');
  }
  assert.deepEqual(skippedByKey.get('npm:build:server'), {
    key: 'npm:build:server',
    command: 'npm run build -w @baton/server',
    reason: 'covered',
    coveredBy: 'npm:build',
  });
  assert.deepEqual(skippedByKey.get('npm:build:web'), {
    key: 'npm:build:web',
    command: 'npm run build -w @baton/web',
    reason: 'covered',
    coveredBy: 'npm:build',
  });
  assert.deepEqual(skippedByKey.get('npm:typecheck'), {
    key: 'npm:typecheck',
    command: 'npm run typecheck --workspaces',
    reason: 'covered',
    coveredBy: 'npm:check',
  });
  for (const script of ['server', 'changed', 'fast', 'e2e'])
    assert.deepEqual(skippedByKey.get('npm:test:' + script), {
      key: 'npm:test:' + script,
      command: 'node tools/tests.mjs',
      reason: 'covered',
      coveredBy: 'npm:test',
    });
  assert.deepEqual(skippedByKey.get('npm:test:web'), {
    key: 'npm:test:web',
    command: 'npm run test -w @baton/web',
    reason: 'covered',
    coveredBy: 'npm:test',
  });
  assert.deepEqual(d.warnings, []);
});

test('removing check/typecheck supplements stack defaults; removing test* emits no_test_check', () => {
  const { files, manifests } = repoSnapshot();
  const pkg = JSON.parse(manifests['package.json']!) as { scripts: Record<string, string> };
  delete pkg.scripts.check;
  delete pkg.scripts.typecheck;

  const withRootTsconfig = [...new Set([...files, 'tsconfig.json', '.prettierrc.json'])];
  const d1 = detectProject(
    { ...manifests, 'package.json': JSON.stringify(pkg) },
    withRootTsconfig,
    { harnessExecutables: ['claude', 'codex', 'dsh'] },
  );
  const defaults = d1.candidates.filter((c) => c.source === 'stack_default');
  assert.deepEqual(
    defaults.map((c) => [c.key, c.command]),
    [
      ['default:prettier', 'prettier --check .'],
      ['default:tsc', 'tsc --noEmit -p tsconfig.json'],
    ],
  );
  assert.deepEqual(d1.warnings, []);

  for (const k of Object.keys(pkg.scripts)) {
    if (k.startsWith('test')) delete pkg.scripts[k];
  }
  const d2 = detectProject(
    { ...manifests, 'package.json': JSON.stringify(pkg) },
    withRootTsconfig,
    { harnessExecutables: ['claude', 'codex', 'dsh'] },
  );
  assert.deepEqual(d2.warnings, ['no_test_check']);
});

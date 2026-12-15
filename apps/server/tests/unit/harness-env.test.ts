import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { detectProject } from '../../src/checks/detect.js';
import { parseStructured } from '../../src/gate/compatibility.js';
import { lockedPackages } from '../../src/gate/supply-chain.js';
import {
  dependencyRoot,
  lockfileOf,
  mountCheckDeps,
  npmLinkedPackages,
} from '../../src/workspace/check-deps.js';

test('Baton locks the same harness dependencies for local setup and offline checks', () => {
  const requirements = readFileSync('packages/harness/requirements.txt', 'utf8')
    .trim()
    .split(/\r?\n/);
  const manifest = parseStructured('pyproject.toml', readFileSync('pyproject.toml', 'utf8')) as {
    project: { dependencies: string[] };
  };
  assert.deepEqual(manifest.project.dependencies, requirements);
  const packages = lockedPackages('uv.lock', readFileSync('uv.lock', 'utf8'));
  assert.deepEqual(
    packages.map((p) => `${p.name}==${p.version}`),
    requirements,
  );
});

test('test:harness uses the mounted uv interpreter alongside npm and falls back only when unset', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'harness env-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stage = join(root, 'stage');
  mkdirSync(stage);
  const files = {
    'package.json': readFileSync('package.json', 'utf8'),
    'package-lock.json': readFileSync('package-lock.json', 'utf8'),
    'pyproject.toml': readFileSync('pyproject.toml', 'utf8'),
    'uv.lock': readFileSync('uv.lock', 'utf8'),
  };
  for (const [name, content] of Object.entries(files)) writeFileSync(join(stage, name), content);
  for (const path of npmLinkedPackages(files['package-lock.json']))
    mkdirSync(join(stage, path), { recursive: true });
  const caches = lockfileOf(files).map(({ ecosystem, hash }) => ({
    ecosystem,
    lockfileHash: hash,
    state: 'ready' as const,
    path: join(dependencyRoot(root, 'fixture'), ecosystem),
  }));
  const [npm, uv] = caches;
  mkdirSync(join(npm.path, 'node_modules'), { recursive: true });
  const missing = mountCheckDeps(stage, root, 'fixture', [npm], (rows) =>
    assert.deepEqual(rows, [{ ecosystem: 'uv', lockfileHash: uv.lockfileHash }]),
  );
  assert.equal(missing.ok, false);
  const venv = join(uv.path, 'venv');
  const local = 'work/p0/venv';
  for (const dir of [venv, join(stage, local)]) {
    mkdirSync(join(dir, 'bin'), { recursive: true });
    writeFileSync(join(dir, 'bin/python'), '#!/bin/sh\nprintf "%s\\n" "$0" "$@"\n', {
      mode: 0o755,
    });
  }
  const mounted = mountCheckDeps(stage, root, 'fixture', caches, () => assert.fail());
  assert.ok(mounted.ok);
  assert.deepEqual(mounted.readOnly, [npm.path, uv.path]);
  assert.equal(mounted.env.VIRTUAL_ENV, venv);
  const { candidates } = detectProject(files, Object.keys(files), { harnessExecutables: [] });
  const command = candidates.find((c) => c.key === 'npm:test:harness')!.resolvedCommand;
  const run = (env: Record<string, string>) =>
    spawnSync('/bin/sh', ['-c', command], { cwd: stage, env, encoding: 'utf8', timeout: 5000 });
  for (const [env, dir] of [
    [mounted.env, venv],
    [{}, local],
  ] as const) {
    const result = run(env);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split('\n'), [
      join(dir, 'bin/python'),
      '-m',
      'unittest',
      'discover',
      '-s',
      'packages/harness/tests',
      '-p',
      'test_*.py',
      '-v',
    ]);
  }
  rmSync(join(venv, 'bin/python'));
  assert.notEqual(run(mounted.env).status, 0);
});

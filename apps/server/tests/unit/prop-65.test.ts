// P6 task 16.11: Property 65 — dependency cache builds write only the cache root; network allowed (R20.27, R20.34).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve, relative, isAbsolute } from 'node:path';
import fc from 'fast-check';
import { buildProfile } from '../../src/domain/sandbox.js';
import { Store } from '../../src/store/store.js';
import {
  buildCommand,
  buildEnv,
  DependencyCaches,
  type BuildJobSpec,
} from '../../src/checks/deps.js';
import { parseProfile } from '../sbpl.js';

const pathChar = fc.constantFrom(
  'a',
  'b',
  'Z',
  '0',
  ' ',
  '(',
  ')',
  '"',
  '\\',
  ';',
  '-',
  '_',
  '.',
  'é',
  '/',
);
const rootArb = fc.array(pathChar, { minLength: 1, maxLength: 24 }).map((cs) => '/' + cs.join(''));

test('Property 65a: buildProfile writes only /dev/null and the cache root, allows network, round-trips through parseProfile', () => {
  fc.assert(
    fc.property(rootArb, fc.array(rootArb, { maxLength: 2 }), (root, denyRead) => {
      const parsed = parseProfile(buildProfile(root, denyRead.length ? { denyRead } : {}));
      assert.equal(parsed.version, 1);
      assert.equal(parsed.allowDefault, true);
      assert.equal(parsed.denyFileWriteAll, true);
      assert.deepEqual(parsed.writableLiterals, ['/dev/null']);
      assert.deepEqual(parsed.writableSubpaths, [root]);
      assert.equal(parsed.denyNetworkAll, false);
      assert.equal(parsed.networkPolicy, 'allow_all');
      assert.deepEqual(parsed.deniedReadSubpaths, denyRead);
    }),
    { numRuns: 1000 },
  );
});

test('Property 65b: buildCommand matches the 15.6 table for both switch values', () => {
  assert.deepEqual(buildCommand('npm', false), [
    'npm',
    'ci',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
  ]);
  assert.deepEqual(buildCommand('npm', true), ['npm', 'ci', '--no-audit', '--no-fund']);
  assert.deepEqual(buildCommand('uv', false), [
    'uv',
    'sync',
    '--frozen',
    '--no-install-project',
    '--no-build',
  ]);
  assert.deepEqual(buildCommand('uv', true), ['uv', 'sync', '--frozen', '--no-install-project']);
  assert.throws(() => buildCommand('pnpm' as 'npm', false));
});

test('Property 65c: build env holds only PATH and cache-root variables, all under the root', () => {
  fc.assert(
    fc.property(rootArb, fc.string(), (root, path) => {
      const dir = join(root, 'npm', 'h', 'job');
      const env = buildEnv(root, dir, path);
      assert.deepEqual(Object.keys(env).sort(), [
        'HOME',
        'PATH',
        'TMPDIR',
        'UV_CACHE_DIR',
        'UV_PROJECT_ENVIRONMENT',
        'npm_config_cache',
      ]);
      assert.equal(env.PATH, path);
      for (const [k, v] of Object.entries(env))
        if (k !== 'PATH') {
          const rel = relative(root, v);
          assert.ok(rel && !isAbsolute(rel) && rel.split('/')[0] !== '..', k);
        }
    }),
  );
});

test('Property 65d: the job argv runs under sandbox-exec with buildProfile(canonical root), for both switch values', async () => {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const dir = realpathSync(mkdtempSync(resolve(base, 'prop-65-')));
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  const run = (...a: string[]) => assert.equal(spawnSync('git', ['-C', repo, ...a]).status, 0);
  run('init', '-q', '-b', 'main');
  run('config', 'user.email', 't@example.invalid');
  run('config', 'user.name', 't');
  writeFileSync(join(repo, 'package.json'), '{}');
  writeFileSync(join(repo, 'package-lock.json'), '{"lockfileVersion":3}');
  run('add', '.');
  run('commit', '-q', '-m', 'i');
  const stateDir = join(dir, 'state');
  mkdirSync(join(stateDir, 'tokens'), { recursive: true });
  const store = new Store(join(stateDir, 'control.sqlite'));
  store.tx(() => {
    store.put('projects', 'p', { id: 'p', name: 'P', repo, workflow: {} });
    store.sql("UPDATE projects SET repo_path=?, target_branch='main' WHERE id='p'", repo);
  });
  const specs: BuildJobSpec[] = [];
  const caches = new DependencyCaches(store, stateDir, {
    path: '/usr/bin:/bin',
    runner: async (spec) => {
      specs.push(spec);
      return { exitCode: 1, error: null, quiescent: true };
    },
  });
  try {
    for (const [i, allowed] of [false, true].entries()) {
      if (allowed) caches.setScripts('p', true, { by: 'u', via: 'cli', identity: 'user' });
      const s = caches.build(
        { projectId: 'p', ecosystem: 'npm', idempotencyKey: `k${i}` },
        { by: 'u', via: 'cli' },
      );
      assert.equal(s.scriptsAllowed, allowed);
      await caches.wait(s.jobId);
      const spec = specs[i];
      const root = realpathSync(join(stateDir, 'deps', 'p'));
      assert.equal(spec.root, root);
      assert.equal(spec.argv[0], '/usr/bin/sandbox-exec');
      assert.equal(spec.argv[1], '-p');
      const parsed = parseProfile(spec.argv[2]);
      assert.deepEqual(parsed.writablePaths, ['/dev/null', root]);
      assert.equal(parsed.networkPolicy, 'allow_all');
      assert.deepEqual(parsed.deniedReadSubpaths, [realpathSync(join(stateDir, 'tokens'))]);
      assert.deepEqual(spec.argv.slice(3), buildCommand('npm', allowed));
      assert.ok(spec.buildDir.startsWith(join(root, 'npm') + '/'));
      assert.ok(
        !spec.outputDir.startsWith(root + '/'),
        'runner output lives outside the writable cache root',
      );
      assert.deepEqual(spec.env, buildEnv(root, spec.buildDir, '/usr/bin:/bin'));
    }
  } finally {
    store.close();
    spawnSync('chmod', ['-R', 'u+w', dir]);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Property 65e: build timeout outside 60–1800 s is rejected', () => {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(resolve(base, 'prop-65-'));
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    for (const t of [59_999, 1_800_001, 1.5])
      assert.throws(() => new DependencyCaches(store, dir, { timeoutMs: t }));
    for (const t of [60_000, 600_000, 1_800_000])
      new DependencyCaches(store, dir, { timeoutMs: t });
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

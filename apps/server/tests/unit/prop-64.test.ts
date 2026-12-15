// P6 task 16.13: Property 64 — a dependency cache miss never triggers a networked install (R20.24, R20.25, R20.28, R20.29).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  statSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import fc from 'fast-check';
import { Store } from '../../src/store/store.js';
import { hash } from '../../src/domain/hash.js';
import {
  lockfileOf,
  prepareCheckDeps,
  resolveDependencyCache,
  type DependencyCacheRow,
  type DependencyFiles,
} from '../../src/workspace/check-deps.js';
import { DependencyCaches, type BuildJobSpec, type BuildRunner } from '../../src/checks/deps.js';

function tempDir() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  return realpathSync(mkdtempSync(resolve(base, 'prop-64-')));
}

function cleanup(dir: string) {
  spawnSync('chmod', ['-R', 'u+w', dir]);
  rmSync(dir, { recursive: true, force: true });
}

function git(cwd: string, ...args: string[]) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function setup(repo?: string) {
  const dir = tempDir();
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir);
  const store = new Store(join(stateDir, 'control.sqlite'));
  store.tx(() => {
    store.put('projects', 'p', { id: 'p', name: 'P', repo: repo ?? dir, workflow: {} });
    if (repo) store.sql("UPDATE projects SET repo_path=?, target_branch='main' WHERE id='p'", repo);
  });
  return { dir, stateDir, store };
}

/** Records every invocation; a miss must never reach it. */
function countingRunner(create = true): { runner: BuildRunner; calls: BuildJobSpec[] } {
  const calls: BuildJobSpec[] = [];
  return {
    calls,
    runner: async (spec) => {
      calls.push(spec);
      if (create)
        mkdirSync(join(spec.buildDir, spec.ecosystem === 'npm' ? 'node_modules' : 'venv', 'bin'), {
          recursive: true,
        });
      writeFileSync(join(spec.outputDir, 'stdout'), 'installed\n');
      return { exitCode: 0, error: null, quiescent: true };
    },
  };
}

const fileArb: fc.Arbitrary<DependencyFiles> = fc.record(
  {
    'package.json': fc.constantFrom(
      '{}',
      '{"dependencies":{"a":"1"}}',
      '{"devDependencies":{"b":"2"}}',
      '{"name":"x"}',
    ),
    'package-lock.json': fc.string({ minLength: 1, maxLength: 20 }),
    'pnpm-lock.yaml': fc.constant('lockfileVersion: 9'),
    'yarn.lock': fc.constant('# yarn'),
    'pyproject.toml': fc.constantFrom(
      '[project]\nname = "x"\n',
      '[project]\nname = "x"\ndependencies = ["requests"]\n',
      '[project]\ndependencies = [\n  "a",\n]\n',
      '[project]\ndependencies = []\n',
      '[dependency-groups]\ndev = ["pytest"]\n',
    ),
    'uv.lock': fc.string({ minLength: 1, maxLength: 20 }),
  },
  { requiredKeys: [] },
);

test('Property 64a: resolveDependencyCache follows the 15.6 table', () => {
  fc.assert(
    fc.property(
      fileArb,
      fc.uniqueArray(
        fc.record({
          eco: fc.constantFrom('npm' as const, 'uv' as const),
          state: fc.constantFrom('proposed', 'building', 'ready', 'failed', 'interrupted' as const),
          match: fc.boolean(),
        }),
        // The SQL primary key permits only one state per ecosystem/hash.
        { maxLength: 4, selector: (r) => `${r.eco}:${r.match}` },
      ),
      (files, rawCaches) => {
        const lockfiles = lockfileOf(files);
        for (const l of lockfiles) assert.equal(l.hash, hash(files[l.path]!));
        const caches: DependencyCacheRow[] = rawCaches.map((c) => {
          const l = lockfiles.find((x) => x.ecosystem === c.eco);
          return {
            ecosystem: c.eco,
            lockfileHash: c.match && l ? l.hash : 'f'.repeat(64),
            state: c.state as DependencyCacheRow['state'],
            path: c.state === 'ready' ? '/x' : null,
          };
        });
        const r = resolveDependencyCache(files, lockfiles, caches);
        const hasNpm = files['package-lock.json'] !== undefined;
        const hasUv = files['uv.lock'] !== undefined;
        if (
          !hasNpm &&
          (files['pnpm-lock.yaml'] !== undefined || files['yarn.lock'] !== undefined)
        ) {
          assert.deepEqual(r, { kind: 'infra', reason: 'lockfile_unsupported', ecosystem: 'npm' });
          return;
        }
        if (r.kind === 'infra') {
          assert.equal(r.reason, 'lockfile_missing');
          return;
        }
        if (!hasNpm && !hasUv) {
          assert.equal(r.kind, 'none');
          return;
        }
        const readyFor = (eco: 'npm' | 'uv') =>
          caches.some(
            (c) =>
              c.ecosystem === eco &&
              c.state === 'ready' &&
              c.lockfileHash === lockfiles.find((l) => l.ecosystem === eco)?.hash,
          );
        const allReady = lockfiles.every((l) => readyFor(l.ecosystem));
        assert.equal(r.kind, allReady ? 'ready' : 'missing');
        if (r.kind === 'missing') for (const m of r.missing) assert.ok(!readyFor(m.ecosystem));
      },
    ),
    { numRuns: 500 },
  );
});

test('Property 64b: lockfile_missing only when dependencies are declared without a lockfile', () => {
  assert.equal(
    resolveDependencyCache({ 'package.json': '{"dependencies":{"a":"1"}}' }, [], []).kind,
    'infra',
  );
  assert.equal(
    resolveDependencyCache({ 'package.json': '{"name":"x","dependencies":{}}' }, [], []).kind,
    'none',
  );
  assert.equal(
    resolveDependencyCache({ 'pyproject.toml': '[project]\ndependencies = ["a"]\n' }, [], []).kind,
    'infra',
  );
  assert.equal(
    resolveDependencyCache({ 'pyproject.toml': '[project]\nname = "x"\n' }, [], []).kind,
    'none',
  );
  assert.equal(
    resolveDependencyCache({ 'pyproject.toml': '[dependency-groups]\ndev = ["x"]\n' }, [], []).kind,
    'infra',
  );
  // uv locked but Node deps unlocked still reports lockfile_missing for npm.
  const files = { 'uv.lock': 'x', 'package.json': '{"devDependencies":{"a":"1"}}' };
  assert.deepEqual(resolveDependencyCache(files, lockfileOf(files), []), {
    kind: 'infra',
    reason: 'lockfile_missing',
    ecosystem: 'npm',
  });
});

test('Property 64c: a miss records one proposal and feed event per call, mounts nothing, and never runs a build', async () => {
  const { dir, stateDir, store } = setup();
  const { runner, calls } = countingRunner();
  const caches = new DependencyCaches(store, stateDir, { runner });
  assert.equal(caches.get('p').caches.length, 0);
  const missing: string[] = [];
  try {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 8 }),
        fc.integer({ min: 1, max: 3 }),
        async (lock, repeats) => {
          const stage = mkdtempSync(join(dir, 'stage-'));
          writeFileSync(join(stage, 'package.json'), '{"dependencies":{"a":"1"}}');
          writeFileSync(join(stage, 'package-lock.json'), lock);
          const key = hash(lock);
          const priorRows = store.db
            .prepare('SELECT COUNT(*) n FROM dependency_caches WHERE lockfile_hash=?')
            .get(key) as { n: number };
          for (let i = 0; i < repeats; i++) {
            const before = (
              store.db
                .prepare("SELECT COUNT(*) n FROM feed WHERE kind='dependency_cache.missing'")
                .get() as { n: number }
            ).n;
            const r = prepareCheckDeps(store, 'p', stage, 'candidate:c1', `run-${i}`, {
              stateDir,
              onMissing: (m) => missing.push(m.lockfileHash),
            });
            assert.deepEqual(r, {
              ok: false,
              reason: 'dependency_cache_missing',
              ecosystem: 'npm',
              lockfileHash: key,
            });
            const after = (
              store.db
                .prepare("SELECT COUNT(*) n FROM feed WHERE kind='dependency_cache.missing'")
                .get() as { n: number }
            ).n;
            assert.equal(after, before + 1);
            assert.ok(!existsSync(join(stage, 'node_modules')));
          }
          const rows = store.db
            .prepare(
              'SELECT state, trigger, source_ref FROM dependency_caches WHERE lockfile_hash=?',
            )
            .all(key) as {
            state: string;
            trigger: string;
            source_ref: string;
          }[];
          assert.equal(rows.length, 1);
          if (priorRows.n === 0)
            assert.deepEqual(
              { ...rows[0] },
              { state: 'proposed', trigger: 'cache_miss', source_ref: 'candidate:c1' },
            );
          rmSync(stage, { recursive: true, force: true });
        },
      ),
      { numRuns: 30 },
    );
    assert.equal(calls.length, 0, 'a cache miss must never invoke the build runner');
    assert.ok(missing.length > 0);
    assert.equal(
      (
        store.db.prepare("SELECT COUNT(*) n FROM project_jobs WHERE kind='deps_build'").get() as {
          n: number;
        }
      ).n,
      0,
    );
    assert.equal(
      (
        store.db
          .prepare("SELECT COUNT(*) n FROM dependency_caches WHERE state<>'proposed'")
          .get() as { n: number }
      ).n,
      0,
    );
  } finally {
    store.close();
    cleanup(dir);
  }
});

test('Property 64d: lockfile_missing / unsupported / symlinked manifests do not record proposals', () => {
  const { dir, stateDir, store } = setup();
  try {
    const stage = mkdtempSync(join(dir, 'stage-'));
    writeFileSync(join(stage, 'package.json'), '{"dependencies":{"a":"1"}}');
    assert.deepEqual(prepareCheckDeps(store, 'p', stage, 'rev', 'r1', { stateDir }), {
      ok: false,
      reason: 'lockfile_missing',
      ecosystem: 'npm',
    });
    writeFileSync(join(stage, 'yarn.lock'), '#');
    assert.equal(
      (prepareCheckDeps(store, 'p', stage, 'rev', 'r2', { stateDir }) as { reason: string }).reason,
      'lockfile_unsupported',
    );
    rmSync(join(stage, 'yarn.lock'));
    writeFileSync(join(dir, 'outside-lock'), 'x');
    symlinkSync(join(dir, 'outside-lock'), join(stage, 'package-lock.json'));
    const r = prepareCheckDeps(store, 'p', stage, 'rev', 'r3', { stateDir });
    assert.equal(r.ok, false);
    assert.match((r as { detail?: string }).detail ?? '', /symlinked_manifest/);
    assert.equal(
      (store.db.prepare('SELECT COUNT(*) n FROM dependency_caches').get() as { n: number }).n,
      0,
    );
    const none = mkdtempSync(join(dir, 'stage-'));
    assert.deepEqual(prepareCheckDeps(store, 'p', none, 'rev', 'r4', { stateDir }), {
      ok: true,
      env: {},
      readOnly: [],
    });
  } finally {
    store.close();
    cleanup(dir);
  }
});

test('Property 64e: only a confirmed build runs; ready cache mounts read-only and ready listeners fire', async () => {
  const repoBase = tempDir();
  const repo = join(repoBase, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.invalid');
  git(repo, 'config', 'user.name', 't');
  const lock = '{"lockfileVersion":3}';
  writeFileSync(join(repo, 'package.json'), '{"dependencies":{"a":"1"}}');
  writeFileSync(join(repo, 'package-lock.json'), lock);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  const { dir, stateDir, store } = setup(repo);
  const { runner, calls } = countingRunner();
  const caches = new DependencyCaches(store, stateDir, { runner, now: () => 1000 });
  const ready: string[] = [];
  caches.onReady((o) => ready.push(o.lockfileHash));
  try {
    const stage = mkdtempSync(join(dir, 'stage-'));
    writeFileSync(join(stage, 'package.json'), '{"dependencies":{"a":"1"}}');
    writeFileSync(join(stage, 'package-lock.json'), lock);
    // CLI confirmation is for the committed baseline. A changed candidate needs its own ticket.
    const revision = git(repo, 'rev-parse', 'HEAD');
    assert.equal(prepareCheckDeps(store, 'p', stage, revision, 'r1', { stateDir }).ok, false);
    assert.equal(calls.length, 0);
    assert.equal(caches.get('p').lockfiles[0].state, 'proposed');

    assert.throws(
      () =>
        caches.build(
          { projectId: 'p', ecosystem: 'npm', idempotencyKey: 'k0' },
          { by: 'coord', via: 'mcp' },
        ),
      /local user/,
    );
    const started = caches.build(
      { projectId: 'p', ecosystem: 'npm', idempotencyKey: 'k1' },
      { by: 'user.local', via: 'cli' },
    );
    assert.equal(started.lockfileHash, hash(lock));
    assert.deepEqual(started.command, ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund']);
    const again = caches.build(
      { projectId: 'p', ecosystem: 'npm', idempotencyKey: 'k1' },
      { by: 'user.local', via: 'cli' },
    );
    assert.equal(again.jobId, started.jobId);
    assert.equal(again.existing, true);
    const outcome = await caches.wait(started.jobId);
    assert.equal(outcome?.state, 'ready');
    assert.equal(calls.length, 1);
    assert.deepEqual(ready, [hash(lock)]);
    const row = caches.get('p').caches[0];
    assert.equal(row.state, 'ready');
    assert.equal(row.confirmedVia, 'cli');
    assert.ok(row.logRef && existsSync(row.logRef));
    assert.equal(statSync(row.path!).mode & 0o222, 0, 'build dir is read-only after success');

    const r = prepareCheckDeps(store, 'p', stage, 'candidate:c', 'r2', {
      stateDir,
      basePath: '/usr/bin',
    });
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.deepEqual(r.readOnly, [realpathSync(row.path!)]);
      assert.equal(
        readlinkSync(join(stage, 'node_modules')),
        join(realpathSync(row.path!), 'node_modules'),
      );
      assert.equal(r.env.PATH, `${join(realpathSync(row.path!), 'node_modules', '.bin')}:/usr/bin`);
    }
    const kinds = (
      store.db
        .prepare("SELECT kind FROM feed WHERE kind LIKE 'dependency_cache.%' ORDER BY cursor")
        .all() as { kind: string }[]
    ).map((k) => k.kind);
    assert.deepEqual(kinds, [
      'dependency_cache.missing',
      'dependency_cache.build_started',
      'dependency_cache.build_completed',
    ]);
  } finally {
    store.close();
    cleanup(dir);
    cleanup(repoBase);
  }
});

test('Property 64f: a ready row whose path escapes the project cache root is treated as missing', () => {
  const { dir, stateDir, store } = setup();
  try {
    const outside = join(dir, 'outside');
    mkdirSync(join(outside, 'node_modules'), { recursive: true });
    mkdirSync(join(stateDir, 'deps', 'p'), { recursive: true });
    const lock = 'L';
    store.sql(
      `INSERT INTO dependency_caches(project_id,lockfile_hash,ecosystem,path,built_at,log_ref,state,trigger,source_ref,job_id,confirmed_via,created_at,updated_at)
       VALUES ('p',?,'npm',?,1,'log','ready','user_request','rev','j','cli',1,1)`,
      hash(lock),
      outside,
    );
    const stage = mkdtempSync(join(dir, 'stage-'));
    writeFileSync(join(stage, 'package-lock.json'), lock);
    const r = prepareCheckDeps(store, 'p', stage, 'rev', 'r1', { stateDir });
    assert.equal(r.ok, false);
    assert.equal((r as { detail?: string }).detail, 'cache_path_invalid');
    assert.ok(!existsSync(join(stage, 'node_modules')));
  } finally {
    store.close();
    cleanup(dir);
  }
});

test('Property 64g: a failed build removes its directory and marks failed; recover marks building rows interrupted', async () => {
  const repoBase = tempDir();
  const repo = join(repoBase, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 't@example.invalid');
  git(repo, 'config', 'user.name', 't');
  writeFileSync(join(repo, 'pyproject.toml'), '[project]\nname="x"\n');
  writeFileSync(join(repo, 'uv.lock'), 'version = 1\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  const { dir, stateDir, store } = setup(repo);
  let seen: BuildJobSpec | undefined;
  const caches = new DependencyCaches(store, stateDir, {
    runner: async (spec) => {
      seen = spec;
      return { exitCode: null, error: 'timeout', quiescent: true };
    },
  });
  try {
    const s = caches.build(
      { projectId: 'p', ecosystem: 'uv', idempotencyKey: 'k' },
      { by: 'u', via: 'command_center' },
    );
    const o = await caches.wait(s.jobId);
    assert.equal(o?.state, 'failed');
    assert.equal(o?.failure, 'timeout');
    assert.ok(seen && !existsSync(seen.buildDir));
    assert.equal(seen?.timeoutMs, 600_000);
    assert.equal(seen?.maxOutputBytes, 8 * 1024 * 1024);

    // Simulate a restart mid-build.
    const jobDir = join(realpathSync(join(stateDir, 'deps', 'p')), 'uv', 'h'.repeat(64), 'job-x');
    mkdirSync(jobDir, { recursive: true });
    store.sql(
      `INSERT INTO dependency_caches(project_id,lockfile_hash,ecosystem,state,trigger,source_ref,job_id,confirmed_via,created_at,updated_at)
       VALUES ('p',?,'uv','building','user_request','rev','job-x','cli',1,1)`,
      'h'.repeat(64),
    );
    const fresh = new DependencyCaches(store, stateDir, {
      runner: async () => assert.fail('no run on recover'),
    });
    // A pre-protocol job (or a missing supervisor) supplies no proof of stop.
    assert.deepEqual(await fresh.recover(), { interrupted: [], unconfirmed: ['job-x'] });
    assert.ok(existsSync(jobDir));
    store.sql(`INSERT INTO project_jobs(id,project_id,kind,ref_id,state,progress,created_at,updated_at)
      VALUES ('job-x','p','deps_build','uv:x','running','{"phase":"dispatched"}',1,1)`);
    const control = join(stateDir, 'logs', 'deps', 'p', 'job-x.out');
    mkdirSync(control, { recursive: true });
    const receipt = join(control, 'receipt.json');
    writeFileSync(receipt, JSON.stringify({ jobId: 'other', cleanup: { quiescent: true } }));
    assert.deepEqual(await fresh.recover(), { interrupted: [], unconfirmed: ['job-x'] });
    assert.ok(existsSync(join(control, 'cancel')) && existsSync(jobDir));
    writeFileSync(receipt, JSON.stringify({ jobId: 'job-x', cleanup: { quiescent: true } }));
    assert.deepEqual(await fresh.recover(), { interrupted: ['job-x'], unconfirmed: [] });
    assert.ok(!existsSync(jobDir));
    assert.equal(
      (
        store.db.prepare("SELECT state FROM dependency_caches WHERE job_id='job-x'").get() as {
          state: string;
        }
      ).state,
      'interrupted',
    );
  } finally {
    store.close();
    cleanup(dir);
    cleanup(repoBase);
  }
});

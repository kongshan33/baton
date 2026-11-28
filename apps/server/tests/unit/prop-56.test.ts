// Covers design.md Property 56: 任务绑定的检查集合版本不变 (Task 16.17, R20.13, R20.14).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import fc from 'fast-check';
import { CheckSets } from '../../src/checks/sets.js';
import { Core } from '../../src/core/core.js';
import { readRequiredChecks } from '../../src/core/gate.js';
import { hash } from '../../src/domain/hash.js';
import type { Driver, Pipeline } from '../../src/domain/types.js';
import { Store } from '../../src/store/store.js';
import { boundChecks, boundVersion } from '../../src/workflow/bound-checks.js';

const noDriver = {
  identity: 'noop',
  execute: () => ({ outcome: 'failed' as const, error: 'unused' }),
  query: () => 'unknown' as const,
  inspect: () => 'stopped' as const,
  close() {},
} as unknown as Driver;

function setup() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, 'prop-56-')));
  const repo = join(root, 'repo');
  const state = join(root, 'state');
  mkdirSync(repo);
  mkdirSync(state);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(
    join(repo, 'package.json'),
    JSON.stringify({
      name: 'p',
      scripts: {
        build: 'tsc',
        lint: 'eslint src',
        test: 'node --test a.test.js',
      },
    }),
  );
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init');
  const revision = git('rev-parse', 'HEAD');
  const store = new Store(join(state, 'control.sqlite'));
  store.tx(() => {
    store.put('projects', 'p', { id: 'p', name: 'P', repo, workflow: {} });
    store.sql("UPDATE projects SET repo_path=?, target_branch='main' WHERE id='p'", repo);
  });
  const sets = new CheckSets(store, { harnessExecutables: () => [] });
  return {
    root,
    repo,
    revision,
    store,
    sets,
    close() {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function seedTrials(
  store: Store,
  revision: string,
  digest: string,
  entries: { key: string; cmd: string; failIds?: string[] }[],
) {
  for (const e of entries) {
    store.sql(
      `INSERT INTO check_trials(id,project_id,item_key,resolved_command_hash,timeout_ms,target_branch,target_revision,manifest_digest,result,extraction,failure_ids_json,cleanup_quiescent,duration_ms,created_at)
       VALUES (?,'p',?,?,600000,'main',?,?,?,?,?,1,5,?)`,
      `tr-${e.key}-${Math.random().toString(16).slice(2)}`,
      e.key,
      hash(e.cmd),
      revision,
      digest,
      e.failIds ? 'baseline_fail' : 'pass',
      e.failIds ? 'complete' : null,
      e.failIds ? JSON.stringify(e.failIds) : null,
      Date.now(),
    );
  }
}

test('Property 56: empty diffs do not bump check_sets; tasks bound to version N remain immutable across later check-set versions and contract revisions', async () => {
  const actor = { by: 'user.local', via: 'cli', identity: 'user' };
  await fc.assert(
    fc.asyncProperty(
      fc.boolean(),
      fc.array(fc.constantFrom('tap:a.test.js::x', 'tap:b.test.js::y'), {
        minLength: 1,
        maxLength: 2,
      }),
      async (enableLintInV2, knownIds) => {
        const f = setup();
        try {
          const prop = await f.sets.detect('p');
          assert.ok(prop);
          seedTrials(f.store, f.revision, prop.manifestDigest, [
            { key: 'npm:build', cmd: 'tsc' },
            { key: 'npm:lint', cmd: 'eslint src' },
            { key: 'npm:test', cmd: 'node --test a.test.js', failIds: knownIds },
          ]);

          const v1Items = [
            { key: 'npm:build', required: true },
            { key: 'npm:lint', required: false },
            { key: 'npm:test', required: true, knownFailure: true },
          ];
          const p1 = f.sets.preview('p', 0, v1Items);
          const c1 = f.sets.confirm('p', 0, v1Items, p1.previewDigest, actor, 'k-v1');
          assert.equal(c1.version, 1);
          assert.equal(c1.changed, true);

          // Confirming identical items produces an empty diff and does NOT create version 2 (R20.13).
          const pSame = f.sets.preview('p', 1, v1Items);
          const cSame = f.sets.confirm('p', 1, v1Items, pSame.previewDigest, actor, 'k-same');
          assert.equal(cSame.version, 1);
          assert.equal(cSame.changed, false);

          // Bind a task to version 1, plus a pre-v6 task with NULL check_set_version.
          const core = new Core(f.store, noDriver);
          core.policy('p', 'test', [f.repo], ['launch', 'deliver']);
          const boundTask = core.create({
            projectId: 'p',
            goal: 'g1',
            scope: 'src',
            acceptance: ['a1'],
            workspace: f.repo,
          });
          f.store.sql('UPDATE tasks SET check_set_version=1 WHERE id=?', boundTask.id);
          core.revise(boundTask.id, 'revised goal');

          const legacyTask = core.create({
            projectId: 'p',
            goal: 'legacy',
            scope: 'src',
            acceptance: ['a1'],
            workspace: f.repo,
          });

          // SQLite triggers forbid mutating check_sets, check_set_items, or a bound check_set_version.
          assert.throws(
            () =>
              f.store.sql(
                'UPDATE check_sets SET channel=? WHERE project_id=?',
                'command_center',
                'p',
              ),
            /immutable/,
          );
          assert.throws(
            () => f.store.sql('UPDATE check_set_items SET required=1 WHERE project_id=?', 'p'),
            /immutable/,
          );
          assert.throws(
            () => f.store.sql('UPDATE tasks SET check_set_version=2 WHERE id=?', boundTask.id),
            /bound at authorization/,
          );

          // Confirm version 2 with different required items / timeouts.
          seedTrials(f.store, f.revision, prop.manifestDigest, [
            { key: 'npm:build', cmd: 'tsc' },
            { key: 'npm:lint', cmd: 'eslint src' },
          ]);
          const v2Items = [
            { key: 'npm:build', required: !enableLintInV2 },
            { key: 'npm:lint', required: true },
          ];
          const p2 = f.sets.preview('p', 1, v2Items);
          const c2 = f.sets.confirm('p', 1, v2Items, p2.previewDigest, actor, 'k-v2');
          assert.equal(c2.version, 2);
          assert.equal(c2.changed, true);

          // Task bound to v1 still reads v1's exact required checks and knownFailures!
          assert.equal(boundVersion(f.store, boundTask.id), 1);
          const bc = boundChecks(f.store, boundTask.id);
          assert.ok(bc);
          assert.equal(bc.version, 1);
          assert.deepEqual(
            bc.checks.map((c) => [c.id, c.argv]),
            [
              ['npm:build', ['/bin/sh', '-c', 'tsc']],
              ['npm:test', ['/bin/sh', '-c', 'node --test a.test.js']],
            ],
          );
          assert.deepEqual(bc.knownFailures['npm:test'], [...new Set(knownIds)].sort());

          const gateReqs = readRequiredChecks(f.store, core.task(boundTask.id), {
            checkSetVersion: 1,
          } as Pipeline);
          assert.deepEqual(
            gateReqs?.map((r) => r.key),
            ['npm:build', 'npm:test'],
          );

          // Legacy task with NULL version keeps P3 behavior (returns null).
          assert.equal(boundChecks(f.store, legacyTask.id), null);
          assert.equal(readRequiredChecks(f.store, core.task(legacyTask.id), {} as Pipeline), null);
        } finally {
          f.close();
        }
      },
    ),
    { numRuns: 20 },
  );
});

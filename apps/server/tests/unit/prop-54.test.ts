// Covers design.md Property 54: 已排除与已跳过的脚本不会未经纳入就成为必需检查 (Task 16.2, R20.2, R20.3).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import fc from 'fast-check';
import { CheckSetError, CheckSets } from '../../src/checks/sets.js';
import { hash } from '../../src/domain/hash.js';
import { Store } from '../../src/store/store.js';

function fixtureRepo(scripts: Record<string, string>) {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, 'prop-54-')));
  const repo = join(root, 'repo');
  const state = join(root, 'state');
  mkdirSync(repo);
  mkdirSync(state);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'x', scripts }, null, 2));
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init');
  const revision = git('rev-parse', 'HEAD');
  const store = new Store(join(state, 'control.sqlite'));
  store.tx(() => {
    store.put('projects', 'p', { id: 'p', name: 'P', repo, workflow: {} });
    store.sql("UPDATE projects SET repo_path=?, target_branch='main' WHERE id='p'", repo);
  });
  return {
    repo,
    revision,
    store,
    sets: new CheckSets(store, { harnessExecutables: () => ['claude', 'codex', 'dsh'] }),
    close() {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

function recordPassingTrial(
  store: Store,
  revision: string,
  digest: string,
  key: string,
  resolvedCommand: string,
) {
  store.sql(
    `INSERT INTO check_trials(id,project_id,item_key,resolved_command_hash,timeout_ms,target_branch,target_revision,manifest_digest,result,cleanup_quiescent,duration_ms,created_at)
     VALUES (?,'p',?,?,600000,'main',?,?,'pass',1,10,?)`,
    `trial-${key}`,
    key,
    hash(resolvedCommand),
    revision,
    digest,
    Date.now(),
  );
}

test('Property 54: excluded and skipped scripts never enter required checks without explicit inclusion', async () => {
  const actor = { by: 'user.local', via: 'cli', identity: 'user' };
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom('live:smoke', 'test:real', 'agent:check'),
      fc.constantFrom('node tests/live/a.js', 'claude -p hi', 'codex exec'),
      fc.constantFrom('format', 'start', 'postinstall', 'misc'),
      fc.constantFrom('prettier --write .', 'vite', 'echo hook', 'FOO=1 echo hi'),
      async (exclName, exclCmd, skipName, skipCmd) => {
        const f = fixtureRepo({
          test: 'node --test a.test.js',
          [exclName]: exclCmd,
          [skipName]: skipCmd,
        });
        try {
          const proposal = await f.sets.detect('p');
          assert.ok(proposal);
          const exclKey = `npm:${exclName}`;
          const skipKey = `npm:${skipName}`;
          assert.ok(proposal.detection.excluded.some((e) => e.key === exclKey));
          assert.ok(proposal.detection.skipped.some((s) => s.key === skipKey));
          assert.ok(
            !proposal.detection.candidates.some((c) => c.key === exclKey || c.key === skipKey),
          );
          assert.ok(!proposal.diff.added.some((a) => a.key === exclKey || a.key === skipKey));

          const digest = proposal.manifestDigest;
          recordPassingTrial(f.store, f.revision, digest, 'npm:test', 'node --test a.test.js');
          recordPassingTrial(f.store, f.revision, digest, exclKey, exclCmd);
          recordPassingTrial(f.store, f.revision, digest, skipKey, skipCmd);

          // Excluded script without `include: true` is rejected (400).
          assert.throws(
            () =>
              f.sets.preview('p', 0, [
                { key: 'npm:test', required: true },
                { key: exclKey, required: true },
              ]),
            (e: unknown) =>
              e instanceof CheckSetError &&
              e.status === 400 &&
              e.message === 'excluded_check_requires_include',
          );

          // Skipped script is rejected unless added explicitly as `user:<id>` (400).
          assert.throws(
            () =>
              f.sets.preview('p', 0, [
                { key: 'npm:test', required: true },
                { key: skipKey, required: true },
              ]),
            (e: unknown) =>
              e instanceof CheckSetError &&
              e.status === 400 &&
              e.message === 'check_not_a_candidate',
          );

          // With explicit `include: true` and use, the excluded script can be confirmed.
          const preview = f.sets.preview('p', 0, [
            { key: 'npm:test', required: true },
            { key: exclKey, required: true, include: true, use: 'test' },
          ]);
          const res = f.sets.confirm(
            'p',
            0,
            [
              { key: 'npm:test', required: true },
              { key: exclKey, required: true, include: true, use: 'test' },
            ],
            preview.previewDigest,
            actor,
            'idem-1',
          );
          assert.equal(res.version, 1);
          const stored = f.sets.get('p').items.find((i) => i.key === exclKey);
          assert.equal(stored?.includedFromExcluded, true);
        } finally {
          f.close();
        }
      },
    ),
    { numRuns: 20 },
  );
});

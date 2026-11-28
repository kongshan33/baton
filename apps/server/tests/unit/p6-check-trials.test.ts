import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { CheckTrials } from '../../src/checks/trial.js';
import { hash } from '../../src/domain/hash.js';
import { Store } from '../../src/store/store.js';
import type { OfflineCheckResult } from '../../src/workspace/offline-check.js';

function fixture(files: Record<string, string> = {}) {
  const base = resolve('work/p0');
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, 'check-trial-test-'))),
    repo = join(root, 'repo'),
    state = join(root, 'state');
  mkdirSync(repo);
  mkdirSync(state);
  function git(...args: string[]) {
    return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  }
  git('init', '--quiet', '-b', 'main');
  writeFileSync(join(repo, 'version'), 'committed');
  for (const [name, contents] of Object.entries(files)) writeFileSync(join(repo, name), contents);
  git('add', '.');
  git(
    '-c',
    'user.name=Trial Fixture',
    '-c',
    'user.email=fixture@localhost',
    'commit',
    '--quiet',
    '-m',
    'fixture',
  );
  const revision = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'version'), 'working copy');
  const store = new Store(join(state, 'control.sqlite'));
  return {
    repo,
    state,
    store,
    target: { repo, branch: 'main', revision, manifestDigest: hash('fixture') },
    close() {
      store.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
const pass: OfflineCheckResult = {
  failureClass: null,
  infraReason: null,
  exitCode: 0,
  error: null,
  stdout: '',
  stderr: '',
  cleanup: { quiescent: true },
};
const input = { key: 'user:test', resolvedCommand: 'test', reportFormat: 'none' as const };

test('trial jobs execute immutable revisions serially in fresh worktrees and retain only summary events', async () => {
  const f = fixture(),
    stages: string[] = [];
  try {
    const trials = new CheckTrials(f.store, {
      run: async (o) => {
        assert.equal(readFileSync(join(o.cwd, 'version'), 'utf8'), 'committed');
        writeFileSync(join(o.cwd, 'version'), 'trial output');
        stages.push(o.cwd);
        if (stages.length === 2) {
          const tapPath = join(o.temp, 'out.tap');
          const sample = readFileSync(
            resolve('apps/server/tests/fixtures/node-24.15-tap.txt'),
            'utf8',
          ).replaceAll('/private/tmp/baton-tap', realpathSync(o.cwd));
          writeFileSync(tapPath, sample);
          return { ...pass, exitCode: 1, tapPath, stderr: 'private trial log' };
        }
        return stages.length === 3 ? { ...pass, exitCode: null, error: 'timeout' } : pass;
      },
    });
    const j = trials.start('p', f.target, [
      input,
      { ...input, key: 'npm:test', reportFormat: 'tap' },
      { ...input, key: 'user:watch', resolvedCommand: 'tsc -w' },
    ]);
    assert.equal(trials.start('p', f.target, [input]).id, j.id);
    assert.equal((await trials.wait(j.id))?.state, 'completed');
    assert.equal(new Set(stages).size, 3);
    assert.ok(stages.every((p) => !existsSync(p)));
    assert.equal(readFileSync(join(f.repo, 'version'), 'utf8'), 'working copy');
    const rows = f.store.db.prepare('SELECT * FROM check_trials ORDER BY rowid').all();
    assert.deepEqual(
      rows.map((r) => r.result),
      ['pass', 'baseline_fail', 'timeout'],
    );
    assert.equal(rows[1].extraction, 'complete');
    assert.ok(JSON.parse(String(rows[1].failure_ids_json)).length >= 2);
    assert.equal(rows[2].watch_suspected, 1);
    assert.equal(rows[2].suggestion, 'tsc');
    assert.ok(rows.every((r) => r.cleanup_quiescent === 1));
    assert.equal(rows[0].resolved_command_hash, hash(input.resolvedCommand));
    const feed = f.store.db
      .prepare("SELECT doc FROM feed WHERE kind='check_trial.completed'")
      .all();
    assert.equal(feed.length, 3);
    assert.doesNotMatch(JSON.stringify(feed), /private trial log/);
  } finally {
    f.close();
  }
});

test('trial cache miss persists the exact lockfile hash and never launches a check', async () => {
  const f = fixture({ 'package.json': '{}', 'package-lock.json': '{}' });
  let calls = 0;
  try {
    const trials = new CheckTrials(f.store, {
      run: async () => {
        calls++;
        return pass;
      },
    });
    await trials.wait(trials.start('p', f.target, [input]).id);
    const row = f.store.db
      .prepare('SELECT result,infra_reason,lockfile_hash FROM check_trials')
      .get();
    assert.equal(calls, 0);
    assert.deepEqual(
      { ...row },
      { result: 'infra', infra_reason: 'dependency_cache_missing', lockfile_hash: hash('{}') },
    );
  } finally {
    f.close();
  }
});

test('recovery retains a project slot until the supervisor proves its own trial stopped', async () => {
  const f = fixture();
  let control = '';
  try {
    const trials = new CheckTrials(f.store, {
      run: async (o) => {
        control = o.control!.controlDir;
        return { ...pass, error: 'timeout', exitCode: null, cleanup: { quiescent: false } };
      },
    });
    const j = trials.start('p', f.target, [input, { ...input, key: 'user:next' }]);
    assert.equal((await trials.wait(j.id))?.state, 'interrupted');
    assert.equal(existsSync(join(control, 'cancel')), true);
    const restarted = new CheckTrials(f.store);
    writeFileSync(
      join(control, 'receipt.json'),
      JSON.stringify({ jobId: 'other', cleanup: { quiescent: true } }),
    );
    restarted.recover();
    assert.equal(restarted.start('p', f.target, [input]).id, j.id);
    writeFileSync(
      join(control, 'receipt.json'),
      JSON.stringify({ jobId: j.items[0].id, cleanup: { quiescent: true } }),
    );
    restarted.recover();
    assert.equal(restarted.active('p'), undefined);
    assert.ok(!existsSync(control));
    const rows = f.store.db
      .prepare('SELECT result,cleanup_quiescent FROM check_trials ORDER BY rowid')
      .all();
    assert.deepEqual(
      rows.map((r) => [r.result, r.cleanup_quiescent]),
      [
        ['timeout', 1],
        ['interrupted', 1],
      ],
    );
    assert.equal(
      f.store.db.prepare("SELECT count(*) AS n FROM feed WHERE kind='check_trial.completed'").get()
        ?.n,
      2,
    );
  } finally {
    f.close();
  }
});

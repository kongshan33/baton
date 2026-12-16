import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { freshStore } from '../support/fresh-store.js';

function scratch(t: test.TestContext) {
  mkdirSync('work/p0', { recursive: true });
  const dir = mkdtempSync('work/p0/test-runner-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('server runner reports every file and propagates a failure even when another file passes', (t) => {
  const dir = scratch(t);
  const pass = join(dir, 'pass.test.mjs');
  const fail = join(dir, 'fail.test.mjs');
  writeFileSync(pass, "import test from 'node:test'; test('ok', () => {});");
  writeFileSync(
    fail,
    "import test from 'node:test'; test('bad', () => {throw Error('expected')});",
  );
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const runner = fileURLToPath(new URL('../run.js', import.meta.url));
  const invoke = (...files: string[]) =>
    spawnSync(process.execPath, [runner, ...files], { env, encoding: 'utf8', timeout: 15000 });
  const result = invoke(fail, pass);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /tests 2\b/);
  assert.match(result.stdout, /fail 1\b/);
  assert.equal(invoke(pass).status, 0);
  assert.equal(invoke().status, 1);
});

test('server runner keeps Git helpers, templates and executable hooks working', (t) => {
  const dir = resolve(scratch(t));
  const file = join(dir, 'git.test.mjs');
  const runner = fileURLToPath(new URL('../run.js', import.meta.url));
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const helpers = spawnSync('git', ['--exec-path'], { encoding: 'utf8' });
  assert.equal(helpers.status, 0);
  writeFileSync(
    file,
    `
    import test from 'node:test';
    import assert from 'node:assert/strict';
    import { execFileSync } from 'node:child_process';
    import { realpathSync, writeFileSync } from 'node:fs';
    import { fileURLToPath } from 'node:url';
    test('git fixture', () => {
      const cwd = fileURLToPath(new URL('.', import.meta.url));
      const git = (...args) => execFileSync('git', args, { cwd, encoding:'utf8' }).trim();
      assert.equal(realpathSync(git('--exec-path')), ${JSON.stringify(realpathSync(helpers.stdout.trim()))});
      git('init', '-q');
      writeFileSync(cwd + '.git/hooks/pre-commit', '#!/bin/sh\\nexit 42\\n', { mode: 0o700 });
      assert.throws(() => git('hook', 'run', 'pre-commit'), {status:42});
    });
  `,
  );
  const result = spawnSync(process.execPath, [runner, file], {
    env,
    encoding: 'utf8',
    timeout: 15000,
  });
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('fresh fixtures isolate control records and tombstones and refuse to replace an existing store', (t) => {
  const a = scratch(t);
  const b = scratch(t);
  const first = freshStore(a);
  try {
    first.put('tasks', 'one', { id: 'one' });
    const markers = new DatabaseSync(join(a, 'tombstones.sqlite'));
    try {
      markers.exec("INSERT INTO tombstones(entity,id) VALUES('task','one')");
    } finally {
      markers.close();
    }
    assert.throws(() => freshStore(a), { code: 'EEXIST' });
    const second = freshStore(b);
    try {
      assert.equal(second.get('tasks', 'one'), undefined);
      assert.deepEqual(first.get('tasks', 'one'), { id: 'one' });
      const empty = new DatabaseSync(join(b, 'tombstones.sqlite'), { readOnly: true });
      try {
        assert.equal(empty.prepare('SELECT count(*) n FROM tombstones').get()?.n, 0);
      } finally {
        empty.close();
      }
    } finally {
      second.close();
    }
  } finally {
    first.close();
  }
});

test('Git template copies have independent files, refs, index and config', async (t) => {
  const { freshRepo } = await import('../support/repo-template.js');
  const { git } = await import('../../src/workspace/workspace.js');
  const { readGitIdentity } = await import('../../src/git/commit.js');
  const { readSigningConfig } = await import('../../src/git/sign.js');
  const root = resolve(scratch(t));
  const a = join(root, 'a'),
    b = join(root, 'b');
  let builds = 0;
  const init = (repo: string) => {
    builds++;
    git(repo, ['init', '-q']);
    git(repo, ['config', 'user.name', 'Seed']);
    git(repo, ['config', 'user.email', 'seed@example.invalid']);
    git(repo, ['config', 'gpg.format', 'ssh']);
    git(repo, ['config', 'user.signingkey', 'fixture-key']);
    writeFileSync(join(repo, 'file'), 'seed');
    git(repo, ['add', 'file']);
    git(repo, ['commit', '-qm', 'test: initialize disposable repository']);
  };
  freshRepo(a, 'isolation', init);
  git(a, ['config', '--add', 'user.name', 'Override']);
  git(a, ['branch', 'private-branch']);
  writeFileSync(join(a, 'file'), 'edit');
  git(a, ['add', 'file']);
  freshRepo(b, 'isolation', init);
  assert.equal(builds, 1);
  assert.equal(readGitIdentity(a).identity?.name, 'Override');
  assert.equal(readGitIdentity(b).identity?.name, 'Seed');
  assert.equal(readSigningConfig(b, false).signingKey, 'fixture-key');
  assert.equal(git(b, ['branch', '--list', 'private-branch']), '');
  assert.equal(git(b, ['show', ':file']), 'seed');
  assert.equal(git(b, ['status', '--porcelain']), '');
  assert.throws(() => freshRepo(b, 'isolation', init));
});

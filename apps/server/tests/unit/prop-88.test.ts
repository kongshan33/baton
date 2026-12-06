import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Store } from '../../src/store/store.js';
import { addProject } from '../../src/projects/repo.js';
import { markImported } from '../../src/projects/recent.js';
import { readAllProjectRows } from '../../src/projects/projects.js';
test('Property 88: all selections revalidate the repository and share the common-dir uniqueness gate', (t) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'import-check-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Store(join(dir, 'state', 'control.sqlite'));
  t.after(() => store.close());
  const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe' });
  const repo = join(dir, 'repo');
  mkdirSync(repo);
  git('init', '--bare', 'bare');
  for (const [path, code] of [
    [join(dir, 'gone'), 'path_not_found'],
    [repo, 'not_git_repo'],
    [join(dir, 'bare'), 'bare_repo'],
  ]) {
    assert.throws(() => addProject(store, path), { code });
  }
  git('init', '-b', 'main', 'repo');
  assert.throws(() => addProject(store, repo), { code: 'no_commits' });
  git(
    '-C',
    repo,
    '-c',
    'user.name=Fixture',
    '-c',
    'user.email=f@example.invalid',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '--allow-empty',
    '-m',
    'fixture',
  );
  git(
    '-C',
    repo,
    'remote',
    'add',
    'origin',
    'https://fixture:unpersisted@example.invalid/a?token=unpersisted',
  );
  git('-C', repo, 'config', 'branch.main.remote', 'origin');
  git('-C', repo, 'config', 'branch.main.merge', 'refs/heads/main');
  mkdirSync(join(repo, 'sub'));
  writeFileSync(join(repo, 'untracked'), 'original');
  git('-C', repo, 'worktree', 'add', '--detach', join(dir, 'wt'));
  store.db.exec(
    "CREATE TEMP TRIGGER interrupt_import BEFORE INSERT ON import_wizards BEGIN SELECT RAISE(ABORT,'fixture interruption'); END",
  );
  assert.throws(() => addProject(store, repo), /fixture interruption/);
  assert.equal(readAllProjectRows(store).length, 0);
  store.db.exec('DROP TRIGGER interrupt_import');
  const added = addProject(store, join(repo, 'sub'));
  assert.equal(added.root, repo);
  assert.equal(added.setup.branch, 'main');
  assert.equal(added.setup.remoteUrl, 'https://example.invalid/a');
  assert.equal(added.step, 'setup');
  for (const path of [repo, join(dir, 'wt')])
    assert.throws(() => addProject(store, path), {
      status: 409,
      code: 'already_added',
      details: { projectId: added.projectId },
    });
  assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM import_wizards').get()?.n, 1);
  const items = [
    {
      root: repo,
      gitCommonDir: join(repo, '.git'),
      name: 'repo',
      activity: 0,
      head: { unknown: true as const },
    },
  ];
  assert.equal(markImported(items, readAllProjectRows(store))[0].projectId, added.projectId);
  store.sql("UPDATE projects SET lifecycle='removed' WHERE id=?", added.projectId);
  assert.equal(markImported(items, readAllProjectRows(store))[0].imported, false);
  git('-C', repo, 'branch', 'other');
  assert.equal(addProject(store, repo).setup.ambiguous, true);
});

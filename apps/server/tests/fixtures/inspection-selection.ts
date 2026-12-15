import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import type { TestContext } from 'node:test';
import { hash } from '../../src/domain/hash.js';
import type {
  InspectionChoice,
  InspectionPlan,
  InspectionSelection,
  InspectionSelectionOptions,
} from '../../src/domain/types.js';
import { App } from '../../src/server/app.js';
import { Auth, provision } from '../../src/server/auth.js';
import type { InspectionView } from '../../src/server/types.js';
import { Store } from '../../src/store/store.js';
import { createNativeInspectionProvider } from '../../src/workflow/inspection.js';
import {
  materializeSelection,
  selectionOptions,
  selectionSnapshot,
} from '../../src/workspace/inspection-selection.js';
import { git } from '../../src/workspace/workspace.js';
import { confirmFixtureCheck } from '../support/confirmed-check.js';

// The supervised trial must pass on HEAD. The inspection can pass only if it
// sees the staged integer, one explicit extra, the executable and no other edits.
const command = [
  'if test -f .git; then test "$(cat value.txt)" = 1; else',
  'test "$(cat value.txt)" = 7 && test "$(cat chosen.txt)" = B6 &&',
  'test "$(cat keep.txt)" = original && test -x src/nested/tool &&',
  'test ! -e .git && test ! -e local.txt && test ! -e ignored.txt && test ! -e omitted.txt; fi',
].join(' ');

function contents(root: string, skipGit = false) {
  const files: unknown[] = [];
  function visit(path: string) {
    const file = join(root, path);
    const s = lstatSync(file);
    if (s.isDirectory()) {
      files.push([path, s.mode]);
      for (const child of readdirSync(file).sort()) {
        if (!path && skipGit && child === '.git') continue;
        visit(join(path, child));
      }
    } else
      files.push([
        path,
        s.mode,
        hash(s.isSymbolicLink() ? readlinkSync(file) : readFileSync(file)),
      ]);
  }
  visit('');
  return hash(JSON.stringify(files));
}

export function pick(
  menu: InspectionSelectionOptions,
  path: string,
  version: InspectionChoice['version'],
) {
  const item = menu.choices.find((x) => x.path === path && x.version === version);
  assert.ok(item, path + ' ' + version);
  return item;
}
export function selectionInput(
  menu: InspectionSelectionOptions,
  ...entries: InspectionChoice[]
): InspectionSelection {
  return {
    baseBranch: menu.branch,
    sourceBranch: menu.branch,
    workspace: { head: menu.head, entries },
  };
}

export function selectionFixture(t: TestContext) {
  for (const key of [
    'GIT_DIR',
    'GIT_COMMON_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ])
    assert.ok(!process.env[key], 'unexpected Git override ' + key);
  const parent = resolve('work/p0/inspection-selection');
  mkdirSync(parent, { recursive: true });
  const root = realpathSync(mkdtempSync(join(parent, 'case-')));
  const directory = join(root, 'service'),
    repo = join(root, 'source'),
    remote = join(root, 'receiver.git');
  const projectId = 'p';
  const env = {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
  };
  const beforeEnv = Object.keys(env).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  let store: Store;
  let app: App | undefined;
  t.after(async () => {
    try {
      await app?.finishBackgroundWork();
      store?.close();
    } finally {
      for (const [key, value] of beforeEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
  mkdirSync(join(repo, 'src/nested'), { recursive: true });
  const g = (...args: string[]) => git(repo, args);
  const write = (path: string, value: string | Buffer) => writeFileSync(join(repo, path), value);
  g('init', '-q', '-b', 'main');
  g('config', 'user.name', 'Selection fixture');
  g('config', 'user.email', 'selection@example.invalid');
  write('.gitignore', 'ignored.txt\ncache/\n');
  write('value.txt', '1\n');
  write('keep.txt', 'original\n');
  write('remove.txt', 'remove\n');
  write('old.txt', 'rename me\n');
  writeFileSync(join(repo, 'src/nested/tool'), 'tool\n', { mode: 0o755 });
  g('add', '-A');
  assert.ok(g('diff', '--cached', '--stat').includes('src/nested/tool'));
  assert.ok(g('diff', '--cached').includes('new file mode 100755'));
  g('commit', '-qm', 'test(inspection): seed a selection baseline');
  const head = g('rev-parse', 'HEAD');
  g('tag', 'baseline');
  g('branch', 'other');
  g('clone', '--quiet', '--no-hardlinks', '--bare', repo, remote);
  g('remote', 'add', 'origin', remote);
  g('fetch', '-q', 'origin');
  provision(directory, [{ id: 'owner', role: 'owner', projects: [projectId] }]);
  const owner = new Auth(directory).localOwner()!;
  store = new Store(join(directory, 'control.sqlite'));
  store.put('projects', projectId, {
    id: projectId,
    name: 'Selection fixture',
    repo,
    workflow: { developer: '', reviewers: [], checks: [], humanRequired: true },
  });
  store.sql(
    'UPDATE projects SET repo_path=?,git_common_dir=? WHERE id=?',
    repo,
    join(repo, '.git'),
    projectId,
  );
  function dirty() {
    write('value.txt', '7\n');
    write('omitted.txt', 'INDEX_ONLY');
    g('add', 'value.txt', 'omitted.txt');
    write('value.txt', '-2\n');
    write('keep.txt', 'WORKTREE_ONLY');
    write('chosen.txt', 'B6\n');
    write('local.txt', 'UNTRACKED_ONLY');
    write('ignored.txt', 'IGNORED_ONLY');
    writeFileSync(
      join(repo, '.git/hooks/post-index-change'),
      '#!/bin/sh\necho touched >> "$0.ran"\n',
      { mode: 0o755 },
    );
  }
  function observe() {
    const refs = (path: string) =>
      hash(
        git(path, [
          'for-each-ref',
          '--sort=refname',
          '--format=%(refname) %(objectname) %(symref)',
        ]) +
          '\n' +
          git(path, ['rev-parse', 'HEAD']),
      );
    return {
      worktree: contents(repo, true),
      index: hash(readFileSync(join(repo, '.git/index'))),
      refs: refs(repo),
      gitDirectory: contents(join(repo, '.git')),
      remote: contents(remote),
      remoteRefs: refs(remote),
      delivery: hash(
        JSON.stringify(
          [
            'tasks',
            'candidates',
            'attempts',
            'effects',
            'checks',
            'reviews',
            'merge_entries',
            'authorizations',
            'delivery_signals',
          ].map((name) => store.db.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all()),
        ),
      ),
    };
  }
  function unchanged(label: string) {
    const before = observe();
    return () => {
      const after = observe();
      t.diagnostic(
        label +
          ' before/after SHA-256 prefixes ' +
          Object.keys(before)
            .map((k) => {
              const key = k as keyof typeof before;
              return k + '=' + before[key].slice(0, 16) + '/' + after[key].slice(0, 16);
            })
            .join(' '),
      );
      assert.deepEqual(after, before, label);
      assert.ok(!readdirSync(directory).some((name) => name.startsWith('inspection-selection-')));
    };
  }
  function plan(input: InspectionSelection): InspectionPlan {
    return {
      ...selectionSnapshot(store, projectId, input),
      kind: 'selection',
      projectId,
      authors: {
        status: 'unknown',
        evidenceRef: null,
        excludedFamilies: [],
        excludedIntegrations: [],
      },
      review: null,
      offline: true,
      policyVersion: null,
      checkSetVersion: 1,
      checks: [],
      limitations: [],
    };
  }
  function empty() {
    return mkdtempSync(join(directory, 'private-'));
  }
  function copy(p: InspectionPlan) {
    const dest = empty();
    materializeSelection(store, p, dest);
    return dest;
  }
  async function open() {
    const drivers = () => assert.fail('workspace selection cannot launch a reviewer');
    app = new App(store, directory, drivers, {
      inspections: createNativeInspectionProvider(store, directory, drivers),
    });
    const web = (name: string, args: Record<string, unknown>) =>
      app!.dispatch(owner, name, { projectId, ...args }, 'command_center', 'selection-fixture');
    await confirmFixtureCheck(app, owner, projectId, command);
    web('git_settings_set', { pushRemote: 'origin', pushAfterMerge: true });
    const read = (inspectionId: string): InspectionView => web('inspection_get', { inspectionId });
    const cleaned = () => {
      const base = join(directory, 'inspections');
      assert.deepEqual(existsSync(base) ? readdirSync(base) : [], []);
    };
    return { app, web, read, cleaned };
  }
  return {
    directory,
    repo,
    root,
    g,
    write,
    head,
    store,
    projectId,
    dirty,
    unchanged,
    plan,
    copy,
    empty,
    open,
    options: () => selectionOptions(store, projectId),
  };
}

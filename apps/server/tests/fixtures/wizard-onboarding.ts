import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { TestContext } from 'node:test';
import { CheckSets } from '../../src/checks/sets.js';
import { CheckTrials } from '../../src/checks/trial.js';
import { DependencyCaches } from '../../src/checks/deps.js';
import type { WizardPreparation, WizardRequirement } from '../../src/domain/types.js';
import { ImportWizard, type WizardActor } from '../../src/projects/wizard.js';
import { Store } from '../../src/store/store.js';

export const actor: WizardActor = { by: 'local-owner', via: 'command_center', identity: 'user' };
export function requirement(view: WizardPreparation, kind: WizardRequirement['kind']) {
  const matches = view.requirements.filter((item) => item.kind === kind);
  assert.equal(matches.length, 1, kind);
  return matches[0];
}

export function onboarding(t: TestContext) {
  for (const key of [
    'GIT_DIR',
    'GIT_COMMON_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ])
    assert.ok(!process.env[key], 'unexpected Git override ' + key);
  const parent = resolve('work/p0/wizard-onboarding');
  mkdirSync(parent, { recursive: true });
  const root = realpathSync(mkdtempSync(join(parent, 'case-')));
  const repo = join(root, 'source'),
    directory = join(root, 'service');
  const env = {
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: '',
    GIT_CEILING_DIRECTORIES: root,
  };
  const old = Object.keys(env).map((k) => [k, process.env[k]] as const);
  Object.assign(process.env, env);
  const forbidden: string[] = [],
    runs: string[] = [];
  const deny = (action: string): never => {
    forbidden.push(action);
    throw new Error('unauthorized ' + action);
  };
  let store: Store;
  t.after(() => {
    try {
      store?.close();
      assert.deepEqual(forbidden, []);
      assert.ok(!existsSync(join(repo, 'unexpected-command')));
      assert.ok(!existsSync(join(directory, 'tokens')));
    } finally {
      for (const [k, v] of old) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      rmSync(root, { recursive: true, force: true });
    }
  });
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync('/usr/bin/git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim();
  const write = (path: string, contents: string) => writeFileSync(join(repo, path), contents);
  function commit() {
    git('add', '-A');
    assert.ok(git('diff', '--cached', '--stat'));
    assert.ok(git('diff', '--cached'));
    git('commit', '-qm', 'test(wizard): record isolated fixture inputs');
    return git('rev-parse', 'HEAD');
  }
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'wizard@example.invalid');
  function seed() {
    write(
      'package.json',
      JSON.stringify({ name: 'fixture', scripts: { test: 'touch unexpected-command' } }),
    );
    write('README.md', 'This is not approved project knowledge.');
    return commit();
  }
  function open(legacyIssue?: (directory: string, projectId: string) => void) {
    store?.close();
    store = new Store(join(directory, 'control.sqlite'));
    const checks = new CheckSets(store);
    const trials = new CheckTrials(store, {
      run: async (input) => {
        runs.push(input.argv[2]);
        return {
          failureClass: null,
          infraReason: null,
          exitCode: 0,
          error: null,
          stdout: '',
          stderr: '',
          cleanup: { quiescent: true },
        };
      },
    });
    const wizard = new ImportWizard(store, {
      directory,
      checks,
      trials,
      caches: new DependencyCaches(store, directory, { runner: async () => deny('cache') }),
      discover: async () => deny('executable discovery'),
      certify: async () => deny('certification'),
      issueCredentials: legacyIssue ?? (() => deny('credentials')),
    });
    const changes = () => store.db.prepare('SELECT total_changes() AS n').get()!.n;
    return { store, wizard, checks, trials, changes };
  }
  return { root, repo, git, write, seed, commit, open, runs };
}

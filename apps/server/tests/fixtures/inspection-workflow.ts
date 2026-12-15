import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Registry } from '../../src/agents/registry.js';
import { hash } from '../../src/domain/hash.js';
import { REQUIRED_CAPABILITIES } from '../../src/domain/integration.js';
import type { InspectionPlan } from '../../src/domain/types.js';
import {
  inspectionWork,
  prepareInspection,
  queueInspection,
  readInspection,
} from '../../src/store/inspections.js';
import { createInspectionProvider } from '../../src/workflow/inspection.js';
import { git } from '../../src/workspace/workspace.js';
import { setup } from '../support/helpers.js';
import { ScriptedDriver, type Mode } from '../support/scenario.js';

export const selection = { baseBranch: 'main', sourceBranch: 'topic' };
export const sourceText = 'def add(a,b):\n    return a+b\ndef multiply(a,b):\n    return a*b\n';

export function inspectionFixture(t: TestContext, mode: Mode = 'normal', text = sourceText) {
  const h = setup();
  t.after(() => h.close());
  const repo = realpathSync(h.workspace);
  const run = (...args: string[]) =>
    git(
      repo,
      [
        '-c',
        'user.name=Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    );
  const write = (name: string, body: string | Buffer) => writeFileSync(join(repo, name), body);
  const commit = (message: string) => {
    run('add', '-A');
    run('commit', '-qm', message);
    return run('rev-parse', 'HEAD');
  };
  run('init', '-q', '-b', 'main');
  write('.gitignore', 'ignored.txt\n');
  write('calc.py', 'def add(a,b):\n    return a+b\n');
  const base = commit('initial');
  run('checkout', '-qb', 'topic');
  write('calc.py', text);
  const source = commit('multiply');
  h.store.put('projects', 'p', {
    id: 'p',
    repo,
    name: 'p',
    workflow: { developer: '', reviewers: ['reviewer'], checks: [], humanRequired: false },
  });
  h.store.sql(
    "UPDATE projects SET repo_path=?,git_common_dir=?,target_branch='main' WHERE id='p'",
    repo,
    join(repo, '.git'),
  );
  h.store.sql(
    "INSERT INTO check_sets(project_id,version,created_at,created_by,channel) VALUES('p',1,1,'a','command_center')",
  );
  function addCheck(id: string, command: string) {
    h.store.sql(
      `INSERT INTO check_set_items(project_id,version,id,use,command,resolved_command,source,required,report_format,timeout_ms)
      VALUES('p',1,?,'test',?,?,'user',0,'none',10000)`,
      id,
      command,
      command,
    );
  }
  addCheck(
    'test',
    'test -f calc.py && test ! -e .git && test ! -e ignored.txt && test ! -e other.txt',
  );
  const executable = join(h.dir, 'reviewer');
  writeFileSync(executable, '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const registry = new Registry(h.store);
  const config = registry.register({
    id: 'reviewer',
    version: '1',
    kind: 'claude',
    modelFamily: 'claude',
    declared: ['reviewer'],
    environment: 'builtin',
    command: [executable],
  });
  function certify() {
    for (const cap of REQUIRED_CAPABILITIES.reviewer)
      registry.observe(config.id, cap, 'pass', 'synthetic inspection fixture', {
        model: 'claude-fixture',
      });
  }
  const state = { unknown: false, launches: 0, prompts: [] as string[] };
  class Reviewer extends ScriptedDriver {
    override inspect(id: string) {
      return state.unknown ? 'unknown' : super.inspect(id);
    }
    override execute(e: Parameters<ScriptedDriver['execute']>[0]) {
      if (e.kind === 'launch') {
        state.launches++;
        state.prompts.push(String(e.payload.context));
      }
      return super.execute(e);
    }
  }
  const open = () =>
    createInspectionProvider(h.store, h.dir, (id) => {
      if (id !== config.id) throw new Error('unexpected reviewer');
      return new Reviewer(join(h.dir, 'scripted.sqlite'), config, mode);
    });
  const provider = open();
  const plan = () => provider.plan('p', selection);
  function enqueue(p: InspectionPlan = plan()) {
    const prepared = h.store.tx(() => prepareInspection(h.store, { id: 'a', generation: 1 }, p));
    const record = h.store.tx(() => queueInspection(h.store, prepared));
    return () => readInspection(h.store, record.inspectionId)!;
  }
  async function tickUntilSettled() {
    const deadline = Date.now() + 40_000;
    while (inspectionWork(h.store).some((w) => w.state === 'running')) {
      if (Date.now() > deadline) throw new Error('inspection did not settle');
      await delay(10);
      provider.advance(false, () => {
        throw new Error('unexpected admission');
      });
    }
  }
  function originals() {
    return {
      index: hash(readFileSync(join(repo, '.git', 'index'))),
      head: run('rev-parse', 'HEAD'),
      refs: run('show-ref'),
      files: readdirSync(repo)
        .filter((name) => name !== '.git')
        .sort()
        .map((name) => [name, hash(readFileSync(join(repo, name)))]),
    };
  }
  function copies() {
    const parent = join(h.dir, 'inspections');
    return existsSync(parent) ? readdirSync(parent) : [];
  }
  return {
    h,
    repo,
    write,
    run,
    commit,
    base,
    source,
    originals,
    open,
    plan,
    provider,
    enqueue,
    registry,
    certify,
    state,
    addCheck,
    copies,
    tickUntilSettled,
  };
}

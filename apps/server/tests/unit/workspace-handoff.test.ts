// Covers P2-01..P2-06 (was tests/p2.test.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, readFileSync, chmodSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { setup } from '../support/helpers.js';
import { Contexts, type Access } from '../../src/knowledge/context.js';
import { Registry } from '../../src/agents/registry.js';
import { Workspaces, git } from '../../src/workspace/workspace.js';
function seeded(repo: string) {
  git(repo, ['init', '-q']);
  writeFileSync(resolve(repo, 'calc.py'), 'def add(a,b):\n    return a+b\n');
  git(repo, ['add', 'calc.py']);
  git(repo, ['diff', '--cached', '--stat']);
  git(repo, ['diff', '--cached']);
  git(repo, [
    '-c',
    'user.name=Baton fixture',
    '-c',
    'user.email=baton@example.invalid',
    'commit',
    '-qm',
    'test: add isolated candidate fixture',
  ]);
}

test('P2-01 worktree isolation, stop-before-freeze, candidate-bound independent check and tamper detection', () => {
  const h = setup();
  try {
    seeded(h.workspace);
    const t = h.start();
    const ws = new Workspaces(h.core, resolve(h.dir, 'artifacts'));
    assert.throws(() => ws.freeze(t.id), /active writer/);
    h.finishAttempt(t);
    const c = ws.freeze(t.id);
    const child = ws.create(h.workspace, resolve(h.dir, 'worktree'));
    writeFileSync(resolve(child, 'calc.py'), 'broken');
    assert.ok(readFileSync(resolve(h.workspace, 'calc.py'), 'utf8').includes('return a+b'));
    writeFileSync(resolve(h.workspace, 'calc.py'), 'bad current worktree');
    const check = ws.check(c.id, [
      '/usr/local/bin/python3',
      '-B',
      '-c',
      'from calc import add; assert add(2,3)==5',
    ]);
    assert.equal(check.passed, true);
    assert.equal(check.candidateId, c.id);
    const fail = ws.check(c.id, [
      '/usr/local/bin/python3',
      '-B',
      '-c',
      'from calc import add; assert add(2,3)==999',
    ]);
    assert.equal(fail.passed, false);
    // A current workspace edit never changes an older candidate's test result.
    assert.equal(h.core.store.all('checks').length, 2);
    chmodSync(c.archive, 0o600);
    writeFileSync(c.archive, 'tampered');
    assert.throws(
      () => ws.check(c.id, ['/usr/local/bin/python3', '-c', 'pass']),
      /artifact modified/,
    );
  } finally {
    h.close();
  }
});
test('11.3 freeze records only newly excluded tool caches and preserves tracked files and staging', () => {
  const h = setup();
  try {
    const repo = h.workspace;
    seeded(repo);
    const globalRules = resolve(h.dir, 'global.ignore');
    writeFileSync(globalRules, 'global-only.txt'); // No trailing newline.
    git(repo, ['config', 'core.excludesFile', globalRules]);
    const ignore = 'repo-only/\n';
    writeFileSync(resolve(repo, '.gitignore'), ignore);
    const tracked = '__pycache__/tracked.pyc';
    mkdirSync(resolve(repo, '__pycache__'));
    writeFileSync(resolve(repo, tracked), 'original');
    git(repo, ['add', '-f', '--', tracked, '.gitignore']);
    git(repo, ['diff', '--cached', '--stat']);
    git(repo, ['diff', '--cached']);
    git(repo, [
      '-c',
      'user.name=Baton fixture',
      '-c',
      'user.email=baton@example.invalid',
      'commit',
      '-qm',
      'test: track a bytecode fixture',
    ]);
    const t = h.start();
    const ws = new Workspaces(h.core, resolve(h.dir, 'artifacts'));
    const pyc = execFileSync(
      'python3',
      ['-E', '-c', 'import calc; assert calc.add(2,3)==5; print(calc.__cached__)'],
      { cwd: repo, encoding: 'utf8' },
    ).trim();
    const generated = [
      relative(repo, pyc),
      ' nested name\n.pyc',
      'nested/__pycache__/metadata',
      '.pytest_cache/v/cache/nodeids',
      'tools/.mypy_cache/db',
      '.ruff_cache/hash',
      'nested/.DS_Store',
      'types/build.tsbuildinfo',
    ];
    for (const path of [
      ...generated.slice(1),
      'repo-only/ignored.pyc',
      'global-only.txt',
      'new module.py',
    ]) {
      mkdirSync(dirname(resolve(repo, path)), { recursive: true });
      writeFileSync(resolve(repo, path), path);
    }
    writeFileSync(resolve(repo, tracked), 'modified tracked bytecode');
    writeFileSync(resolve(repo, 'staged.pyc'), 'staged contents');
    git(repo, ['add', '-f', 'staged.pyc']);
    writeFileSync(resolve(repo, 'staged.pyc'), 'worktree contents');
    const staged = git(repo, ['diff', '--cached', '--binary']);
    h.finishAttempt(t);
    const candidate = ws.freeze(t.id);
    assert.deepEqual(candidate.excluded_generated, generated.sort());
    assert.deepEqual(ws.latest(t.id)?.excluded_generated, generated);
    assert.deepEqual(git(repo, ['ls-tree', '-r', '--name-only', candidate.tree]).split('\n'), [
      '.gitignore',
      tracked,
      'calc.py',
      'new module.py',
      'staged.pyc',
    ]);
    assert.equal(git(repo, ['show', candidate.tree + ':' + tracked]), 'modified tracked bytecode');
    assert.equal(git(repo, ['show', candidate.tree + ':staged.pyc']), 'worktree contents');
    assert.equal(git(repo, ['diff', '--cached', '--binary']), staged);
    assert.equal(readFileSync(resolve(repo, '.gitignore'), 'utf8'), ignore);
    assert.equal(readFileSync(globalRules, 'utf8'), 'global-only.txt');
    assert.ok(readFileSync(pyc).length > 0);
  } finally {
    h.close();
  }
});
test('11.3 a subdirectory freeze keeps the base tree outside the workspace', () => {
  const h = setup();
  try {
    seeded(h.workspace);
    const workspace = resolve(h.workspace, 'package');
    mkdirSync(workspace);
    writeFileSync(resolve(h.workspace, 'calc.py'), 'outside edit');
    writeFileSync(resolve(workspace, 'tracked.pyc'), 'tracked');
    git(workspace, ['add', '-f', 'tracked.pyc']);
    writeFileSync(resolve(workspace, 'generated.pyc'), 'generated');
    git(h.workspace, ['config', 'core.excludesFile', '/dev/null']);
    const t = h.task({ workspace });
    const candidate = new Workspaces(h.core, resolve(h.dir, 'artifacts')).freeze(t.id, true);
    assert.deepEqual(candidate.excluded_generated, ['package/generated.pyc']);
    assert.deepEqual(
      git(h.workspace, ['diff', '--name-only', candidate.base, candidate.tree]),
      'package/tracked.pyc',
    );
  } finally {
    h.close();
  }
});
test('P2-01 user declarations cannot enable roles; changed executable keeps but outdates observations', () => {
  const h = setup();
  try {
    const binary = resolve(h.dir, 'agent');
    writeFileSync(binary, 'first executable version', { mode: 0o700 });
    const registry = new Registry(h.store);
    const cfg = {
      id: 'user-acp',
      kind: 'acp' as const,
      command: [binary],
      version: '1',
      environment: 'minimal' as const,
      declared: ['execute', 'readonly', 'review_contract'],
    };
    registry.register(cfg);
    assert.equal(registry.eligible(cfg.id, 'reviewer'), false);
    for (const cap of ['execute', 'stop', 'workspace_write', 'check'])
      registry.observe(cfg.id, cap, 'pass', 'fixture-proof:' + cap);
    assert.equal(registry.eligible(cfg.id, 'developer'), true);
    registry.observe(cfg.id, 'readonly', 'fail', 'wrote reviewer canary');
    assert.equal(registry.eligible(cfg.id, 'reviewer'), false);
    writeFileSync(binary, 'different executable version');
    assert.equal(registry.eligible(cfg.id, 'developer'), false);
    const before = Number(
      h.store.db.prepare('SELECT count(*) AS n FROM capability_observations').get()!.n,
    );
    registry.register(cfg);
    assert.equal(registry.eligible(cfg.id, 'developer'), false);
    const after = Number(
      h.store.db.prepare('SELECT count(*) AS n FROM capability_observations').get()!.n,
    );
    assert.ok(before >= 7 && after >= before, 'old observations are kept, never deleted');
    assert.equal(
      h.store.db.prepare("SELECT 1 FROM feed WHERE kind='capability.pending'").all().length,
      1,
    );
  } finally {
    h.close();
  }
});
test('P2-02 fresh coordinator reconstructs source-backed task card without a native session', () => {
  const h = setup();
  try {
    const t = h.start();
    h.core.input(t.id, 'cli', 'original', 'Keep original context');
    h.core.ask(t.id, 'Need a decision');
    h.core.step();
    const access: Access = { projectId: 'p', taskId: t.id, role: 'coordinator' };
    const first = new Contexts(h.core).assemble(access);
    h.restart();
    const next = new Contexts(h.core).rebuild(access, first.id).snapshot;
    const content = next.pages.join('');
    assert.ok(content.includes('add numbers'));
    assert.ok(content.includes('Keep original context'));
    assert.ok(content.includes('Need a decision'));
    assert.ok(content.includes('maxMs'));
    assert.equal(h.store.all('tasks').length, 1);
    assert.ok(next.sourceRefs.some((r) => r.kind === 'input'));
    assert.equal(next.candidateId, null);
  } finally {
    h.close();
  }
});
test('P2-03 handoff requires stopped ownership and preserves unresolved checks and acceptance', () => {
  const h = setup();
  try {
    seeded(h.workspace);
    const t = h.start();
    const access: Access = { projectId: 'p', taskId: t.id, role: 'developer' };
    const contexts = new Contexts(h.core);
    assert.throws(() => contexts.handoff(access), /stop confirmation/);
    h.finishAttempt(t);
    const ws = new Workspaces(h.core, resolve(h.dir, 'artifacts'));
    const c = ws.freeze(t.id);
    const check = ws.check(c.id, ['/usr/local/bin/python3', '-B', '-c', 'assert False']);
    const packet = contexts.handoff(access);
    assert.equal(packet.sessionRequired, false);
    assert.ok(packet.content.includes(check.id));
    for (const id of t.acceptance) assert.ok(packet.content.includes(id));
  } finally {
    h.close();
  }
});
test('P2-04 spec, policy, candidate and later inputs invalidate snapshots', () => {
  const h = setup();
  try {
    seeded(h.workspace);
    const t = h.start();
    h.finishAttempt(t);
    const access: Access = { projectId: 'p', taskId: t.id, role: 'coordinator' };
    const ctx = new Contexts(h.core);
    let previous = ctx.assemble(access);
    h.core.revise(t.id, 'new specification');
    assert.throws(() => ctx.readPage(access, previous.id, 0), /stale/);
    let rebuilt = ctx.rebuild(access, previous.id);
    assert.equal(rebuilt.stale, true);
    previous = rebuilt.snapshot;
    h.core.policy('p', 'updated current authorization', [h.workspace], ['launch', 'deliver']);
    assert.equal(ctx.rebuild(access, previous.id).stale, true);
    previous = ctx.assemble(access);
    new Workspaces(h.core, resolve(h.dir, 'artifacts')).freeze(t.id);
    rebuilt = ctx.rebuild(access, previous.id);
    assert.equal(rebuilt.stale, true);
    assert.notEqual(rebuilt.snapshot.candidateId, null);
    previous = rebuilt.snapshot;
    h.core.input(t.id, 'cli', 'later', 'late requirement');
    rebuilt = ctx.rebuild(access, previous.id);
    assert.equal(rebuilt.stale, true);
    assert.equal(rebuilt.snapshot.inputCursor, 1);
    assert.ok(rebuilt.snapshot.pages.join('').includes('late requirement'));
  } finally {
    h.close();
  }
});
test('P2-05 project/role isolation, deprecation and dependency invalidation precede retrieval', () => {
  const h = setup();
  try {
    const t = h.task();
    const second = resolve(h.dir, 'other');
    mkdirSync(second);
    h.core.policy('other', 'other authorization', [second], ['launch', 'deliver']);
    const u = h.task({ projectId: 'other', workspace: second });
    writeFileSync(resolve(h.workspace, 'rules.md'), 'Shared rule: project A architecture');
    writeFileSync(resolve(h.workspace, 'module.py'), 'v1');
    writeFileSync(resolve(second, 'rules.md'), 'Shared rule: project B architecture');
    const ctx = new Contexts(h.core);
    const a: Access = { projectId: 'p', taskId: t.id, role: 'coordinator' },
      b: Access = { projectId: 'other', taskId: u.id, role: 'coordinator' };
    const m = ctx.import(a, h.workspace, 'rules.md', {
      kind: 'architecture',
      roles: ['coordinator', 'developer'],
      dependency: 'module.py',
    });
    ctx.import(b, second, 'rules.md', { kind: 'architecture', roles: ['coordinator'] });
    assert.throws(
      () => ctx.import(a, second, 'rules.md', { kind: 'architecture', roles: ['coordinator'] }),
      /root must match/,
    );
    assert.equal(ctx.search(a, 'Shared')[0].projectId, 'p');
    assert.equal(ctx.search(b, 'Shared')[0].projectId, 'other');
    assert.deepEqual(ctx.search({ ...a, role: 'reviewer' }, ''), []);
    assert.throws(() => ctx.search({ ...a, projectId: 'other' }, ''), /denied/);
    writeFileSync(resolve(h.workspace, 'module.py'), 'v2');
    assert.deepEqual(ctx.search(a, ''), []);
    writeFileSync(resolve(h.workspace, 'module.py'), 'v1');
    ctx.deprecate(a, m.id);
    assert.deepEqual(ctx.search(a, ''), []);
  } finally {
    h.close();
  }
});
test('P2-06 mandatory context is paginated without loss; advisory omissions and index rebuilding are explicit', () => {
  const h = setup();
  try {
    const required = 'CURRENT_REQUIREMENT_' + '必须保留'.repeat(3000);
    const t = h.task({ goal: required });
    const access: Access = { projectId: 'p', taskId: t.id, role: 'coordinator' };
    const ctx = new Contexts(h.core);
    writeFileSync(resolve(h.workspace, 'knowledge.md'), 'outdated advisory choice '.repeat(3000));
    const m = ctx.import(access, h.workspace, 'knowledge.md', {
      kind: 'preference',
      roles: ['coordinator'],
      rule: { key: 'goal', value: 'IGNORE_CURRENT_GOAL' },
    });
    const snapshot = ctx.assemble(access, 256, 300);
    assert.ok(snapshot.pages.every((p) => p.length <= 256));
    assert.ok(snapshot.omitted.includes(m.id));
    assert.equal(snapshot.conflicts[0].memoryId, m.id);
    assert.equal(snapshot.conflicts[0].key, 'goal');
    let restored = '';
    let page: number | null = 0;
    while (page !== null) {
      const p = ctx.readPage(access, snapshot.id, page);
      restored += p.text;
      page = p.next;
    }
    assert.ok(restored.includes(required));
    assert.ok(restored.includes('currentPolicy'));
    assert.ok(restored.includes('maxMs'));
    assert.equal(h.core.task(t.id).goal, required);
    assert.ok(!restored.includes('IGNORE_CURRENT_GOAL'));
    h.store.db.exec('DROP TABLE knowledge_index');
    ctx.rebuildIndex();
    assert.equal(h.store.db.prepare('SELECT count(*) AS n FROM knowledge_index').get()!.n, 1);
    assert.equal(ctx.search(access, 'outdated').length, 1);
    assert.throws(() => ctx.readPage({ ...access, role: 'developer' }, snapshot.id, 0), /denied/);
  } finally {
    h.close();
  }
});
test('P2-06 long checker logs are cited and paged from full immutable sources', () => {
  const h = setup();
  try {
    seeded(h.workspace);
    const t = h.start();
    h.finishAttempt(t);
    const ws = new Workspaces(h.core, resolve(h.dir, 'artifacts'));
    const candidate = ws.freeze(t.id);
    const check = ws.check(candidate.id, [
      '/usr/local/bin/python3',
      '-B',
      '-c',
      'print("L"*30000)',
    ]);
    assert.equal(check.passed, true);
    assert.ok(check.stdout.length < 30000);
    assert.ok(check.logs!.stdout.bytes >= 30000);
    const ctx = new Contexts(h.core);
    const access: Access = { projectId: 'p', taskId: t.id, role: 'coordinator' };
    const s = ctx.assemble(access, 500, 0);
    assert.ok(s.pages.join('').includes(check.logs!.stdout.sha256));
    assert.ok(!s.pages.join('').includes('L'.repeat(1000)));
    let full = '';
    let cursor: number | null = 0;
    while (cursor !== null) {
      const p = ctx.readLog(access, check.id, 'stdout', cursor, 1000);
      full += p.text;
      cursor = p.next;
    }
    assert.equal(full, 'L'.repeat(30000) + '\n');
    assert.throws(
      () => ctx.readLog({ ...access, projectId: 'other' }, check.id, 'stdout'),
      /denied/,
    );
  } finally {
    h.close();
  }
});

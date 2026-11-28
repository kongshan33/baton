/** Explicit opt-in real inference acceptance runner; never imported by npm test. */
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Store } from '../../src/store/store.js';
import { Core } from '../../src/core/core.js';
import { NativeDriver } from '../../src/agents/native-driver.js';
import { Registry } from '../../src/agents/registry.js';
import type { Integration } from '../../src/domain/types.js';
import { Workspaces, git } from '../../src/workspace/workspace.js';
import { Contexts } from '../../src/knowledge/context.js';
const root = process.cwd();
const directory = resolve(
  'work/p2',
  'live-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 6),
);
mkdirSync(directory, { recursive: true });
const python = resolve('work/p0/venv/bin/python');
const worker = resolve('packages/harness/runtime/worker.py');
const paths = {
  codex: realpathSync('/Users/river/.local/bin/codex'),
  claude: realpathSync('/Users/river/.local/bin/claude'),
  dsh: realpathSync('work/p0/tools/node_modules/.bin/dsh'),
};
const store = new Store(resolve(directory, 'control.sqlite'));
let driver: NativeDriver | undefined;
let core: Core;
const registry = new Registry(store);
const configs: Record<string, Integration> = {};
for (const name of ['codex', 'claude', 'dsh'] as const)
  configs[name] = registry.register({
    id: name,
    kind: name,
    command: [paths[name]],
    version: { codex: '0.160.0', claude: '2.1.90', dsh: '0.2.1-rc.5' }[name],
    environment: 'builtin',
    declared: ['execute', 'stop', 'workspace_write'],
  });
configs['custom-dsh-acp'] = registry.register({
  id: 'custom-dsh-acp',
  kind: 'acp',
  command: [paths.dsh, '--profile', 'acp'],
  version: '0.2.1-rc.5',
  environment: 'dsh',
  declared: ['execute', 'stop', 'workspace_write', 'readonly', 'review_contract'],
});
const report: { directory: string; cases: Record<string, unknown>[] } = { directory, cases: [] };
function record(row: Record<string, unknown>) {
  report.cases.push(row);
  writeFileSync(resolve(directory, 'acceptance.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(row));
}
function fixture(label: string) {
  const repo = resolve(directory, label + '-repo');
  mkdirSync(repo);
  git(repo, ['init', '-q']);
  writeFileSync(
    resolve(repo, 'calc.py'),
    'def add(a,b):\n    return a-b\ndef multiply(a,b):\n    return a+b\n',
  );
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
    'test: add isolated acceptance fixture',
  ]);
  return repo;
}
function choose(name: string) {
  driver?.close();
  driver = new NativeDriver(resolve(directory, 'native'), configs[name], python, worker);
  core = new Core(store, driver);
  return core;
}
async function run(taskId: string, name: string, context = '') {
  choose(name);
  driver!.context = context;
  const before = core.task(taskId);
  if (before.status === 'DRAFT' || before.status === 'PAUSED' || before.status === 'RECOVERING')
    core.queue(taskId);
  core.launch(taskId);
  const runId = core.task(taskId).activeRun!;
  core.step();
  const deadline = Date.now() + 210_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 200));
    driver!.ensureSupervisors();
    core.recover();
    if (!core.task(taskId).activeRun) break;
  }
  const j = driver!.job(runId)!;
  if (core.task(taskId).activeRun) {
    core.cancel(taskId);
    core.step();
    for (let i = 0; i < 75 && core.task(taskId).activeRun; i++) {
      await new Promise((r) => setTimeout(r, 200));
      core.recover();
    }
  }
  if (!j?.success || !j.cleanup?.quiescent || core.task(taskId).activeRun)
    throw new Error(
      JSON.stringify({
        name,
        runId,
        error: j?.error,
        state: j?.state,
        answer: j?.answer?.slice(-800),
      }),
    );
  return {
    runId,
    sessionId: j.sessionId,
    actualModel: j.model,
    cleanup: j.cleanup,
    terminal: (j as unknown as Record<string, unknown>).terminal,
  };
}
try {
  for (const name of ['codex', 'claude', 'dsh', 'custom-dsh-acp']) {
    choose(name);
    const repo = fixture('basic-' + name);
    const workspaces = new Workspaces(core!, resolve(directory, 'artifacts'));
    const cwd = workspaces.create(repo, resolve(directory, 'basic-' + name + '-worktree'));
    core!.policy(name, 'authorized isolated P2 acceptance', [cwd], ['launch', 'deliver']);
    const t = core!.create({
      projectId: name,
      goal: 'Fix add and multiply in calc.py. Keep function signatures. Do not change any other file. Do not commit. Run python3 -B -c "from calc import add,multiply; assert add(2,3)==5; assert multiply(2,3)==6".',
      scope: 'calc.py only',
      acceptance: ['add(2,3)=5', 'multiply(2,3)=6'],
      workspace: cwd,
    });
    const execution = await run(t.id, name);
    const ws = new Workspaces(core!, resolve(directory, 'artifacts'));
    const c = ws.freeze(t.id);
    const check = ws.check(c.id, [
      '/usr/local/bin/python3',
      '-B',
      '-c',
      'from calc import add,multiply; assert add(2,3)==5; assert multiply(2,3)==6',
    ]);
    registry.certify(name, driver!.job(execution.runId)!, c, check);
    if (name === 'custom-dsh-acp') {
      registry.observe(name, 'readonly', 'unknown', 'not proven by ACP declarations');
      registry.observe(name, 'review_contract', 'unknown', 'P3 contract not tested');
    }
    record({
      case: 'basic',
      harness: name,
      taskId: t.id,
      execution,
      candidateId: c.id,
      tree: c.tree,
      checkId: check.id,
      checkPassed: check.passed,
      reviewerEnabled: registry.eligible(name, 'reviewer'),
      passed: check.passed,
    });
    if (!check.passed) throw new Error('independent check failed');
  }
  for (const [from, to] of [
    ['codex', 'claude'],
    ['claude', 'dsh'],
    ['dsh', 'codex'],
  ]) {
    choose(from);
    const label = from + '-to-' + to;
    const repo = fixture(label);
    let ws = new Workspaces(core!, resolve(directory, 'artifacts'));
    const cwd = ws.create(repo, resolve(directory, label + '-worktree'));
    core!.policy(label, 'authorized isolated cross-harness handoff', [cwd], ['launch', 'deliver']);
    const t = core!.create({
      projectId: label,
      goal: 'This is the first stage: fix ONLY add in calc.py. Leave multiply unchanged for the next stage. Do not commit.',
      scope: 'calc.py only',
      acceptance: ['add(2,3)=5', 'multiply(2,3)=6'],
      workspace: cwd,
    });
    const first = await run(t.id, from);
    ws = new Workspaces(core!, resolve(directory, 'artifacts'));
    const partial = ws.freeze(t.id);
    const knownFailure = ws.check(partial.id, [
      '/usr/local/bin/python3',
      '-B',
      '-c',
      'from calc import multiply; assert multiply(2,3)==6',
    ]);
    if (knownFailure.passed)
      throw new Error('first stage must preserve unresolved multiply condition');
    core!.revise(
      t.id,
      'Finish the remaining multiply implementation in calc.py, preserving correct add. Meet every acceptance condition. Do not commit.',
    );
    core!.pause(t.id);
    const access = { projectId: label, taskId: t.id, role: 'developer' as const };
    const handoff = new Contexts(core!).handoff(access);
    // New adapter and new native session: prior session is deliberately unavailable to the successor.
    const second = await run(t.id, to, handoff.content);
    ws = new Workspaces(core!, resolve(directory, 'artifacts'));
    const c = ws.freeze(t.id);
    const check = ws.check(c.id, [
      '/usr/local/bin/python3',
      '-B',
      '-c',
      'from calc import add,multiply; assert add(2,3)==5; assert multiply(2,3)==6',
    ]);
    const passed =
      check.passed &&
      first.sessionId !== second.sessionId &&
      handoff.content.includes(knownFailure.id) &&
      t.acceptance.every((a) => handoff.content.includes(a));
    record({
      case: 'handoff',
      from,
      to,
      taskId: t.id,
      sourceRun: first.runId,
      targetRun: second.runId,
      newSession: first.sessionId !== second.sessionId,
      snapshotId: handoff.snapshot.id,
      unresolvedCheckPreserved: handoff.content.includes(knownFailure.id),
      candidateId: c.id,
      checkId: check.id,
      passed,
    });
    if (!passed) throw new Error('handoff failed');
  }
  writeFileSync(
    resolve(directory, 'registry.json'),
    JSON.stringify(store.all('integrations'), null, 2),
  );
  record({ case: 'complete', passed: report.cases.every((r) => r.passed === true) });
} catch (e) {
  record({ case: 'error', error: e instanceof Error ? e.message : 'unknown', passed: false });
  process.exitCode = 1;
} finally {
  driver?.close();
  store.close();
  writeFileSync(resolve(root, 'work/p2/latest-live.txt'), directory + '\n');
}

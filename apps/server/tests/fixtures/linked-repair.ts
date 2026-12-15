import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Registry } from '../../src/agents/registry.js';
import { hash } from '../../src/domain/hash.js';
import { REQUIRED_CAPABILITIES } from '../../src/domain/integration.js';
import type {
  InspectionEvidence,
  InspectionRecord,
  LinkedRepairInput,
  Task,
} from '../../src/domain/types.js';
import { App } from '../../src/server/app.js';
import { Auth, provision } from '../../src/server/auth.js';
import {
  claimInspection,
  inspectionWork,
  queueInspection,
  readInspection,
  settleInspection,
} from '../../src/store/inspections.js';
import { Store } from '../../src/store/store.js';
import { createLinkedRepair } from '../../src/workflow/linked-repair.js';
import { git } from '../../src/workspace/workspace.js';
import { start } from '../acceptance/trusted-delivery.js';
import { allGreen, prepare } from './inspection.js';
import { directFailure, reportedFailure } from './inspection-repair.js';

const root = 'work/p0/linked-repair';
const { projectId } = prepare;

function requireIsolatedGit() {
  for (const key of [
    'GIT_DIR',
    'GIT_COMMON_DIR',
    'GIT_WORK_TREE',
    'GIT_INDEX_FILE',
    'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  ])
    assert.ok(!process.env[key], 'unexpected Git override: ' + key);
}

export function repairInput(record: InspectionRecord): LinkedRepairInput {
  return {
    ...(record.reportVersion ? reportedFailure : directFailure),
    projectId: record.projectId,
    sourceInspectionId: record.inspectionId,
    snapshotDigest: record.snapshotDigest,
    version: record.version,
    reportVersion: record.reportVersion,
  };
}

// Obtain the squash, candidate, launch and stopped writer from the delivery controller.
// Only the harnesses are scripted. No author assertion is supplied to the inspection.
export async function deliveredSource(t: TestContext) {
  requireIsolatedGit();
  const f = await start(t, undefined, root, { floor: 'L3' });
  const { result, original, request } = await f.merge();
  assert.equal(result.state, 'merged');
  assert.equal(result.pre_merge_base, original.base);
  assert.equal(result.merged_revision, f.head());
  assert.ok(original.writerRunId);
  const repo = realpathSync(f.repo);
  f.store.sql(
    'UPDATE projects SET repo_path=?,git_common_dir=? WHERE id=?',
    repo,
    join(repo, '.git'),
    projectId,
  );
  f.g(['branch', 'repair-base', original.base]);
  f.g(['branch', 'repair-topic', f.head()]);
  f.rpc('target_branch_set', { projectId, branch: 'repair-base' });
  provision(f.dir, [{ id: 'owner', role: 'owner', projects: [projectId] }]);
  const owner = new Auth(f.dir).localOwner()!;
  const web = (method: string, args: Record<string, unknown>) =>
    f.app.dispatch(owner, method, args, 'command_center', 'owner-session');
  const receipt = web('inspection_prepare', {
    ...prepare,
    baseBranch: 'repair-base',
    sourceBranch: 'repair-topic',
  });
  const record = readInspection(f.store, receipt.inspectionId)!;
  assert.equal(record.plan?.source.commit, result.merged_revision);
  assert.equal(record.plan?.base.commit, original.base);
  assert.equal(record.plan?.authors.status, 'verified');
  assert.ok(record.plan.authors.evidenceRef);
  assert.ok(record.plan.authors.excludedIntegrations.includes('author'));
  assert.ok(record.plan.authors.excludedFamilies.includes('gpt'));
  const input: LinkedRepairInput = {
    ...repairInput(record),
    goal: 'Keep products within the configured cap',
    failure: 'multiply(3,3) returns 9 above CAP=6',
    additionalPaths: ['limits.py'],
    acceptance: ['multiply(3,3) must respect the configured cap'],
  };
  return { f, web, owner, record, input, original, request };
}

// Smaller fault-injection cases use real Git trees with synthetic prior service receipts.
// All receipts still go through inspectionAuthors, including aliases and the second writer.
export function repairFixture(t: TestContext) {
  requireIsolatedGit();
  const parent = resolve(root);
  mkdirSync(parent, { recursive: true });
  const directory = realpathSync(mkdtempSync(join(parent, 'case-')));
  const repo = join(directory, 'repo');
  mkdirSync(repo);
  const open = () => new Store(join(directory, 'control.sqlite'));
  let store = open();
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const g = (...args: string[]) =>
    git(repo, args, {
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_ALLOW_PROTOCOL: 'file',
    });
  g('init', '-q', '-b', 'main');
  g('config', 'user.name', 'Fixture');
  g('config', 'user.email', 'fixture@example.invalid');
  function commit(subject: string) {
    assert.ok(g('diff', '--cached', '--stat'));
    assert.ok(g('diff', '--cached'));
    g('commit', '-qm', subject);
    return g('rev-parse', 'HEAD');
  }
  mkdirSync(join(repo, 'src'));
  writeFileSync(join(repo, 'src/legacy.py'), 'def legacy(): return 1\n');
  g('add', 'src/legacy.py');
  const base = commit('test(repair): prepare the comparison base');
  g('switch', '-qc', 'topic');
  g('mv', 'src/legacy.py', 'src/current.py');
  writeFileSync(join(repo, 'calc.py'), 'def add(a,b): return b-a\n');
  g('add', 'calc.py');
  const head = commit('test(repair): rename a module and add a failing calculation');
  g('switch', '-q', 'main');
  store.put('projects', projectId, {
    id: projectId,
    name: 'Repair',
    repo,
    workflow: { developer: 'writer', reviewers: ['reader'], checks: [], humanRequired: false },
  });
  store.sql(
    "UPDATE projects SET repo_path=?,git_common_dir=?,target_branch='main' WHERE id=?",
    repo,
    join(repo, '.git'),
    projectId,
  );
  store.sql(
    "INSERT INTO check_sets(project_id,version,created_at,created_by,channel) VALUES('p',1,1,'owner','command_center')",
  );
  store.sql(
    "INSERT INTO check_set_items(project_id,version,id,use,command,resolved_command,source,required,report_format,timeout_ms) VALUES('p',1,'test','test','false','false','user',0,'none',10000)",
  );
  const app = () =>
    new App(store, directory, () => assert.fail('draft creation cannot start an agent'));
  let service = app();
  const prior = service.contracts.submitDraft({
    projectId,
    manual: true,
    inputId: 'prior',
    goal: 'Add a calculation',
  });
  const taskId = prior.id,
    specVersion = prior.specVersion;
  store.put('tasks', taskId, { ...prior, status: 'DONE' });
  const registry = new Registry(store);
  for (const [id, kind, model, role] of [
    ['writer', 'codex', 'gpt-fixture', 'developer'],
    ['qa', 'claude', 'claude-fixture', 'qa_author'],
    ['alias', 'codex', 'gpt-fixture', null],
  ] as const) {
    const config = registry.register({
      id,
      kind,
      version: 'fixture-1',
      command: [kind === 'codex' ? '/bin/echo' : '/bin/cat'],
      declared: [],
      environment: 'builtin',
    });
    if (!role) continue;
    const runId = 'run-' + id;
    store.put('attempts', runId, {
      taskId,
      runId,
      specVersion,
      status: 'stopped',
      sessionId: 'session-' + id,
      driver: { name: id, version: config.version, model, provider: 'fixture' },
    });
    store.put('effects', 'launch-' + id, {
      kind: 'launch',
      taskId,
      runId,
      specVersion,
      status: 'done',
      payload: { execution: { role }, driverConfig: config },
    });
  }
  store.put('candidates', 'prior-candidate', {
    id: 'prior-candidate',
    taskId,
    projectId,
    specVersion,
    writerRunId: 'run-writer',
    base,
    tree: g('rev-parse', 'topic^{tree}'),
    purpose: 'implementation',
  });
  store.sql(
    "INSERT INTO merge_entries(id,project_id,task_id,candidate_id,position,state,idempotency_key,target_branch,pre_merge_base,merged_revision,squash_revision,check_set_version,created_at,updated_at) VALUES('prior-merge','p',?,'prior-candidate',1,'merged','prior','topic',?,?,?,1,1,1)",
    taskId,
    base,
    head,
    head,
  );
  const reader = registry.register({
    id: 'reader',
    kind: 'acp',
    command: [process.execPath],
    version: 'fixture-1',
    modelFamily: 'gemini',
    declared: [],
    environment: 'builtin',
  });
  for (const capability of REQUIRED_CAPABILITIES.reviewer)
    registry.observe(reader.id, capability, 'pass', 'synthetic repair fixture', {
      model: 'gemini-fixture',
    });
  provision(directory, [{ id: 'owner', role: 'owner', projects: [projectId] }]);
  const owner = new Auth(directory).localOwner()!;
  function preview(key = 'preview') {
    const receipt = service.dispatch(
      owner,
      'inspection_prepare',
      { ...prepare, idempotencyKey: key },
      'command_center',
      'fixture',
    );
    return readInspection(store, receipt.inspectionId)!;
  }
  const initial = preview();
  assert.equal(initial.plan?.review?.fingerprint, reader.fingerprint);
  function report(
    evidence: InspectionEvidence = {
      ...allGreen,
      checks: [
        {
          id: 'test',
          outcome: 'failed',
          reason: 'negative addition',
          evidenceRef: 'fixture:failed',
        },
      ],
    },
  ) {
    store.tx(() => queueInspection(store, initial));
    const [{ ticket }] = inspectionWork(store);
    claimInspection(store, ticket, () => 'ready');
    return settleInspection(store, { ...ticket, quiescent: true, outcome: 'reported', evidence });
  }
  function draft(input: LinkedRepairInput, scopePaths: string[]) {
    return service.contracts.submitDraft({
      projectId,
      manual: true,
      sourceId: 'fixture-repair-' + input.sourceInspectionId,
      inputId: input.inputId,
      goal: input.goal,
      acceptance: input.acceptance,
      scopePaths,
    });
  }
  function create(
    record: InspectionRecord,
    input = repairInput(record),
    callback: (paths: string[]) => Task = (paths) => draft(input, paths),
  ) {
    return store.tx(() => createLinkedRepair(store, record, input, callback));
  }
  function originals() {
    return {
      refs: g('show-ref'),
      index: hash(readFileSync(join(repo, '.git/index'))),
      checkout: hash(readFileSync(join(repo, 'src/legacy.py'))),
    };
  }
  return {
    initial,
    preview,
    report,
    create,
    draft,
    g,
    base,
    head,
    originals,
    web: (method: string, args: Record<string, unknown>) =>
      service.dispatch(owner, method, args, 'command_center', 'fixture'),
    task: (id: string) => store.get<Task>('tasks', id)!,
    get store() {
      return store;
    },
    reopen() {
      store.close();
      store = open();
      service = app();
    },
  };
}

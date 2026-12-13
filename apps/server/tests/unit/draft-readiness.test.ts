import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { Registry } from '../../src/agents/registry.js';
import type { DraftStartFacts, DraftStartMode, Task } from '../../src/domain/types.js';
import { ContractBuilder, nextBlockingQuestion } from '../../src/workflow/contract.js';
import { Scheduler } from '../../src/workflow/scheduler.js';
import { draftExamples } from '../fixtures/draft-handoff.js';
import { setup } from '../support/helpers.js';

// No process, trial or Git command is executed. The RPC tests exercise actual project setup.
function fixture(t: TestContext) {
  const h = setup();
  t.after(() => h.close());
  const { store } = h;
  const registry = new Registry(store);
  const contracts = new ContractBuilder(store, h.dir);
  store.put('projects', 'p', { id: 'p', name: 'Example', repo: h.workspace });
  for (const [id, kind, command, caps] of [
    ['dev', 'codex', '/bin/sh', ['workspace_write', 'check']],
    ['reader', 'claude', '/bin/echo', ['readonly', 'review_contract']],
  ] as const) {
    registry.register({
      id,
      kind,
      command: [command],
      version: 'fixture',
      environment: 'builtin',
      declared: [],
    });
    for (const cap of ['execute', 'stop', ...caps]) registry.observe(id, cap, 'pass', 'synthetic');
  }
  store.tx(() => {
    store.sql(
      "INSERT INTO check_sets(project_id,version,created_at,created_by,channel) VALUES('p',1,1,'user','command_center')",
    );
    store.sql(`INSERT INTO check_trials(id,project_id,item_key,resolved_command_hash,timeout_ms,target_branch,target_revision,
      manifest_digest,result,cleanup_quiescent,duration_ms,created_at) VALUES('trial','p','unit','fixture',10000,'main','head','digest','pass',1,1,1)`);
    store.sql(`INSERT INTO check_set_items(project_id,version,id,use,command,resolved_command,source,required,report_format,timeout_ms,trial_id)
      VALUES('p',1,'unit','test','true','true','user',1,'none',10000,'trial')`);
  });
  const task = contracts.submitDraft({
    inputId: 'one',
    projectId: 'p',
    goal: 'Add',
    scopePaths: ['calc.py'],
    acceptance: ['Adds', 'Handles negatives'],
    fieldSource: 'imported',
  });
  const taskId = task.id;
  const facts: DraftStartFacts = { ...draftExamples.success.startFacts };
  const preview = (patch: Partial<DraftStartFacts> = {}) =>
    contracts.availability(taskId, { facts: { ...facts, ...patch } });
  const start = (mode: DraftStartMode = 'confirm') =>
    contracts.startDraft({
      taskId,
      mode,
      via: 'command_center',
      decidedBy: 'owner',
      extraGates: { facts },
    });
  const changes = () => store.db.prepare('SELECT total_changes() AS n').get()?.n;
  return { task, taskId, store, contracts, preview, start, changes, registry };
}

test('42.3.1 source references, decisions and estimates survive read-only preview', (t) => {
  const { store, taskId, contracts, preview, changes } = fixture(t);
  const a = contracts.addAssumption({ taskId, text: 'Keep current format' });
  contracts.updateDraftFields({ taskId, source: 'user', patch: { goal: 'Add two values' } });
  store.tx(() =>
    store.sql(
      `INSERT INTO decisions(id,task_id,kind,decided_by,via,spec_version,created_at,doc)
    VALUES('alt',?,'rejected_alternative','source','mcp',1,1,?)`,
      taskId,
      JSON.stringify({ option: 'Rewrite', reason: 'Too broad' }),
    ),
  );
  const before = changes();
  const { confirm, defaults, assessment } = preview();
  assert.equal(confirm.available, true);
  assert.equal(defaults.available, false);
  assert.deepEqual(preview().assessment, assessment);
  assert.equal(changes(), before);
  const { summary, readiness } = assessment!;
  assert.deepEqual(
    readiness.map((i) => i.gate),
    draftExamples.success.readiness.map((i) => i.gate),
  );
  assert.equal(readiness.find((i) => i.gate === 'qa')!.state, 'not_required');
  assert.equal(summary.find((r) => r.ref === 'goal')?.source, 'user');
  assert.equal(summary.find((r) => r.ref === 'scopePaths[0]')?.source, 'imported');
  assert.deepEqual(
    summary.filter((r) => r.field === 'acceptance').map((r) => r.text),
    ['Adds', 'Handles negatives'],
  );
  assert.equal(summary.find((r) => r.ref === a.id)?.source, 'defaulted');
  assert.equal(summary.find((r) => r.ref === 'alt')?.text, 'Rewrite · Too broad');
  assert.equal(summary.find((r) => r.field === 'checks')?.text, 'unit');
  for (const field of ['expectedFiles', 'excluded'])
    assert.equal(summary.find((r) => r.field === field)?.text, null);
  assert.equal(store.get<Task>('tasks', taskId)?.workspace, '');
});

test('42.3.1 project facts, approval and check proposals are separate from capacity', (t) => {
  const { store, taskId, preview, start } = fixture(t);
  for (const [patch, gate, state] of [
    [{ intent: 'inspect' }, 'draft', 'unavailable'],
    [{ active: false }, 'draft', 'unavailable'],
    [{ targetHead: null }, 'target', 'unknown'],
    [{ targetRef: null }, 'target', 'missing'],
    [{ missingIdentity: null }, 'identity', 'unknown'],
    [{ missingIdentity: ['user.email'] }, 'identity', 'missing'],
    [{ policyState: 'untrusted' }, 'policy', 'approval_required'],
    [{ policyState: 'unknown' }, 'policy', 'unknown'],
    [{ checkSetVersion: 2 }, 'checks', 'unknown'],
  ] as [Partial<DraftStartFacts>, string, string][]) {
    const result = preview(patch);
    const item = result.assessment!.readiness.find((i) => i.gate === gate)!;
    assert.equal(item.state, state);
    assert.deepEqual(item.blocks, ['confirm', 'defaults']);
    assert.equal(result.confirm.available, false);
  }
  assert.equal(preview().confirm.available, true);
  store.tx(() =>
    store.sql(`INSERT INTO check_set_proposals(id,project_id,base_version,trigger,target_revision,manifest_digest,detection,diff,state,created_at,updated_at)
    VALUES('new','p',1,'user_request','head','digest','{}','{}','open',1,1)`),
  );
  const check = preview().assessment!.readiness.find((i) => i.gate === 'checks')!;
  assert.equal(check.state, 'approval_required');
  assert.match(check.link!, /proposal=new/);
  assert.throws(() => start(), { status: 409, code: 'check_set_unconfirmed' });
  assert.equal(store.get<Task>('tasks', taskId)?.status, 'DRAFT');
});

test('42.3.3 a pending permission or wider write cannot be delegated or defaulted', (t) => {
  const { store, taskId, contracts, preview, start, changes } = fixture(t);
  const options = [
    { id: 'yes', text: 'Proceed', recommended: true },
    { id: 'no', text: 'Skip' },
  ];
  store.tx(() =>
    store.sql(
      `INSERT INTO open_questions(id,task_id,blocking,state,spec_version,created_at,doc)
    VALUES('permission',?,1,'open',1,1,?)`,
      taskId,
      JSON.stringify({ target: 'authorization', text: 'Allow it?', options, source: 'pushed' }),
    ),
  );
  const answer = (questionId: string, optionId: string) =>
    contracts.answerQuestion({
      taskId,
      questionId,
      optionId,
      via: 'command_center',
      decidedBy: 'owner',
    });
  const width = contracts.addOpenQuestion({
    taskId,
    blocking: true,
    affectsFields: ['scope'],
    prompt: 'Files?',
    options: [
      {
        id: 'both',
        label: 'Both',
        recommended: true,
        patch: { scopePaths: ['calc.py', 'more.py'] },
      },
      { id: 'keep', label: 'Keep' },
    ],
  });
  for (const [id, option] of [
    ['permission', 'no'],
    [width.id, 'keep'],
  ]) {
    const before = changes();
    const current = nextBlockingQuestion(contracts.listOpenQuestions(taskId))!;
    assert.equal(current.id, id);
    assert.deepEqual(current.fixedOptions, []);
    assert.equal(preview().confirm.available, false);
    assert.equal(preview().defaults.available, false);
    assert.throws(() => answer(id, 'coordinator_decides'), { code: 'explicit_answer_required' });
    assert.throws(() => start('defaults'), { code: 'draft_not_ready' });
    assert.equal(changes(), before);
    answer(id, option);
  }
  assert.deepEqual(start().task.scopePaths, ['calc.py']);
});

test('42.3.3 a behavioral recommendation records its source, only busy slots may queue', (t) => {
  const { taskId, store, contracts, preview, start, registry } = fixture(t);
  const q = contracts.addOpenQuestion({
    taskId,
    blocking: true,
    affectsFields: ['acceptance'],
    prompt: 'Which behavior?',
    options: [
      { id: 'stop', label: 'Stop playback', recommended: true },
      { id: 'resume', label: 'Resume playback' },
    ],
  });
  assert.deepEqual(preview().assessment!.readiness.find((i) => i.gate === 'contract')?.blocks, [
    'confirm',
  ]);
  assert.equal(preview().defaults.available, true);
  const reader = registry.get('reader');
  store.put('integrations', 'reader', { ...reader, quotaSnapshot: { state: 'limited' } });
  assert.equal(
    preview().assessment!.readiness.find((i) => i.gate === 'reviewer')?.code,
    'quota_limited',
  );
  assert.throws(() => start('defaults'), { code: 'draft_not_ready' });
  assert.equal(contracts.listOpenQuestions(taskId)[0].state, 'open');
  store.put('integrations', 'reader', reader);
  store.put('service_meta', 'certify-status:dev', { status: 'certifying' });
  const busy = preview();
  assert.equal(busy.assessment!.readiness.find((i) => i.gate === 'capacity')?.state, 'busy');
  assert.equal(busy.defaults.available, true);
  const queued = start('defaults');
  assert.deepEqual(queued.defaultedQuestionIds, [q.id]);
  assert.equal(queued.task.fieldSources?.acceptance, 'defaulted');
  assert.equal(queued.task.status, 'QUEUED');
  const scheduler = new Scheduler(store);
  assert.equal(scheduler.plan().skipped.find((s) => s.taskId === taskId)?.reason, 'no_slot');
  store.put('service_meta', 'certify-status:dev', { status: 'idle' });
  assert.equal(scheduler.allocation(queued.task)?.integrationId, 'dev');
  registry.observe('reader', 'review_contract', 'fail', 'revoked before dispatch');
  assert.equal(scheduler.allocation(queued.task), undefined);
  const refusal = scheduler.plan().skipped.find((s) => s.taskId === taskId)!;
  assert.equal(refusal.reason, 'no_eligible');
  assert.ok(
    refusal.decision?.candidates
      .find((c) => c.id === 'dev')
      ?.rejected.includes('no_independent_reviewer'),
  );
  assert.equal(store.all('effects').length, 0);
});

test('42.3.3 a pending or unconfirmed investigation prevents a manual fallback start', (t) => {
  const { store, taskId, task, preview, start } = fixture(t);
  store.put('tasks', taskId, { ...task, coordinatorStatus: { state: 'unavailable' } });
  store.sql(
    "INSERT INTO coordinator_runs(id,task_id,round,harness,harness_version,status,started_at) VALUES('probe',?,1,'fixture','1','running',1)",
    taskId,
  );
  assert.equal(preview().confirm.available, false);
  store.sql("UPDATE coordinator_runs SET status='kill_failed' WHERE id='probe'");
  assert.throws(() => start(), { code: 'draft_not_ready' });
  store.sql("UPDATE coordinator_runs SET status='unavailable',ended_at=2 WHERE id='probe'");
  assert.equal(start().task.status, 'QUEUED');
});

test('42.3.3 recheck QA before dispatch and verify the first review again before the second', (t) => {
  const { registry, store, taskId, contracts, preview, start } = fixture(t);
  registry.register({
    id: 'other',
    kind: 'acp',
    command: ['/bin/cat'],
    environment: 'builtin',
    version: 'fixture',
    declared: [],
  });
  for (const cap of ['execute', 'stop', 'readonly', 'review_contract'])
    registry.observe('other', cap, 'pass', 'synthetic');
  contracts.updateDraftFields({
    taskId,
    source: 'user',
    patch: { riskLevel: 'high', authorTestsEnabled: true, interfaceSignatures: ['add(a,b)'] },
  });
  assert.equal(preview().assessment!.readiness.find((i) => i.gate === 'qa')?.code, 'no_qa_author');
  registry.observe('dev', 'qa_write_scope', 'pass', 'synthetic');
  const { task } = start();
  const scheduler = new Scheduler(store);
  assert.equal(scheduler.allocation(task)?.integrationId, 'dev');
  registry.observe('dev', 'qa_write_scope', 'fail', 'lost QA certification');
  assert.equal(scheduler.allocation(task), undefined);
  registry.observe('dev', 'qa_write_scope', 'pass', 'restored');
  const lock = {
    qaRunId: 'qa',
    qaIntegrationId: 'dev',
    specVersion: task.specVersion,
    quiescentConfirmed: true,
  };
  const reviewTask = { ...task, phase: 'REVIEW', authorTestsLock: lock };
  store.put('tasks', taskId, reviewTask);
  store.put('effects', 'launch:qa', {
    kind: 'launch',
    taskId,
    specVersion: task.specVersion,
    runId: 'qa',
    status: 'done',
    payload: { execution: { role: 'qa_author' }, driverConfig: registry.get('dev') },
  });
  store.put('pipelines', taskId, {
    id: taskId,
    developer: 'dev',
    qaAuthor: 'dev',
    candidateId: 'c',
    firstReviewId: 'first',
    riskFloor: 'high',
    specVersion: task.specVersion,
    policyVersion: 1,
  });
  store.put('reviews', 'first', {
    id: 'first',
    taskId,
    integrationId: 'reader',
    fingerprint: registry.get('reader').fingerprint,
    candidateId: 'c',
    specVersion: task.specVersion,
    policyVersion: 1,
    inputSeq: task.inputSeq,
    model: 'claude',
    valid: true,
    independent: true,
    independenceLevel: 'L2',
    output: { verdict: 'pass' },
  });
  const current = () => scheduler.allocation(store.get<Task>('tasks', taskId)!);
  assert.equal(current()?.integrationId, 'other');
  registry.observe('reader', 'readonly', 'fail', 'revoked after first review');
  assert.equal(current(), undefined);
  registry.observe('reader', 'readonly', 'pass', 'restored');
  assert.equal(current()?.integrationId, 'other');
  registry.observe('dev', 'qa_write_scope', 'fail', 'revoked after tests were locked');
  assert.equal(current(), undefined);
});

test('42.3.3 malformed recommendations and sensitive targets require explicit answers', (t) => {
  const { contracts, taskId, store, preview, start } = fixture(t);
  const q = contracts.addOpenQuestion({
    taskId,
    blocking: true,
    prompt: 'Choose behavior',
    affectsFields: ['acceptance'],
    options: [
      { id: 'first', label: 'Apply' },
      { id: 'other', label: 'Keep', recommended: true },
    ],
  });
  for (const override of [
    { target: 'irreversible' },
    { prompt: '引入依赖并删除旧数据' },
    {
      options: [
        { ...q.options[0], recommended: 'false', patch: { scopePaths: ['**'] } },
        q.options[1],
      ],
    },
  ]) {
    store.sql(
      'UPDATE open_questions SET doc=? WHERE id=?',
      JSON.stringify({ ...q, ...override }),
      q.id,
    );
    assert.equal(preview().defaults.available, false);
    assert.throws(() => start('defaults'), { code: 'draft_not_ready' });
    assert.throws(
      () =>
        contracts.answerQuestion({
          taskId,
          questionId: q.id,
          optionId: 'coordinator_decides',
          decidedBy: 'owner',
          via: 'command_center',
        }),
      { code: 'explicit_answer_required' },
    );
  }
  assert.deepEqual(store.get<Task>('tasks', taskId)?.scopePaths, ['calc.py']);
});

test('42.3.1 a scope overlap is a non-reserving queue preview', (t) => {
  const { store, task, preview, changes } = fixture(t);
  store.put('tasks', 'holder', { ...task, id: 'holder', status: 'RUNNING' });
  const before = changes();
  const { confirm, assessment } = preview();
  const capacity = assessment!.readiness.find((i) => i.gate === 'capacity')!;
  assert.equal(confirm.available, true);
  assert.equal(capacity.state, 'busy');
  assert.equal(capacity.code, 'scope_overlap');
  assert.deepEqual(capacity.blocks, []);
  assert.equal(changes(), before);
});

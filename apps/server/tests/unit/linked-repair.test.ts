import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectGateFacts, evaluateGate } from '../../src/core/gate.js';
import { git } from '../../src/workspace/workspace.js';
import {
  Conflict,
  type InspectionRecord,
  type LinkedRepairInput,
  type LinkedRepairReceipt,
  type Task,
} from '../../src/domain/types.js';
import type { DraftView, InspectionView } from '../../src/server/types.js';
import {
  clearInspectionEvidence,
  prepareInspection,
  readInspection,
} from '../../src/store/inspections.js';
import type { Store } from '../../src/store/store.js';
import {
  assertLinkedRepair,
  createLinkedRepair,
  repairReason,
} from '../../src/workflow/linked-repair.js';
import { allGreen } from '../fixtures/inspection.js';
import { deliveredSource, repairFixture, repairInput } from '../fixtures/linked-repair.js';

function noDelivery(store: Store, id: string) {
  const count = (table: string, field: string) =>
    store.db.prepare('SELECT count(*) n FROM ' + table + ' WHERE ' + field + '=?').get(id)?.n;
  for (const table of [
    'decisions',
    'authorizations',
    'gate_check_results',
    'merge_entries',
    'ownership',
    'operations',
  ])
    assert.equal(count(table, 'task_id'), 0, table);
  for (const table of ['attempts', 'effects', 'candidates', 'checks', 'reviews', 'approvals'])
    assert.equal(count(table, "json_extract(doc,'$.taskId')"), 0, table);
  assert.equal(store.get('pipelines', id), undefined);
}

function blocked(f: ReturnType<typeof repairFixture>, record: InspectionRecord) {
  const before = f.store.all('tasks');
  assert.ok(repairReason(f.store, record));
  assert.throws(
    () =>
      f.create(record, repairInput(record), () =>
        assert.fail('invalid source reached draft creation'),
      ),
    Conflict,
  );
  assert.deepEqual(f.store.all('tasks'), before);
}

test('42.6.3 Web binds a recorded squash to one new authorization and rechecks the queued source', async (t) => {
  const { f, web, record, input, owner, original, request } = await deliveredSource(t);
  const { projectId } = record;
  const read: InspectionView = web('inspection_get', {
    projectId,
    inspectionId: record.inspectionId,
  });
  assert.equal(read.canRepair, true);
  assert.equal(read.canDeliver, false);
  const call = 'inspection_repair_draft';
  const count = f.store.all('tasks').length;
  for (const actor of [
    { ...owner, id: 'other' },
    { ...owner, generation: 1 },
    { ...owner, taskIds: [f.taskId] },
  ])
    assert.throws(() => f.app.dispatch(actor, call, { ...input }, 'command_center', 'fixture'), {
      status: 403,
    });
  assert.throws(() => f.app.dispatch(owner, call, { ...input }, 'command_center'), { status: 403 });
  assert.throws(() => f.app.dispatch(owner, call, { ...input }, 'cli'), { status: 403 });
  assert.equal(f.store.all('tasks').length, count);
  const receipt: LinkedRepairReceipt = web(call, { ...input });
  const { taskId } = receipt;
  assert.deepEqual(receipt, { projectId, taskId, duplicate: false });
  assert.notEqual(taskId, f.taskId);
  assert.deepEqual(web(call, { ...input }), { ...receipt, duplicate: true });
  assert.throws(() => web(call, { ...input, goal: 'Different goal' }), { status: 409 });
  assert.equal(f.store.all('tasks').length, count + 1);
  const draft: DraftView = web('draft_get', { taskId });
  assert.equal(draft.repairReason, null);
  assert.equal(draft.startFacts?.intent, 'repair');
  assert.equal(draft.task.status, 'DRAFT');
  assert.equal(draft.task.workspace, '');
  assert.deepEqual(draft.task.scopePaths, ['calc.py', 'limits.py']);
  assert.ok(draft.revision && draft.task.linkedRepair);
  const { repairDigest } = draft.task.linkedRepair;
  assert.deepEqual(draft.task.linkedRepair.authors, record.plan?.authors);
  assertLinkedRepair(f.store, draft.task, record);
  const params = {
    projectId,
    taskId,
    mode: 'confirm',
    expectedRevision: draft.revision,
    idempotencyKey: 'confirm',
  };
  const command = { ...params, intent: 'repair', repairDigest };
  const reject = (method: string, args: Record<string, unknown>) =>
    assert.throws(
      () => web(method, args),
      (error: { status?: number }) => [400, 403, 409].includes(error.status ?? 0),
      method,
    );
  reject('tasks_draft_start', params);
  reject('tasks_draft_start', { ...params, intent: 'repair' });
  reject('tasks_draft_start', { ...command, intent: 'complete' });
  reject('tasks_draft_start', { ...command, mode: 'defaults' });
  reject('tasks_draft_start', { ...command, repairDigest: record.snapshotDigest });
  reject('tasks_draft_start', { ...command, expectedRevision: '0'.repeat(64) });
  reject('tasks_start', { projectId, taskId });
  const edit = { projectId, taskId, expectedRevision: draft.revision, idempotencyKey: 'edit' };
  reject('draft_edit', { ...edit, patch: { scopePaths: ['limits.py'] } });
  reject('tasks_define', { ...edit, scope: 'limits.py', acceptance: ['Ignore original changes'] });
  // Replay the actual prior candidate and both versions with a fresh command key.
  reject('merge_enqueue', { ...request, taskId, idempotencyKey: 'reuse' });
  assert.equal(f.task(taskId).status, 'DRAFT');
  assert.deepEqual(f.task(taskId).scopePaths, ['calc.py', 'limits.py']);
  noDelivery(f.store, taskId);
  const accepted = web('tasks_draft_start', command);
  assert.equal(accepted.accepted, true);
  assert.equal(web('tasks_draft_start', command).duplicate, true);
  assert.equal(f.task(taskId).status, 'QUEUED');
  assertLinkedRepair(f.store, f.task(taskId), record);
  assert.equal(
    f.store.db.prepare('SELECT count(*) n FROM authorizations WHERE task_id=?').get(taskId)?.n,
    1,
  );
  assert.equal(
    f.app.contracts.listDecisions(taskId).filter((d) => d.kind === 'confirm_start').length,
    1,
  );
  assert.deepEqual(readInspection(f.store, record.inspectionId), record);
  const { branch, commit } = record.plan!.source;
  f.g(['update-ref', 'refs/heads/' + branch, original.base, commit]);
  assert.throws(() => assertLinkedRepair(f.store, f.task(taskId), record), Conflict);
  f.tick();
  await f.app.finishBackgroundWork();
  assert.equal(f.task(taskId).workspace, '');
  assert.equal(f.task(taskId).activeRun, null);
  assert.equal(f.store.get('pipelines', taskId), undefined);
  for (const table of ['attempts', 'candidates', 'checks', 'reviews'])
    assert.ok(!f.store.all<{ taskId: string }>(table).some((row) => row.taskId === taskId), table);
  assert.ok(
    !f.store
      .all<{ taskId: string; kind: string }>('effects')
      .some((row) => row.taskId === taskId && row.kind === 'launch'),
  );
  assert.equal(f.task(f.taskId).status, 'DONE');
  assert.deepEqual(readInspection(f.store, record.inspectionId), record);
});

test('42.6.3 direct evidence pins both rename ends, the full writer set and the contract across restart', (t) => {
  const f = repairFixture(t);
  const record = f.initial;
  const input = repairInput(record);
  const before = f.originals();
  assert.equal(repairReason(f.store, record), null);
  const receipt = f.create(record, input);
  const task = f.task(receipt.taskId);
  assert.equal(task.status, 'DRAFT');
  assert.equal(task.workspace, '');
  assert.deepEqual(task.scopePaths, [
    'calc.py',
    'src/current.py',
    'src/legacy.py',
    'tests/test_calc.py',
  ]);
  const link = task.linkedRepair!;
  assert.equal(link.sourceInspectionId, record.inspectionId);
  assert.equal(link.snapshotDigest, input.snapshotDigest);
  assert.deepEqual(link.files, record.plan!.files);
  assert.equal(link.reportVersion, null);
  assert.equal(link.failure, input.failure);
  assert.deepEqual(link.additionalPaths, input.additionalPaths);
  assert.deepEqual(link.authors.excludedIntegrations, ['alias', 'qa', 'writer']);
  assert.deepEqual(link.authors.excludedFamilies, ['claude', 'gpt']);
  assert.match(link.authors.evidenceRef!, /^author:[0-9a-f]{64}$/);
  assert.match(link.repairDigest, /^[0-9a-f]{64}$/);
  assertLinkedRepair(f.store, task, record);
  f.reopen();
  assert.deepEqual(
    f.create(record, input, () => assert.fail('duplicate created another draft')),
    { ...receipt, duplicate: true },
  );
  assertLinkedRepair(f.store, f.task(task.id), record);
  for (const patch of [
    { goal: 'Other' },
    { failure: 'Other' },
    { acceptance: ['different'] },
    { additionalPaths: [] },
  ])
    assert.throws(() => f.create(record, { ...input, ...patch }), Conflict);
  noDelivery(f.store, task.id);
  const second = f.preview('different-inspection');
  const other = f.create(second, { ...input, sourceInspectionId: second.inspectionId });
  assert.notEqual(other.taskId, task.id);
  assert.notEqual(f.task(other.taskId).linkedRepair?.repairDigest, link.repairDigest);
  assert.throws(() => assertLinkedRepair(f.store, task, second), Conflict);
  assert.deepEqual(f.originals(), before);
  assert.deepEqual(readInspection(f.store, record.inspectionId), record);
});

test('42.6.3 reported failure uses the sealed version and never transfers a check or review', (t) => {
  const f = repairFixture(t);
  const record = f.report();
  const input = repairInput(record);
  assert.equal(record.report?.conclusion, 'findings');
  assert.equal(repairReason(f.store, record), null);
  blocked(f, f.initial);
  for (const patch of [
    { reportVersion: null },
    { reportVersion: '0'.repeat(64) },
    { failure: 'caller supplied replacement' },
  ])
    assert.throws(() => f.create(record, { ...input, ...patch }), Conflict);
  const receipt: LinkedRepairReceipt = f.web('inspection_repair_draft', { ...input });
  const task = f.task(receipt.taskId);
  assert.equal(task.linkedRepair?.reportVersion, record.reportVersion);
  assert.match(task.linkedRepair!.failure, /test.*negative addition/);
  assertLinkedRepair(f.store, task, record);
  noDelivery(f.store, task.id);
  assert.deepEqual(readInspection(f.store, record.inspectionId), record);
  const edited = structuredClone(record);
  edited.report!.checks[0].reason = 'substituted';
  f.store.sql(
    'UPDATE inspections SET doc=? WHERE id=?',
    JSON.stringify(edited),
    edited.inspectionId,
  );
  blocked(f, edited);
  assert.throws(() => assertLinkedRepair(f.store, task, edited), Conflict);
  clearInspectionEvidence(f.store, record.inspectionId);
  const cleared = readInspection(f.store, record.inspectionId)!;
  blocked(f, cleared);
  assert.throws(() => assertLinkedRepair(f.store, task, cleared), Conflict);
});

test('42.6.3 a finding alone carries its location, impact and reproduction into a new draft', (t) => {
  const f = repairFixture(t);
  const record = f.report({
    ...allGreen,
    review: { ...allGreen.review, outcome: 'findings' },
    findings: [
      {
        path: 'calc.py',
        line: 1,
        summary: 'Wrong sign',
        reproduction: 'Compare add(-1, 2) with 1',
      },
    ],
  });
  assert.equal(record.report?.checks[0].outcome, 'passed');
  assert.equal(repairReason(f.store, record), null);
  const task = f.task(f.create(record).taskId);
  assert.match(task.linkedRepair!.failure, /calc\.py:1.*Wrong sign.*Compare add/);
  assertLinkedRepair(f.store, task, record);
  noDelivery(f.store, task.id);
});

test('42.6.3 reject invalid paths, sensitive inputs, forged bindings and reused tasks atomically', (t) => {
  const f = repairFixture(t);
  const record = f.initial;
  const input = repairInput(record);
  const before = f.store.all('submissions');
  const secret = 'Bearer ' + 'z'.repeat(28);
  const changes: Partial<LinkedRepairInput>[] = [
    { projectId: 'other' },
    { version: record.version + 1 },
    { snapshotDigest: '0'.repeat(64) },
    { sourceInspectionId: 'inspection:other' },
    { reportVersion: 'report' },
    { goal: ' ' },
    { acceptance: [] },
    { acceptance: [''] },
    { failure: '' },
    { failure: secret },
    { goal: secret },
    { acceptance: [secret] },
    { inputId: ' ' },
    ...[
      '../outside',
      '/absolute',
      './x',
      'x//y',
      'a\\b',
      '.git/index',
      'x/.GIT/config',
      'src',
      'src/**',
      '*.py',
      'calc.py/child',
    ].map((path) => ({ additionalPaths: [path] })),
  ];
  for (const patch of changes)
    assert.throws(
      () =>
        f.create(record, { ...input, ...patch }, () =>
          assert.fail('invalid request reached create'),
        ),
      Conflict,
    );
  assert.throws(() => f.create(record, { ...input, start: true } as LinkedRepairInput), Conflict);
  assert.throws(
    () =>
      createLinkedRepair(f.store, record, input, () => assert.fail('missing outer transaction')),
    Conflict,
  );
  assert.throws(() => f.create(record, input, () => f.draft(input, ['calc.py'])), Conflict);
  assert.deepEqual(f.store.all('submissions'), before);
  assert.equal(f.store.all('tasks').length, 1);
  const initial = f.create(record, input);
  const existing = f.task(initial.taskId);
  assert.throws(() => f.create(record, { ...input, inputId: 'second' }, () => existing), Conflict);
  assert.equal(f.store.all('tasks').length, 2);
  const plain = f.draft({ ...input, inputId: 'plain' }, existing.scopePaths!);
  assert.throws(() => f.create(record, { ...input, inputId: 'third' }, () => plain), Conflict);
  assert.equal(f.task(plain.id).linkedRepair, undefined);
});

test('42.6.3 missing provenance, changed writer families and selection snapshots block repair', (t) => {
  const f = repairFixture(t);
  const record = f.initial;
  const task = f.task(f.create(record).taskId);
  const plan = record.plan!;
  for (const changed of [
    { ...plan, kind: 'selection' as const },
    { ...plan, files: plan.files.slice(0, 1) },
    { ...plan, authors: { ...plan.authors, excludedIntegrations: ['writer'] } },
    { ...plan, authors: { ...plan.authors, excludedFamilies: ['gpt'] } },
  ]) {
    const forged = f.store.tx(() => prepareInspection(f.store, record.actor, changed));
    blocked(f, forged);
  }
  assertLinkedRepair(f.store, task, record);
  f.store.sql("UPDATE merge_entries SET state='failed' WHERE id='prior-merge'");
  const unrecorded = f.preview('unrecorded');
  assert.equal(unrecorded.plan!.authors.status, 'unknown');
  blocked(f, unrecorded);
  f.store.sql("UPDATE merge_entries SET state='merged' WHERE id='prior-merge'");
  assertLinkedRepair(f.store, task, record);
  f.store.sql(
    "UPDATE attempts SET doc=json_set(doc,'$.driver.model','gemini-fixture') WHERE id='run-qa'",
  );
  blocked(f, record);
  assert.throws(() => assertLinkedRepair(f.store, task, record), Conflict);
  f.store.sql("DELETE FROM effects WHERE id='launch-qa'");
  const unknown = f.preview('missing-launch');
  assert.equal(unknown.plan!.authors.status, 'unknown');
  blocked(f, unknown);
});

test('42.6.3 a green or incomplete report is not a source of failure evidence', (t) => {
  const f = repairFixture(t);
  const report = f.report(allGreen);
  assert.equal(report.report?.conclusion, 'no_findings');
  blocked(f, report);
  const missing = repairFixture(t);
  blocked(
    missing,
    missing.report({
      ...allGreen,
      checks: [{ id: 'test', outcome: 'failed', reason: 'missing proof', evidenceRef: null }],
    }),
  );
  const sensitive = repairFixture(t);
  blocked(
    sensitive,
    sensitive.report({
      ...allGreen,
      checks: [
        {
          id: 'test',
          outcome: 'failed',
          reason: 'Bearer ' + 'x'.repeat(24),
          evidenceRef: 'fixture',
        },
      ],
    }),
  );
});

test('42.6.3 changed scope, acceptance, exclusion lists and failure text invalidate the original repair digest', (t) => {
  const f = repairFixture(t);
  const record = f.initial;
  const task = f.task(f.create(record).taskId);
  const link = task.linkedRepair!;
  const changes: Partial<Task>[] = [
    { goal: 'New goal' },
    { acceptance: ['different'] },
    { scopePaths: ['calc.py'] },
    { scope: 'all files' },
    { specVersion: task.specVersion + 1 },
    { minReviewerIndependence: 'L1' },
    { linkedRepair: { ...link, authors: { ...link.authors, excludedFamilies: [] } } },
    { linkedRepair: { ...link, failure: 'substitute' } },
    { linkedRepair: { ...link, additionalPaths: [] } },
    { linkedRepair: { ...link, repairDigest: record.snapshotDigest } },
  ];
  for (const patch of changes) {
    const changed = { ...task, ...patch };
    f.store.put('tasks', task.id, changed);
    assert.throws(() => assertLinkedRepair(f.store, changed, record), Conflict);
    assert.throws(() => assertLinkedRepair(f.store, task, record), Conflict);
  }
});

test('42.6.3 retargeting the project or moving either ref requires a new selection', (t) => {
  const f = repairFixture(t);
  const record = f.initial;
  const task = f.task(f.create(record).taskId);
  f.g('branch', 'same-tip', f.base);
  f.store.sql("UPDATE projects SET target_branch='same-tip' WHERE id='p'");
  blocked(f, record);
  assert.throws(() => assertLinkedRepair(f.store, task, record), Conflict);
  f.store.sql("UPDATE projects SET target_branch='main' WHERE id='p'");
  for (const [branch, from, to] of [
    ['topic', f.head, f.base],
    ['main', f.base, f.head],
  ]) {
    f.g('update-ref', 'refs/heads/' + branch, to, from);
    blocked(f, record);
    assert.throws(() => assertLinkedRepair(f.store, task, record), Conflict);
    f.g('update-ref', 'refs/heads/' + branch, from, to);
    assertLinkedRepair(f.store, task, record);
  }
});

test('42.6.3 I6 imports the approved tree and freezes both paths for new checks and review', async (t) => {
  const { f, web, record, input, original } = await deliveredSource(t);
  const { projectId } = record;
  const { taskId }: LinkedRepairReceipt = web('inspection_repair_draft', {
    ...input,
    goal: 'Raise the multiplication limit',
    failure: 'The current CAP of six excludes 3 times 3',
    acceptance: ['Keep multiplication and raise CAP to nine'],
  });
  const draft: DraftView = web('draft_get', { projectId, taskId });
  assert.ok(draft.task.linkedRepair && record.plan);
  const link = draft.task.linkedRepair;
  const current = () => f.task(taskId);
  const source = () =>
    f.g(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all']);
  const status = source();
  const heads = () => f.g(['for-each-ref', '--format=%(refname) %(objectname)']);
  const before = heads();
  assert.throws(() => f.app.withCore(projectId, (c) => c.queue(taskId)), Conflict);
  assert.throws(() =>
    f.app.contracts.startDraft({
      taskId,
      decidedBy: 'owner',
      via: 'command_center',
      mode: 'confirm',
    }),
  );
  assert.equal(current().workspace, '');
  assert.throws(() => f.app.dispatch(f.owner, 'draft_get', { taskId }, 'command_center'), {
    status: 403,
  });
  assert.equal(
    f.app.dispatch(f.owner, 'tasks_get', { taskId }, 'cli').task.linkedRepair,
    undefined,
  );
  assert.equal(draft.startAvailability.defaults.available, false);
  f.held.add('author');
  web('tasks_draft_start', {
    projectId,
    taskId,
    mode: 'confirm',
    intent: 'repair',
    expectedRevision: draft.revision,
    idempotencyKey: 'confirm-import',
    repairDigest: link.repairDigest,
  });
  assert.equal(current().workspace, '');
  await f.until(
    () => !!current().activeRun || ['FAILED', 'WAITING_INPUT'].includes(current().status),
  );
  const { workspace, activeRun } = current();
  const state = () =>
    JSON.stringify([
      current().status,
      current().error,
      f.store
        .all<{ taskId: string; question: string }>('requests')
        .filter((r) => r.taskId === taskId)
        .map((r) => r.question),
    ]);
  assert.ok(activeRun && workspace && workspace !== f.repo, state());
  assert.ok(current().workspaceName);
  assert.ok(workspace.endsWith('/' + current().workspaceName));
  assert.ok(!workspace.endsWith('/' + taskId));
  assert.equal(git(workspace, ['branch', '--show-current']), '');
  assert.equal(web('tasks_get', { taskId }).branch, null);
  assert.equal(git(workspace, ['rev-parse', 'HEAD']), original.base);
  assert.equal(git(workspace, ['write-tree']), record.plan.source.tree);
  assert.equal(
    git(workspace, ['show', ':calc.py']),
    f.g(['show', record.plan.source.commit + ':calc.py']),
  );
  // Script an additional change inside the still-owned developer attempt.
  writeFileSync(join(workspace, 'limits.py'), 'CAP = 9\n');
  f.release('author', activeRun);
  await f.until(() => ['DONE', 'FAILED', 'WAITING_INPUT', 'CANCELLED'].includes(current().status));
  await f.app.finishBackgroundWork();
  const pipeline = f.app.flow.get(taskId);
  assert.equal(current().status, 'DONE', state());
  assert.ok(pipeline.candidateId && pipeline.candidateId !== original.id);
  const facts = collectGateFacts(f.store, current(), pipeline.candidateId)!;
  assert.equal(facts.candidate?.base, original.base);
  assert.deepEqual(
    git(workspace, ['diff', '--name-only', original.base, facts.candidate!.tree]).split('\n'),
    ['calc.py', 'limits.py'],
  );
  assert.ok(
    facts.checkRuns.length &&
      facts.checkRuns.every((c) => c?.taskId === taskId && c.candidateId === pipeline.candidateId),
  );
  assert.ok(
    facts.review?.independent &&
      facts.review.taskId === taskId &&
      facts.review.candidateId === pipeline.candidateId,
  );
  assert.equal(facts.review.integrationId, 'reviewer');
  for (const patch of [{ model: 'gpt-4o' }, { model: null }, { integrationId: 'author' }]) {
    const altered = evaluateGate({ ...facts, review: { ...facts.review, ...patch } });
    assert.ok(altered.failures.some((x) => x.missing === 'repair_reviewer'));
  }
  assert.ok(
    evaluateGate({ ...facts, candidate: original }).failures.some(
      (x) => x.condition === 'candidate_current',
    ),
  );
  assert.equal(source(), status);
  assert.equal(heads(), before);
  assert.deepEqual(readInspection(f.store, record.inspectionId), record);
});

import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import type { InspectionPlan, InspectionProvider } from '../../src/domain/types.js';
import { reconcileOperations } from '../../src/core/operations.js';
import { App } from '../../src/server/app.js';
import { projectToday } from '../../src/server/today.js';
import type {
  ConfirmInspection,
  InspectionReceipt,
  InspectionView,
  Principal,
} from '../../src/server/types.js';
import {
  claimInspection,
  clearInspectionEvidence,
  inspectionWork,
  settleInspection,
} from '../../src/store/inspections.js';
import { enqueueMerge } from '../../src/workflow/merge.js';
import { setup } from '../support/helpers.js';
import { allGreen, fixedPlan, prepare, refusedTargets } from '../fixtures/inspection.js';

function fixture(t: TestContext) {
  const h = setup();
  t.after(() => h.close());
  const owner: Principal = {
    id: 'a',
    role: 'owner',
    projects: ['p'],
    generation: 1,
    tokenHash: '',
  };
  h.store.put('projects', 'p', { id: 'p', name: 'p', repo: h.workspace });
  h.store.sql(
    "INSERT INTO check_sets(project_id,version,created_at,created_by,channel) VALUES('p',1,1,'a','command_center')",
  );
  h.store.sql(
    "INSERT INTO check_set_items(project_id,version,id,use,command,resolved_command,source,required,report_format,timeout_ms) VALUES('p',1,'test','test','fixture','fixture','user',0,'none',10000)",
  );
  const plan: InspectionPlan = structuredClone(fixedPlan);
  const provider: InspectionProvider = {
    sources: () => ({ branches: ['main', 'topic'], defaultBase: 'main' }),
    plan: () => plan,
    freshness: () => (plan.source.commit === fixedPlan.source.commit ? 'current' : 'changed'),
    advance: () => assert.fail('no executor'),
    drain: async () => {},
  };
  const open = (inspections: InspectionProvider | null = null) =>
    new App(
      h.store,
      h.dir,
      () => {
        throw Error('no agent');
      },
      { inspections },
    );
  let app = open(provider);
  const web = (name: string, args: Record<string, unknown>, p = owner) =>
    app.dispatch(p, name, args, 'command_center', 'cookie');
  const read = (inspectionId: string): InspectionView =>
    web('inspection_get', { projectId: 'p', inspectionId });
  function prepareStart(): ConfirmInspection {
    const receipt: InspectionReceipt = web('inspection_prepare', prepare);
    assert.deepEqual(web('inspection_prepare', prepare), { ...receipt, duplicate: true });
    const { projectId, inspectionId, version, snapshotDigest } = read(receipt.inspectionId);
    assert.equal(inspectionWork(h.store).length, 0);
    return { projectId, inspectionId, version, snapshotDigest, idempotencyKey: 'start-1' };
  }
  return {
    h,
    owner,
    plan,
    open,
    web,
    read,
    prepareStart,
    restart() {
      h.restart();
      app = open(provider);
    },
  };
}

test('42.6.1 missing executor, wrong identity, selections and changed commits cannot start', (t) => {
  const { h, owner, open, plan, web, prepareStart } = fixture(t);
  const app = open();
  assert.equal(
    app.dispatch(owner, 'inspection_sources', { projectId: 'p' }, 'command_center', 'cookie')
      .available,
    false,
  );
  assert.throws(
    () => app.dispatch(owner, 'inspection_prepare', prepare, 'command_center', 'cookie'),
    { status: 409 },
  );
  assert.throws(() => app.dispatch(owner, 'inspection_prepare', prepare, 'command_center'), {
    status: 403,
  });
  assert.throws(() => web('inspection_prepare', prepare, { ...owner, taskIds: [] }), {
    status: 403,
  });
  assert.throws(() => web('inspection_prepare', { ...prepare, files: ['calc.py'] }), {
    status: 400,
  });
  assert.throws(() => web('inspection_prepare', { ...prepare, sourceBranch: 'HEAD~1' }), {
    status: 400,
  });
  const command = prepareStart();
  assert.throws(() => web('inspection_start', { ...command, snapshotDigest: '0'.repeat(64) }), {
    code: 'inspection_stale',
  });
  assert.throws(() => web('inspection_start', command, { ...owner, generation: 2 }), {
    status: 403,
  });
  plan.source.commit = '5'.repeat(40);
  assert.throws(() => web('inspection_start', command), { code: 'inspection_stale' });
  assert.equal(inspectionWork(h.store).length, 0);
});

test('42.6.1 one isolated owner, versioned report and no path to delivery even after a pass', (t) => {
  const { h, web, owner, read, prepareStart, plan } = fixture(t);
  const command = prepareStart();
  const { inspectionId } = command;
  const receipt = web('inspection_start', command);
  assert.deepEqual(web('inspection_start', command), { ...receipt, duplicate: true });
  assert.deepEqual(
    web('inspection_receipt_get', { projectId: 'p', idempotencyKey: command.idempotencyKey }),
    receipt,
  );
  assert.throws(() => web('inspection_start', { ...command, version: 5 }), {
    code: 'inspection_key_reused',
  });
  const [{ ticket }] = inspectionWork(h.store);
  assert.equal(claimInspection(h.store, ticket, () => 'wait').state, 'queued');
  assert.equal(claimInspection(h.store, ticket, () => 'ready').state, 'running');
  assert.throws(() => claimInspection(h.store, ticket, () => 'ready'));
  assert.throws(() =>
    settleInspection(h.store, {
      ...ticket,
      attempt: 'wrong',
      quiescent: true,
      outcome: 'reported',
      evidence: allGreen,
    }),
  );
  settleInspection(h.store, {
    ...ticket,
    quiescent: true,
    outcome: 'reported',
    evidence: allGreen,
  });
  const view = read(inspectionId);
  assert.equal(view.report?.conclusion, 'no_findings');
  assert.equal(view.readOnly, true);
  assert.equal(view.canDeliver, false);
  assert.equal(view.canRepair, false);
  const rows = projectToday(h.store, owner, 'p', { now: 1, canWrite: true });
  const item = rows.acceptance[0];
  assert.ok(item.kind === 'inspection' && item.inspectionId === inspectionId);
  assert.equal(item.taskId, null);
  assert.equal(item.reportVersion, view.reportVersion);
  assert.deepEqual(item.view.allowed, ['mark_read']);
  plan.source.commit = '6'.repeat(40);
  assert.equal(read(inspectionId).freshness, 'changed');
  assert.deepEqual(read(inspectionId).report, view.report);
  assert.throws(
    () => web('inspection_get', { inspectionId, projectId: 'p', reportVersion: 'other' }),
    { status: 409 },
  );
  for (const [method, field] of refusedTargets)
    assert.throws(
      () => web(method, { projectId: 'p', [field]: inspectionId }),
      { code: 'inspection_read_only' },
      method,
    );
  assert.throws(
    () => web('merge_enqueue', { projectId: 'p', taskId: 'other', locator: { inspectionId } }),
    { code: 'inspection_read_only' },
  );
  assert.throws(
    () =>
      enqueueMerge(h.store, {
        projectId: 'p',
        taskId: 'other',
        candidateId: inspectionId,
        idempotencyKey: 'bad',
      }),
    /read-only/,
  );
  assert.throws(() => h.core.task(inspectionId), /read-only/);
  for (const table of ['tasks', 'candidates', 'merge_entries', 'authorizations'])
    assert.equal(h.store.db.prepare('SELECT count(*) n FROM ' + table).get()?.n, 0);
  clearInspectionEvidence(h.store, inspectionId);
  assert.equal(read(inspectionId).report, null);
  assert.equal(read(inspectionId).reportVersion, view.reportVersion);
  assert.equal(read(inspectionId).canStart, false);
});

test('42.6.1 unknown authors cannot produce an independent green report', (t) => {
  const { plan, web, h, read, prepareStart } = fixture(t);
  plan.authors.status = 'unknown';
  const command = prepareStart();
  web('inspection_start', command);
  const [{ ticket }] = inspectionWork(h.store);
  claimInspection(h.store, ticket, () => 'ready');
  settleInspection(h.store, {
    ...ticket,
    quiescent: true,
    outcome: 'reported',
    evidence: allGreen,
  });
  const { report } = read(command.inspectionId);
  assert.equal(report?.conclusion, 'limited');
  assert.equal(report?.review.independence, 'unknown');
});

test('42.6.1 stop survives restart and needs an exact quiescent receipt', (t) => {
  const f = fixture(t);
  const command = f.prepareStart(),
    id = command.inspectionId;
  f.web('inspection_start', command);
  const [{ ticket }] = inspectionWork(f.h.store);
  claimInspection(f.h.store, ticket, () => 'ready');
  const cancel = { ...command, version: f.read(id).version, idempotencyKey: 'stop' };
  f.web('inspection_cancel', cancel);
  settleInspection(f.h.store, { ...ticket, quiescent: false });
  f.restart();
  reconcileOperations(f.h.store, () => assert.fail('wrong owner'));
  assert.equal(f.read(id).execution, 'unknown');
  assert.equal(f.read(id).stopRequested, true);
  assert.throws(() => clearInspectionEvidence(f.h.store, id));
  assert.ok(f.h.store.operationOwners('p').has(id));
  settleInspection(f.h.store, {
    ...ticket,
    quiescent: true,
    outcome: 'reported',
    evidence: allGreen,
  });
  assert.equal(f.read(id).state, 'cancelled');
  assert.equal(f.read(id).report, null);
  assert.equal(f.h.store.operationOwners('p').size, 0);
});

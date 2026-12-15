import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import test from 'node:test';
import type { Effect, InputRequest, Pipeline } from '../../src/domain/types.js';
import { appendObservation } from '../../src/store/observations.js';
import { blockRouting, launchPlanned } from '../../src/workflow/dispatch.js';
import { Scheduler } from '../../src/workflow/scheduler.js';
import { dependencyFixture, routingFixture } from '../fixtures/recovery-workflow.js';

test('42.5.1 one original probe survives restart and commits at most one launch', (t) => {
  const f = routingFixture(t);
  const { h, id } = f;
  f.workflow().advance();
  assert.equal(f.read().continuation, 'pending');
  f.pass();
  h.restart();
  const flow = f.workflow();
  flow.advance();
  flow.advance();
  assert.equal(f.calls.requeues, 1);
  assert.equal(f.read().continuation, 'requeued');
  assert.equal(h.core.task(id).status, 'QUEUED');
  assert.equal(h.store.all('attempts').length, 0);
  h.restart();
  f.workflow();
  const queued = h.core.task(id);
  const plan = new Scheduler(h.store).allocation(queued);
  assert.equal(plan?.integrationId, 'fake');
  const launch = () => launchPlanned(h.core, queued, f.pipeline, plan, () => {});
  assert.equal(launch(), true);
  assert.equal(launch(), false);
  assert.equal(h.store.all('attempts').length, 1);
  assert.equal(h.store.all<Effect>('effects').filter((e) => e.kind === 'launch').length, 1);
});

test('42.5.1 first workspace setup can advance the recovered plan exactly once', (t) => {
  const f = routingFixture(t, { draft: true });
  const { h, id, pipeline } = f;
  f.pass();
  f.workflow().advance();
  const scheduler = new Scheduler(h.store);
  assert.ok(scheduler.allocation(h.core.task(id)));
  h.store.put('pipelines', id, pipeline);
  h.core.advance(id, 'IMPLEMENT');
  assert.ok(scheduler.allocation(h.core.task(id)));
  h.core.advance(id, 'VERIFY');
  assert.equal(scheduler.allocation(h.core.task(id)), undefined);
});

test('42.5.1 baseline checks may finish while queued but earlier checks cannot be replaced', (t) => {
  const f = routingFixture(t, { baseline: true });
  const { h, id, pipeline } = f;
  f.pass();
  f.workflow().advance();
  const scheduler = new Scheduler(h.store);
  const task = h.core.task(id);
  assert.ok(scheduler.allocation(task));
  h.store.put('checks', 'second', { id: 'second', taskId: id, candidateId: 'base' });
  h.store.put('pipelines', id, { ...pipeline, baselineIds: ['first', 'second'] });
  assert.ok(scheduler.allocation(task));
  h.store.put('pipelines', id, { ...pipeline, baselineIds: ['second'] });
  assert.equal(scheduler.allocation(task), undefined);
});

test('42.5.1 expected tool upgrade can pass, a failure after answering rolls back both writes', (t) => {
  const f = routingFixture(t, { upgrade: true });
  f.pass();
  const flow = f.workflow();
  const resume = f.hooks.requeue;
  f.hooks.requeue = () => {
    f.h.core.answer(f.binding.requestId, 'retry_routing');
    throw Error('resume failed');
  };
  assert.throws(() => flow.advance(), /resume failed/);
  assert.equal(f.read().continuation, 'pending');
  assert.deepEqual(f.h.store.get('requests', f.request.id), f.request);
  assert.equal(f.h.core.task(f.id).status, 'WAITING_INPUT');
  f.hooks.requeue = resume;
  flow.advance();
  assert.equal(f.calls.requeues, 1);
  assert.equal(f.read().continuation, 'requeued');
});

test('42.5.1 a manual choice never consumes a successful recheck', (t) => {
  const f = routingFixture(t, { auto: false });
  f.pass();
  f.h.restart();
  f.workflow().advance();
  assert.equal(f.read().continuation, 'manual');
  assert.equal(f.calls.requeues, 0);
  assert.equal(f.h.core.task(f.id).status, 'WAITING_INPUT');
});

type Routing = ReturnType<typeof routingFixture>;
const invalid: Record<string, (f: Routing, state: ReturnType<Routing['pass']>) => void> = {
  'actor lost access': (f) => {
    f.calls.allowed = false;
  },
  'task cancelled': (f) => f.h.core.cancel(f.id),
  'request replaced': ({ h, request }) => {
    h.store.put('requests', request.id, { ...request, status: 'superseded' });
    h.store.put('requests', 'new', { ...request, id: 'new' });
  },
  'question changed': ({ h, request }) =>
    h.store.put('requests', request.id, { ...request, question: 'different' }),
  'decision superseded': ({ h }) => h.store.sql("UPDATE routing_decisions SET id='other'"),
  'phase changed': ({ h, task }) => h.store.put('tasks', task.id, { ...task, phase: 'REPAIR' }),
  'new input': ({ h, task }) => h.store.put('tasks', task.id, { ...task, inputSeq: 1 }),
  'new contract': ({ h, task }) => h.store.put('tasks', task.id, { ...task, specVersion: 2 }),
  'policy changed': ({ h }) =>
    h.core.policy('p', 'new policy', [h.workspace], ['launch', 'deliver']),
  'candidate changed': ({ h, id, pipeline }) =>
    h.store.put('pipelines', id, { ...pipeline, candidateId: 'other' }),
  'evidence changed': ({ h, id, pipeline }) =>
    h.store.put('pipelines', id, { ...pipeline, checkIds: ['other'] }),
  'different attempt': ({ h }, state) =>
    h.store.put('service_meta', 'certify-status:fake', { ...state, attemptId: 'new' }),
  'another role': (f, s) => f.certify({ ...s, roles: ['reviewer'] }),
  failure: (f, s) => f.certify({ ...s, status: 'certification_failed' }),
  blocked: (f, s) => f.certify({ ...s, status: 'certification_blocked' }),
  'previous mismatch': (f, s) =>
    f.certify({ ...s, previous: { version: '0', fingerprint: 'different' } }),
  'probed mismatch': (f, s) =>
    f.certify({ ...s, probed: { version: '9', fingerprint: 'different' } }),
  'observed mismatch': (f, s) =>
    f.certify({ ...s, observed: { version: '9', fingerprint: 'different' } }),
  'launcher changed again': (f) => writeFileSync(f.executable, 'third'),
  'lost login': ({ h, config }) =>
    h.store.put('integrations', 'fake', { ...config, quotaSnapshot: { state: 'auth_failed' } }),
  'quota exhausted': ({ h, config }) =>
    h.store.put('integrations', 'fake', { ...config, quotaSnapshot: { state: 'limited' } }),
  'another probe replaced a shared capability': ({ h, config }) =>
    appendObservation(h.store, config, {
      capability: 'execute',
      result: 'pass',
      evidenceLevel: 'verified',
      evidenceRef: 'different',
      certification: {
        probeId: 'later',
        role: 'reviewer',
        stage: 'qualification',
        status: 'passed',
      },
    }),
  'expired lease without proof of stop': ({ h, id }) =>
    h.store.sql(
      'INSERT INTO ownership(workspace,run_id,task_id,lease_until) VALUES (?,?,?,0)',
      h.workspace,
      'unfinished',
      id,
    ),
};
for (const [reason, change] of Object.entries(invalid))
  test('42.5.1 ready cannot resume after ' + reason, (t) => {
    const f = routingFixture(t);
    change(f, f.pass());
    const flow = f.workflow();
    flow.advance();
    f.calls.allowed = true;
    flow.advance();
    assert.equal(f.calls.requeues, 0);
    assert.equal(f.read().continuation, 'invalidated');
    assert.equal(f.h.store.all('attempts').length, 0);
  });

test('42.5.1 role passes already on file cannot stand in for a new probe', (t) => {
  const f = routingFixture(t);
  const current = { version: f.config.version, fingerprint: f.config.fingerprint };
  for (const capability of ['execute', 'stop', 'workspace_write', 'check'])
    appendObservation(f.h.store, f.config, {
      capability,
      result: 'pass',
      evidenceLevel: 'verified',
      evidenceRef: 'unrelated',
    });
  f.certify({ status: 'ready', probed: current, observed: current });
  f.workflow().advance();
  assert.equal(f.read().continuation, 'invalidated');
  assert.equal(f.calls.requeues, 0);
});

for (const reason of ['actor', 'file', 'evidence'])
  test(
    '42.5.1 stale ' + reason + ' between allocation and launch returns to a visible blocker',
    (t) => {
      const f = routingFixture(t);
      const { h, id } = f;
      f.pass();
      f.workflow().advance();
      const scheduler = new Scheduler(h.store);
      const queued = h.core.task(id);
      const planned = scheduler.allocation(queued);
      assert.ok(planned);
      if (reason === 'actor') f.calls.allowed = false;
      if (reason === 'file') writeFileSync(f.executable, 'v3');
      if (reason === 'evidence')
        h.store.put('pipelines', id, { ...f.pipeline, checkIds: ['changed'] });
      assert.equal(
        launchPlanned(h.core, queued, f.pipeline, planned, () => {}),
        false,
      );
      assert.equal(scheduler.allocation(queued), undefined);
      blockRouting(h.core, queued, scheduler);
      assert.equal(h.core.task(id).status, 'WAITING_INPUT');
      assert.equal(
        h.store.all<InputRequest>('requests').filter((r) => r.status === 'open').length,
        1,
      );
      assert.equal(h.store.all('attempts').length, 0);
    },
  );

for (const state of ['pending', 'running', 'unknown'])
  test(
    '42.5.2 ' + state + ' operation holds its workspace across restart and late dispatch',
    (t) => {
      const f = routingFixture(t);
      const { h, id } = f;
      f.pass();
      f.workflow().advance();
      const queued = h.core.task(id);
      const plan = new Scheduler(h.store).allocation(queued);
      assert.ok(plan);
      h.store.sql(
        `INSERT INTO operations(id,task_id,owner,resource,step,doc,state,created_at,cancel_by)
      VALUES ('operation',?,?,?,'check',?,?,1,'cancel')`,
        id,
        'task:' + id,
        'workspace:' + h.workspace,
        JSON.stringify({ action: 'check', binding: { workspace: h.workspace } }),
        state,
      );
      const second = h.task();
      h.core.queue(second.id);
      h.restart();
      f.workflow();
      const scheduler = new Scheduler(h.store);
      assert.equal(scheduler.allocation(queued), undefined);
      assert.equal(scheduler.allocation(h.core.task(second.id)), undefined);
      assert.equal(
        launchPlanned(h.core, queued, f.pipeline, plan, () => {}),
        false,
      );
      assert.equal(
        h.store.db.prepare("SELECT state FROM operations WHERE id='operation'").get()?.state,
        state,
      );
      assert.deepEqual(h.store.get<Pipeline>('pipelines', id), f.pipeline);
      assert.equal(h.store.all('attempts').length, 0);
    },
  );

test('42.5.2 approval is scoped to a frozen version change, scripts and one committed build', (t) => {
  const f = dependencyFixture(t);
  const flow = f.workflow();
  const plan = flow.preview(f.binding);
  assert.ok(plan);
  assert.deepEqual(plan, {
    ecosystem: 'npm',
    previousLockfileHash: f.previous,
    lockfileHash: f.lock,
    changes: [{ name: 'demo', from: '1.0.0', to: '2.0.0' }],
    files: ['package.json', 'package-lock.json'],
    network: true,
    scripts: false,
    scope: 'one_cache_build',
    digest: plan.digest,
  });
  assert.equal(f.h.store.all('submissions').length, 0);
  assert.throws(() => flow.decide(f.binding, f.actor, f.ticket, plan.digest, true));
  assert.throws(() => f.h.store.tx(() => flow.decide(f.binding, f.actor, f.ticket, 'stale', true)));
  f.decide(true);
  assert.equal(f.read().buildJobId, null);
  assert.equal(flow.preview(f.binding), null);
  f.h.restart();
  f.workflow().advance();
  f.workflow().advance();
  assert.equal(f.read().buildJobId, 'job');
  assert.deepEqual(f.calls.builds, [f.ticket]);
});

test('42.5.2 rejection cannot be reopened with another key or a global script setting', (t) => {
  const f = dependencyFixture(t);
  f.h.store.sql('UPDATE projects SET allow_dependency_scripts=1');
  const flow = f.workflow();
  const preview = flow.preview(f.binding)!;
  assert.equal(preview.scripts, true);
  f.decide(false);
  assert.throws(() =>
    f.h.store.tx(() => flow.decide(f.binding, f.actor, 'other', preview.digest, true)),
  );
  f.h.restart();
  f.workflow().advance();
  assert.equal(f.read().dependency, 'rejected');
  assert.equal(f.read().buildJobId, null);
  assert.deepEqual(f.calls.builds, []);
});

for (const reason of ['permission', 'scripts', 'source', 'archive', 'cache', 'answer'])
  test('42.5.2 no build when ' + reason + ' changes after approval', (t) => {
    const f = dependencyFixture(t);
    f.decide(true);
    if (reason === 'permission') f.calls.allowed = false;
    if (reason === 'scripts') f.h.store.sql('UPDATE projects SET allow_dependency_scripts=1');
    if (reason === 'source') f.h.store.sql("UPDATE dependency_caches SET source_ref='branch'");
    if (reason === 'archive') writeFileSync(f.candidate.archive, 'tampered');
    if (reason === 'cache')
      f.h.store.sql(
        "UPDATE dependency_caches SET state='ready',job_id='other',confirmed_via='cli',path='cache',built_at=2,log_ref='log'",
      );
    if (reason === 'answer') {
      assert.throws(() => f.h.core.answer(f.request.id, 'yes'), /use the dependency decision/);
      // Simulate a concurrent legacy writer after approval, before reconciliation.
      f.h.store.put('requests', f.request.id, { ...f.request, status: 'answered', answer: 'yes' });
    }
    f.workflow().advance();
    f.calls.allowed = true;
    f.workflow().advance();
    assert.equal(f.read().buildJobId, null);
    assert.deepEqual(f.calls.builds, []);
  });

test('42.5.2 a lost response is reconciled with the original ticket after restart', (t) => {
  const f = dependencyFixture(t);
  const { h } = f;
  f.decide(true);
  f.hooks.build = (_original, _plan, key) => {
    f.calls.builds.push(key);
    h.store.tx(() => {
      h.store.sql(
        `INSERT INTO project_jobs(id,project_id,kind,ref_id,state,progress,created_at,updated_at)
        VALUES ('delayed','p','deps_build',?,'running',?,1,1)`,
        'npm:' + f.lock,
        JSON.stringify({ idempotencyKey: key }),
      );
      h.store.sql(
        "UPDATE dependency_caches SET state='building',job_id='delayed',confirmed_via='command_center'",
      );
    });
    throw Error('lost response');
  };
  f.workflow().advance();
  assert.equal(f.read().buildJobId, null);
  h.restart();
  f.workflow().advance();
  assert.equal(f.read().buildJobId, 'delayed');
  assert.deepEqual(f.calls.builds, [f.ticket]);
});

test('42.5.2 uv preview binds the frozen project and pinned package versions', (t) => {
  const f = dependencyFixture(t, 'uv');
  const preview = f.workflow().preview(f.binding);
  assert.ok(preview);
  assert.equal(preview.ecosystem, 'uv');
  assert.equal(preview.previousLockfileHash, f.previous);
  assert.equal(preview.lockfileHash, f.lock);
  assert.deepEqual(preview.files, ['pyproject.toml', 'uv.lock']);
  assert.deepEqual(preview.changes, [{ name: 'demo', from: '1.0.0', to: '2.0.0' }]);
  f.h.store.sql("UPDATE dependency_caches SET source_ref='candidate:other'");
  assert.equal(f.workflow().preview(f.binding), null);
});

test('42.5.2 a concurrent build returned under a different key cannot acknowledge approval', (t) => {
  const f = dependencyFixture(t);
  f.decide(true);
  f.hooks.build = () => {
    f.h.store.sql(
      `INSERT INTO project_jobs(id,project_id,kind,ref_id,state,progress,created_at,updated_at)
      VALUES ('other','p','deps_build',?,'running',?,1,1)`,
      'npm:' + f.lock,
      JSON.stringify({ idempotencyKey: 'another' }),
    );
    return 'other';
  };
  f.workflow().advance();
  assert.equal(f.read().buildJobId, null);
});

test('42.5.2 an unknown build outcome can only retry with the original ticket', (t) => {
  const f = dependencyFixture(t);
  f.decide(true);
  const build = f.hooks.build;
  f.hooks.build = (_original, _plan, ticket) => {
    f.calls.builds.push(ticket);
    throw Error('no response');
  };
  f.workflow().advance();
  assert.equal(f.read().buildJobId, null);
  f.h.restart();
  f.hooks.build = build;
  f.workflow().advance();
  assert.deepEqual(f.calls.builds, [f.ticket, f.ticket]);
  assert.equal(f.read().buildJobId, 'job');
});

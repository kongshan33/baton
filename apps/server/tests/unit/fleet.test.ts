import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { REQUIRED_CAPABILITIES } from '../../src/domain/integration.js';
import { Registry } from '../../src/agents/registry.js';
import { appendObservation } from '../../src/store/observations.js';
import { App } from '../../src/server/app.js';
import type { AgentView } from '../../src/server/types.js';
import { scenario } from '../support/scenario.js';

test('fleet projects ownership, quota and current-fingerprint evidence without exposing setup secrets', () => {
  const h = scenario();
  try {
    const app = new App(h.store, h.dir, h.factory);
    const registry = new Registry(h.store);
    const owner = { id: 'owner', role: 'owner' as const, projects: ['*'], tokenHash: '' };
    const list = () => app.dispatch(owner, 'agents_list', {}, 'command_center') as AgentView[];
    const author = () => list().find((a) => a.id === 'author')!;
    assert.equal(author().runtimeStatus, 'idle');
    assert.equal(author().developer, true);
    assert.deepEqual(author().qaAuthor, { status: 'pending', missing: ['qa_write_scope'] });
    assert.equal(author().filesystemSandboxCertified, false);
    for (const c of ['qa_write_scope', 'filesystem_sandbox'])
      registry.observe('author', c, 'pass', 'fixture');
    assert.equal(author().qaWriteScopeCertified, true);
    assert.deepEqual(author().qaAuthor, { status: 'available', missing: [] });
    registry.observe('author', 'stop', 'fail', 'fixture');
    assert.deepEqual(author().qaAuthor, { status: 'pending', missing: ['stop'] });
    registry.observe('author', 'stop', 'pass', 'fixture');
    assert.equal(author().filesystemSandboxCertified, true);
    registry.observe('author', 'qa_write_scope', 'fail', 'later fixture');
    assert.equal(author().qaWriteScopeCertified, false);
    const config = registry.get('author');
    h.store.put('integrations', 'author', {
      ...config,
      modelFamily: 'fixture',
      quotaSnapshot: { state: 'limited' },
    });
    assert.equal(author().modelFamily, 'fixture');
    assert.equal(author().runtimeStatus, 'quota_limited');
    assert.deepEqual(author().qaAuthor, { status: 'quota_limited', missing: ['qa_write_scope'] });
    registry.observe('author', 'qa_write_scope', 'pass', 'fixture');
    assert.deepEqual(author().qaAuthor, { status: 'quota_limited', missing: [] });
    h.store.put('integrations', 'author', config);
    h.store.put('attempts', 'run', { driver: { name: 'author' } });
    h.store.sql(
      'INSERT INTO ownership VALUES(?,?,?,?)',
      h.workspace,
      'run',
      h.id,
      Date.now() + 10000,
    );
    assert.equal(author().runtimeStatus, 'busy');
    const t = h.store.get<Record<string, unknown>>('tasks', h.id)!;
    h.store.put('tasks', h.id, { ...t, status: 'RECOVERING' });
    assert.equal(author().runtimeStatus, 'blocked');
    h.store.put('attempts', 'run', { driver: { name: 'author' }, failureKind: 'quota' });
    assert.equal(author().runtimeStatus, 'quota_limited');
    h.store.put('integrations', 'author', {
      ...config,
      launcher: h.dir + '/absent',
      command: [h.dir + '/absent'],
    });
    assert.equal(author().runtimeStatus, 'offline');
    assert.deepEqual(author().qaAuthor, {
      status: 'pending',
      missing: REQUIRED_CAPABILITIES.qa_author,
    });
    assert.equal(author().developer, false);
    assert.equal(author().filesystemSandboxCertified, false);
    assert.ok(!('command' in author()) && !('envRefs' in author()));
    assert.deepEqual(
      app.dispatch(
        { ...owner, role: 'coordinator', projects: ['unrelated'] },
        'agents_list',
        {},
        'command_center',
      ),
      [],
    );
  } finally {
    h.close();
  }
});

test('integrations_certify refreshes fingerprint, runs background role certification, and projects live status', async () => {
  const h = scenario();
  try {
    const app = new App(h.store, h.dir, h.factory);
    const registry = new Registry(h.store);
    const owner = { id: 'owner', role: 'owner' as const, projects: ['*'], tokenHash: '' };
    const orig = registry.get('author');
    // Simulate a stale fingerprint after harness/binary update.
    h.store.put('integrations', 'author', { ...orig, fingerprint: 'stale-fingerprint' });
    const list = () => app.dispatch(owner, 'agents_list', {}, 'command_center') as AgentView[];
    assert.equal(list().find((a) => a.id === 'author')!.developer, false);

    // Replace certify runner with a fast deterministic mock.
    (app.integrations as unknown as { certify: unknown }).certify = async (
      reg: Registry,
      cfg: { id: string },
      role: 'developer' | 'reviewer',
    ) => {
      for (const cap of REQUIRED_CAPABILITIES[role]) reg.observe(cfg.id, cap, 'pass', 'mock');
    };

    const res = app.dispatch(
      owner,
      'integrations_certify',
      { integrationId: 'author', roles: ['developer'] },
      'command_center',
    ) as { status: string };
    assert.equal(res.status, 'certifying');
    await app.integrations.drain();
    const after = list().find((a) => a.id === 'author')!;
    assert.equal(after.developer, true);
    assert.equal(after.status, 'ready');
  } finally {
    h.close();
  }
});

test('role buttons and RPC both enforce the independent executable, quota and stop gates', () => {
  const h = scenario('normal', { reviewers: false });
  try {
    const registry = new Registry(h.store);
    const service = new App(h.store, h.dir, h.factory).integrations;
    const target = registry.get('reviewer');
    const author = registry.get('author');
    registry.register({ ...author, command: target.command });
    for (const cap of REQUIRED_CAPABILITIES.developer)
      registry.observe(author.id, cap, 'pass', 'fixture');
    const plan = () => service.certifications(registry.get(target.id)).reviewer;
    const expectDenied = (reason: string) => {
      assert.equal(plan().canRetry, false);
      assert.equal(plan().unavailableReason, reason);
      assert.throws(() => service.recertify(target.id, ['reviewer']), {
        status: 409,
        message: reason,
      });
    };
    expectDenied('independent_developer_required');
    registry.register(author);
    for (const cap of REQUIRED_CAPABILITIES.developer)
      registry.observe(author.id, cap, 'pass', 'fixture');
    assert.equal(plan().canRetry, true);

    h.store.put('integrations', target.id, {
      ...target,
      quotaSnapshot: { state: 'limited', resetsAt: Date.now() + 60_000 },
    });
    expectDenied('quota');
    h.store.put('integrations', target.id, target);
    h.store.put('service_meta', 'certify-status:' + target.id, {
      integrationId: target.id,
      roles: ['developer'],
      status: 'certification_blocked',
      failedStep: 'cleanup_unconfirmed',
    });
    expectDenied('cleanup_unconfirmed');
    assert.equal(registry.latest(target.id, 'review_contract')?.certification, undefined);
  } finally {
    h.close();
  }
});

test('identity-only checks fail closed on unreadable versions and require new evidence on rollback', async () => {
  const h = scenario();
  try {
    const launcher = join(h.dir, 'tool');
    const version = launcher + '.version';
    writeFileSync(launcher, '#!/bin/sh\n/bin/cat "$0.version"\n', { mode: 0o700 });
    writeFileSync(version, '1.0.0');
    const registry = new Registry(h.store);
    const initial = registry.register({
      ...registry.get('author'),
      command: [launcher],
      version: '1.0.0',
    });
    for (const role of ['developer', 'reviewer'] as const) {
      for (const cap of REQUIRED_CAPABILITIES[role])
        registry.observe(initial.id, cap, 'pass', 'fixture:known-release');
    }
    const app = new App(h.store, h.dir, h.factory);
    const probe = async (reported: string) => {
      writeFileSync(version, reported);
      app.integrations.recertify(initial.id, undefined, true);
      assert.equal(registry.eligible(initial.id, 'developer'), false);
      await app.integrations.drain();
      return app.integrations.certifyStates().find((state) => state.integrationId === initial.id)!;
    };
    const unreadable = await probe('unavailable');
    assert.equal(unreadable.failedStep, 'version_unconfirmed');
    assert.equal(registry.eligible(initial.id, 'developer'), false);
    assert.equal((await probe('2.0.0')).probed?.version, '2.0.0');
    const rollback = await probe('1.0.0');
    assert.equal(rollback.probed?.fingerprint, initial.fingerprint);
    assert.ok(
      !registry.eligible(initial.id, 'developer') && !registry.eligible(initial.id, 'reviewer'),
    );
    assert.equal(registry.latest(initial.id, 'check')?.result, 'inconclusive');
    assert.equal(
      registry.latest(initial.id, 'check')?.evidenceRef,
      'certify-attempt:' + rollback.attemptId,
    );
    assert.ok(h.store.get('service_meta', 'certify-attempt:' + unreadable.attemptId));
    // Simulate interruption between probe completion and the durable identity release.
    for (const cap of REQUIRED_CAPABILITIES.developer)
      registry.observe(initial.id, cap, 'pass', 'fixture:before-release');
    h.store.put('integrations', initial.id, { ...initial, identityBlocked: true });
    h.store.put('service_meta', 'certify-status:' + initial.id, {
      integrationId: initial.id,
      attemptId: 'interrupted',
      roles: ['developer'],
      status: 'certifying',
    });
    new App(h.store, h.dir, h.factory);
    assert.equal(registry.latest(initial.id, 'check')?.result, 'inconclusive');
    assert.equal(registry.latest(initial.id, 'check')?.evidenceRef, 'certify-attempt:interrupted');
  } finally {
    h.close();
  }
});

test('41.4.2 fleet separates shared expiry, a failed contract, blocked access and quota', (t) => {
  const h = scenario();
  t.after(() => h.close());
  const app = new App(h.store, h.dir, h.factory);
  const reg = new Registry(h.store);
  const owner = { id: 'owner', role: 'owner' as const, projects: ['*'], tokenHash: '' };
  const agent = (via: 'cli' | 'command_center' = 'command_center') =>
    (app.dispatch(owner, 'agents_list', {}, via) as AgentView[]).find((a) => a.id === 'reviewer')!;
  const plans = () => agent().certifications!;
  const original = reg.get('reviewer');
  assert.equal(plans().qa_author?.status, 'pending');
  for (const name of new Set(Object.values(REQUIRED_CAPABILITIES).flat()))
    reg.observe(original.id, name, 'pass', 'fixture');
  reg.observe(original.id, 'review_contract', 'fail', 'fixture');
  assert.deepEqual(
    Object.values(plans()).map((p) => p.status),
    ['passed', 'failed', 'passed'],
  );
  assert.deepEqual(plans().reviewer.missing, ['review_contract']);
  assert.equal(plans().reviewer.canRetry, true);
  assert.equal(agent('cli').certifications!.reviewer.canRetry, false);
  assert.throws(
    () =>
      app.dispatch(
        owner,
        'integrations_certify',
        { integrationId: original.id, roles: ['reviewer'] },
        'cli',
      ),
    { status: 403 },
  );
  appendObservation(h.store, original, {
    capability: 'review_contract',
    evidenceLevel: 'unknown',
    result: 'inconclusive',
    evidenceRef: 'fixture-private-observation',
    certification: {
      role: 'reviewer',
      probeId: 'test',
      stage: 'reviewer_run',
      status: 'blocked',
      reason: 'auth',
    },
  });
  assert.equal(plans().reviewer.status, 'blocked');
  assert.equal(plans().reviewer.reason, 'auth');
  assert.doesNotMatch(JSON.stringify(agent()), /fixture-private-observation/);
  h.store.put('integrations', original.id, { ...original, quotaSnapshot: { state: 'limited' } });
  assert.equal(agent().runtimeStatus, 'quota_limited');
  assert.equal(plans().reviewer.unavailableReason, 'quota');
  assert.equal(plans().reviewer.canRetry, false);
  h.store.put('integrations', original.id, { ...original, fingerprint: 'changed' });
  assert.ok(Object.values(plans()).every((p) => p.expired && p.status !== 'passed'));
  assert.equal(agent().reviewer, false);
  assert.equal(agent().developer, false);
});

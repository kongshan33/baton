import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Registry } from '../../src/agents/registry.js';
import type { InputRequest, ResolveReceipt } from '../../src/domain/types.js';
import { App } from '../../src/server/app.js';
import { boundStop, taskStopReceipt } from '../../src/server/task-stop.js';
import type { Principal, ResolveAction } from '../../src/server/types.js';
import { readRecovery, recoveryTicket } from '../../src/store/recovery.js';
import { askRouting } from '../../src/workflow/dispatch.js';
import { previewRouting } from '../../src/workflow/routing-facts.js';
import { setup } from '../support/helpers.js';
import { rejectedCommands } from '../fixtures/resolve-action.js';

const owner: Principal = { id: 'a', role: 'owner', generation: 1, projects: ['p'], tokenHash: '' };
test('42.5.1 same-item Web commands persist a single manual probe and reject mixed authority', (t) => {
  const h = setup();
  t.after(() => h.close());
  h.store.put('projects', 'p', {
    id: 'p',
    name: 'p',
    repo: h.workspace,
    workflow: { developer: 'dev', reviewers: [], checks: [], humanRequired: false },
  });
  const app = new App(h.store, h.dir, () => {
    throw Error('unexpected launch');
  });
  const fixture = join(h.dir, 'example-tool');
  writeFileSync(fixture, 'version one', { mode: 0o755 });
  const config = new Registry(h.store).register({
    id: 'dev',
    kind: 'codex',
    command: [fixture],
    environment: 'builtin',
    version: '1',
    declared: ['developer'],
  });
  const task = h.task();
  h.core.queue(task.id);
  const queued = h.core.task(task.id);
  askRouting(h.core, queued, previewRouting(h.store, queued), 'no_eligible');
  const request = h.store.all<InputRequest>('requests')[0];
  const original = {
    projectId: 'p',
    taskId: task.id,
    itemId: 'task:' + task.id,
    requestId: request.id,
  };
  const web = (method: string, args: Record<string, unknown>) =>
    app.dispatch(owner, method, args, 'command_center', 'session');
  const view: ResolveAction = web('resolve_action_get', original);
  assert.equal(view.roles[0].canRetry, true);
  assert.equal(view.canContinueAfterPass, false);
  assert.equal(JSON.stringify(view).includes(config.fingerprint), false);
  const cmd = {
    ...original,
    version: view.version,
    action: 'reverify',
    roleKey: view.roles[0].roleKey,
    continueAfterPass: false,
    idempotencyKey: 'one',
  };
  let calls = 0;
  app.integrations.recertify = (id, roles, identityOnly, bind) => {
    calls++;
    assert.equal(id, 'dev');
    assert.deepEqual(roles, ['developer']);
    assert.equal(identityOnly, false);
    h.store.tx(() => {
      h.store.put('service_meta', 'certify-attempt:one', {
        attemptId: 'one',
        integrationId: id,
        roles,
        status: 'certifying',
      });
      bind!('one');
    });
    return { integrationId: 'dev', roles: ['developer'], status: 'certifying' };
  };
  assert.throws(() => app.dispatch(owner, 'resolve_action_set', cmd, 'cli'), { status: 403 });
  assert.throws(() => app.dispatch(owner, 'resolve_action_set', cmd, 'command_center'), {
    status: 403,
  });
  for (const [example, status, label] of rejectedCommands) {
    const args = { ...cmd, ...example };
    assert.throws(() => web('resolve_action_set', args), { status }, label);
  }
  writeFileSync(fixture, 'version two');
  const changed: ResolveAction = web('resolve_action_get', {
    ...original,
    returnId: view.returnId,
  });
  assert.equal(changed.roles[0].reason, 'identity_changed');
  writeFileSync(fixture, 'version three');
  assert.throws(
    () =>
      web('resolve_action_set', {
        ...cmd,
        version: changed.version,
        roleKey: changed.roles[0].roleKey,
      }),
    { status: 409 },
  );
  writeFileSync(fixture, 'version one');
  assert.equal(calls, 0);
  const result: ResolveReceipt = web('resolve_action_set', cmd);
  assert.equal(result.certification, 'certifying');
  assert.equal(result.continuation, 'manual');
  assert.equal(web('resolve_action_set', cmd).duplicate, true);
  assert.throws(() => web('resolve_action_set', { ...cmd, continueAfterPass: true }), {
    status: 409,
  });
  assert.equal(
    web('resolve_action_get', { ...original, returnId: view.returnId }).blockedBy,
    'certifying',
  );
  assert.equal(calls, 1);
  const ticket = recoveryTicket({ id: 'a', generation: 1 }, cmd.idempotencyKey);
  assert.equal(readRecovery(h.store, ticket)?.intent?.role.fingerprint, config.fingerprint);
  assert.deepEqual(
    web('resolve_receipt_get', { projectId: 'p', taskId: task.id, idempotencyKey: 'one' }),
    result,
  );
  assert.equal(h.core.task(task.id).status, 'WAITING_INPUT');
});

test('42.5.2 a cancel receipt holds execution until the core observes a stop', (t) => {
  const h = setup();
  t.after(() => h.close());
  const task = h.start();
  const before = taskStopReceipt(h.store, task, true);
  let writes = 0;
  const cancel = () => {
    writes++;
    h.core.cancel(task.id);
    return h.core.task(task.id);
  };
  const submit = (version: string) =>
    boundStop(h.store, h.core.task(task.id), true, 'one', version, cancel);
  assert.throws(() => submit('stale'), { status: 409 });
  const pending = submit(before.version);
  assert.equal(pending.accepted, true);
  assert.equal(pending.stopConfirmed, false);
  assert.equal(pending.executionHeld, true);
  assert.equal(submit(before.version).duplicate, true);
  assert.equal(writes, 1);
  assert.equal(boundStop(h.store, h.core.task(task.id), true, 'one').state, 'requested');
  assert.throws(() => boundStop(h.store, h.core.task(task.id), true, 'missing'), { status: 404 });
  h.core.step();
  const final = boundStop(h.store, h.core.task(task.id), true, 'one');
  assert.equal(final.stopConfirmed, true);
  assert.equal(final.status, 'CANCELLED');
  assert.equal(final.executionHeld, false);
});

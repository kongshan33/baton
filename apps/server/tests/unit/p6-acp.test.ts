import { routeFull } from '../../src/workflow/router.js';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { scenario } from '../support/scenario.js';
import { App } from '../../src/server/app.js';
import type { Job } from '../../src/agents/native-driver.js';
import { Registry } from '../../src/agents/registry.js';
import { tmpdir } from 'node:os';
import { Store } from '../../src/store/store.js';
import { certifyAcp, codexQaProbeIssue } from '../../src/workflow/acp-certification.js';
import { REQUIRED_CAPABILITIES } from '../../src/domain/integration.js';
import { Integrations, parseCommand } from '../../src/agents/integrations.js';

test('Codex QA cannot certify a missing native read probe or a failed command/exec', () => {
  const db = '/fixture/native.sqlite';
  const offline = Boolean(process.env.BATON_CHECK_PEER);
  const proof: NonNullable<Job['sandboxEvidence']> = {
    enforcement: offline ? 'baton-offline-seatbelt' : 'codex-native',
    roleHome: '/fixture/role',
    capability: 'qa_write_scope',
    profile: 'baton-qa-' + 'a'.repeat(24),
    passed: true,
    readDenied: { [db]: true, '/fixture/role/.codex/config.toml': true },
  };
  assert.equal(codexQaProbeIssue({ sandboxEvidence: proof }, db), null);
  const invalid: Partial<NonNullable<Job['sandboxEvidence']>>[] = [
    { enforcement: offline ? 'codex-native' : 'baton-offline-seatbelt' },
    { enforcement: undefined },
    { readDenied: undefined },
    { readDenied: { '/different/native.sqlite': true } },
    { readDenied: { [db]: false } },
    { readDenied: { ...proof.readDenied, '/fixture/blind-checks': false } },
    ...(offline ? [{ readDenied: { [db]: true } }] : []),
    { profile: 'read-only' },
  ];
  for (const change of invalid)
    assert.equal(
      codexQaProbeIssue({ sandboxEvidence: { ...proof, ...change } }, db),
      'qa_evidence_missing',
    );
  assert.equal(
    codexQaProbeIssue(
      { sandboxEvidence: proof, error: 'RuntimeError:codex_qa_canary_unavailable' },
      db,
    ),
    'codex_qa_canary_unavailable',
  );
});

test('ACP setup through the command center handles failure, retry, idempotency and removal', async () => {
  const h = scenario(),
    app = new App(h.store, h.dir, h.factory);
  const owner = { id: 'owner', role: 'owner' as const, projects: ['*'], tokenHash: '' };
  const params = { command: '/baton-no-such-bin', roles: ['reviewer'], idempotencyKey: 'same' };
  const call = (method: string, args: Record<string, unknown>) =>
    app.dispatch(owner, method, args, 'command_center');
  try {
    assert.throws(
      () =>
        app.dispatch(
          { ...owner, role: 'coordinator', projects: ['p'], channelClass: 'mcp' },
          'integrations_add',
          params,
          'mcp',
        ),
      { status: 403 },
    );
    assert.throws(() => app.dispatch(owner, 'integrations_add', params, 'cli'), { status: 403 });
    const setup = call('integrations_add', params);
    assert.equal(call('integrations_add', params).setupId, setup.setupId);
    await app.finishBackgroundWork();
    assert.equal(app.integrations.list()[0].failedStep, 'command_not_found');
    call('integrations_retry', { integrationId: setup.setupId });
    await app.finishBackgroundWork();
    await call('integrations_remove', { integrationId: setup.setupId });
    assert.deepEqual(app.integrations.list(), []);
  } finally {
    h.close();
  }
});
test(
  'ACP handshake uses agentInfo while a failed isolated developer probe grants no role',
  { skip: process.platform !== 'darwin' },
  async () => {
    const h = scenario(),
      app = new App(h.store, h.dir, h.factory);
    try {
      const setup = app.integrations.add(
        {
          command:
            '"/usr/bin/python3" "' + resolve('apps/server/tests/fixtures/acp-fixture.py') + '"',
          roles: ['developer'],
          idempotencyKey: 'fixture',
        },
        'command_center',
      );
      await app.finishBackgroundWork();
      const row = app.integrations.list()[0];
      assert.equal(row.name, 'baton-acp-fixture');
      assert.equal(row.failedStep, 'result_mismatch');
      assert.equal(new Registry(h.store).eligible(row.integrationId, 'developer'), false);
      await app.integrations.remove(setup.setupId);
      assert.equal(h.store.get('integrations', row.integrationId), undefined);
      assert.equal(new Registry(h.store).get(row.integrationId).removed, true);
      assert.equal(new Registry(h.store).eligible(row.integrationId, 'developer'), false);
    } finally {
      h.close();
    }
  },
);
test('restricted argv preserves quoted paths and rejects shell syntax', () => {
  assert.deepEqual(parseCommand('"/path with spaces" acp --mode="a b"'), [
    '/path with spaces',
    'acp',
    '--mode=a b',
  ]);
  for (const command of ['a | b', '"unterminated', 'a; b', 'a\nb'])
    assert.throws(() => parseCommand(command));
});
test(
  'QA-only ACP setup verifies scoped writes without granting development or review',
  { skip: process.platform !== 'darwin' },
  async () => {
    const h = scenario(),
      app = new App(h.store, h.dir, h.factory);
    try {
      const params = {
        command:
          '/usr/bin/python3 "' +
          resolve('apps/server/tests/fixtures/acp-fixture.py') +
          '" --certify-add',
        idempotencyKey: 'qa-only',
      };
      assert.throws(
        () =>
          app.integrations.add({ ...params, roles: ['qa_author', 'unknown'] }, 'command_center'),
        { status: 400 },
      );
      app.integrations.add({ ...params, roles: ['qa_author'] }, 'command_center');
      await app.finishBackgroundWork();
      const row = app.integrations.list()[0],
        registry = new Registry(h.store);
      assert.deepEqual(row.roles, ['qa_author']);
      assert.equal(row.status, 'ready', row.failedStep);
      assert.equal(registry.eligible(row.integrationId, 'qa_author'), true);
      assert.equal(registry.eligible(row.integrationId, 'developer'), false);
      assert.equal(registry.eligible(row.integrationId, 'reviewer'), false);
    } finally {
      h.close();
    }
  },
);
test(
  'successful isolated developer probe enables only the certified role',
  { skip: process.platform !== 'darwin' },
  async () => {
    const h = scenario(),
      app = new App(h.store, h.dir, h.factory);
    try {
      app.integrations.add(
        {
          command:
            '/usr/bin/python3 "' +
            resolve('apps/server/tests/fixtures/acp-fixture.py') +
            '" --certify-add',
          roles: ['developer'],
          idempotencyKey: 'pass',
        },
        'command_center',
      );
      await app.finishBackgroundWork();
      const row = app.integrations.list()[0],
        registry = new Registry(h.store);
      assert.equal(row.status, 'ready');
      assert.equal(registry.eligible(row.integrationId, 'developer'), true);
      assert.equal(registry.eligible(row.integrationId, 'reviewer'), false);
      const decision = routeFull({
        task: { id: 'review-fixture', phase: 'REVIEW' },
        integrations: [
          {
            id: row.integrationId,
            kind: 'acp',
            roleVerified: registry.eligible(row.integrationId, 'developer'),
            reviewerVerified: registry.eligible(row.integrationId, 'reviewer'),
            quota: 'ok',
            runtimeStatus: 'idle',
            maxConcurrency: 1,
            activeRuns: 0,
            recentVerifiedSuccesses: 0,
          },
        ],
      });
      assert.equal(decision.chosen, null);
      assert.deepEqual(decision.candidates[0].rejected, ['role_unverified']);

      h.store.put('attempts', 'busy', {
        driver: { name: row.integrationId },
        runId: 'busy',
        status: 'running',
      });
      await assert.rejects(app.integrations.remove(row.integrationId), { status: 409 });
    } finally {
      h.close();
    }
  },
);
test(
  'handshake deadline stops the unresponsive agent and its descendant',
  { skip: process.platform !== 'darwin' },
  async () => {
    const h = scenario(),
      app = new App(h.store, h.dir, h.factory);
    try {
      const setup = app.integrations.add(
        {
          command:
            '/usr/bin/python3 "' +
            resolve('apps/server/tests/fixtures/acp-fixture.py') +
            '" --hang-handshake',
          roles: ['developer'],
          idempotencyKey: 'hang',
        },
        'command_center',
      );
      await app.finishBackgroundWork();
      assert.equal(app.integrations.list()[0].failedStep, 'handshake_timeout');
      const root = resolve(h.dir, 'tmp/acp-connect');
      const dir = readdirSync(root).find((n) => n.startsWith(setup.setupId))!;
      const child = Number(readFileSync(resolve(root, dir, 'child.pid'), 'utf8'));
      assert.throws(() => process.kill(child, 0), { code: 'ESRCH' });
    } finally {
      h.close();
    }
  },
);
test(
  'reviewer requires three independent read-only fixture runs and gains no developer role',
  { skip: process.platform !== 'darwin' },
  async () => {
    const directory = mkdtempSync(resolve(tmpdir(), 'acp-review-'));
    const store = new Store(resolve(directory, 'control.sqlite'));
    try {
      const binary = resolve(directory, 'author');
      writeFileSync(
        binary,
        readFileSync(resolve('apps/server/tests/fixtures/certification-author.py')),
        { mode: 0o700 },
      );
      const registry = new Registry(store);
      registry.register({
        id: 'fixture-author',
        kind: 'codex',
        command: [binary],
        version: '1.0',
        environment: 'builtin',
        declared: [],
      });
      for (const capability of REQUIRED_CAPABILITIES.developer)
        registry.observe('fixture-author', capability, 'pass', 'test fixture');
      const setups = new Integrations(registry, directory, certifyAcp);
      setups.add(
        {
          command:
            '/usr/bin/python3 "' +
            resolve('apps/server/tests/fixtures/acp-fixture.py') +
            '" --certify-review',
          roles: ['reviewer'],
          idempotencyKey: 'review',
        },
        'command_center',
      );
      await setups.drain();
      const [row] = setups.list();
      assert.equal(row.status, 'ready');
      assert.equal(registry.eligible(row.integrationId, 'reviewer'), true);
      assert.equal(registry.eligible(row.integrationId, 'developer'), false);
    } finally {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);
test(
  'a credential echoed during certification never reaches the durable job',
  { skip: process.platform !== 'darwin' },
  async () => {
    const h = scenario(),
      app = new App(h.store, h.dir, h.factory);
    const name = 'acp-echo-' + randomUUID(),
      value = randomUUID();
    const previous = process.env.BATON_TEST_SECRET;
    process.env.BATON_TEST_SECRET = value;
    try {
      app.integrations.add(
        {
          name,
          command:
            '/usr/bin/python3 "' +
            resolve('apps/server/tests/fixtures/acp-fixture.py') +
            '" --echo-token',
          roles: ['developer'],
          envNames: ['BATON_TEST_SECRET'],
          idempotencyKey: 'echo',
        },
        'command_center',
      );
      await app.finishBackgroundWork();
      assert.equal(app.integrations.list()[0].status, 'certification_blocked');
      assert.equal(app.integrations.list()[0].failedStep, 'contract_invalid');
      const lab = resolve('work/p0/certify', name);
      const native = resolve(lab, readdirSync(lab)[0], 'native');
      for (const file of readdirSync(native).filter((f) => f.startsWith('native.sqlite')))
        assert.equal(readFileSync(resolve(native, file)).includes(value), false);
    } finally {
      if (previous === undefined) delete process.env.BATON_TEST_SECRET;
      else process.env.BATON_TEST_SECRET = previous;
      h.close();
    }
  },
);

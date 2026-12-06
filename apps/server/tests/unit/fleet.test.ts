import assert from 'node:assert/strict';
import test from 'node:test';
import { Registry } from '../../src/agents/registry.js';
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
    assert.equal(author().filesystemSandboxCertified, false);
    for (const c of ['qa_write_scope', 'filesystem_sandbox'])
      registry.observe('author', c, 'pass', 'fixture');
    assert.equal(author().qaWriteScopeCertified, true);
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
    h.store.put('integrations', 'author', { ...config, command: [h.dir + '/absent'] });
    assert.equal(author().runtimeStatus, 'offline');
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

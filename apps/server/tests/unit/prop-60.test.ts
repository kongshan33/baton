import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { App } from '../../src/server/app.js';
import { redact } from '../../src/server/redact.js';
import { scenario } from '../support/scenario.js';
test('Property 60: rejected credentials never enter setup, response, audit or database bytes', async () => {
  const h = scenario(),
    app = new App(h.store, h.dir, h.factory);
  const owner = { id: 'owner', role: 'owner' as const, projects: ['*'], tokenHash: '' };
  const name = 'BATON_PROP60_CUSTOM',
    previous = process.env[name];
  const secrets: string[] = [];
  const add = (command: string, envNames: string[]) =>
    app.dispatch(
      owner,
      'integrations_add',
      { command, envNames, roles: ['developer'], idempotencyKey: randomUUID() },
      'command_center',
    );
  try {
    for (let i = 0; i < 100; i++) {
      const secret = randomUUID();
      process.env[name] = secret;
      secrets.push(secret);
      assert.throws(() => add('agent ' + secret, [name]), { status: 400 });
      assert.throws(() => add('agent', [name + '=' + secret]), { status: 400 });
    }
    for (const invalid of [
      'LD_PRELOAD',
      'DYLD_INSERT_LIBRARIES',
      'PATH',
      'HOME',
      'TMPDIR',
      'NODE_OPTIONS',
      'PYTHONPATH',
    ])
      assert.throws(() => add('agent', [invalid]), { status: 400 });
    const result = add('/baton-fixture-missing', [name]);
    assert.equal(redact('log ' + process.env[name]), 'log [REDACTED]');
    await app.finishBackgroundWork();
    const audit = h.store.db
      .prepare("select doc from feed where kind='integration.rejected_secret'")
      .all();
    assert.equal(audit.length, 100);
    const contents = [
      JSON.stringify([result, audit, app.integrations.list()]),
      ...[h.store.path, h.store.path + '-wal']
        .filter(existsSync)
        .map((p) => readFileSync(p).toString('latin1')),
    ];
    for (const secret of secrets)
      for (const content of contents) assert.ok(!content.includes(secret));
  } finally {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
    h.close();
  }
});

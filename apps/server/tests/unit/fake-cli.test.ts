// Covers P1-05 (was tests/cli.test.ts).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { setup } from '../support/helpers.js';

test('P1-05 CLI persists task, input, execution and cancellation across separate processes', () => {
  const h = setup();
  try {
    const state = resolve(h.dir, 'cli-state');
    const policy = resolve(h.dir, 'policy.json');
    const spec = resolve(h.dir, 'task.json');
    writeFileSync(
      policy,
      JSON.stringify({
        projectId: 'p',
        source: 'CLI fixture authorization',
        workspaces: [h.workspace],
        actions: ['launch', 'deliver'],
      }),
    );
    writeFileSync(
      spec,
      JSON.stringify({
        projectId: 'p',
        goal: 'CLI goal',
        scope: 'fixture',
        acceptance: ['criterion-1'],
        workspace: h.workspace,
      }),
    );
    const cli = (...args: string[]) => {
      const r = spawnSync(
        process.execPath,
        [resolve('apps/server/build/src/cli/fake.js'), state, ...args],
        {
          encoding: 'utf8',
          timeout: 10_000,
        },
      );
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout);
    };
    cli('policy', policy);
    const t = cli('create', spec);
    cli('queue', t.id);
    cli('launch', t.id);
    cli('step');
    cli('input', t.id, 'cli', 'one', 'Keep this exact request');
    cli('step');
    const f = cli('show', t.id);
    assert.equal(f.task.goal, 'CLI goal');
    assert.equal(f.inputs[0].text, 'Keep this exact request');
    assert.equal(f.deliveries[0].status, 'consumed');
    cli('cancel', t.id);
    cli('step');
    const end = cli('show', t.id);
    assert.equal(end.task.status, 'CANCELLED');
    assert.equal(end.ownership.length, 0);
    const invalid = spawnSync(
      process.execPath,
      [resolve('apps/server/build/src/cli/fake.js'), state, 'queue', t.id],
      { encoding: 'utf8', timeout: 10_000 },
    );
    assert.equal(invalid.status, 1);
  } finally {
    h.close();
  }
});

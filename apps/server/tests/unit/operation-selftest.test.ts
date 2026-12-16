import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { enableOperations, operationTurn, reconcileOperations } from '../../src/core/operations.js';
import type { CheckRun } from '../../src/domain/types.js';
import { App } from '../../src/server/app.js';
import {
  clearSandboxSelftestMemoryCache,
  ensureSandboxSelftest,
  sandboxSelftestHandoff,
} from '../../src/workspace/selftest.js';
import { Workspaces } from '../../src/workspace/workspace.js';
import { scenario } from '../support/scenario.js';
import { waitForWorkers } from '../support/tick.js';

test(
  'check workers reuse only matching startup evidence and still enforce offline writes',
  { skip: process.platform !== 'darwin', timeout: 45000 },
  async (t) => {
    const h = scenario();
    const { core, driver } = h.core();
    t.after(() => {
      driver.close();
      h.close();
      clearSandboxSelftestMemoryCache();
    });
    const app = new App(h.store, h.dir, h.factory);
    const ws = new Workspaces(core, join(h.dir, 'artifacts'));
    const candidate = ws.freeze(h.id, true, { committedOnly: true });
    const audit = join(h.dir, 'sandbox-selftest.json');
    const read = () => readFileSync(audit, 'utf8');
    const owner = { taskId: h.id, resource: h.workspace };
    const argv = [
      process.execPath,
      '-e',
      `
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    assert.equal(fs.existsSync('calc.py'), true);
    assert.throws(() => fs.writeFileSync(process.argv[1], 'escaped'), {code:'EPERM'});
  `,
      audit,
    ];
    const run = async (kind: 'ordinary' | 'blind' | 'failure' | 'injected') => {
      const opts =
        kind === 'failure' || kind === 'injected'
          ? { selftest: () => ({ ok: kind === 'injected', detail: 'fixture' }) }
          : {};
      const turn = () =>
        operationTurn<CheckRun | undefined>(
          h.store,
          owner,
          () =>
            kind === 'blind'
              ? ws.probe(candidate.id, argv, 10000, opts)
              : ws.check(candidate.id, argv, 10000, opts),
          () => undefined,
        );
      assert.equal(turn(), undefined);
      assert.ok(await waitForWorkers(app, Date.now() + 15000));
      reconcileOperations(h.store, () => assert.fail('unexpected cancellation'));
      const result = turn();
      assert.ok(result);
      if (kind === 'failure') {
        assert.equal(result.infraReason, 'sandbox_unavailable');
        assert.equal(result.exitCode, null);
      } else {
        assert.equal(result.passed, true, JSON.stringify([result.error, result.stderr]));
        assert.equal(result.platform?.runner, 'seatbelt');
      }
    };

    const startup = ensureSandboxSelftest(h.dir, { force: true });
    assert.ok(startup.ok, startup.detail);
    const original = read();
    await run('ordinary');
    if (process.env.BATON_CHECK_PEER === undefined) assert.equal(read(), original);
    else assert.notEqual(read(), original);
    await run('failure');

    const beforeBlind = read();
    await run('blind');
    assert.notEqual(read(), beforeBlind);
    const worker = new URL('../../src/workflow/operation-worker.js', import.meta.url);
    enableOperations(h.store, worker, (ticket) =>
      sandboxSelftestHandoff(h.dir, { ...ticket, attempt: 'another-attempt' }),
    );
    const beforeMismatch = read();
    await run('ordinary');
    assert.notEqual(read(), beforeMismatch);

    // Neither the previous audit file nor a scripted success may warm a new controller.
    clearSandboxSelftestMemoryCache();
    writeFileSync(audit, original);
    ensureSandboxSelftest(h.dir, { probeRunner: () => startup });
    enableOperations(h.store, worker, (ticket) => sandboxSelftestHandoff(h.dir, ticket));
    await run('injected');
    assert.notEqual(read(), original);
  },
);

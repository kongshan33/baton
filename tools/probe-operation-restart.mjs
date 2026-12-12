// 41.3.8. Run after build:test. All writes and the killed controller belong to this fixture.
import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Registry } from '../apps/server/build/src/agents/registry.js';
import {
  activeOperation,
  intentOf,
  operationDir,
} from '../apps/server/build/src/core/operations.js';
import { App } from '../apps/server/build/src/server/app.js';
import { Store } from '../apps/server/build/src/store/store.js';
import { start } from '../apps/server/build/tests/acceptance/trusted-delivery.js';
import { ScriptedDriver } from '../apps/server/build/tests/support/scenario.js';

const file = fileURLToPath(import.meta.url);
const [role, root, kind] = process.argv.slice(2);
const guard = `
from pathlib import Path
import json, subprocess, sys, time
sys.path.insert(0, 'packages/harness')
from supervisor import TreeGuard
proc = subprocess.Popen(sys.argv[1:], start_new_session=True)
tree = TreeGuard(proc)
try:
    proc.wait(timeout=120)
finally:
    result = tree.stop()
    Path(sys.argv[-1], 'cleanup.json').write_text(json.dumps(result))
sys.exit(proc.returncode or 0)
`;
async function until(fn) {
  const deadline = Date.now() + 30000;
  while (!fn()) {
    assert.ok(Date.now() < deadline, 'timed out waiting for execution evidence');
    await delay(10);
  }
}
async function crash() {
  assert.ok(process.connected && root.startsWith(resolve('work/p0/restart-')));
  const f = await start({ after() {} }, undefined, root, kind === 'C' ? {} : undefined);
  const q = kind === 'W' ? await f.enqueue() : null;
  if (q) f.hook('pre-commit', 'sleep 3');
  f.tick();
  const owner = q ? 'merge:' + q.entryId : 'task:' + f.taskId;
  const row = activeOperation(f.store, owner);
  const intent = intentOf(row);
  assert.equal(intent.action, q ? 'hooks' : 'check');
  const dir = operationDir(f.store, row.id);
  await until(() => existsSync(join(dir, q ? 'pre-commit' : 'claim-' + intent.attempt)));
  writeFileSync(
    join(root, kind),
    JSON.stringify({
      dir: f.dir,
      id: row.id,
      owner,
      taskId: f.taskId,
      attempt: intent.attempt,
      entry: q?.entryId,
      at: Date.now(),
    }),
  );
  assert.ok(!existsSync(join(dir, 'result.json')));
  process.kill(process.pid, 'SIGKILL');
}
async function recover(k) {
  const child = fork(file, ['controller', root, k]);
  const [code, signal] = await once(child, 'exit');
  assert.equal(code, null);
  assert.equal(signal, 'SIGKILL');
  const job = JSON.parse(readFileSync(join(root, k), 'utf8'));
  const db = new Store(join(job.dir, 'control.sqlite'));
  try {
    const app = new App(
      db,
      job.dir,
      (id) =>
        new ScriptedDriver(join(job.dir, 'execution.sqlite'), new Registry(db).get(id), 'normal'),
    );
    const before = activeOperation(db, job.owner);
    assert.equal(before.id, job.id);
    assert.equal(before.state, 'running');
    app.tick();
    const seen = activeOperation(db, job.owner);
    if (seen) assert.equal(seen.state, 'unknown');
    if (job.entry) {
      assert.ok(seen);
      const ack = app.dispatch(
        { id: 'owner', role: 'owner', projects: ['p'], tokenHash: '' },
        'merge_cancel',
        { entryId: job.entry },
        'command_center',
      );
      assert.equal(ack.stopRequested, true);
      assert.equal(ack.cancelled, false);
    }
    await until(() => {
      if (activeOperation(db, job.owner)) app.tick();
      return !activeOperation(db, job.owner);
    });
    const rows = db.db
      .prepare('SELECT id,state,result_hash FROM operations WHERE owner=?')
      .all(job.owner);
    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.id, job.id);
    assert.ok(row.result_hash);
    assert.equal(row.state, job.entry ? 'cancelled' : 'applied');
    if (job.entry)
      assert.equal(
        db.db.prepare('SELECT state FROM merge_entries WHERE id=?').get(job.entry).state,
        'cancelled',
      );
    else assert.deepEqual(db.get('pipelines', job.taskId).baselineIds, [job.attempt]);
    console.log(
      JSON.stringify({
        executor: k,
        controller: child.pid,
        signal,
        restartedIn: process.pid,
        observed: seen?.state ?? row.state,
        claimedBeforeKill: job.at,
        finished: Date.now(),
        attempt: job.attempt,
        operations: rows.length,
        ...row,
      }),
    );
  } finally {
    db.close();
  }
}
if (role === 'controller') await crash();
else if (role === 'observer') {
  for (const k of ['C', 'W']) await recover(k);
} else {
  const temp = mkdtempSync(resolve('work/p0/restart-'));
  const python = resolve('work/p0/venv/bin/python');
  const run = spawnSync(python, ['-I', '-c', guard, process.execPath, file, 'observer', temp], {
    timeout: 140000,
    stdio: 'inherit',
    env: {
      HOME: temp,
      TMPDIR: temp,
      PATH: process.env.PATH,
      BATON_PYTHON: python,
      GIT_ALLOW_PROTOCOL: 'file',
    },
  });
  const cleanup = JSON.parse(readFileSync(join(temp, 'cleanup.json'), 'utf8'));
  console.log(
    JSON.stringify({
      quiescent: cleanup.quiescent,
      tracked: cleanup.tracked.length,
      remaining: cleanup.remaining,
      errors: cleanup.errors,
    }),
  );
  assert.equal(cleanup.quiescent, true);
  rmSync(temp, { recursive: true, force: true });
  assert.equal(run.status, 0);
}

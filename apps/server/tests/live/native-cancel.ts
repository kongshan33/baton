import { mkdirSync, writeFileSync, existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Store } from '../../src/store/store.js';
import { Core } from '../../src/core/core.js';
import { Registry } from '../../src/agents/registry.js';
import { NativeDriver } from '../../src/agents/native-driver.js';
const dir = resolve('work/p2', 'live-cancel-' + randomUUID());
const cwd = resolve(dir, 'fixture');
mkdirSync(cwd, { recursive: true });
writeFileSync(
  resolve(cwd, 'delayed.py'),
  'import time\nfrom pathlib import Path\nPath("started").touch()\ntime.sleep(20)\nPath("late").touch()\n',
);
let store = new Store(resolve(dir, 'control.sqlite'));
const cfg = new Registry(store).register({
  id: 'claude',
  kind: 'claude',
  command: [realpathSync('/Users/river/.local/bin/claude')],
  version: '2.1.90',
  environment: 'builtin',
  declared: ['execute', 'stop'],
});
let driver = new NativeDriver(
  resolve(dir, 'native'),
  cfg,
  resolve('work/p0/venv/bin/python'),
  resolve('packages/harness/runtime/worker.py'),
);
let core = new Core(store, driver);
core.policy('p', 'authorized isolated cancellation regression', [cwd], ['launch', 'deliver']);
const t = core.create({
  projectId: 'p',
  goal: 'Run python3 delayed.py once in foreground. Do not read or change files. Do nothing else.',
  scope: 'isolated delayed-write fixture',
  acceptance: ['cancel leaves no late write'],
  workspace: cwd,
});
core.queue(t.id);
driver.close();
store.close();
const host = spawn(
  process.execPath,
  [resolve('apps/server/build/tests/fixtures/native-host.js'), dir, 'claude', t.id],
  {
    stdio: 'ignore',
  },
);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => boolean, timeout: number) {
  const deadline = Date.now() + timeout;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error('condition_timeout');
    await sleep(100);
  }
}
let result: Record<string, unknown> = {
  case: 'real_controller_crash_cancel',
  harness: 'claude',
  directory: dir,
  passed: false,
};
try {
  await until(() => existsSync(resolve(cwd, 'started')), 90_000);
  const exit = once(host, 'exit');
  host.kill('SIGKILL');
  await exit;
  store = new Store(resolve(dir, 'control.sqlite'));
  driver = new NativeDriver(
    resolve(dir, 'native'),
    cfg,
    resolve('work/p0/venv/bin/python'),
    resolve('packages/harness/runtime/worker.py'),
  );
  core = new Core(store, driver);
  const runId = core.task(t.id).activeRun!;
  const resumedExisting = driver.inspect(runId) === 'running';
  core.recover();
  const attempts = core.facts(t.id).attempts.length;
  core.cancel(t.id);
  core.step();
  await until(() => {
    core.recover();
    return core.task(t.id).status === 'CANCELLED';
  }, 30_000);
  await sleep(21_000);
  const job = driver.job(runId)!;
  result = {
    ...result,
    runId,
    resumedExisting,
    attempts,
    lateWrite: existsSync(resolve(cwd, 'late')),
    cleanup: job.cleanup,
    passed:
      resumedExisting &&
      attempts === 1 &&
      !existsSync(resolve(cwd, 'late')) &&
      job.cleanup?.quiescent === true,
  };
  if (!result.passed) process.exitCode = 1;
} catch (e) {
  result.error = e instanceof Error ? e.message : 'unknown';
  process.exitCode = 1;
} finally {
  if (host.exitCode === null && host.signalCode === null) host.kill('SIGKILL');
  driver.close();
  store.close();
  writeFileSync(resolve(dir, 'acceptance.json'), JSON.stringify(result, null, 2));
  writeFileSync(resolve('work/p2/latest-cancel.txt'), dir + '\n');
  console.log(JSON.stringify(result));
}

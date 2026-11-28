import { Store } from '../../src/store/store.js';
import { FakeDriver } from '../../src/agents/fake-driver.js';
import { Core } from '../../src/core/core.js';
import type { CrashPoint } from '../../src/domain/types.js';
import { resolve } from 'node:path';
const [dir, taskId, point, operation] = process.argv.slice(2);
const store = new Store(resolve(dir, 'control.sqlite'));
const driver = new FakeDriver(resolve(dir, 'fake.sqlite'));
const core = new Core(store, driver, () => 1_000_000);
store.fault = (p) => {
  if (p === (point as CrashPoint)) process.kill(process.pid, 'SIGKILL');
};
if (operation === 'launch') core.launch(taskId);
else core.step();
store.close();
driver.close();

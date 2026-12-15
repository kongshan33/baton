import { harnessPython } from '../../src/domain/harness-python.js';
import { resolve } from 'node:path';
import { Store } from '../../src/store/store.js';
import { Core } from '../../src/core/core.js';
import { Registry } from '../../src/agents/registry.js';
import { NativeDriver } from '../../src/agents/native-driver.js';
const [dir, id, taskId] = process.argv.slice(2);
const store = new Store(resolve(dir, 'control.sqlite'));
const config = new Registry(store).get(id);
const driver = new NativeDriver(
  resolve(dir, 'native'),
  config,
  harnessPython(),
  resolve('packages/harness/runtime/worker.py'),
);
const core = new Core(store, driver);
core.launch(taskId);
core.step();
console.log(core.task(taskId).activeRun);
setInterval(() => {
  driver.ensureSupervisors();
  core.recover();
}, 200);

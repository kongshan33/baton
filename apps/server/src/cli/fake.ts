import { resolve } from 'node:path';
import { mkdirSync, readFileSync } from 'node:fs';
import { Store } from '../store/store.js';
import { Core } from '../core/core.js';
import { FakeDriver } from '../agents/fake-driver.js';
import type { Phase } from '../domain/types.js';

const [directory, command, ...args] = process.argv.slice(2);
if (!directory || !command) {
  console.error(
    'Usage: fake <state-directory> policy|create|queue|launch|step|recover|show|input|cancel|pause|ask|answer|advance|fake-complete [args]\npolicy/create read a JSON file; P1 supports only the durable fake driver.',
  );
  process.exitCode = 2;
} else {
  let store: Store | undefined;
  let driver: FakeDriver | undefined;
  try {
    mkdirSync(resolve(directory), { recursive: true });
    store = new Store(resolve(directory, 'control.sqlite'));
    driver = new FakeDriver(resolve(directory, 'fake.sqlite'));
    const core = new Core(store, driver);
    let result: unknown;
    const file = () => JSON.parse(readFileSync(args[0], 'utf8'));
    switch (command) {
      case 'policy': {
        const p = file();
        core.policy(p.projectId, p.source, p.workspaces, p.actions);
        result = { saved: true };
        break;
      }
      case 'create':
        result = core.create(file());
        break;
      case 'queue':
        core.queue(args[0]);
        result = core.facts(args[0]);
        break;
      case 'launch':
        core.launch(args[0]);
        result = core.facts(args[0]);
        break;
      case 'step':
        core.recover();
        result = { dispatched: core.step() };
        break;
      case 'recover':
        core.recover();
        result = { reconciled: true };
        break;
      case 'show':
        result = core.facts(args[0]);
        break;
      case 'input':
        result = core.input(args[0], args[1], args[2], args[3]);
        break;
      case 'cancel':
        core.cancel(args[0]);
        result = core.facts(args[0]);
        break;
      case 'pause':
        core.pause(args[0]);
        result = core.facts(args[0]);
        break;
      case 'ask':
        core.ask(args[0], args[1]);
        result = core.facts(args[0]);
        break;
      case 'answer':
        core.answer(args[0], args[1]);
        result = { saved: true };
        break;
      case 'advance':
        core.advance(args[0], args[1] as Phase);
        result = core.facts(args[0]);
        break;
      case 'fake-complete': {
        const t = core.task(args[0]);
        if (!t.activeRun) throw new Error('no run');
        driver.finish(t.activeRun);
        result = { accepted: core.completed(args[1], t.activeRun, t.specVersion) };
        break;
      }
      default:
        throw new Error('unknown command');
    }
    console.log(JSON.stringify(result, null, 2));
  } catch (e) {
    console.error(e instanceof Error ? e.message : 'command failed');
    process.exitCode = 1;
  } finally {
    driver?.close();
    store?.close();
  }
}

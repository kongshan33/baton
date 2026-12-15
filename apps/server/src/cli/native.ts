import { harnessPython } from '../domain/harness-python.js';
import { readFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Store } from '../store/store.js';
import { Core } from '../core/core.js';
import { Registry } from '../agents/registry.js';
import { NativeDriver } from '../agents/native-driver.js';
import { Contexts, type Access } from '../knowledge/context.js';
import { Workspaces } from '../workspace/workspace.js';
import type { Candidate, CheckRun } from '../domain/types.js';
const [directory, integration, command, ...args] = process.argv.slice(2);
let store: Store | undefined;
let driver: NativeDriver | undefined;
try {
  if (!directory || !integration)
    throw new Error(
      'Usage: native <state-dir> register <config.json> | <integration-id> <policy|create|queue|launch|probe-launch|step|show|cancel|context|page|handoff|freeze|check|certify> [args]',
    );
  mkdirSync(resolve(directory), { recursive: true });
  store = new Store(resolve(directory, 'control.sqlite'));
  const registry = new Registry(store);
  if (integration === 'register') {
    const config = registry.register(JSON.parse(readFileSync(command, 'utf8')));
    console.log(
      JSON.stringify({
        id: config.id,
        fingerprint: config.fingerprint,
        developerEnabled: registry.eligible(config.id, 'developer'),
      }),
    );
  } else {
    const config = registry.get(integration);
    driver = new NativeDriver(
      resolve(directory, 'native'),
      config,
      harnessPython(),
      resolve('packages/harness/runtime/worker.py'),
      undefined,
      store,
    );
    const core = new Core(store, driver);
    const contexts = new Contexts(core);
    const ws = new Workspaces(core, resolve(directory, 'artifacts'));
    let result: unknown;
    const access = (id: string): Access => ({
      projectId: core.task(id).projectId,
      taskId: id,
      role: 'coordinator',
    });
    switch (command) {
      case 'policy': {
        const p = JSON.parse(readFileSync(args[0], 'utf8'));
        core.policy(p.projectId, p.source, p.workspaces, p.actions);
        result = { saved: true };
        break;
      }
      case 'create':
        result = core.create(JSON.parse(readFileSync(args[0], 'utf8')));
        break;
      case 'queue':
        core.queue(args[0]);
        result = core.task(args[0]);
        break;
      case 'launch':
      case 'probe-launch': {
        if (command === 'launch' && !registry.eligible(integration, 'developer'))
          throw new Error('integration has no current passing probe');
        // Probe launch is an explicit local operator action, never enabled by the manifest alone.
        driver.context = contexts
          .assemble({ ...access(args[0]), role: 'developer' })
          .pages.join('');
        core.launch(args[0]);
        result = core.task(args[0]);
        break;
      }
      case 'step':
        driver.ensureSupervisors();
        core.recover();
        result = { dispatched: core.step() };
        break;
      case 'show':
        result = core.facts(args[0]);
        break;
      case 'cancel':
        core.cancel(args[0]);
        result = core.task(args[0]);
        break;
      case 'pause':
        core.pause(args[0]);
        result = core.task(args[0]);
        break;
      case 'revise':
        core.revise(args[0], args[1]);
        result = core.task(args[0]);
        break;
      case 'input':
        result = core.input(args[0], args[1], args[2], args[3]);
        break;
      case 'context': {
        const { pages, ...snapshot } = contexts.assemble(access(args[0]));
        result = { ...snapshot, pageCount: pages.length };
        break;
      }
      case 'page':
        result = contexts.readPage(access(args[0]), args[1], Number(args[2]));
        break;
      case 'log':
        result = contexts.readLog(
          access(args[0]),
          args[1],
          args[2] as 'stdout' | 'stderr',
          Number(args[3] ?? 0),
        );
        break;
      case 'memory-import': {
        const options = JSON.parse(readFileSync(args[2], 'utf8'));
        result = contexts.import(access(args[0]), core.task(args[0]).workspace, args[1], options);
        break;
      }
      case 'memory-search':
        result = contexts.search(access(args[0]), args[1] ?? '');
        break;
      case 'memory-deprecate':
        contexts.deprecate(access(args[0]), args[1]);
        result = { deprecated: true };
        break;
      case 'memory-reindex':
        contexts.rebuildIndex();
        result = { rebuilt: true };
        break;
      case 'handoff':
        result = contexts.handoff({ ...access(args[0]), role: 'developer' });
        break;
      case 'freeze':
        result = ws.freeze(args[0]);
        break;
      case 'check':
        result = ws.check(args[0], JSON.parse(readFileSync(args[1], 'utf8')));
        break;
      case 'certify': {
        const job = driver.job(args[0]);
        const c = store.get<Candidate>('candidates', args[1]);
        const check = store.get<CheckRun>('checks', args[2]);
        if (!job || !c || !check) throw new Error('probe artifacts missing');
        registry.certify(integration, job, c, check);
        result = {
          developerEnabled: registry.eligible(integration, 'developer'),
          reviewerEnabled: registry.eligible(integration, 'reviewer'),
        };
        break;
      }
      default:
        throw new Error('unknown native command');
    }
    console.log(JSON.stringify(result, null, 2));
  }
} catch (e) {
  console.error(e instanceof Error ? e.message : 'native operation failed');
  process.exitCode = 1;
} finally {
  driver?.close();
  store?.close();
}

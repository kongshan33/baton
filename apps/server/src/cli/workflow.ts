import { harnessPython } from '../domain/harness-python.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Store } from '../store/store.js';
import { enableOperations, reconcileOperations } from '../core/operations.js';
import { Core } from '../core/core.js';
import { Registry } from '../agents/registry.js';
import { NativeDriver } from '../agents/native-driver.js';
import { Workflow } from '../workflow/workflow.js';
import { Experiences } from '../knowledge/experience.js';
import type { Finding, Review, Task } from '../domain/types.js';
const [directory, command, taskId, ...args] = process.argv.slice(2);
let store: Store | undefined;
try {
  if (!directory || !command || !taskId)
    throw new Error(
      'Usage: workflow <state-dir> <configure|tick|run|show|approve|answer|resume|cancel|experience-propose|experience-activate|experience-list> <task-id> [args]',
    );
  store = new Store(resolve(directory, 'control.sqlite'));
  const db = store,
    registry = new Registry(db);
  const factory = (id: string) =>
    new NativeDriver(
      resolve(directory, 'native'),
      registry.get(id),
      harnessPython(),
      resolve('packages/harness/runtime/worker.py'),
      undefined,
      db,
    );
  enableOperations(db, new URL('../workflow/operation-worker.js', import.meta.url));
  const flow = new Workflow(
    db,
    factory,
    resolve(directory, 'artifacts'),
    Date.now,
    undefined,
    true,
  );
  function tick(id: string) {
    reconcileOperations(
      db,
      (i) => {
        const d = factory(flow.get(i.taskId).developer);
        try {
          new Core(db, d).confirmCheckStop(i.taskId);
        } finally {
          d.close();
        }
      },
      id,
    );
    return flow.tick(id);
  }
  let result: unknown;
  if (command === 'configure')
    result = flow.configure(taskId, JSON.parse(readFileSync(args[0], 'utf8')));
  else if (command === 'tick') result = tick(taskId);
  else if (command === 'run') {
    const seconds = Number(args[0] ?? 600);
    if (!Number.isFinite(seconds) || seconds < 1 || seconds > 3600)
      throw new Error('watch duration must be 1..3600 seconds');
    const deadline = Date.now() + seconds * 1000;
    do {
      const task = tick(taskId);
      if (
        !task.activeRun &&
        ['DONE', 'FAILED', 'CANCELLED', 'WAITING_INPUT', 'PAUSED'].includes(task.status)
      ) {
        result = task;
        break;
      }
      await new Promise((r) => setTimeout(r, 250));
    } while (Date.now() < deadline);
    if (!result) {
      result = { task: db.get<Task>('tasks', taskId), watchExpired: true };
      process.exitCode = 2;
    }
  } else if (command === 'show') {
    const p = flow.get(taskId),
      driver = factory(p.developer),
      core = new Core(db, driver);
    try {
      const facts = core.facts(taskId);
      result = {
        pipeline: p,
        ...facts,
        reviews: db.all<Review>('reviews').filter((r) => r.taskId === taskId),
        findings: db.all<Finding>('findings').filter((f) => f.taskId === taskId),
        statistics: {
          attempts: facts.attempts.length,
          repairs: facts.task.repairRounds,
          infraFailures: p.failures.length,
          executionMs: facts.task.spentMs,
          models: facts.attempts.map((a) => ({ runId: a.runId, phase: a.phase, ...a.driver })),
          nativeUsage: 'not integrated',
        },
      };
    } finally {
      driver.close();
    }
  } else if (command === 'approve') {
    flow.approve(taskId, args[0], args[1] ?? '');
    result = { accepted: true };
  } else if (command === 'resume') {
    flow.resume(taskId);
    result = { resumed: true };
  } else {
    const p = flow.get(taskId),
      driver = factory(p.developer),
      core = new Core(db, driver),
      memories = new Experiences(core);
    try {
      if (command === 'cancel') {
        core.cancel(taskId);
        core.step();
        result = core.task(taskId);
      } else if (command === 'answer') {
        const request = core.facts(taskId).requests.find((r) => r.id === args[0]);
        if (!request) throw new Error('request not in task');
        core.answer(request.id, args[1]);
        result = { answered: true };
      } else if (command === 'experience-propose') {
        const m = JSON.parse(readFileSync(args[0], 'utf8'));
        result = memories.propose(taskId, m.content, m.environment, m.sources);
      } else if (command === 'experience-activate') {
        const m = db.get<{ taskId: string }>('experiences', args[0]);
        if (m?.taskId !== taskId) throw new Error('experience not in task');
        result = memories.activate(args[0]);
      } else if (command === 'experience-list')
        result = memories.retrieve(taskId, registry.get(p.developer).fingerprint);
      else throw new Error('unknown workflow command');
    } finally {
      driver.close();
    }
  }
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'workflow operation failed');
  process.exitCode = 1;
} finally {
  store?.close();
}

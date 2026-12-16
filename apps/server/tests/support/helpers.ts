import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { Core } from '../../src/core/core.js';
import { Store } from '../../src/store/store.js';
import { freshStore } from './fresh-store.js';
import { FakeDriver } from '../../src/agents/fake-driver.js';
import type { Effect, Phase, Task } from '../../src/domain/types.js';
/** Injected clock: tests advance time explicitly instead of sleeping. */
export function clock(start = 1_000_000) {
  let t = start;
  return {
    now: () => t,
    advance(ms: number) {
      t += ms;
    },
  };
}
/** Run `core.step()` until it reports no work; fails instead of spinning forever. */
export function drain(core: Pick<Core, 'step'>, limit = 1000) {
  for (let steps = 0; steps < limit; steps++) if (!core.step()) return steps;
  throw new Error(`core did not become idle within ${limit} steps`);
}
export function setup() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(resolve(base, 'test-'));
  const workspace = resolve(dir, 'repo');
  mkdirSync(workspace);
  const time = clock();
  let store = freshStore(dir);
  let driver = new FakeDriver(resolve(dir, 'fake.sqlite'));
  let core = new Core(store, driver, time.now);
  core.policy('p', 'explicit fixture authorization', [workspace], ['launch', 'deliver']);
  const h = {
    dir,
    workspace,
    get core() {
      return core;
    },
    get driver() {
      return driver;
    },
    get store() {
      return store;
    },
    advanceTime(ms: number) {
      time.advance(ms);
    },
    restart() {
      driver.close();
      store.close();
      store = new Store(resolve(dir, 'control.sqlite'));
      driver = new FakeDriver(resolve(dir, 'fake.sqlite'));
      core = new Core(store, driver, time.now);
    },
    task(options: Partial<Parameters<Core['create']>[0]> = {}) {
      return core.create({
        projectId: 'p',
        goal: 'add numbers',
        scope: 'fixture only',
        acceptance: ['adds', 'handles-negative'],
        workspace,
        ...options,
      });
    },
    start(options: Partial<Parameters<Core['create']>[0]> = {}) {
      const t = h.task(options);
      core.queue(t.id);
      core.launch(t.id);
      core.step();
      return core.task(t.id);
    },
    effect(kind: string) {
      return store
        .all<Effect>('effects')
        .filter((e) => e.kind === kind)
        .at(-1)!;
    },
    finishAttempt(t: Task) {
      const current = core.task(t.id);
      driver.finish(current.activeRun!);
      core.completed('complete-' + current.activeRun, current.activeRun!, current.specVersion);
    },
    finalizable() {
      const t = h.start();
      for (const phase of ['IMPLEMENT', 'VERIFY', 'REVIEW', 'FINALIZE'] as Phase[]) {
        h.finishAttempt(t);
        core.advance(t.id, phase);
        core.launch(t.id);
        core.step();
      }
      h.finishAttempt(t);
      return core.task(t.id);
    },
    gate(t: Task) {
      return {
        candidateId: 'fake-candidate',
        specVersion: t.specVersion,
        inputSeq: t.inputSeq,
        taskVersion: t.version,
        acceptanceIds: t.acceptance,
        checksPassed: true,
        reviewPassed: true,
        unresolvedFindings: 0,
      };
    },
    close() {
      driver.close();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return h;
}

// P6 task 16.14: Property 66 — the dependency install scripts switch defaults off, enables only via local channels,
// and writes `dependency_scripts.changed` only on change (R20.30, R20.31, R20.33).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import fc from 'fast-check';
import { Store } from '../../src/store/store.js';
import {
  DEPENDENCY_SCRIPTS_NOTICE,
  DependencyCacheError,
  DependencyCaches,
  type DependencyActorVia,
} from '../../src/checks/deps.js';

function setup() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(resolve(base, 'prop-66-'));
  const store = new Store(join(dir, 'control.sqlite'));
  store.tx(() => store.put('projects', 'p', { id: 'p', name: 'P', repo: dir, workflow: {} }));
  return {
    dir,
    store,
    caches: new DependencyCaches(store, dir, { runner: async () => assert.fail('no builds') }),
  };
}

const changes = (store: Store) =>
  (
    store.db
      .prepare("SELECT doc FROM feed WHERE kind='dependency_scripts.changed' ORDER BY cursor")
      .all() as { doc: string }[]
  ).map(
    (r) => JSON.parse(r.doc) as { from: boolean; to: boolean; via: string; by: string; at: number },
  );
const value = (store: Store) =>
  (
    store.db.prepare("SELECT allow_dependency_scripts v FROM projects WHERE id='p'").get() as {
      v: number;
    }
  ).v;

test('Property 66a: new projects default to scripts off', () => {
  const { dir, store, caches } = setup();
  try {
    assert.equal(value(store), 0);
    assert.equal(caches.get('p').allowDependencyScripts, false);
    assert.match(DEPENDENCY_SCRIPTS_NOTICE, /安装脚本.*沙箱.*审计/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Property 66b: any sequence of set calls; enable only via local user, event iff value changes', () => {
  const vias: DependencyActorVia[] = ['command_center', 'cli', 'mcp', 'agent', 'telegram'];
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          allowed: fc.boolean(),
          via: fc.constantFrom(...vias),
          identity: fc.constantFrom<string | undefined>(undefined, 'user', 'coordinator', 'agent'),
        }),
        { maxLength: 12 },
      ),
      (ops) => {
        const { dir, store, caches } = setup();
        try {
          let expected = false;
          let events = 0;
          for (const op of ops) {
            const local =
              (op.via === 'command_center' || op.via === 'cli') &&
              (op.identity === undefined || op.identity === 'user');
            const actor = {
              by: 'x',
              via: op.via,
              ...(op.identity ? { identity: op.identity } : {}),
            };
            if (op.allowed && !local) {
              assert.throws(
                () => caches.setScripts('p', true, actor),
                (e: unknown) => e instanceof DependencyCacheError && e.code === 'forbidden_channel',
              );
            } else {
              const r = caches.setScripts('p', op.allowed, actor);
              assert.equal(r.changed, expected !== op.allowed);
              if (r.changed) events++;
              expected = op.allowed;
            }
            assert.equal(value(store), expected ? 1 : 0);
            const log = changes(store);
            assert.equal(log.length, events);
            for (let i = 0; i < log.length; i++) assert.notEqual(log[i].from, log[i].to);
          }
        } finally {
          store.close();
          rmSync(dir, { recursive: true, force: true });
        }
      },
    ),
    { numRuns: 60 },
  );
});

test('Property 66c: change event records actor, channel, time and old/new values', () => {
  const { dir, store, caches } = setup();
  try {
    const c = new DependencyCaches(store, dir, { now: () => 42 });
    c.setScripts('p', true, { by: 'user.local', via: 'command_center', identity: 'user' });
    c.setScripts('p', false, { by: 'coord', via: 'mcp' });
    assert.deepEqual(changes(store), [
      { by: 'user.local', via: 'command_center', at: 42, from: false, to: true },
      { by: 'coord', via: 'mcp', at: 42, from: true, to: false },
    ]);
    assert.throws(
      () => caches.setScripts('missing', false, { by: 'u', via: 'cli' }),
      /project not found/,
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

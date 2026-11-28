// Covers design.md Property 26 (was tests/prop-26.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  chmodSync,
  closeSync,
  openSync,
} from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { Store } from '../../src/store/store.js';
import { MemoryAdmin } from '../../src/server/memory.js';
import { FakeDriver } from '../../src/agents/fake-driver.js';
import type { RunDriver } from '../../src/agents/types.js';
import { refreshValidity, type Memory } from '../../src/knowledge/context.js';
import { restoreBackup } from '../../src/store/retention.js';
import { backupDir } from '../../src/store/migrations.js';
import type { Principal } from '../../src/server/types.js';
import { hash } from '../../src/domain/hash.js';

type Op = { kind: 'delete' | 'retire' | 'invalidate'; entry: number };
const owner: Principal = { id: 'o', role: 'owner', projects: ['p'], tokenHash: '' };

function open() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(resolve(base, 'restore-'));
  const path = resolve(dir, 'control.sqlite');
  return { dir, path };
}
const admin = (store: Store, dir: string) =>
  new MemoryAdmin(
    store,
    dir,
    () => new FakeDriver(resolve(dir, 'fake.sqlite')) as unknown as RunDriver,
  );
const statusSet = (store: Store, status: string) =>
  new Set(
    store
      .all<Memory>('knowledge')
      .filter((m) => m.status === status)
      .map((m) => m.id),
  );

test('Property 26: an ordinary restore keeps every deletion, retirement and invalidation', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 5 }),
      fc.array(
        fc.record({
          kind: fc.constantFrom<Op['kind']>('delete', 'retire', 'invalidate'),
          entry: fc.nat(4),
        }),
        {
          maxLength: 8,
        },
      ),
      (n, ops) => {
        const { dir, path } = open();
        try {
          let store = new Store(path);
          store.tx(() =>
            store.put('projects', 'p', {
              id: 'p',
              name: 'p',
              repo: dir,
              workflow: { developer: 'x', reviewers: [] },
            }),
          );
          const a = admin(store, dir);
          const ids: string[] = [];
          const deps: string[] = [];
          for (let i = 0; i < n; i++) {
            const id = a.create(owner, 'p', `rule ${i}`, ['developer']).id;
            const dep = resolve(dir, `dep-${i}.txt`);
            writeFileSync(dep, `v1 ${i}`);
            const m = store.get<Memory>('knowledge', id)!;
            store.tx(() =>
              store.put('knowledge', id, {
                ...m,
                dependencies: [{ kind: 'doc_hash', ref: dep, value: hash(`v1 ${i}`) }],
              }),
            );
            ids.push(id);
            deps.push(dep);
          }
          // Backup taken now, before the operations.
          const backup = resolve(backupDir(path), `manual-${Date.now()}.sqlite`);
          mkdirSync(backupDir(path), { recursive: true });
          closeSync(openSync(backup, 'wx', 0o600));
          store.db.prepare('VACUUM INTO ?').run(backup);
          chmodSync(backup, 0o600);
          for (const op of ops) {
            const id = ids[op.entry % n];
            const m = store.get<Memory>('knowledge', id)!;
            try {
              if (op.kind === 'delete') a.change(owner, id, 'delete');
              else if (op.kind === 'retire') a.change(owner, id, 'retire');
              else if (m.status === 'active') {
                writeFileSync(deps[op.entry % n], 'changed');
                refreshValidity(store, 'p', Date.now());
              }
            } catch {
              // Illegal transitions (e.g. retire after delete) are refused and change nothing.
            }
          }
          const deleted = statusSet(store, 'deleted'),
            retired = statusSet(store, 'retired'),
            invalid = statusSet(store, 'invalid');
          store.close();
          restoreBackup(path, backup);
          store = new Store(path);
          try {
            const after = {
              deleted: statusSet(store, 'deleted'),
              retired: statusSet(store, 'retired'),
            };
            for (const id of deleted) assert.ok(after.deleted.has(id), 'deleted ' + id);
            for (const id of retired)
              assert.ok(after.retired.has(id) || after.deleted.has(id), 'retired ' + id);
            for (const id of [...invalid, ...retired]) {
              const m = store.get<Memory>('knowledge', id)!;
              assert.notEqual(m.status, 'active');
            }
            for (const id of after.deleted) {
              const m = store.get<Memory>('knowledge', id)!;
              assert.equal(m.content, '');
              assert.equal(
                store.db.prepare('SELECT 1 FROM knowledge_index WHERE id=?').get(id),
                undefined,
              );
            }
            const indexed = new Set(
              (store.db.prepare('SELECT id FROM knowledge_index').all() as { id: string }[]).map(
                (r) => r.id,
              ),
            );
            for (const id of indexed)
              assert.equal(store.get<Memory>('knowledge', id)!.status, 'active');
          } finally {
            store.close();
          }
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    ),
    { numRuns: 25 },
  );
});

test('restore refuses while the service holds the database', () => {
  const { dir, path } = open();
  const store = new Store(path);
  try {
    assert.throws(() => restoreBackup(path, path), /service is running/);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

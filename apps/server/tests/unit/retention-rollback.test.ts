// Covers P5 task 9, Property 45 (was tests/p5-retention.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
  existsSync,
  renameSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import fc from 'fast-check';
import { Store } from '../../src/store/store.js';
/** These tests exercise the v4 -> v5 rollback, which v6 refuses; stop the migration at v5. */
const V5 = { schemaVersion: 5 };
import { V4_SCHEMA, tombstonesPath } from '../../src/store/migrations.js';
import { planRollback, rollbackMigration } from '../../src/store/rollback.js';
import { restoreBackup, STATIC_BACKUP_NOTICE } from '../../src/store/retention.js';
import { readTombstones } from '../../src/store/tombstones.js';
import { MemoryAdmin } from '../../src/server/memory.js';
import { FakeDriver } from '../../src/agents/fake-driver.js';
import type { RunDriver } from '../../src/agents/types.js';
import type { Memory } from '../../src/knowledge/context.js';
import type { Principal } from '../../src/server/types.js';
import { withBackupNotice } from '../../src/cli/data.js';

const owner: Principal = { id: 'o', role: 'owner', projects: ['p'], tokenHash: '' };
type V4Status = 'active' | 'proposed' | 'deprecated' | 'deleted';
interface V4Entry {
  status: V4Status;
  history: number;
}
const sha = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');

/** A v4 control database with knowledge entries in every v4 state, plus a project. */
function v4State(entries: V4Entry[]) {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(resolve(base, 'rollback-'));
  const path = resolve(dir, 'control.sqlite');
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; BEGIN IMMEDIATE; ${V4_SCHEMA} PRAGMA user_version=4; COMMIT;`);
  db.prepare('INSERT INTO projects(id,doc) VALUES (?,?)').run(
    'p',
    JSON.stringify({ id: 'p', name: 'p', repo: dir, workflow: { developer: 'x', reviewers: [] } }),
  );
  entries.forEach((e, i) => {
    const id = `k${i}`;
    const content = e.status === 'deleted' ? '' : `rule ${i}`;
    const m = {
      id,
      projectId: 'p',
      roles: ['developer'],
      source: '',
      sourceHash: '',
      content,
      kind: 'user-rule',
      status: e.status,
      statusHistory: Array.from({ length: e.history }, (_, n) => ({
        from: 'proposed',
        to: 'active',
        at: n,
        by: 'x',
        via: 'v4',
        reason: 'old',
      })),
    };
    db.prepare('INSERT INTO knowledge(id,doc) VALUES (?,?)').run(id, JSON.stringify(m));
    if (e.status === 'active')
      db.prepare('INSERT INTO knowledge_index VALUES (?,?,?)').run(id, 'p', content);
  });
  db.close();
  return { dir, path };
}
const docs = (path: string) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return new Map(
      (db.prepare('SELECT id, doc FROM knowledge').all() as { id: string; doc: string }[]).map(
        (r) => [r.id, JSON.parse(r.doc)],
      ),
    );
  } finally {
    db.close();
  }
};
const indexOf = (path: string) => {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return (
      db.prepare('SELECT id, content FROM knowledge_index ORDER BY id').all() as object[]
    ).map((r) => JSON.stringify(r));
  } finally {
    db.close();
  }
};
const admin = (store: Store, dir: string) =>
  new MemoryAdmin(
    store,
    dir,
    () => new FakeDriver(resolve(dir, 'fake.sqlite')) as unknown as RunDriver,
  );

const entry = fc.record({
  status: fc.constantFrom<V4Status>('active', 'proposed', 'deprecated', 'deleted'),
  history: fc.integer({ min: 0, max: 2 }),
});

test('Property 45: migration retires deprecated entries with history; rollback restores them exactly', () => {
  fc.assert(
    fc.property(
      fc.array(entry, { minLength: 1, maxLength: 6 }),
      fc.array(fc.nat(5), { maxLength: 4 }),
      (entries, deletes) => {
        const { dir, path } = v4State(entries);
        try {
          const v4 = docs(path);
          const v4Index = indexOf(path);
          let store = new Store(path, V5);
          const log = store.db.prepare('SELECT * FROM migration_log').get() as Record<
            string,
            string
          >;
          const migrated = JSON.parse(log.migrated_ids) as string[];
          assert.deepEqual(
            migrated.sort(),
            entries
              .map((e, i) => (e.status === 'deprecated' ? `k${i}` : ''))
              .filter(Boolean)
              .sort(),
          );
          assert.equal(sha(log.backup_path), log.backup_sha256);
          entries.forEach((e, i) => {
            const m = store.get<Memory>('knowledge', `k${i}`)!;
            const before = v4.get(`k${i}`);
            if (e.status === 'deprecated') {
              assert.equal(m.status, 'retired');
              assert.deepEqual(m.statusHistory!.slice(0, e.history), before.statusHistory);
              assert.equal(m.statusHistory!.length, e.history + 1);
              assert.deepEqual(
                { ...m.statusHistory!.at(-1)!, at: 0 },
                {
                  from: 'deprecated',
                  to: 'retired',
                  at: 0,
                  by: 'system',
                  via: 'migration',
                  reason: 'migration_v5',
                },
              );
            } else assert.equal(m.status, e.status);
          });
          // After the migration the user deletes some entries, migrated or not.
          const a = admin(store, dir);
          for (const d of deletes) {
            const id = `k${d % entries.length}`;
            try {
              a.change(owner, id, 'delete');
            } catch {
              // Already deleted: refused, unchanged.
            }
          }
          const deletedAfter = new Set(
            store
              .all<Memory>('knowledge')
              .filter((m) => m.status === 'deleted')
              .map((m) => m.id),
          );
          store.close();
          const plan = planRollback(path, log.backup_path, Date.now());
          // The list holds exactly the migrated entries deleted after the migration, without content.
          assert.deepEqual(
            plan.changed.map((c) => c.id).sort(),
            migrated.filter((id) => deletedAfter.has(id)).sort(),
          );
          assert.ok(plan.lines[0] === STATIC_BACKUP_NOTICE);
          assert.ok(!plan.lines.join('\n').match(/rule \d/));
          rollbackMigration(path, log.backup_path, plan.digest, Date.now());
          const after = docs(path);
          for (const id of migrated) assert.deepEqual(after.get(id), v4.get(id));
          // Entries that were not migrated keep their deletions.
          entries.forEach((_, i) => {
            const id = `k${i}`;
            if (!migrated.includes(id) && deletedAfter.has(id))
              assert.equal(after.get(id).status, 'deleted');
          });
          const restoredIndex = indexOf(path).filter((r) =>
            migrated.some((id) => r.includes(`"${id}"`)),
          );
          assert.deepEqual(
            restoredIndex,
            v4Index.filter((r) => migrated.some((id) => r.includes(`"${id}"`))),
          );
          // The audit event names entries and states only.
          const db = new DatabaseSync(path, { readOnly: true });
          try {
            const ev = db
              .prepare("SELECT doc FROM feed WHERE kind='migration.rolled_back'")
              .all() as { doc: string }[];
            assert.equal(ev.length, 1);
            assert.ok(!/rule \d/.test(ev[0].doc));
            assert.equal(Number(db.prepare('PRAGMA user_version').get()!.user_version), 4);
          } finally {
            db.close();
          }
          // An ordinary restore afterwards does not delete the rolled-back entries again.
          const tomb = readTombstones(tombstonesPath(path));
          assert.ok(!tomb.some((t) => migrated.includes(t.id)));
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    ),
    { numRuns: 25 },
  );
});

function migratedState() {
  const s = v4State([
    { status: 'deprecated', history: 1 },
    { status: 'active', history: 0 },
  ]);
  const store = new Store(s.path, V5);
  const log = store.db.prepare('SELECT * FROM migration_log').get() as Record<string, string>;
  admin(store, s.dir).change(owner, 'k0', 'delete');
  store.close();
  return { ...s, backup: log.backup_path };
}

test('rollback is refused while running, at another version, with a bad hash or without confirmation', () => {
  const h = migratedState();
  try {
    const plan = planRollback(h.path, h.backup, Date.now());
    assert.deepEqual(
      plan.changed.map((c) => c.id),
      ['k0'],
    );
    const fingerprint = () => [
      sha(h.path),
      existsSync(tombstonesPath(h.path)) ? sha(tombstonesPath(h.path)) : '',
    ];
    const before = fingerprint();
    // Running service.
    const store = new Store(h.path, V5);
    assert.throws(
      () => rollbackMigration(h.path, h.backup, plan.digest, Date.now()),
      /service is running/,
    );
    store.close();
    // Wrong confirmation.
    assert.throws(() => rollbackMigration(h.path, h.backup, 'nope', Date.now()), /confirmation/);
    assert.deepEqual(fingerprint(), before);
    // Hash mismatch.
    const saved = h.backup + '.orig';
    copyFileSync(h.backup, saved);
    writeFileSync(h.backup, 'tampered');
    assert.throws(() => planRollback(h.path, h.backup, Date.now()), /sha256/);
    renameSync(saved, h.backup);
    // A later migration.
    const db = new DatabaseSync(h.path);
    db.exec('PRAGMA user_version=6');
    db.close();
    assert.throws(() => planRollback(h.path, h.backup, Date.now()), /later migration/);
    const db2 = new DatabaseSync(h.path);
    db2.exec('PRAGMA user_version=5');
    db2.close();
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('a rollback interrupted between the two renames finishes on re-run with the same result', () => {
  const h = migratedState();
  try {
    const plan = planRollback(h.path, h.backup, Date.now());
    const r = rollbackMigration(h.path, h.backup, plan.digest, Date.now());
    const done = { main: docs(h.path), tombstones: readTombstones(tombstonesPath(h.path)) };
    // Recreate the state after the main rename: the old tombstones are live, the new one pending.
    renameSync(tombstonesPath(h.path), tombstonesPath(h.path) + '.rollback');
    copyFileSync(r.savedAs.tombstones, tombstonesPath(h.path));
    const again = rollbackMigration(h.path, h.backup, plan.digest, Date.now());
    assert.equal(again.resumed, true);
    assert.deepEqual(readTombstones(tombstonesPath(h.path)), done.tombstones);
    assert.deepEqual(docs(h.path), done.main);
    assert.equal(docs(h.path).get('k0').status, 'deprecated');
    // After rollback, an ordinary restore of the v5 save keeps k0 as in that save.
    restoreBackup(h.path, r.savedAs.control);
    assert.equal(docs(h.path).get('k0').status, 'deleted');
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
});

test('CLI delete, purge and cleanup print the backup notice first, also when they fail', async () => {
  const lines: string[] = [];
  await assert.rejects(
    withBackupNotice(
      (s) => lines.push(s),
      async () => {
        throw new Error('service not running');
      },
    ),
  );
  assert.equal(lines[0], STATIC_BACKUP_NOTICE);
  const dir = mkdtempSync(resolve('work/p1', 'cli-notice-'));
  try {
    writeFileSync(
      resolve(dir, 'auth.json'),
      JSON.stringify([{ id: 'o', role: 'owner', projects: ['p'], tokenHash: '' }]),
    );
    for (const args of [
      ['memory', 'delete', 'k1'],
      ['project', 'purge', 'p'],
      ['data', 'cleanup'],
    ]) {
      const r = spawnSync(
        process.execPath,
        [resolve('apps/server/build/src/cli/baton.js'), ...args, '--state', dir],
        {
          encoding: 'utf8',
          timeout: 30000,
          env: { ...process.env, BATON_STATE_DIR: '' },
        },
      );
      assert.equal(r.stdout.split('\n')[0], STATIC_BACKUP_NOTICE, args.join(' '));
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.stderr, /not running/);
    }
    // Without any resolvable state directory the notice still comes first.
    const none = spawnSync(
      process.execPath,
      [resolve('apps/server/build/src/cli/baton.js'), 'data', 'cleanup'],
      {
        encoding: 'utf8',
        timeout: 30000,
        cwd: '/',
        env: { ...process.env, BATON_STATE_DIR: '' },
      },
    );
    assert.equal(none.stdout.split('\n')[0], STATIC_BACKUP_NOTICE);
    assert.equal(none.status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

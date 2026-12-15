import { receiveDelivery } from '../../src/store/delivery-signals.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { Store } from '../../src/store/store.js';
import { todayControl, writeTodayView } from '../../src/store/today-views.js';
import {
  clearMergeBlock,
  readMergeBlock,
  readMergeRecoveryBinding,
  recordMergeBlock,
} from '../../src/store/merge-blocks.js';
import {
  LATEST_VERSION,
  V4_SCHEMA,
  backupDir,
  tombstonesPath,
} from '../../src/store/migrations.js';
import type { Review, Task } from '../../src/domain/types.js';
import { drain, setup } from '../support/helpers.js';

function tempDir() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(resolve(base, 'migrate-'));
}
const version = (db: DatabaseSync) => Number(db.prepare('PRAGMA user_version').get()!.user_version);
const tables = (db: DatabaseSync) =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type IN ('table','trigger') ORDER BY name")
    .all()
    .map((r) => String(r.name));
const mode = (path: string) => statSync(path).mode & 0o777;

/** A database exactly as the P4 code left it: v4 schema plus representative documents. */
function v4Fixture(path: string, acceptance: string[] = ['adds', 'handles-negative']) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; BEGIN IMMEDIATE; ${V4_SCHEMA} PRAGMA user_version=4; COMMIT;`);
  const put = (table: string, id: string, doc: unknown) =>
    db.prepare(`INSERT INTO ${table}(id,doc) VALUES (?,?)`).run(id, JSON.stringify(doc));
  put('tasks', 't1', { id: 't1', projectId: 'p', acceptance, status: 'DONE', version: 3 });
  put('reviews', 'review:r1', { id: 'review:r1', taskId: 't1', valid: true, independent: true });
  put('integrations', 'claude', {
    id: 'claude',
    kind: 'claude',
    version: '2.1.90',
    fingerprint: 'fp-1',
    observations: [
      { capability: 'execute', result: 'pass', evidence: 'run:a', fingerprint: 'fp-1' },
      { capability: 'readonly', result: 'unknown', evidence: 'run:b', fingerprint: 'fp-1' },
    ],
  });
  db.prepare('INSERT INTO events(id,task_id,version,kind,body) VALUES (?,?,?,?,?)').run(
    'e1',
    't1',
    1,
    'task.created',
    '{}',
  );
  db.close();
}

test('v4 database migrates to v5 after a 0600 backup and backfills v5 fields', () => {
  const dir = tempDir();
  const path = resolve(dir, 'control.sqlite');
  try {
    v4Fixture(path);
    const store = new Store(path);
    try {
      const db = store.db;
      assert.equal(version(db), LATEST_VERSION);
      for (const name of [
        'capability_observations',
        'capobs_immutable',
        'review_rounds',
        'review_outcomes',
        'interventions',
        'task_metrics',
        'retention_settings',
        'retention_runs',
        'purge_markers',
        'purge_jobs',
        'migration_log',
      ])
        assert.ok(tables(db).includes(name), name);

      const backups = readdirSync(backupDir(path)).sort();
      assert.equal(backups.length, 2);
      assert.match(backups[0], /^control-v4-\d+\.sqlite$/);
      // The tombstones in force before the migration are copied beside the backup.
      assert.match(backups[1], /^tombstones-v4-\d+\.sqlite$/);
      assert.equal(mode(resolve(backupDir(path), backups[1])), 0o600);
      const backupPath = resolve(backupDir(path), backups[0]);
      assert.equal(mode(backupPath), 0o600);
      const copy = new DatabaseSync(backupPath, { readOnly: true });
      assert.equal(version(copy), 4);
      assert.equal(copy.prepare('SELECT count(*) n FROM tasks').get()!.n, 1);
      copy.close();
      // One backup taken before the first step; v4 -> v13 records each level against it.
      const log = db.prepare('SELECT * FROM migration_log ORDER BY from_version').all();
      assert.deepEqual(
        log.map((l) => [l.from_version, l.to_version, l.backup_path]),
        [
          [4, 5, backupPath],
          [5, 6, backupPath],
          [6, 7, backupPath],
          [7, 8, backupPath],
          [8, 9, backupPath],
          [9, 10, backupPath],
          [10, 11, backupPath],
          [11, 12, backupPath],
          [12, 13, backupPath],
        ],
      );
      assert.equal(log[0].from_version, 4);
      assert.equal(log[0].to_version, 5);
      assert.equal(log[0].backup_path, backupPath);
      assert.equal(
        log[0].backup_sha256,
        createHash('sha256').update(readFileSync(backupPath)).digest('hex'),
      );
      assert.equal(mode(tombstonesPath(path)), 0o600);

      const task = store.get<Task>('tasks', 't1')!;
      assert.deepEqual(task.acceptanceIds, ['AC-1', 'AC-2']);
      assert.equal(task.stopConfirmTimeoutMs, 120_000);
      assert.equal(task.reassignments, 0);
      assert.equal(task.maxReassignments, 2);
      const review = store.get<Review>('reviews', 'review:r1')!;
      assert.equal(review.reviewKind, 'independent');
      assert.equal(review.real, false);
      assert.equal(review.correctionPath, 'none');

      const obs = db
        .prepare(
          'SELECT capability, evidence_level, result, harness, harness_version, env_fingerprint, evidence_ref, doc FROM capability_observations ORDER BY capability',
        )
        .all();
      assert.deepEqual(
        obs.map((o) => [o.capability, o.evidence_level, o.result, o.harness, o.harness_version]),
        [
          ['execute', 'verified', 'pass', 'claude', '2.1.90'],
          ['readonly', 'verified', 'inconclusive', 'claude', '2.1.90'],
        ],
      );
      assert.ok(obs.every((o) => JSON.parse(String(o.doc)).migrated === true));
      assert.throws(
        () => db.exec("UPDATE capability_observations SET result='pass'"),
        /append-only/,
      );

      const event = db.prepare('SELECT dedupe_key, repeat_count, last_seen_at FROM events').get()!;
      assert.deepEqual({ ...event }, { dedupe_key: null, repeat_count: 0, last_seen_at: null });
      // Existing write paths keep working on the migrated schema.
      store.put('task_metrics', 't1', { taskId: 't1' });
      assert.deepEqual(store.get('task_metrics', 't1'), { taskId: 't1' });
    } finally {
      store.close();
    }
    // Reopening an up-to-date database neither backs up nor migrates again.
    new Store(path).close();
    assert.equal(readdirSync(backupDir(path)).length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('backup failure leaves the v4 database unchanged and refuses to start', () => {
  const dir = tempDir();
  const path = resolve(dir, 'control.sqlite');
  try {
    v4Fixture(path);
    writeFileSync(backupDir(path), 'not a directory');
    assert.throws(() => new Store(path), /migration backup failed/);
    const db = new DatabaseSync(path);
    assert.equal(version(db), 4);
    assert.ok(!tables(db).includes('capability_observations'));
    const task = JSON.parse(String(db.prepare("SELECT doc FROM tasks WHERE id='t1'").get()!.doc));
    assert.equal(task.acceptanceIds, undefined);
    assert.equal(db.prepare('SELECT * FROM events').columns().length, 6);
    db.close();
    assert.ok(!existsSync(tombstonesPath(path)));
    // The controller lock was released, so the service can start once the cause is fixed.
    rmSync(backupDir(path));
    new Store(path).close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('new databases start at the latest version without a backup; newer schemas are rejected', () => {
  const dir = tempDir();
  const path = resolve(dir, 'control.sqlite');
  try {
    const store = new Store(path);
    assert.equal(version(store.db), LATEST_VERSION);
    assert.equal(store.db.prepare('SELECT count(*) n FROM migration_log').get()!.n, 0);
    store.db.exec(`PRAGMA user_version=${LATEST_VERSION + 1}`);
    store.close();
    assert.ok(!existsSync(backupDir(path)));
    assert.throws(() => new Store(path), /unsupported database schema/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('acceptance IDs are backfilled one-to-one for any acceptance list', () => {
  const dir = tempDir();
  let n = 0;
  try {
    fc.assert(
      fc.property(fc.array(fc.string(), { maxLength: 8 }), (acceptance) => {
        const path = resolve(dir, `case-${n++}`, 'control.sqlite');
        mkdirSync(resolve(path, '..'));
        v4Fixture(path, acceptance);
        const store = new Store(path);
        try {
          const ids = store.get<Task>('tasks', 't1')!.acceptanceIds!;
          assert.deepEqual(
            ids,
            acceptance.map((_, i) => `AC-${i + 1}`),
          );
        } finally {
          store.close();
        }
      }),
      { numRuns: 100 },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('drain runs the injected-clock core until idle', () => {
  const h = setup();
  try {
    const t = h.task();
    h.core.queue(t.id);
    h.core.launch(t.id);
    assert.ok(drain(h.core) >= 1);
    assert.equal(h.core.step(), false);
    assert.equal(h.core.task(t.id).status, 'RUNNING');
    assert.throws(() => drain({ step: () => true }, 3), /did not become idle/);
  } finally {
    h.close();
  }
});

test('v9 links a previously observed merge on heartbeat without replaying the source event', () => {
  const dir = tempDir(),
    path = resolve(dir, 'control.sqlite'),
    sha = '1'.repeat(40);
  let store = new Store(path, { schemaVersion: 8 });
  try {
    store.put('tasks', 'delivery', { id: 'delivery', projectId: 'p', status: 'DONE' });
    store.sql(
      `INSERT INTO merge_entries(id,project_id,task_id,candidate_id,position,state,idempotency_key,
      target_branch,created_at,updated_at,merged_at,check_set_version,squash_revision,merged_revision,pre_merge_base)
      VALUES ('merge','p','delivery','candidate',1,'merged','key','main',1,1,1,1,?,?,'base')`,
      sha,
      sha,
    );
    store.sql("INSERT INTO delivery_signals VALUES ('merge','ci_failure','7',2)");
    store.close();
    store = new Store(path);
    let opened = 0;
    const heartbeat = () =>
      receiveDelivery(
        store,
        'p',
        { event: 'heartbeat', branch: '', signals: [], heartbeat: { highest: 0, sentAt: 3 } },
        (original, revision) => {
          assert.equal(original, 'delivery');
          assert.equal(revision, sha);
          opened++;
          store.put('tasks', 'repair', { id: 'repair', projectId: 'p', status: 'DRAFT' });
          return 'repair';
        },
        3,
      );
    assert.deepEqual(heartbeat().repairTaskIds, ['repair']);
    assert.equal(heartbeat().recorded, 0);
    assert.equal(opened, 1);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM delivery_signals').get()!.n, 1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('41.3.3 v9 upgrade, v10 restart and restoration of the pre-operation backup', () => {
  const dir = tempDir();
  const path = resolve(dir, 'control.sqlite');
  const seed = { id: 't', projectId: 'p', status: 'QUEUED', version: 4 };
  let store = new Store(path, { schemaVersion: 9 });
  try {
    store.put('tasks', seed.id, seed);
    assert.equal(store.hasOperations, false);
    store.close();
    store = new Store(path, { schemaVersion: 10 });
    const backup = store.db
      .prepare('SELECT backup_path,backup_sha256 FROM migration_log WHERE to_version=10')
      .get()!;
    const copy = readFileSync(String(backup.backup_path));
    assert.equal(createHash('sha256').update(copy).digest('hex'), backup.backup_sha256);
    assert.equal(store.db.prepare('SELECT count(*) n FROM operations').get()?.n, 0);
    assert.deepEqual(store.get('tasks', 't'), seed);
    store.sql(
      "INSERT INTO operations(id,task_id,owner,resource,step,doc,state,created_at) VALUES ('op','t','task:t','workspace:x','k','{}','pending',0)",
    );
    store.close();
    store = new Store(path, { schemaVersion: 10 });
    assert.equal(
      store.db.prepare("SELECT state FROM operations WHERE id='op'").get()?.state,
      'pending',
    );
    assert.equal(
      store.db.prepare('SELECT count(*) n FROM migration_log WHERE to_version=10').get()?.n,
      1,
    );
    store.close();
    const restored = resolve(dir, 'restored.sqlite');
    writeFileSync(restored, copy, { mode: 0o600 });
    store = new Store(restored, { schemaVersion: 9 });
    assert.equal(version(store.db), 9);
    assert.ok(!tables(store.db).includes('operations'));
    assert.deepEqual(store.get('tasks', 't'), seed);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('42.1.2 v11 preserves v10 queue facts and fences old block generations across restart', () => {
  const dir = tempDir();
  const path = resolve(dir, 'control.sqlite');
  const key = { projectId: 'p', entryId: 'e' };
  const input = {
    ...key,
    reason: 'target_missing' as const,
    expectedHead: null,
    operationId: null,
    now: 10,
  };
  let store = new Store(path, { schemaVersion: 10 });
  try {
    store.put('tasks', 't', { id: 't', projectId: 'p', status: 'DONE' });
    store.sql(`INSERT INTO merge_entries(id,project_id,task_id,candidate_id,position,state,
      idempotency_key,target_branch,created_at,updated_at)
      VALUES ('e','p','t','c',1,'queued','key','main',1,1)`);
    const original = store.db.prepare('SELECT * FROM merge_entries').get();
    assert.equal(readMergeBlock(store, 'p', 'e'), null);
    store.close();
    store = new Store(path);
    assert.ok(store.hasMergeBlocks);
    const backup = store.db
      .prepare('SELECT backup_path FROM migration_log WHERE to_version=11')
      .get()!;
    const copy = new DatabaseSync(String(backup.backup_path), { readOnly: true });
    try {
      assert.equal(version(copy), 10);
      assert.ok(!tables(copy).includes('merge_entry_blocks'));
    } finally {
      copy.close();
    }
    const binding = () => readMergeRecoveryBinding(store, 'p', 'e')!;
    const originalVersion = binding().entryVersion;
    assert.equal(binding().generation, null);
    assert.throws(() => recordMergeBlock(store, input), /transaction/);
    assert.throws(
      () => store.tx(() => recordMergeBlock(store, { ...input, projectId: 'other' })),
      /project/,
    );
    const first = store.tx(() => recordMergeBlock(store, input));
    assert.equal(first.changed, true);
    assert.equal(first.block.generation, 1);
    assert.equal(first.block.targetRef, 'main');
    assert.equal(readMergeBlock(store, 'other', 'e'), null);
    const firstVersion = binding().entryVersion;
    store.close();
    store = new Store(path);
    const again = store.tx(() => recordMergeBlock(store, { ...input, now: 11 }));
    assert.deepEqual(again, { block: first.block, changed: false });
    assert.equal(binding().entryVersion, firstVersion);
    const identity = { ...input, reason: 'identity_missing' as const, now: 12 };
    const second = store.tx(() => recordMergeBlock(store, identity));
    assert.equal(second.block.generation, 2);
    assert.notEqual(binding().entryVersion, firstVersion);
    const clear = (generation: number) => clearMergeBlock(store, { ...key, generation, now: 13 });
    assert.throws(() => store.tx(() => clear(1)), /stale/);
    assert.equal(binding().generation, 2);
    store.tx(() => clear(2));
    assert.equal(readMergeBlock(store, 'p', 'e'), null);
    assert.notEqual(binding().entryVersion, originalVersion);
    const third = store.tx(() => recordMergeBlock(store, { ...identity, now: 14 }));
    assert.equal(third.block.generation, 3);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM merge_entry_blocks').get()!.n, 1);
    assert.deepEqual(store.db.prepare('SELECT * FROM merge_entries').get(), original);
    store.sql("DELETE FROM merge_entries WHERE id='e'");
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM merge_entry_blocks').get()!.n, 0);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('42.4.1 v12 backs up v11 and retains scoped view revisions across restart and undo', () => {
  const dir = tempDir();
  const path = resolve(dir, 'control.sqlite');
  const key = {
    projectId: 'p',
    taskId: 't',
    kind: 'candidate' as const,
    objectId: 'c',
    version: '1'.repeat(64),
  };
  const change = { key, expectedRevision: 0, action: 'save' as const };
  const task = { id: 't', projectId: 'p', status: 'DONE' };
  let store = new Store(path, { schemaVersion: 11 });
  try {
    store.put('projects', 'p', { id: 'p', name: 'P' });
    store.put('tasks', 't', task);
    assert.deepEqual(todayControl(store, 'a', key, true).allowed, []);
    store.close();
    store = new Store(path);
    const backup = store.db
      .prepare('SELECT backup_path FROM migration_log WHERE from_version=11 AND to_version=12')
      .get()!;
    const copy = new DatabaseSync(String(backup.backup_path), { readOnly: true });
    try {
      assert.equal(version(copy), 11);
      assert.ok(!tables(copy).includes('today_views'));
    } finally {
      copy.close();
    }
    const read = () => todayControl(store, 'a', key, true);
    assert.deepEqual(read().allowed, ['save']);
    assert.throws(() => writeTodayView(store, 'a', change, 10, ['save']), /transaction/);
    const save = () => store.tx(() => writeTodayView(store, 'a', change, 10, read().allowed));
    assert.deepEqual(save(), { applied: true, duplicate: false, revision: 1 });
    store.close();
    store = new Store(path);
    assert.equal(read().savedAt, 10);
    assert.deepEqual(save(), { applied: true, duplicate: true, revision: 1 });
    assert.equal(todayControl(store, 'b', key, true).savedAt, null);
    assert.equal(todayControl(store, 'a', { ...key, version: '2'.repeat(64) }, true).revision, 0);
    const restore = { key, action: 'restore' as const, expectedRevision: 1 };
    store.tx(() => writeTodayView(store, 'a', restore, 20, read().allowed));
    assert.equal(read().revision, 2);
    assert.equal(read().savedAt, null);
    assert.throws(save, /stale/);
    assert.deepEqual(store.get('tasks', 't'), task);
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM merge_entries').get()!.n, 0);
    assert.equal(
      store.db.prepare('SELECT count(*) AS n FROM migration_log WHERE to_version=12').get()!.n,
      1,
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('42.6.1 v13 preserves v12 operation ownership and separates inspections', () => {
  const dir = tempDir(),
    path = resolve(dir, 'control.sqlite');
  let store = new Store(path, { schemaVersion: 12 });
  try {
    store.put('projects', 'p', { id: 'p', name: 'p' });
    store.put('tasks', 't', { id: 't', projectId: 'p', status: 'RUNNING' });
    store.sql(
      "INSERT INTO operations(id,task_id,owner,resource,step,doc,state,created_at,claimed_at,cancel_by) VALUES('old','t','task:t','workspace:w','check','{}','unknown',1,2,'a')",
    );
    const old = store.db.prepare('SELECT * FROM operations').get();
    assert.equal(store.hasInspections, false);
    store.close();
    store = new Store(path);
    assert.equal(store.hasInspections, true);
    assert.deepEqual(
      { ...store.db.prepare("SELECT * FROM operations WHERE id='old'").get() },
      { ...old, inspection_id: null },
    );
    assert.equal(store.db.prepare('SELECT count(*) n FROM inspections').get()?.n, 0);
    assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(), []);
    const backup = store.db
      .prepare('SELECT backup_path FROM migration_log WHERE from_version=12 AND to_version=13')
      .get()!;
    const copy = new DatabaseSync(String(backup.backup_path), { readOnly: true });
    try {
      assert.equal(version(copy), 12);
      assert.ok(!tables(copy).includes('inspections'));
      assert.deepEqual(copy.prepare('SELECT * FROM operations').get(), old);
    } finally {
      copy.close();
    }
    const insert = (task: string | null, id: string | null, resource = 'other') =>
      store.sql(
        "INSERT INTO operations(id,task_id,inspection_id,owner,resource,step,doc,state,created_at) VALUES('new',?,?,'inspection:x',?,'inspect','{}','pending',3)",
        task,
        id,
        resource,
      );
    assert.throws(() => insert(null, null));
    assert.throws(() => insert(null, 'inspection:x'));
    store.sql(
      "INSERT INTO inspections(id,project_id,doc) VALUES('inspection:x','p',?)",
      JSON.stringify({
        projectId: 'p',
        inspectionId: 'inspection:x',
        state: 'queued',
        updatedAt: 3,
      }),
    );
    assert.throws(() => insert('t', 'inspection:x'));
    assert.throws(() => insert(null, 'inspection:x', 'workspace:w'));
    insert(null, 'inspection:x');
    store.close();
    store = new Store(path);
    assert.deepEqual(store.operationOwners('p'), new Set(['task:t', 'inspection:x']));
    assert.equal(
      store.db.prepare('SELECT count(*) n FROM migration_log WHERE to_version=13').get()?.n,
      1,
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

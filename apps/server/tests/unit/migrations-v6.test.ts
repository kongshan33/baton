// P6 task 12.5: v6 migration, backfills, write-once triggers and event decoding.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Store } from '../../src/store/store.js';
import { LATEST_VERSION, V4_SCHEMA } from '../../src/store/migrations.js';
import { hash } from '../../src/domain/hash.js';
import { decodeFeedEvent, decodeTaskEvent, EVENT_KINDS } from '../../src/server/schemas.js';
import { setup } from '../support/helpers.js';

function tempDir() {
  const base = resolve('work/p1');
  mkdirSync(base, { recursive: true });
  return mkdtempSync(resolve(base, 'migrate-v6-'));
}
const version = (db: DatabaseSync) => Number(db.prepare('PRAGMA user_version').get()!.user_version);

/** A v5 database: v4 fixture migrated with the v5 step only, plus tasks in several states. */
function v5Fixture(dir: string) {
  const path = resolve(dir, 'control.sqlite');
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; BEGIN IMMEDIATE; ${V4_SCHEMA} PRAGMA user_version=4; COMMIT;`);
  const put = (table: string, id: string, doc: unknown) =>
    db.prepare(`INSERT INTO ${table}(id,doc) VALUES (?,?)`).run(id, JSON.stringify(doc));
  const task = (id: string, status: string, createdAt?: number) =>
    put('tasks', id, {
      id,
      projectId: 'p',
      goal: `goal of ${id} 加法器`,
      scope: 'src/',
      acceptance: ['adds', 'negative'],
      status,
      version: 1,
      ...(createdAt === undefined ? {} : { createdAt }),
    });
  task('draft', 'DRAFT', 100);
  task('done', 'DONE', 200);
  task('queued', 'QUEUED', 300);
  task('legacy', 'FAILED');
  put('projects', 'p', { id: 'p', name: 'P', repo: dir, workflow: {} });
  put('integrations', 'claude', {
    id: 'claude',
    kind: 'claude',
    version: '2.1.90',
    command: ['/bin/echo'],
    environment: 'builtin',
    declared: [],
  });
  put('knowledge', 'k-rule', {
    id: 'k-rule',
    projectId: 'p',
    roles: ['coordinator', 'developer'],
    kind: 'user-rule',
    source: '/tmp/rule.txt',
    sourceHash: 'hash-rule',
    content: 'Always use strict types',
    status: 'active',
    createdAt: 150,
  });
  put('knowledge', 'k-doc', {
    id: 'k-doc',
    projectId: 'p',
    roles: ['coordinator', 'developer', 'reviewer'],
    kind: 'trusted-doc',
    source: '/tmp/cached-doc.md',
    originalSource: 'docs/arch.md',
    sourceHash: 'hash-doc',
    content: 'Architecture overview',
    status: 'active',
    createdAt: 160,
  });
  put('knowledge', 'k-prop', {
    id: 'k-prop',
    projectId: 'p',
    roles: ['coordinator'],
    kind: 'agent-proposal',
    source: '/tmp/prop.txt',
    sourceHash: 'hash-prop',
    sourceRefs: ['task:done', 'file:src/a.ts'],
    proposerRole: 'developer',
    content: 'Prefer batched writes',
    status: 'proposed',
    createdAt: 170,
  });
  put('knowledge', 'k-existing', {
    id: 'k-existing',
    projectId: 'p',
    roles: ['coordinator'],
    kind: 'user-rule',
    source: '/tmp/existing.txt',
    sourceHash: 'hash-existing',
    content: 'Already tagged',
    status: 'active',
    createdAt: 180,
    sources: [{ type: 'custom', ref: 'manual', at: 180, authorRole: 'program', stance: 'fact' }],
  });
  put('experiences', 'e-1', {
    id: 'e-1',
    projectId: 'p',
    taskId: 'done',
    content: 'Reset WAL before backup',
    state: 'active',
    createdAt: 210,
  });
  db.close();
  new Store(path, { schemaVersion: 5 }).close();
  return path;
}

test('a v5 database upgrades to v6 with backfills and an audit record', () => {
  const dir = tempDir();
  try {
    const path = v5Fixture(dir);
    const store = new Store(path, { schemaVersion: 6 });
    try {
      const db = store.db;
      assert.equal(version(db), 6);
      assert.ok(LATEST_VERSION >= 6);
      const rows = Object.fromEntries(
        db
          .prepare(
            'SELECT id, queue_key, check_set_version, project_id, status, status_changed_at FROM tasks',
          )
          .all()
          .map((r) => [String(r.id), { ...r }]),
      );
      // queue_key: only tasks that left DRAFT; creation time, migration time when absent.
      assert.equal(rows.draft.queue_key, null);
      assert.equal(rows.done.queue_key, 200);
      assert.equal(rows.queued.queue_key, 300);
      assert.equal(typeof rows.legacy.queue_key, 'number');
      for (const r of Object.values(rows)) {
        assert.equal(r.check_set_version, null);
        assert.equal(r.project_id, 'p');
        assert.equal(typeof r.status_changed_at, 'number');
      }
      assert.equal(rows.done.status, 'DONE');
      const project = db.prepare('SELECT * FROM projects').get()!;
      assert.equal(project.target_branch, null);
      assert.equal(project.allow_dependency_scripts, 0);
      assert.equal(project.lifecycle, 'active');
      assert.equal(project.repo_status, 'ok');
      assert.equal(project.push_after_merge, 1);
      assert.equal(project.repo_path, dir);
      assert.equal(typeof project.added_at, 'number');
      assert.equal(db.prepare('SELECT count(*) n FROM dependency_caches').get()!.n, 0);
      assert.equal(db.prepare('SELECT count(*) n FROM check_sets').get()!.n, 0);
      const logs = db
        .prepare('SELECT from_version, to_version FROM migration_log ORDER BY at, rowid')
        .all()
        .map((r) => `${r.from_version}->${r.to_version}`);
      assert.deepEqual(logs, ['4->5', '5->6']);
      const audit = db.prepare("SELECT doc FROM feed WHERE kind='migration.applied'").get()!;
      assert.equal(JSON.parse(String(audit.doc)).to, 6);
      // Task search backfilled, including CJK text via trigram.
      const hit = db
        .prepare(
          'SELECT task_id FROM task_search WHERE task_search MATCH \'"加法器"\' ORDER BY task_id',
        )
        .all()
        .map((r) => String(r.task_id));
      assert.deepEqual(hit, ['done', 'draft', 'legacy', 'queued']);
      // Decision 0021 columns on tasks and integrations.
      const devCols = db
        .prepare('SELECT developer_integration_id, developer_model FROM tasks WHERE id=?')
        .get('draft')!;
      assert.equal(devCols.developer_integration_id, null);
      assert.equal(devCols.developer_model, null);
      db.prepare('UPDATE tasks SET developer_integration_id=?, developer_model=? WHERE id=?').run(
        'claude',
        'claude-sonnet-4-5',
        'draft',
      );
      const updatedDevCols = db
        .prepare('SELECT developer_integration_id, developer_model FROM tasks WHERE id=?')
        .get('draft')!;
      assert.equal(updatedDevCols.developer_integration_id, 'claude');
      assert.equal(updatedDevCols.developer_model, 'claude-sonnet-4-5');
      const integrationRow = db
        .prepare('SELECT model_options_json FROM integrations WHERE id=?')
        .get('claude')!;
      assert.equal(integrationRow.model_options_json, '[]');
      // Task 35.1 (R32.5): memory and experience provenance backfill.
      const kRule = store.get<{ sources?: unknown[] }>('knowledge', 'k-rule')!;
      assert.deepEqual(kRule.sources, [
        {
          type: 'user_rule',
          ref: '/tmp/rule.txt',
          spanHash: 'hash-rule',
          at: 150,
          authorRole: 'user',
          stance: 'fact',
        },
      ]);
      const kDoc = store.get<{ sources?: unknown[] }>('knowledge', 'k-doc')!;
      assert.deepEqual(kDoc.sources, [
        {
          type: 'doc',
          ref: 'docs/arch.md',
          spanHash: 'hash-doc',
          at: 160,
          authorRole: 'user',
          stance: 'fact',
        },
      ]);
      const kProp = store.get<{ sources?: unknown[] }>('knowledge', 'k-prop')!;
      assert.deepEqual(kProp.sources, [
        {
          type: 'proposal',
          ref: 'task:done',
          spanHash: 'hash-prop',
          at: 170,
          authorRole: 'developer',
          stance: 'assessment',
        },
        {
          type: 'proposal',
          ref: 'file:src/a.ts',
          spanHash: 'hash-prop',
          at: 170,
          authorRole: 'developer',
          stance: 'assessment',
        },
      ]);
      const kExisting = store.get<{ sources?: unknown[] }>('knowledge', 'k-existing')!;
      assert.deepEqual(kExisting.sources, [
        { type: 'custom', ref: 'manual', at: 180, authorRole: 'program', stance: 'fact' },
      ]);
      const exp = store.get<{ sources?: unknown[] }>('experiences', 'e-1')!;
      assert.deepEqual(exp.sources, [
        {
          type: 'experience',
          ref: 'task:done',
          at: 210,
          authorRole: 'developer',
          stance: 'fact',
        },
      ]);
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('queue_key and check_set_version are write-once; decisions are immutable', () => {
  const dir = tempDir();
  try {
    const path = v5Fixture(dir);
    const store = new Store(path);
    try {
      const db = store.db;
      assert.throws(
        () => db.prepare("UPDATE tasks SET queue_key=999 WHERE id='done'").run(),
        /queue_key is immutable/,
      );
      // First write on a task without a key is allowed, the second is not.
      db.prepare("UPDATE tasks SET queue_key=5 WHERE id='draft'").run();
      assert.throws(
        () => db.prepare("UPDATE tasks SET queue_key=6 WHERE id='draft'").run(),
        /immutable/,
      );
      // check_set_version: never on a task that already left DRAFT.
      assert.throws(
        () => db.prepare("UPDATE tasks SET check_set_version=1 WHERE id='done'").run(),
        /bound at authorization/,
      );
      const draft = db.prepare("SELECT doc FROM tasks WHERE id='draft'").get()!;
      db.prepare("UPDATE tasks SET check_set_version=1 WHERE id='draft'").run();
      assert.throws(
        () => db.prepare("UPDATE tasks SET check_set_version=2 WHERE id='draft'").run(),
        /bound at authorization/,
      );
      // Ordinary document writes still work and keep the search index current.
      store.put('tasks', 'draft', { ...JSON.parse(String(draft.doc)), goal: 'rename widget' });
      assert.equal(
        db.prepare('SELECT count(*) n FROM task_search WHERE task_search MATCH \'"widget"\'').get()!
          .n,
        1,
      );
      db.prepare(
        "INSERT INTO decisions(id,task_id,kind,decided_by,via,spec_version,created_at,doc) VALUES ('d1','draft','answer','user','cli',1,1,'{}')",
      ).run();
      assert.throws(() => db.prepare("UPDATE decisions SET kind='x'").run(), /immutable/);
      assert.throws(() => db.prepare('DELETE FROM decisions').run(), /immutable/);
      // Local-channel CHECKs: an authorization through mcp is rejected by the database itself.
      assert.throws(
        () =>
          db
            .prepare(
              "INSERT INTO authorizations(id,task_id,spec_version,decision_id,via,doc,created_at) VALUES ('a1','draft',1,'d1','mcp','{}',1)",
            )
            .run(),
        /CHECK constraint/,
      );
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('multi-project mcp and agent credentials are split per project and the original revoked', () => {
  const dir = tempDir();
  try {
    const path = v5Fixture(dir);
    mkdirSync(resolve(dir, 'tokens'), { mode: 0o700 });
    const records = [
      { id: 'owner', role: 'owner', projects: ['*'], tokenHash: hash('o') },
      { id: 'coord', role: 'coordinator', projects: ['p', 'q'], tokenHash: hash('c') },
      { id: 'solo', role: 'coordinator', projects: ['p'], tokenHash: hash('s') },
      { id: 'reader', role: 'memory_reader', projects: ['p', 'q'], tokenHash: hash('r') },
    ];
    writeFileSync(resolve(dir, 'auth.json'), JSON.stringify(records), { mode: 0o600 });
    new Store(path).close();
    const after = JSON.parse(
      readFileSync(resolve(dir, 'auth.json'), 'utf8'),
    ) as ((typeof records)[number] & {
      identity?: string;
      channelClass?: string;
      generation?: number;
    })[];
    assert.deepEqual(
      after.map((p) => [p.id, p.projects, p.identity, p.channelClass, p.generation]),
      [
        ['owner', ['*'], 'user', 'local', 0],
        ['coord.p', ['p'], 'coordinator', 'mcp', 0],
        ['coord.q', ['q'], 'coordinator', 'mcp', 0],
        ['solo', ['p'], 'coordinator', 'mcp', 0],
        ['reader.p', ['p'], 'memory_reader', 'mcp', 0],
        ['reader.q', ['q'], 'memory_reader', 'mcp', 0],
      ],
    );
    assert.ok(!after.some((p) => p.tokenHash === hash('c')));
    assert.ok(!after.some((p) => p.tokenHash === hash('r')));
    for (const id of ['coord.p', 'coord.q', 'reader.p', 'reader.q']) {
      const file = resolve(dir, 'tokens', id + '.token');
      assert.equal(statSync(file).mode & 0o777, 0o600);
      const token = readFileSync(file, 'utf8').trim();
      assert.equal(after.find((p) => p.id === id)!.tokenHash, hash(token));
    }
    assert.equal(statSync(resolve(dir, 'auth.json')).mode & 0o777, 0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('every event the core writes decodes, and unknown kinds do not', () => {
  const h = setup();
  try {
    const done = h.finalizable();
    h.core.finish(done.id, h.gate(done));
    const cancelled = h.start();
    h.core.cancel(cancelled.id);
    h.driver.finish(h.core.task(cancelled.id).activeRun!);
    for (let i = 0; i < 20 && h.core.step(); i++);
    const failed = h.task();
    h.core.queue(failed.id);
    const events = h.store.db.prepare('SELECT kind, body FROM events').all();
    assert.ok(events.length > 10);
    for (const e of events) {
      const d = decodeTaskEvent(String(e.kind), String(e.body));
      assert.ok(d.ok, `${e.kind}: ${d.ok ? '' : d.error}`);
    }
    const feed = h.store.db.prepare('SELECT source, kind, doc FROM feed').all();
    for (const f of feed) {
      const d = decodeFeedEvent(String(f.source), String(f.kind), String(f.doc));
      assert.ok(d.ok, `${f.kind}: ${d.ok ? '' : d.error}`);
    }
  } finally {
    h.close();
  }
  assert.deepEqual(decodeTaskEvent('no.such.kind', '{}'), {
    ok: false,
    kind: 'no.such.kind',
    error: 'unknown_kind',
  });
  assert.equal(decodeTaskEvent('task.failed', '{}').ok, false);
  assert.equal(
    decodeFeedEvent('core:1', 'task.queued', '{"taskId":"t","coreCursor":1,"status":"QUEUED"}').ok,
    true,
  );
  assert.ok(EVENT_KINDS.feed.includes('permission.denied'));
});

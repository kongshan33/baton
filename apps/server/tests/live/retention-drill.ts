/**
 * P5-04 drill on a disposable state directory (no model calls): expired-data cleanup, project purge,
 * deletion persisting across a restart, and the v4 -> v5 rollback through the real `baton` CLI.
 *
 *   npm run build:test && node apps/server/build/tests/live/retention-drill.js [--out <file>]
 */
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { Store } from '../../src/store/store.js';
/** These tests exercise the v4 -> v5 rollback, which v6 refuses; stop the migration at v5. */
const V5 = { schemaVersion: 5 };
import { V4_SCHEMA } from '../../src/store/migrations.js';
import { createPurgeJob, runPurge, runRetention } from '../../src/store/retention.js';
import { MemoryAdmin } from '../../src/server/memory.js';
import { FakeDriver } from '../../src/agents/fake-driver.js';
import type { RunDriver } from '../../src/agents/types.js';
import type { Memory } from '../../src/knowledge/context.js';

const args = process.argv.slice(2);
const outIndex = args.indexOf('--out');
const outFile = resolve(
  outIndex >= 0 ? args[outIndex + 1] : 'docs/reports/p5/retention-drill.json',
);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const lab = resolve('work/p0', 'retention-drill-' + stamp);
const dir = resolve(lab, 'state');
mkdirSync(dir, { recursive: true, mode: 0o700 });
const path = resolve(dir, 'control.sqlite');
const DAY = 86_400_000;
const steps: Record<string, unknown>[] = [];
const step = (name: string, data: Record<string, unknown>) => {
  steps.push({ step: name, ...data });
  console.log(JSON.stringify({ step: name, ...data }));
};

// 1. A v4 state like P4 left it.
{
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; BEGIN IMMEDIATE; ${V4_SCHEMA} PRAGMA user_version=4; COMMIT;`);
  const put = (t: string, id: string, doc: unknown) =>
    db.prepare(`INSERT INTO ${t}(id,doc) VALUES (?,?)`).run(id, JSON.stringify(doc));
  for (const p of ['p', 'q'])
    put('projects', p, { id: p, name: p, repo: lab, workflow: { developer: 'x', reviewers: [] } });
  const old = Date.now() - 200 * DAY;
  put('tasks', 't-done', { id: 't-done', projectId: 'p', status: 'DONE' });
  put('tasks', 't-run', { id: 't-run', projectId: 'p', status: 'WAITING_INPUT' });
  put('tasks', 't-q', { id: 't-q', projectId: 'q', status: 'DONE' });
  put('checks', 'c-old', {
    id: 'c-old',
    taskId: 't-done',
    stdout: 'old output',
    stderr: '',
    startedAt: old,
    logs: {},
  });
  put('checks', 'c-open', {
    id: 'c-open',
    taskId: 't-run',
    stdout: 'open output',
    stderr: '',
    startedAt: old,
    logs: {},
  });
  put('messages', 'm-old', {
    id: 'm-old',
    projectId: 'p',
    taskId: 't-done',
    text: 'old message',
    createdAt: old,
  });
  put('checks', 'c-q', {
    id: 'c-q',
    taskId: 't-q',
    stdout: 'q output',
    stderr: '',
    startedAt: Date.now(),
    logs: {},
  });
  const k = (id: string, project: string, status: string) => {
    put('knowledge', id, {
      id,
      projectId: project,
      roles: ['developer'],
      source: '',
      sourceHash: '',
      content: 'rule ' + id,
      kind: 'user-rule',
      status,
    });
    if (status === 'active')
      db.prepare('INSERT INTO knowledge_index VALUES (?,?,?)').run(id, project, 'rule ' + id);
  };
  k('k-dep', 'p', 'deprecated');
  k('k-act', 'p', 'active');
  k('k-q', 'q', 'active');
  db.close();
}
// 2. Migration with backup.
let store = new Store(path, V5);
const log = store.db.prepare('SELECT * FROM migration_log').get() as Record<string, string>;
step('migrate', {
  backup: log.backup_path,
  migrated: JSON.parse(log.migrated_ids),
  status: store.get<Memory>('knowledge', 'k-dep')!.status,
});
// 3. Expired data: the ended task's data goes, the open task's data is skipped.
const runs = runRetention(store, { now: Date.now(), reason: 'drill', directory: dir });
step('retention', {
  runs: runs.map(({ category, projectId, deleted, skipped, failed }) => ({
    category,
    projectId,
    deleted,
    skipped,
    failed,
  })),
  doneCheckPurged: store.get<{ stdout: string }>('checks', 'c-old')!.stdout === '',
  openCheckKept: store.get<{ stdout: string }>('checks', 'c-open')!.stdout === 'open output',
});
// 4. Project purge of q; p is untouched.
const job = runPurge(store, dir, createPurgeJob(store, 'q', Date.now()).id, Date.now());
step('purge', {
  status: job.status,
  counts: job.counts,
  qKnowledge: store.get<Memory>('knowledge', 'k-q')!.status,
  pKnowledgeUntouched: store.get<Memory>('knowledge', 'k-act')!.content === 'rule k-act',
});
// 5. A deletion persists across a restart.
const owner = { id: 'o', role: 'owner' as const, projects: ['p', 'q'], tokenHash: '' };
new MemoryAdmin(
  store,
  dir,
  () => new FakeDriver(resolve(dir, 'fake.sqlite')) as unknown as RunDriver,
).change(owner, 'k-dep', 'delete');
store.close();
store = new Store(path, V5);
step('restart', {
  deletedAfterRestart: store.get<Memory>('knowledge', 'k-dep')!.status === 'deleted',
});
store.close();
// 6. Rollback through the CLI: first run lists and prints the digest, second confirms.
const cli = (extra: string[]) =>
  spawnSync(
    process.execPath,
    [
      resolve('apps/server/build/src/cli/baton.js'),
      'migrate',
      'rollback',
      '--backup',
      log.backup_path,
      '--state',
      dir,
      ...extra,
    ],
    {
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, BATON_STATE_DIR: '' },
    },
  );
const list = cli([]);
const digest = /Confirmation digest: ([0-9a-f]+)/.exec(list.stdout)?.[1];
step('rollback-list', { exit: list.status, output: list.stdout.split('\n').filter(Boolean) });
const done = digest ? cli(['--confirm', digest]) : null;
const db = new DatabaseSync(path, { readOnly: true });
const restored = JSON.parse(
  String(db.prepare("SELECT doc FROM knowledge WHERE id='k-dep'").get()!.doc),
);
step('rollback', {
  exit: done?.status ?? null,
  output: done?.stdout.split('\n').filter(Boolean) ?? [],
  userVersion: Number(db.prepare('PRAGMA user_version').get()!.user_version),
  kDep: { status: restored.status, contentRestored: restored.content === 'rule k-dep' },
  auditEvents: db
    .prepare("SELECT count(*) AS n FROM feed WHERE kind='migration.rolled_back'")
    .get()!.n,
});
db.close();
const passed =
  steps.find((s) => s.step === 'retention')!.doneCheckPurged === true &&
  steps.find((s) => s.step === 'retention')!.openCheckKept === true &&
  (steps.find((s) => s.step === 'purge') as { status: string }).status === 'done' &&
  steps.find((s) => s.step === 'restart')!.deletedAfterRestart === true &&
  restored.status === 'deprecated' &&
  done?.status === 0;
mkdirSync(resolve(outFile, '..'), { recursive: true });
writeFileSync(
  outFile,
  JSON.stringify(
    {
      kind: 'drill (local, no model calls)',
      at: new Date().toISOString(),
      node: process.version,
      lab,
      passed,
      steps,
    },
    null,
    2,
  ) + '\n',
);
console.log(passed ? 'PASS' : 'FAIL');
process.exit(passed ? 0 : 1);

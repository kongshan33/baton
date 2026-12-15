import { clearInspectionEvidence } from './inspections.js';
import { DatabaseSync } from 'node:sqlite';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  Conflict,
  terminal,
  type CheckRun,
  type Candidate,
  type Review,
  type Task,
} from '../domain/types.js';
import { tr } from '../domain/i18n.js';
import type { Store } from './store.js';
import { backupDir, tombstonesPath } from './migrations.js';
import { readTombstones, writeTombstone, type Tombstone } from './tombstones.js';

/** Fixed text printed first by CLI delete, purge and cleanup commands (R16.10). */
export const STATIC_BACKUP_NOTICE =
  '已删除内容最长会在备份中保留至备份保留期限（默认 30 天），到期后随备份清除';

export interface RetentionNotice {
  days: number | null;
  expectedClearAt: number | null;
  expectedClearDate: string | null;
  text: string;
}

/** Dynamic backup retention notice shared by Command_Center and CLI (R7.5, R16.8, Property 28). */
export function retentionNotice(
  backupDays: number | null,
  deletedAt = Date.now(),
): RetentionNotice {
  if (backupDays === null) {
    return {
      days: null,
      expectedClearAt: null,
      expectedClearDate: null,
      text: tr(
        '已删除内容会保存在现有备份中（当前备份保留期限为不自动清除）',
        'Deleted content remains in existing backups (backup retention is currently set to never auto-delete)',
      ),
    };
  }
  const expectedClearAt = deletedAt + backupDays * 86_400_000;
  const expectedClearDate = new Date(expectedClearAt).toISOString().slice(0, 10);
  return {
    days: backupDays,
    expectedClearAt,
    expectedClearDate,
    text: tr(
      `已删除内容最长会在备份中保留 ${backupDays} 天，到期后随备份清除（预计清除日期 ${expectedClearDate}）`,
      `Deleted content will remain in backups for up to ${backupDays} days before being purged (estimated purge date: ${expectedClearDate})`,
    ),
  };
}

/** Counts the items `runPurge` will clear for `projectId` using the exact same rules (R23.13). */
export function countPurgeItems(store: Store, projectId: string): Record<string, number> {
  const tasks = new Set(
    store
      .all<Task>('tasks')
      .filter((t) => t.projectId === projectId)
      .map((t) => t.id),
  );
  let knowledge = 0,
    messages = 0,
    evidence = 0,
    snapshots = 0,
    launch_context = 0;
  for (const m of store.all<{ projectId: string; status: string; content: string }>('knowledge'))
    if (m.projectId === projectId && (m.status !== 'deleted' || m.content)) knowledge++;
  for (const m of store.all<{ projectId: string; text: string }>('messages'))
    if (m.projectId === projectId && m.text) messages++;
  for (const c of store.all<CheckRun>('checks')) if (tasks.has(c.taskId) && !c.purgedAt) evidence++;
  for (const c of store.all<Candidate & { purgedAt?: number }>('candidates'))
    if (c.projectId === projectId && !c.purgedAt) evidence++;
  for (const r of store.all<Review>('reviews')) if (tasks.has(r.taskId) && !r.purgedAt) evidence++;
  if (store.hasInspections)
    evidence += Number(
      store.db
        .prepare(
          "SELECT count(*) AS n FROM inspections WHERE project_id=? AND json_extract(doc,'$.clearedAt') IS NULL",
        )
        .get(projectId)?.n ?? 0,
    );
  const idx = store.db
    .prepare('SELECT count(*) AS n FROM knowledge_index WHERE project_id=?')
    .get(projectId) as { n: number };
  for (const s of store.all<{ projectId: string }>('contexts'))
    if (s.projectId === projectId) snapshots++;
  for (const e of store.all<{ taskId: string; kind: string; payload: Record<string, unknown> }>(
    'effects',
  ))
    if (tasks.has(e.taskId) && e.kind === 'launch' && e.payload.context !== '[purged]')
      launch_context++;
  return {
    knowledge,
    messages,
    evidence,
    index: Number(idx.n),
    snapshots,
    launch_context,
  };
}

export type RetentionCategory = 'conversation' | 'log' | 'evidence' | 'knowledge' | 'backup';
export const RETENTION_DEFAULTS: Record<RetentionCategory, number | null> = {
  conversation: 90,
  log: 30,
  evidence: 180,
  knowledge: null,
  backup: 30,
};
const DAY = 86_400_000;
export const RETENTION_INTERVAL_MS = DAY;
export const NEEDS_ATTENTION_AFTER = 3;

export function retentionDays(store: Store): Record<RetentionCategory, number | null> {
  const out = { ...RETENTION_DEFAULTS };
  for (const r of store.db.prepare('SELECT category, days FROM retention_settings').all() as {
    category: RetentionCategory;
    days: number | null;
  }[])
    out[r.category] = r.days;
  return out;
}
export function setRetention(store: Store, category: RetentionCategory, days: number | null) {
  if (!(category in RETENTION_DEFAULTS)) throw new Conflict('unknown retention category');
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650))
    throw new Conflict('retention must be 1-3650 days');
  store.tx(() =>
    store.sql(
      'INSERT INTO retention_settings(category,days) VALUES (?,?) ON CONFLICT(category) DO UPDATE SET days=excluded.days',
      category,
      days,
    ),
  );
}

/** One unit of retention work: its files and the row changes that drop its content. */
interface Item {
  category: RetentionCategory;
  id: string;
  projectId: string | null;
  /** Task the data belongs to; data of a task that has not ended is skipped (R16.3). */
  taskId: string | null;
  at: number;
  files: string[];
  apply(): void;
}
export interface RetentionOptions {
  now: number;
  /** startup, tick or manual. */
  reason: string;
  /** Directory of the control database (the `state/` directory). */
  directory: string;
  /** Test hook: throw inside an item's transaction to simulate a failure. */
  fault?: (category: RetentionCategory, id: string) => void;
}
export interface RetentionRun {
  category: RetentionCategory;
  projectId: string | null;
  deleted: number;
  skipped: number;
  failed: number;
  status: 'done' | 'partial' | 'failed';
  reason: string;
}

function evidenceItems(store: Store): Item[] {
  const items: Item[] = [];
  const projectOf = (taskId: string) => store.get<Task>('tasks', taskId)?.projectId ?? null;
  if (store.hasInspections)
    for (const row of store.db
      .prepare(
        "SELECT id,project_id,updated_at FROM inspections WHERE state NOT IN ('queued','running') AND json_extract(doc,'$.clearedAt') IS NULL",
      )
      .all()) {
      items.push({
        category: 'evidence',
        id: String(row.id),
        projectId: String(row.project_id),
        taskId: null,
        at: Number(row.updated_at),
        files: [],
        apply() {
          clearInspectionEvidence(store, String(row.id));
        },
      });
    }
  for (const c of store.all<CheckRun>('checks'))
    if (!c.purgedAt)
      items.push({
        category: 'evidence',
        id: 'check:' + c.id,
        projectId: projectOf(c.taskId),
        taskId: c.taskId,
        at: c.startedAt,
        files: Object.values(c.logs ?? {}).map((l) => l.path),
        apply() {
          store.put('checks', c.id, {
            ...c,
            stdout: '',
            stderr: '',
            logs: {},
            purgedAt: Date.now(),
          });
        },
      });
  for (const c of store.all<Candidate & { purgedAt?: number }>('candidates'))
    if (!c.purgedAt)
      items.push({
        category: 'evidence',
        id: 'candidate:' + c.id,
        projectId: c.projectId,
        taskId: c.taskId,
        at: c.createdAt,
        files: [c.archive],
        apply() {
          store.put('candidates', c.id, { ...c, purgedAt: Date.now() });
        },
      });
  for (const r of store.all<Review>('reviews'))
    if (!r.purgedAt)
      items.push({
        category: 'evidence',
        id: 'review:' + r.id,
        projectId: projectOf(r.taskId),
        taskId: r.taskId,
        at: r.createdAt,
        files: [],
        apply() {
          store.put('reviews', r.id, { ...r, output: null, error: null, purgedAt: Date.now() });
        },
      });
  return items;
}
function conversationItems(store: Store): Item[] {
  return store
    .all<{
      id: string;
      projectId: string;
      taskId: string | null;
      text: string;
      createdAt: number;
      purgedAt?: number;
    }>('messages')
    .filter((m) => !m.purgedAt)
    .map((m) => ({
      category: 'conversation' as const,
      id: 'message:' + m.id,
      projectId: m.projectId,
      taskId: m.taskId,
      at: m.createdAt,
      files: [],
      apply() {
        store.put('messages', m.id, { ...m, text: '', purgedAt: Date.now() });
      },
    }));
}
function fileItems(
  category: 'log' | 'backup',
  dir: string,
  keep: (name: string) => boolean,
): Item[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => keep(n))
    .map((n) => {
      const path = resolve(dir, n);
      return {
        category,
        id: `${category}:${n}`,
        projectId: null,
        taskId: null,
        at: statSync(path).mtimeMs,
        files: [path],
        apply() {},
      };
    });
}

/**
 * Removes data older than its category's retention. Each item is all-or-nothing: its files move to
 * `trash/<run>/`, the row update commits, then the files are unlinked; a failed commit moves them
 * back. Only counts and reasons are recorded, never content (R16.2, R16.3, R16.4).
 */
export function runRetention(store: Store, o: RetentionOptions): RetentionRun[] {
  const days = retentionDays(store);
  const runId = randomUUID();
  const trash = resolve(o.directory, 'trash', runId);
  const items: Item[] = [
    ...conversationItems(store),
    ...evidenceItems(store),
    ...fileItems('log', resolve(o.directory, 'logs'), (n) => n.endsWith('.log')),
    ...fileItems('backup', backupDir(store.path), (n) => n.endsWith('.sqlite')),
  ];
  const runs = new Map<string, RetentionRun & { reasons: Set<string> }>();
  const bucket = (i: Item) => {
    const key = `${i.category}:${i.projectId ?? ''}`;
    let r = runs.get(key);
    if (!r) {
      r = {
        category: i.category,
        projectId: i.projectId,
        deleted: 0,
        skipped: 0,
        failed: 0,
        status: 'done',
        reason: o.reason,
        reasons: new Set(),
      };
      runs.set(key, r);
    }
    return r;
  };
  for (const item of items) {
    const limit = days[item.category];
    if (limit === null || o.now - item.at < limit * DAY) continue;
    const run = bucket(item);
    const t = item.taskId ? store.get<Task>('tasks', item.taskId) : undefined;
    if (t && !terminal.has(t.status)) {
      run.skipped++;
      continue;
    }
    const moved: [string, string][] = [];
    try {
      mkdirSync(trash, { recursive: true, mode: 0o700 });
      for (const f of item.files.filter((f) => f && existsSync(f))) {
        const target = resolve(trash, `${moved.length}-${basename(f)}`);
        renameSync(f, target);
        moved.push([f, target]);
      }
      store.tx(() => {
        o.fault?.(item.category, item.id);
        item.apply();
      });
    } catch (e) {
      for (const [from, to] of moved.reverse())
        try {
          renameSync(to, from);
        } catch {
          // The file stays in trash and is reported; the row was not changed.
        }
      run.failed++;
      run.reasons.add(e instanceof Error ? e.constructor.name : 'error');
      continue;
    }
    for (const [, to] of moved) rmSync(to, { force: true });
    run.deleted++;
  }
  rmSync(trash, { recursive: true, force: true });
  const out: RetentionRun[] = [];
  store.tx(() => {
    for (const r of runs.values()) {
      r.status = r.failed === 0 ? 'done' : r.deleted > 0 ? 'partial' : 'failed';
      const reason = [o.reason, ...r.reasons].join(';');
      store.sql(
        'INSERT INTO retention_runs(id,category,project_id,deleted,skipped,failed,status,reason,at) VALUES (?,?,?,?,?,?,?,?,?)',
        randomUUID(),
        r.category,
        r.projectId,
        r.deleted,
        r.skipped,
        r.failed,
        r.status,
        reason,
        o.now,
      );
      const { reasons: _drop, ...rest } = r;
      void _drop;
      out.push({ ...rest, reason });
    }
    const state = store.get<{ lastRunAt: number; consecutiveFailures: number }>(
      'service_meta',
      'retention',
    );
    const failed = out.some((r) => r.failed > 0);
    store.put('service_meta', 'retention', {
      lastRunAt: o.now,
      consecutiveFailures: failed ? (state?.consecutiveFailures ?? 0) + 1 : 0,
    });
  });
  return out;
}
export function retentionState(store: Store) {
  const s = store.get<{ lastRunAt: number; consecutiveFailures: number }>(
    'service_meta',
    'retention',
  );
  return {
    lastRunAt: s?.lastRunAt ?? null,
    consecutiveFailures: s?.consecutiveFailures ?? 0,
    needsAttention: (s?.consecutiveFailures ?? 0) >= NEEDS_ATTENTION_AFTER,
  };
}
export function retentionDue(store: Store, now: number) {
  const last = retentionState(store).lastRunAt;
  return last === null || now - last >= RETENTION_INTERVAL_MS;
}

// --- Project purge (R7.7, R7.11) ---
export type PurgePart = 'body' | 'index' | 'snapshots' | 'launch_context';
export interface PurgeJob {
  id: string;
  projectId: string;
  status: 'pending' | 'partial' | 'done';
  parts: Record<PurgePart, 'pending' | 'done' | 'failed'>;
  counts: Record<string, number>;
  createdAt: number;
}
const PARTS: PurgePart[] = ['body', 'index', 'snapshots', 'launch_context'];
export function createPurgeJob(store: Store, projectId: string, now: number): PurgeJob {
  const j: PurgeJob = {
    id: randomUUID(),
    projectId,
    status: 'pending',
    parts: { body: 'pending', index: 'pending', snapshots: 'pending', launch_context: 'pending' },
    counts: {},
    createdAt: now,
  };
  store.tx(() => store.put('purge_jobs', j.id, j));
  return j;
}
/**
 * Runs the parts of a purge that are not done. The caller must have confirmed every execution of
 * the project stopped. Each part is one transaction; a failed part is retried on the next call.
 */
export function runPurge(
  store: Store,
  directory: string,
  jobId: string,
  now: number,
  fault?: (part: PurgePart) => void,
): PurgeJob {
  const j = store.get<PurgeJob>('purge_jobs', jobId);
  if (!j) throw new Conflict('purge job missing');
  const tasks = new Set(
    store
      .all<Task>('tasks')
      .filter((t) => t.projectId === j.projectId)
      .map((t) => t.id),
  );
  if (
    store.operationOwners(j.projectId).size ||
    store.all<Task>('tasks').some((t) => tasks.has(t.id) && t.activeRun)
  )
    throw new Conflict('stop confirmation required before purge');
  const memoryDir = resolve(directory, 'memory');
  for (const part of PARTS) {
    if (j.parts[part] === 'done') continue;
    const files: string[] = [];
    try {
      store.tx(() => {
        fault?.(part);
        if (part === 'body') {
          let knowledge = 0,
            messages = 0,
            evidence = 0;
          for (const m of store.all<
            {
              id: string;
              projectId: string;
              status: string;
              content: string;
              source: string;
              statusHistory?: unknown[];
            } & Record<string, unknown>
          >('knowledge'))
            if (m.projectId === j.projectId && (m.status !== 'deleted' || m.content)) {
              writeTombstone(store.path, {
                entity: 'knowledge',
                id: m.id,
                status: 'deleted',
                origin: 'purge',
                at: now,
              });
              if (
                m.source &&
                existsSync(m.source) &&
                !relative(memoryDir, m.source).startsWith('..')
              )
                files.push(m.source);
              store.put('knowledge', m.id, {
                id: m.id,
                projectId: m.projectId,
                roles: m.roles,
                kind: m.kind,
                source: '',
                sourceHash: '',
                content: '',
                status: 'deleted',
                statusHistory: [
                  ...(m.statusHistory ?? []),
                  {
                    from: m.status,
                    to: 'deleted',
                    at: now,
                    by: 'owner',
                    via: 'project_purge',
                    reason: 'purge',
                  },
                ],
              });
              store.db.prepare('DELETE FROM knowledge_index WHERE id=?').run(m.id);
              knowledge++;
            }
          for (const m of store.all<
            { id: string; projectId: string; text: string } & Record<string, unknown>
          >('messages'))
            if (m.projectId === j.projectId && m.text) {
              store.put('messages', m.id, { ...m, text: '', purgedAt: now });
              messages++;
            }
          for (const c of store.all<CheckRun>('checks'))
            if (tasks.has(c.taskId) && !c.purgedAt) {
              files.push(...Object.values(c.logs ?? {}).map((l) => l.path));
              store.put('checks', c.id, { ...c, stdout: '', stderr: '', logs: {}, purgedAt: now });
              evidence++;
            }
          for (const c of store.all<Candidate & { purgedAt?: number }>('candidates'))
            if (c.projectId === j.projectId && !c.purgedAt) {
              files.push(c.archive);
              store.put('candidates', c.id, { ...c, purgedAt: now });
              evidence++;
            }
          for (const r of store.all<Review>('reviews'))
            if (tasks.has(r.taskId) && !r.purgedAt) {
              store.put('reviews', r.id, { ...r, output: null, error: null, purgedAt: now });
              evidence++;
            }
          if (store.hasInspections)
            for (const row of store.db
              .prepare(
                "SELECT id FROM inspections WHERE project_id=? AND json_extract(doc,'$.clearedAt') IS NULL",
              )
              .all(j.projectId)) {
              clearInspectionEvidence(store, String(row.id), now);
              evidence++;
            }
          j.counts = { ...j.counts, knowledge, messages, evidence };
        } else if (part === 'index') {
          const r = store.db
            .prepare('DELETE FROM knowledge_index WHERE project_id=?')
            .run(j.projectId);
          j.counts = { ...j.counts, index: Number(r.changes) };
        } else if (part === 'snapshots') {
          let n = 0;
          for (const s of store.all<{ id: string; projectId: string }>('contexts'))
            if (s.projectId === j.projectId) {
              store.db.prepare('DELETE FROM contexts WHERE id=?').run(s.id);
              n++;
            }
          j.counts = { ...j.counts, snapshots: n };
        } else {
          let n = 0;
          for (const e of store.all<{
            key: string;
            taskId: string;
            kind: string;
            payload: Record<string, unknown>;
          }>('effects'))
            if (tasks.has(e.taskId) && e.kind === 'launch' && e.payload.context !== '[purged]') {
              store.put('effects', e.key, { ...e, payload: { ...e.payload, context: '[purged]' } });
              n++;
            }
          j.counts = { ...j.counts, launch_context: n };
        }
        j.parts[part] = 'done';
        store.put('purge_jobs', j.id, j);
      });
      for (const f of files) rmSync(f, { force: true });
    } catch {
      j.parts[part] = 'failed';
      store.tx(() => store.put('purge_jobs', j.id, j));
    }
  }
  const done = PARTS.every((p) => j.parts[p] === 'done');
  j.status = done ? 'done' : 'partial';
  store.tx(() => {
    store.put('purge_jobs', j.id, j);
    if (done)
      store.sql(
        'INSERT INTO purge_markers(project_id,purged_at,counts) VALUES (?,?,?) ON CONFLICT(project_id) DO UPDATE SET purged_at=excluded.purged_at, counts=excluded.counts',
        j.projectId,
        now,
        JSON.stringify(j.counts),
      );
  });
  return j;
}

// --- Offline file replacement shared by restore and rollback ---
/** Holds the controller lock for `controlPath`, failing when a service is running. */
export function acquireOffline(controlPath: string) {
  const lock = new DatabaseSync(controlPath + '.controller-lock');
  try {
    lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
  } catch {
    lock.close();
    throw new Conflict('the Baton service is running; stop it first');
  }
  return () => lock.close();
}
export function fsyncFile(path: string) {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
/** Replaces a SQLite file atomically, after folding the old file's WAL back so none is left over. */
export function replaceDatabase(target: string, replacement: string) {
  if (existsSync(target)) {
    const db = new DatabaseSync(target);
    try {
      db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      db.close();
    }
  }
  fsyncFile(replacement);
  for (const suffix of ['-wal', '-shm']) rmSync(target + suffix, { force: true });
  renameSync(replacement, target);
  const dir = openSync(dirname(target), 'r');
  try {
    fsyncSync(dir);
  } finally {
    closeSync(dir);
  }
}
/** Applies tombstones to knowledge documents in `db`: deleted clears content and index. */
export function replayTombstones(db: DatabaseSync, tombstones: Tombstone[], skip: Set<string>) {
  const get = db.prepare('SELECT doc FROM knowledge WHERE id=?');
  const put = db.prepare('UPDATE knowledge SET doc=? WHERE id=?');
  const unindex = db.prepare('DELETE FROM knowledge_index WHERE id=?');
  let n = 0;
  for (const t of tombstones) {
    if (t.entity !== 'knowledge' || skip.has(t.id)) continue;
    const row = get.get(t.id);
    if (!row) continue;
    const m = JSON.parse(String(row.doc)) as Record<string, unknown>;
    if (m.status === 'deleted') continue;
    // A tombstone never revives: deleted beats retired beats invalid.
    if (t.status === 'invalid' && m.status !== 'active') continue;
    if (t.status === 'retired' && m.status === 'retired') continue;
    m.status = t.status;
    if (t.status === 'deleted') {
      m.content = '';
      m.source = '';
      delete m.dependency;
      delete m.dependencies;
      delete m.originalSource;
    }
    put.run(JSON.stringify(m), t.id);
    unindex.run(t.id);
    n++;
  }
  return n;
}
/**
 * Ordinary restore from a backup (service stopped): the current tombstones are read first, the main
 * database is replaced, and the tombstones are replayed before anything else can open it.
 */
export function restoreBackup(controlPath: string, backupPath: string) {
  const release = acquireOffline(controlPath);
  try {
    if (!existsSync(backupPath)) throw new Conflict('backup missing');
    const tombstones = readTombstones(tombstonesPath(controlPath));
    const tmp = controlPath + '.restore';
    rmSync(tmp, { force: true });
    closeSync(openSync(tmp, 'wx', 0o600));
    copyFileSync(backupPath, tmp);
    chmodSync(tmp, 0o600);
    const db = new DatabaseSync(tmp);
    let replayed = 0;
    try {
      db.exec('BEGIN IMMEDIATE');
      replayed = replayTombstones(db, tombstones, new Set());
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    } finally {
      db.close();
    }
    replaceDatabase(controlPath, tmp);
    return { replayed };
  } finally {
    release();
  }
}

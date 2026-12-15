import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { mkdirSync, realpathSync } from 'node:fs';
import { dirname, resolve, basename } from 'node:path';
import { Conflict, type CrashPoint } from '../domain/types.js';
import { migrate } from './migrations.js';

/** One controller per canonical database. The OS releases this SQLite lock on death. */
export class Store {
  readonly db: DatabaseSync;
  /** Canonical path of the database file; side files (backups, tombstones) live beside it. */
  readonly path: string;
  private readonly lock: DatabaseSync;
  readonly hasOperations: boolean;
  readonly hasMergeBlocks: boolean;
  readonly hasTodayViews: boolean;
  readonly hasInspections: boolean;
  fault?: (point: CrashPoint) => void;
  private depth = 0;
  private savepoint = 0;
  /** `schemaVersion` stops migration early; only tests and the P5 retention drill pass it. */
  constructor(path: string, options: { schemaVersion?: number } = {}) {
    mkdirSync(dirname(resolve(path)), { recursive: true });
    const canonical = resolve(realpathSync(dirname(resolve(path))), basename(path));
    this.path = canonical;
    this.lock = new DatabaseSync(canonical + '.controller-lock');
    try {
      this.lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE');
    } catch {
      this.lock.close();
      throw new Conflict('controller already running');
    }
    let db: DatabaseSync | undefined;
    try {
      this.db = db = new DatabaseSync(canonical);
      this.db.exec(
        'PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000',
      );
      const { to } = migrate(this.db, canonical, Date.now, options.schemaVersion);
      this.hasOperations = to >= 10;
      this.hasMergeBlocks = to >= 11;
      this.hasTodayViews = to >= 12;
      this.hasInspections = to >= 13;
    } catch (e) {
      if (db?.isOpen) db.close();
      this.lock.close();
      throw e;
    }
  }
  /** True while a transaction is open on this connection. */
  get inTransaction() {
    return this.depth > 0;
  }
  close() {
    if (this.db.isOpen) this.db.close();
    if (this.lock.isOpen) this.lock.close();
  }
  tx<T>(fn: () => T): T {
    if (this.depth) {
      const name = `nested_${++this.savepoint}`;
      this.db.exec(`SAVEPOINT ${name}`);
      try {
        const value = fn();
        this.db.exec(`RELEASE ${name}`);
        return value;
      } catch (error) {
        this.db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
        throw error;
      }
    }
    this.db.exec('BEGIN IMMEDIATE');
    this.depth++;
    let committed = false;
    try {
      const result = fn();
      this.fault?.('before_commit');
      this.db.exec('COMMIT');
      committed = true;
      this.fault?.('after_commit');
      return result;
    } catch (e) {
      if (!committed) this.db.exec('ROLLBACK');
      throw e;
    } finally {
      this.depth--;
    }
  }
  get<T>(table: string, id: string): T | undefined {
    const r = this.db.prepare(`SELECT doc FROM ${this.table(table)} WHERE id=?`).get(id);
    return r ? (JSON.parse(String(r.doc)) as T) : undefined;
  }
  /** A delivered entry can still own its target during a push retry or local sync. */
  operationOwners(projectId: string) {
    if (!this.hasOperations) return new Set<string>();
    const rows = this.db
      .prepare(
        `SELECT o.owner FROM operations o JOIN tasks t ON o.task_id=t.id
       WHERE o.state IN ('pending','running','unknown') AND json_extract(t.doc,'$.projectId')=?`,
      )
      .all(projectId);
    if (this.hasInspections)
      rows.push(
        ...this.db
          .prepare(
            "SELECT o.owner FROM operations o JOIN inspections i ON i.id=o.inspection_id WHERE i.project_id=? AND o.state IN ('pending','running','unknown')",
          )
          .all(projectId),
      );
    return new Set(rows.map((r) => String(r.owner)));
  }
  all<T>(table: string): T[] {
    return this.db
      .prepare(`SELECT doc FROM ${this.table(table)} ORDER BY rowid`)
      .all()
      .map((r) => JSON.parse(String(r.doc)) as T);
  }
  put(table: string, id: string, value: unknown) {
    this.db
      .prepare(
        `INSERT INTO ${this.table(table)}(id,doc) VALUES (?,?) ON CONFLICT(id) DO UPDATE SET doc=excluded.doc`,
      )
      .run(id, JSON.stringify(value));
  }
  sql(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).run(...args);
  }
  private table(name: string) {
    if (
      ![
        'tasks',
        'policies',
        'attempts',
        'effects',
        'deliveries',
        'requests',
        'notices',
        'inputs',
        'integrations',
        'candidates',
        'checks',
        'knowledge',
        'contexts',
        'pipelines',
        'reviews',
        'findings',
        'experiences',
        'approvals',
        'projects',
        'submissions',
        'messages',
        'bindings',
        'relations',
        'memory_jobs',
        'tool_grants',
        'service_meta',
        'task_metrics',
        'purge_jobs',
        'notification_channels',
        'notification_rules',
        'telegram_bindings',
        'check_trial_jobs',
      ].includes(name)
    )
      throw new Error('invalid table');
    return name;
  }
}

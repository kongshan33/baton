import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  openSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { Conflict } from '../domain/types.js';
import type { Store } from './store.js';
import { tombstonesPath } from './migrations.js';
import { openTombstones, readTombstones, type Tombstone } from './tombstones.js';
import {
  acquireOffline,
  replaceDatabase,
  replayTombstones,
  STATIC_BACKUP_NOTICE,
} from './retention.js';

/**
 * Offline rollback of the v4 -> v5 migration (design "回滚方法", O-11, O-12). Every migrated entry
 * returns to its pre-migration value, deleted or retired after the migration included; tombstones of
 * other entries are replayed so ordinary deletions survive.
 */
const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
interface LogRow {
  from_version: number;
  to_version: number;
  backup_path: string;
  backup_sha256: string;
  migrated_ids: string;
  at: number;
}
export interface RollbackEntry {
  id: string;
  status: string;
  changedAt: number;
}
export interface RollbackPlan {
  backup: { path: string; sha256: string };
  tombstonesCopy: string;
  migratedIds: string[];
  /** Migrated entries deleted or retired after the migration: shown before confirmation (R7.16). */
  changed: RollbackEntry[];
  /** Digest the user confirms with `--confirm` when there is no terminal. */
  digest: string;
  restoreCount: number;
  savedAs: { control: string; tombstones: string };
  lines: string[];
}
const version = (db: DatabaseSync) => Number(db.prepare('PRAGMA user_version').get()!.user_version);
export const tombstonesCopyFor = (backupPath: string) =>
  resolve(dirname(backupPath), basename(backupPath).replace(/^control-/, 'tombstones-'));

function latestLog(db: DatabaseSync): LogRow | undefined {
  return db
    .prepare('SELECT * FROM migration_log ORDER BY at DESC, rowid DESC LIMIT 1')
    .get() as unknown as LogRow | undefined;
}
/** Steps 1-3: checks and the confirmation list. Read only. */
export function planRollback(controlPath: string, backupPath: string, now: number): RollbackPlan {
  const backup = resolve(backupPath);
  const db = new DatabaseSync(controlPath, { readOnly: true });
  try {
    const v = version(db);
    if (v > 5)
      throw new Conflict('a later migration already exists; this rollback only undoes v4 -> v5');
    if (v !== 5) throw new Conflict(`database is at version ${v}, not 5`);
    const log = latestLog(db);
    if (!log || log.from_version !== 4 || log.to_version !== 5)
      throw new Conflict('the latest migration is not v4 -> v5');
    if (resolve(log.backup_path) !== backup)
      throw new Conflict('this backup is not the one recorded for the v4 -> v5 migration');
    if (!existsSync(backup) || sha256(backup) !== log.backup_sha256)
      throw new Conflict('backup sha256 does not match the migration log');
    const tombstonesCopy = tombstonesCopyFor(backup);
    if (!existsSync(tombstonesCopy))
      throw new Conflict('the pre-migration tombstones copy is missing');
    const migratedIds = JSON.parse(log.migrated_ids) as string[];
    const changed: RollbackEntry[] = [];
    for (const id of migratedIds) {
      const row = db.prepare('SELECT doc FROM knowledge WHERE id=?').get(id);
      if (!row) continue;
      const m = JSON.parse(String(row.doc)) as {
        status: string;
        statusHistory?: { to: string; at: number; reason: string }[];
      };
      if (!['deleted', 'retired'].includes(m.status)) continue;
      // Only changes made after the migration count; the migration's own record does not.
      const last = (m.statusHistory ?? [])
        .filter((h) => h.at > log.at && h.reason !== 'migration_v5')
        .at(-1);
      if (!last) continue;
      changed.push({ id, status: m.status, changedAt: last.at });
    }
    const stamp = now;
    const dir = dirname(backup);
    const savedAs = {
      control: resolve(dir, `control-v5-before-rollback-${stamp}.sqlite`),
      tombstones: resolve(dir, `tombstones-v5-before-rollback-${stamp}.sqlite`),
    };
    const digest = createHash('sha256')
      .update(JSON.stringify({ backup: log.backup_sha256, changed }))
      .digest('hex')
      .slice(0, 16);
    const lines = [
      STATIC_BACKUP_NOTICE,
      `Rollback restores ${migratedIds.length} migrated knowledge entr${migratedIds.length === 1 ? 'y' : 'ies'} to their pre-migration state.`,
      'Migrated entries deleted or retired after the migration:',
      ...(changed.length
        ? changed.map((c) => `  ${c.id}  ${c.status}  ${new Date(c.changedAt).toISOString()}`)
        : ['  (list is empty)']),
      `Other data written after the migration is discarded; the v5 database is saved as ${savedAs.control}.`,
      `Confirmation digest: ${digest}`,
    ];
    return {
      backup: { path: backup, sha256: log.backup_sha256 },
      tombstonesCopy,
      migratedIds,
      changed,
      digest,
      restoreCount: migratedIds.length,
      savedAs,
      lines,
    };
  } finally {
    db.close();
  }
}
function copyPrivate(from: string, to: string) {
  rmSync(to, { force: true });
  closeSync(openSync(to, 'wx', 0o600));
  copyFileSync(from, to);
  chmodSync(to, 0o600);
}
export const ROLLBACK_TICKET_TTL_MS = 10 * 60_000;

export interface RollbackTicketRecord {
  ticketHash: string;
  backupSha256: string;
  digest: string;
  issuedAt: number;
  expiresAt: number;
}

export type PublicRollbackPlan = Omit<RollbackPlan, 'tombstonesCopy' | 'migratedIds'>;

export type PrepareRollbackResult =
  | { status: 'confirmation_required'; plan: PublicRollbackPlan }
  | {
      status: 'ready';
      ticket: string;
      expiresAt: number;
      digest: string;
      plan: PublicRollbackPlan;
    };

const hashTicket = (ticket: string) => createHash('sha256').update(ticket).digest('hex');

function sameHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

/**
 * Online preparation (P6, R7.16, R7.18, design "阶段与渠道"): returns the Step 3 confirmation list,
 * and once confirmed issues a one-time 10-minute ticket (persisting only its SHA-256 hash) and
 * requests service shutdown so the offline rollback command can run.
 */
export function prepareMigrationRollback(
  store: Store,
  controlPath: string,
  input: {
    backupPath: string;
    confirm?: string;
    now?: number;
    onStop?: () => void;
  },
): PrepareRollbackResult {
  const now = input.now ?? Date.now();
  const full = planRollback(controlPath, input.backupPath, now);
  const plan: PublicRollbackPlan = {
    backup: full.backup,
    changed: full.changed,
    digest: full.digest,
    restoreCount: full.restoreCount,
    savedAs: full.savedAs,
    lines: full.lines,
  };
  if (input.confirm === undefined) {
    return { status: 'confirmation_required', plan };
  }
  if (input.confirm !== full.digest) {
    throw new Conflict('confirmation does not match the rollback list');
  }
  const ticket = randomBytes(24).toString('base64url');
  const expiresAt = now + ROLLBACK_TICKET_TTL_MS;
  const record: RollbackTicketRecord = {
    ticketHash: hashTicket(ticket),
    backupSha256: full.backup.sha256,
    digest: full.digest,
    issuedAt: now,
    expiresAt,
  };
  store.tx(() => {
    store.put('service_meta', 'rollback_ticket', record);
  });
  input.onStop?.();
  return { status: 'ready', ticket, expiresAt, digest: full.digest, plan };
}

function consumeRollbackTicket(
  controlPath: string,
  ticket: string | undefined,
  plan: RollbackPlan,
  now: number,
) {
  if (!ticket || !ticket.trim()) {
    throw new Conflict('rollback ticket required; run migration_rollback_prepare first');
  }
  const db = new DatabaseSync(controlPath);
  try {
    db.exec('BEGIN IMMEDIATE');
    const row = db.prepare("SELECT doc FROM service_meta WHERE id='rollback_ticket'").get() as
      | { doc: string }
      | undefined;
    if (!row) {
      db.exec('ROLLBACK');
      throw new Conflict('rollback ticket missing or already used');
    }
    const record = JSON.parse(String(row.doc)) as RollbackTicketRecord;
    if (now > record.expiresAt) {
      db.prepare("DELETE FROM service_meta WHERE id='rollback_ticket'").run();
      db.exec('COMMIT');
      throw new Conflict('rollback ticket expired');
    }
    if (
      !sameHex(hashTicket(ticket.trim()), record.ticketHash) ||
      record.backupSha256 !== plan.backup.sha256 ||
      record.digest !== plan.digest
    ) {
      db.exec('ROLLBACK');
      throw new Conflict('invalid rollback ticket');
    }
    db.prepare("DELETE FROM service_meta WHERE id='rollback_ticket'").run();
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

export interface RollbackResult {
  restored: { id: string; before: string; after: string }[];
  savedAs: RollbackPlan['savedAs'];
  resumed: boolean;
}
export interface RollbackOptions {
  ticket?: string;
  requireTicket?: boolean;
}
/**
 * Steps 4-7. `confirm` must equal the plan digest. Re-running after a crash between the two renames
 * finishes the tombstones rename only. In P6 offline CLI mode `requireTicket` enforces a valid
 * single-use ticket issued by `migration_rollback_prepare`.
 */
export function rollbackMigration(
  controlPath: string,
  backupPath: string,
  confirm: string,
  now: number,
  options?: RollbackOptions,
): RollbackResult {
  const release = acquireOffline(controlPath);
  try {
    const tombstonesTmp = tombstonesPath(controlPath) + '.rollback';
    // Crash after the main rename: the database is v4 and carries this rollback's audit event.
    {
      const db = new DatabaseSync(controlPath, { readOnly: true });
      let done = false;
      try {
        done =
          version(db) === 4 &&
          !!db.prepare("SELECT 1 FROM feed WHERE kind='migration.rolled_back' LIMIT 1").get();
      } finally {
        db.close();
      }
      if (done && existsSync(tombstonesTmp)) {
        replaceDatabase(tombstonesPath(controlPath), tombstonesTmp);
        return { restored: [], savedAs: { control: '', tombstones: '' }, resumed: true };
      }
    }
    const plan = planRollback(controlPath, backupPath, now);
    if (confirm !== plan.digest)
      throw new Conflict('confirmation does not match the rollback list');
    if (options?.requireTicket || options?.ticket !== undefined) {
      consumeRollbackTicket(controlPath, options.ticket, plan, now);
    }
    // Step 4: keep the v5 state.
    const current = new DatabaseSync(controlPath);
    const before = new Map<string, string>();
    try {
      closeSync(openSync(plan.savedAs.control, 'wx', 0o600));
      current.prepare('VACUUM INTO ?').run(plan.savedAs.control);
      chmodSync(plan.savedAs.control, 0o600);
      for (const id of plan.migratedIds) {
        const row = current.prepare('SELECT doc FROM knowledge WHERE id=?').get(id);
        before.set(
          id,
          row ? String((JSON.parse(String(row.doc)) as { status: string }).status) : 'missing',
        );
      }
    } finally {
      current.close();
    }
    const liveTombstones = tombstonesPath(controlPath);
    if (existsSync(liveTombstones)) copyPrivate(liveTombstones, plan.savedAs.tombstones);
    else openTombstones(plan.savedAs.tombstones).close();
    // Step 5: the backup, with current tombstones replayed for entries that were not migrated.
    const tmp = controlPath + '.rollback';
    copyPrivate(plan.backup.path, tmp);
    const migrated = new Set(plan.migratedIds);
    const tombstones = readTombstones(liveTombstones);
    const restored: RollbackResult['restored'] = [];
    const db = new DatabaseSync(tmp);
    try {
      db.exec('BEGIN IMMEDIATE');
      replayTombstones(db, tombstones, migrated);
      for (const id of plan.migratedIds) {
        const row = db.prepare('SELECT doc FROM knowledge WHERE id=?').get(id);
        restored.push({
          id,
          before: before.get(id) ?? 'missing',
          after: row
            ? String((JSON.parse(String(row.doc)) as { status: string }).status)
            : 'missing',
        });
      }
      db.prepare('INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)').run(
        'migration.rolled_back:' + randomUUID(),
        '',
        null,
        'migration.rolled_back',
        JSON.stringify({ by: 'user', via: 'cli', at: now, backup: plan.backup, entries: restored }),
      );
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    } finally {
      db.close();
    }
    // Step 6: tombstones of migrated entries return to their pre-migration rows.
    const previous = new Map(
      readTombstones(plan.tombstonesCopy)
        .filter((t) => t.entity === 'knowledge')
        .map((t) => [t.id, t] as [string, Tombstone]),
    );
    if (existsSync(liveTombstones)) copyPrivate(liveTombstones, tombstonesTmp);
    else openTombstones(tombstonesTmp).close();
    const t = openTombstones(tombstonesTmp);
    try {
      t.exec('BEGIN IMMEDIATE');
      for (const id of plan.migratedIds) {
        t.prepare("DELETE FROM tombstones WHERE entity='knowledge' AND id=?").run(id);
        const p = previous.get(id);
        if (p)
          t.prepare('INSERT INTO tombstones(entity,id,status,origin,at) VALUES (?,?,?,?,?)').run(
            p.entity,
            p.id,
            p.status,
            p.origin,
            p.at,
          );
      }
      t.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      t.close();
    }
    for (const suffix of ['-wal', '-shm']) rmSync(tombstonesTmp + suffix, { force: true });
    // Step 7: main database first, then tombstones.
    replaceDatabase(controlPath, tmp);
    replaceDatabase(liveTombstones, tombstonesTmp);
    return { restored, savedAs: plan.savedAs, resumed: false };
  } finally {
    release();
  }
}

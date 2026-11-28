import { DatabaseSync } from 'node:sqlite';
import { chmodSync, existsSync } from 'node:fs';
import { tombstonesPath } from './migrations.js';

/**
 * Tombstones live in `state/tombstones.sqlite`, outside the main database, so restoring an older
 * main database cannot bring a deleted, invalid or retired entry back (R16.5, R16.6).
 * A tombstone is written before the main transaction commits: if that transaction rolls back, the
 * tombstone errs toward removal, never toward keeping content.
 */
export type TombstoneStatus = 'deleted' | 'invalid' | 'retired';
export type TombstoneOrigin = 'user' | 'dependency' | 'migration_v5' | 'retention' | 'purge';
export interface Tombstone {
  entity: string;
  id: string;
  status: TombstoneStatus;
  origin: TombstoneOrigin;
  at: number;
}
const SCHEMA =
  'CREATE TABLE IF NOT EXISTS tombstones(entity TEXT, id TEXT, status TEXT, origin TEXT, at INTEGER, PRIMARY KEY(entity,id))';
export function openTombstones(file: string) {
  const fresh = !existsSync(file);
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; ' + SCHEMA);
  if (fresh) chmodSync(file, 0o600);
  return db;
}
/** Deletion is final: a later invalid or retired mark never weakens a deleted tombstone. */
export function writeTombstone(controlPath: string, t: Tombstone) {
  const db = openTombstones(tombstonesPath(controlPath));
  try {
    db.prepare(
      `INSERT INTO tombstones(entity,id,status,origin,at) VALUES (?,?,?,?,?)
       ON CONFLICT(entity,id) DO UPDATE SET status=excluded.status, origin=excluded.origin, at=excluded.at
       WHERE tombstones.status <> 'deleted' OR excluded.status = 'deleted'`,
    ).run(t.entity, t.id, t.status, t.origin, t.at);
  } finally {
    db.close();
  }
}
export function readTombstones(file: string): Tombstone[] {
  if (!existsSync(file)) return [];
  const db = openTombstones(file);
  try {
    return db
      .prepare('SELECT entity,id,status,origin,at FROM tombstones')
      .all() as unknown as Tombstone[];
  } finally {
    db.close();
  }
}

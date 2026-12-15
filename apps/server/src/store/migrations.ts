import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { hash as tokenDigest } from '../domain/hash.js';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import { Conflict, type AuthorRole, type MemorySource } from '../domain/types.js';
import { V6_CHECKS, V6_CORE, V6_PROJECTS, V6_TASK_SEARCH } from './schema-v6.js';
import { V7_SCHEMA } from './schema-v7.js';

/** Highest schema this build understands (DD-7). */
export const LATEST_VERSION = 13;
/** Default stop-confirmation window for tasks (R4.3, R19.10). */
export const STOP_CONFIRM_TIMEOUT_MS = 120_000;
/** Default reassignment budget per task (R4). */
export const MAX_REASSIGNMENTS = 2;

/** The P1～P4 schema (user_version 4). Kept verbatim so v4 databases and fixtures stay reproducible. */
export const V4_SCHEMA = `
  CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS policies(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS attempts(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS effects(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS deliveries(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS notices(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS inputs(id TEXT PRIMARY KEY, project_id TEXT NOT NULL, source_id TEXT NOT NULL, source_input_id TEXT NOT NULL, task_id TEXT NOT NULL REFERENCES tasks(id), seq INTEGER NOT NULL, doc TEXT NOT NULL, UNIQUE(project_id,source_id,source_input_id),UNIQUE(task_id,seq));
  CREATE TABLE IF NOT EXISTS ownership(workspace TEXT PRIMARY KEY,run_id TEXT UNIQUE NOT NULL,task_id TEXT NOT NULL REFERENCES tasks(id),lease_until INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS events(cursor INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL,task_id TEXT NOT NULL REFERENCES tasks(id),version INTEGER NOT NULL,kind TEXT NOT NULL,body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS integrations(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS candidates(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS checks(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS knowledge(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS contexts(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS pipelines(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS reviews(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS findings(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS experiences(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS approvals(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS submissions(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS bindings(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS relations(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS memory_jobs(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS tool_grants(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS service_meta(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS feed(cursor INTEGER PRIMARY KEY AUTOINCREMENT,source TEXT UNIQUE NOT NULL,project_id TEXT NOT NULL,task_id TEXT,kind TEXT NOT NULL,doc TEXT NOT NULL);
  CREATE VIRTUAL TABLE IF NOT EXISTS knowledge_index USING fts5(id UNINDEXED, project_id UNINDEXED, content);`;

const V5_SCHEMA = `
  CREATE TABLE capability_observations(
    id TEXT PRIMARY KEY,
    integration_id TEXT NOT NULL,
    capability TEXT NOT NULL,
    evidence_level TEXT NOT NULL CHECK(evidence_level IN ('declared','verified','unknown')),
    result TEXT NOT NULL CHECK(result IN ('pass','fail','inconclusive')),
    harness TEXT NOT NULL, provider TEXT, model TEXT,
    harness_version TEXT NOT NULL, env_fingerprint TEXT NOT NULL,
    evidence_ref TEXT NOT NULL, observed_at INTEGER NOT NULL, doc TEXT NOT NULL);
  CREATE INDEX capobs_latest ON capability_observations(integration_id, capability, observed_at);
  CREATE TRIGGER capobs_immutable BEFORE UPDATE ON capability_observations
    BEGIN SELECT RAISE(ABORT,'observations are append-only'); END;
  CREATE TABLE review_rounds(
    id TEXT PRIMARY KEY, review_id TEXT NOT NULL, round INTEGER NOT NULL CHECK(round BETWEEN 0 AND 2),
    path TEXT NOT NULL CHECK(path IN ('initial','same_session','new_session_fallback')),
    session_id TEXT NOT NULL,
    ok INTEGER NOT NULL, errors TEXT NOT NULL, raw_hash TEXT NOT NULL, at INTEGER NOT NULL,
    CHECK((round = 0) = (path = 'initial')),
    UNIQUE(review_id, round));
  CREATE TABLE review_outcomes(
    review_id TEXT PRIMARY KEY, overturned INTEGER NOT NULL, by_ref TEXT NOT NULL, at INTEGER NOT NULL);
  ALTER TABLE events ADD COLUMN dedupe_key TEXT;
  ALTER TABLE events ADD COLUMN repeat_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE events ADD COLUMN last_seen_at INTEGER;
  CREATE INDEX events_dedupe ON events(task_id, dedupe_key, cursor);
  CREATE TABLE interventions(
    id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id), project_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('answer','acceptance','start_defaults','unblock','contract_revision')),
    phase TEXT, cause_ref TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, at INTEGER NOT NULL);
  CREATE INDEX interventions_task ON interventions(task_id);
  CREATE INDEX interventions_day ON interventions(project_id, at);
  CREATE TABLE task_metrics(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE retention_settings(category TEXT PRIMARY KEY
    CHECK(category IN ('conversation','log','evidence','knowledge','backup')),
    days INTEGER CHECK(days IS NULL OR days BETWEEN 1 AND 3650));
  CREATE TABLE retention_runs(
    id TEXT PRIMARY KEY, category TEXT NOT NULL, project_id TEXT,
    deleted INTEGER NOT NULL, skipped INTEGER NOT NULL, failed INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('done','partial','failed')),
    reason TEXT NOT NULL, at INTEGER NOT NULL);
  CREATE TABLE purge_markers(project_id TEXT PRIMARY KEY, purged_at INTEGER NOT NULL, counts TEXT NOT NULL);
  CREATE TABLE purge_jobs(id TEXT PRIMARY KEY, doc TEXT NOT NULL);
  CREATE TABLE migration_log(
    id TEXT PRIMARY KEY, from_version INTEGER NOT NULL, to_version INTEGER NOT NULL,
    backup_path TEXT NOT NULL, backup_sha256 TEXT NOT NULL,
    migrated_ids TEXT NOT NULL,
    at INTEGER NOT NULL);`;

const TOMBSTONES_SCHEMA =
  'CREATE TABLE IF NOT EXISTS tombstones(entity TEXT, id TEXT, status TEXT, origin TEXT, at INTEGER, PRIMARY KEY(entity,id))';

export interface Backup {
  path: string;
  sha256: string;
  /** Copy of tombstones.sqlite taken with the backup (empty when there was none). */
  tombstones: string;
}
interface Context {
  /** Canonical path of control.sqlite; backups and tombstones live beside it (the `state/` directory). */
  path: string;
  now: number;
  backup: Backup | null;
  /** Knowledge ids whose status the v5 step changed. */
  migrated: string[];
  /** v6: multi-project mcp/agent principals replaced by one principal per project (ids only). */
  split: { from: string; to: string[] }[];
}
interface Step {
  to: number;
  /** Side files outside the main transaction; must be idempotent. */
  prepare?(ctx: Context): void;
  run(db: DatabaseSync, ctx: Context): void;
  /** Side files after the main transaction committed; must be idempotent. */
  finish?(ctx: Context): void;
}

export const backupDir = (path: string) => resolve(dirname(path), 'backups');
export const tombstonesPath = (path: string) => resolve(dirname(path), 'tombstones.sqlite');
const version = (db: DatabaseSync) => Number(db.prepare('PRAGMA user_version').get()!.user_version);
const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** `VACUUM INTO` a 0600 file that is created empty first, so the copy is never world-readable. */
export function backup(db: DatabaseSync, path: string, from: number, now: number): Backup {
  const dir = backupDir(path);
  const target = resolve(dir, `control-v${from}-${now}.sqlite`);
  let created = false;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    closeSync(openSync(target, 'wx', 0o600));
    created = true;
    db.prepare('VACUUM INTO ?').run(target);
    chmodSync(target, 0o600);
    // The tombstones in force before this migration, needed to roll it back exactly.
    const tombstones = resolve(dir, `tombstones-v${from}-${now}.sqlite`);
    const live = tombstonesPath(path);
    if (existsSync(live)) copyFileSync(live, tombstones);
    else {
      const t = new DatabaseSync(tombstones);
      try {
        t.exec(TOMBSTONES_SCHEMA);
      } finally {
        t.close();
      }
    }
    chmodSync(tombstones, 0o600);
    return { path: target, sha256: sha256(target), tombstones };
  } catch (e) {
    if (created)
      try {
        unlinkSync(target);
      } catch {
        // Leave a partial file for inspection rather than mask the original error.
      }
    throw new Conflict(`migration backup failed (${target}): ${message(e)}`);
  }
}

function transaction(db: DatabaseSync, to: number, fn: () => void) {
  db.exec('BEGIN IMMEDIATE');
  try {
    fn();
    db.exec(`PRAGMA user_version=${to}`);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

type Doc = Record<string, unknown>;
function rewrite(db: DatabaseSync, table: string, fn: (doc: Doc) => void) {
  const update = db.prepare(`UPDATE ${table} SET doc=? WHERE id=?`);
  for (const row of db.prepare(`SELECT id, doc FROM ${table}`).all()) {
    const doc = JSON.parse(String(row.doc)) as Doc;
    fn(doc);
    update.run(JSON.stringify(doc), String(row.id));
  }
}

const steps: Step[] = [
  {
    to: 4,
    run(db) {
      db.exec(V4_SCHEMA);
    },
  },
  {
    to: 5,
    prepare(ctx) {
      const file = tombstonesPath(ctx.path);
      const t = new DatabaseSync(file);
      try {
        t.exec(TOMBSTONES_SCHEMA);
      } finally {
        t.close();
      }
      chmodSync(file, 0o600);
    },
    run(db, ctx) {
      db.exec(V5_SCHEMA);
      const insert = db.prepare(
        `INSERT INTO capability_observations(id,integration_id,capability,evidence_level,result,harness,provider,model,harness_version,env_fingerprint,evidence_ref,observed_at,doc)
         VALUES (?,?,?,'verified',?,?,NULL,NULL,?,?,?,?,?)`,
      );
      for (const row of db.prepare('SELECT id, doc FROM integrations').all()) {
        const i = JSON.parse(String(row.doc)) as {
          kind: string;
          version: string;
          observations?: {
            capability: string;
            result: string;
            evidence: string;
            fingerprint: string;
          }[];
        };
        for (const o of i.observations ?? []) {
          const result = o.result === 'unknown' ? 'inconclusive' : o.result;
          insert.run(
            randomUUID(),
            String(row.id),
            o.capability,
            result,
            i.kind,
            i.version,
            o.fingerprint,
            o.evidence,
            ctx.now,
            JSON.stringify({ migrated: true, legacyResult: o.result }),
          );
        }
      }
      rewrite(db, 'tasks', (t) => {
        const acceptance = Array.isArray(t.acceptance) ? t.acceptance : [];
        if (!Array.isArray(t.acceptanceIds) || t.acceptanceIds.length !== acceptance.length)
          t.acceptanceIds = acceptance.map((_, i) => `AC-${i + 1}`);
        t.stopConfirmTimeoutMs ??= STOP_CONFIRM_TIMEOUT_MS;
        t.reassignments ??= 0;
        t.maxReassignments ??= MAX_REASSIGNMENTS;
      });
      // v4 only produced cross-harness reviews, one report per Review document; corrections ran as
      // separate Reviews in new sessions. v4 did not record whether the driver was a real harness,
      // so migrated reviews are not counted as real samples.
      // Knowledge: deprecated becomes retired; history is kept and one record is appended (R7.14).
      rewrite(db, 'knowledge', (m) => {
        if (m.status !== 'deprecated') return;
        m.status = 'retired';
        const history = Array.isArray(m.statusHistory) ? m.statusHistory : [];
        history.push({
          from: 'deprecated',
          to: 'retired',
          at: ctx.now,
          by: 'system',
          via: 'migration',
          reason: 'migration_v5',
        });
        m.statusHistory = history;
        ctx.migrated.push(String(m.id));
      });
      rewrite(db, 'reviews', (r) => {
        r.reviewKind ??= 'independent';
        r.real ??= false;
        r.correctionPath ??= 'none';
      });
      if (ctx.backup)
        db.prepare(
          'INSERT INTO migration_log(id,from_version,to_version,backup_path,backup_sha256,migrated_ids,at) VALUES (?,?,?,?,?,?,?)',
        ).run(
          randomUUID(),
          4,
          5,
          ctx.backup.path,
          ctx.backup.sha256,
          JSON.stringify(ctx.migrated),
          ctx.now,
        );
    },
    finish(ctx) {
      if (!ctx.migrated.length) return;
      const t = new DatabaseSync(tombstonesPath(ctx.path));
      try {
        const put = t.prepare(
          "INSERT INTO tombstones(entity,id,status,origin,at) VALUES ('knowledge',?,'retired','migration_v5',?) ON CONFLICT(entity,id) DO NOTHING",
        );
        for (const id of ctx.migrated) put.run(id, ctx.now);
      } finally {
        t.close();
      }
    },
  },
  {
    to: 6,
    prepare(ctx) {
      ctx.split = splitPrincipals(dirname(ctx.path));
    },
    run(db, ctx) {
      db.exec(V6_CORE);
      db.exec(V6_CHECKS);
      try {
        db.exec(V6_TASK_SEARCH);
      } catch (e) {
        throw new Error(
          `FTS5 trigram index could not be created (${message(e)}); Baton needs Node 24.15 or later`,
        );
      }
      db.exec(V6_PROJECTS);
      backfillV6(db, ctx);
      if (ctx.backup)
        db.prepare(
          'INSERT INTO migration_log(id,from_version,to_version,backup_path,backup_sha256,migrated_ids,at) VALUES (?,?,?,?,?,?,?)',
        ).run(randomUUID(), 5, 6, ctx.backup.path, ctx.backup.sha256, '[]', ctx.now);
      db.prepare(
        "INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,'',NULL,'migration.applied',?)",
      ).run(
        `migration:v6:${ctx.now}`,
        JSON.stringify({
          from: 5,
          to: 6,
          at: ctx.now,
          backup: ctx.backup ? { path: ctx.backup.path, sha256: ctx.backup.sha256 } : null,
          splitPrincipals: ctx.split,
        }),
      );
    },
  },
  {
    to: 7,
    run(db, ctx) {
      db.exec(V7_SCHEMA);
      backfillV7(db);
      if (ctx.backup)
        db.prepare(
          'INSERT INTO migration_log(id,from_version,to_version,backup_path,backup_sha256,migrated_ids,at) VALUES (?,?,?,?,?,?,?)',
        ).run(randomUUID(), 6, 7, ctx.backup.path, ctx.backup.sha256, '[]', ctx.now);
      db.prepare(
        "INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,'',NULL,'migration.applied',?)",
      ).run(
        `migration:v7:${ctx.now}`,
        JSON.stringify({
          from: 6,
          to: 7,
          at: ctx.now,
          backup: ctx.backup ? { path: ctx.backup.path, sha256: ctx.backup.sha256 } : null,
        }),
      );
    },
  },
  {
    to: 8,
    run(db, ctx) {
      db.exec(`
        ALTER TABLE merge_entries ADD COLUMN merged_at INTEGER;
        UPDATE merge_entries SET merged_at=updated_at WHERE state='merged';
        CREATE TRIGGER delivery_merged_at AFTER UPDATE OF state ON merge_entries
          WHEN NEW.state='merged' AND OLD.merged_at IS NULL
          BEGIN UPDATE merge_entries SET merged_at=NEW.updated_at WHERE id=NEW.id; END;
        CREATE INDEX delivery_merge_revision ON merge_entries(project_id,target_branch,merged_revision);
        CREATE TABLE delivery_signals(
          entry_id TEXT NOT NULL REFERENCES merge_entries(id) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK(kind IN ('ci_failure','revert','hotfix')),
          source_ref TEXT NOT NULL, observed_at INTEGER NOT NULL,
          PRIMARY KEY(entry_id,kind,source_ref));
      `);
      if (ctx.backup)
        db.prepare(
          'INSERT INTO migration_log(id,from_version,to_version,backup_path,backup_sha256,migrated_ids,at) VALUES (?,?,?,?,?,?,?)',
        ).run(randomUUID(), 7, 8, ctx.backup.path, ctx.backup.sha256, '[]', ctx.now);
      db.prepare(
        "INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,'',NULL,'migration.applied',?)",
      ).run(
        `migration:v8:${ctx.now}`,
        JSON.stringify({
          from: 7,
          to: 8,
          at: ctx.now,
          backup: ctx.backup ? { path: ctx.backup.path, sha256: ctx.backup.sha256 } : null,
        }),
      );
    },
  },
  {
    to: 9,
    run(db, ctx) {
      db.exec(`
        CREATE TABLE delivery_streams(project_id TEXT PRIMARY KEY, contiguous INTEGER NOT NULL DEFAULT 0,
          highest INTEGER NOT NULL DEFAULT 0, heartbeat_at INTEGER);
        CREATE TABLE delivery_packets(project_id TEXT NOT NULL, seq INTEGER NOT NULL, digest TEXT NOT NULL,
          PRIMARY KEY(project_id,seq));
        CREATE TABLE delivery_pending(project_id TEXT NOT NULL, branch TEXT NOT NULL, revision TEXT NOT NULL,
          kind TEXT NOT NULL, source TEXT NOT NULL, received_at INTEGER NOT NULL,
          PRIMARY KEY(project_id,branch,revision,kind,source));
        INSERT OR IGNORE INTO delivery_pending
          SELECT m.project_id,m.target_branch,m.merged_revision,s.kind,s.source_ref,s.observed_at
          FROM delivery_signals s JOIN merge_entries m ON m.id=s.entry_id
          WHERE m.state IN ('merged','reverted') AND m.merged_revision IS NOT NULL;
        CREATE TABLE delivery_repairs(entry_id TEXT PRIMARY KEY REFERENCES merge_entries(id) ON DELETE CASCADE,
          repair_task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id));
        CREATE TABLE green_samples(task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
          project_id TEXT NOT NULL, candidate_id TEXT NOT NULL, drawn_at INTEGER NOT NULL,
          draw INTEGER NOT NULL CHECK(draw BETWEEN 0 AND 99));
        CREATE INDEX green_cohort ON green_samples(project_id,drawn_at);
        CREATE TABLE delivery_audits(project_id TEXT NOT NULL, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
          kind TEXT NOT NULL, ref TEXT NOT NULL, outcome TEXT NOT NULL, reason TEXT NOT NULL, actor TEXT NOT NULL,
          at INTEGER NOT NULL, PRIMARY KEY(kind,ref));
        CREATE INDEX delivery_audit_period ON delivery_audits(project_id,at);
      `);
      if (ctx.backup)
        db.prepare(
          'INSERT INTO migration_log(id,from_version,to_version,backup_path,backup_sha256,migrated_ids,at) VALUES (?,?,?,?,?,?,?)',
        ).run(randomUUID(), 8, 9, ctx.backup.path, ctx.backup.sha256, '[]', ctx.now);
      db.prepare(
        "INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,'',NULL,'migration.applied',?)",
      ).run(
        `migration:v9:${ctx.now}`,
        JSON.stringify({ from: 8, to: 9, at: ctx.now, backup: ctx.backup }),
      );
    },
  },
  {
    to: 10,
    run(db, ctx) {
      db.exec(`CREATE TABLE operations(
        id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
        owner TEXT NOT NULL, resource TEXT NOT NULL, step TEXT NOT NULL, doc TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('pending','running','unknown','ready','applied','cancelled','stale')),
        created_at INTEGER NOT NULL, claimed_at INTEGER, finished_at INTEGER, consumed_at INTEGER,
        cancel_by TEXT, result_hash TEXT);
        CREATE UNIQUE INDEX operation_writer ON operations(resource) WHERE state IN ('pending','running','unknown');
        CREATE UNIQUE INDEX operation_owner ON operations(owner) WHERE state IN ('pending','running','unknown');
        CREATE INDEX operation_step ON operations(owner,step,state);
        CREATE INDEX operation_task ON operations(task_id,state);`);
      if (ctx.backup)
        db.prepare(
          'INSERT INTO migration_log(id,from_version,to_version,backup_path,backup_sha256,migrated_ids,at) VALUES (?,?,?,?,?,?,?)',
        ).run(randomUUID(), 9, 10, ctx.backup.path, ctx.backup.sha256, '[]', ctx.now);
      db.prepare(
        "INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,'',NULL,'migration.applied',?)",
      ).run(
        `migration:v10:${ctx.now}`,
        JSON.stringify({ from: 9, to: 10, at: ctx.now, backup: ctx.backup }),
      );
    },
  },
  {
    to: 11,
    run(db, ctx) {
      // Keep the last generation after resolution so a repeated cause cannot revive an old link.
      db.exec(`CREATE TABLE merge_entry_blocks(
        entry_id TEXT PRIMARY KEY NOT NULL REFERENCES merge_entries(id) ON DELETE CASCADE,
        generation INTEGER NOT NULL CHECK(generation > 0),
        reason TEXT NOT NULL CHECK(reason IN ('target_missing','identity_missing','verification_unavailable')),
        first_seen INTEGER NOT NULL, target_ref TEXT NOT NULL, expected_head TEXT,
        operation_id TEXT, cleared_at INTEGER
      ) STRICT;`);
      if (ctx.backup)
        db.prepare(
          'INSERT INTO migration_log(id,from_version,to_version,backup_path,backup_sha256,migrated_ids,at) VALUES (?,?,?,?,?,?,?)',
        ).run(randomUUID(), 10, 11, ctx.backup.path, ctx.backup.sha256, '[]', ctx.now);
      db.prepare(
        "INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,'',NULL,'migration.applied',?)",
      ).run(
        `migration:v11:${ctx.now}`,
        JSON.stringify({ from: 10, to: 11, at: ctx.now, backup: ctx.backup }),
      );
    },
  },
  {
    to: 12,
    run(db, ctx) {
      // Keep the revision even when a user reverses the last change.
      db.exec(`CREATE TABLE today_views(
        principal_id TEXT NOT NULL,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK(kind IN ('request','candidate','inspection')),
        object_id TEXT NOT NULL, version TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision > 0),
        later_at INTEGER, saved_at INTEGER, read_at INTEGER,
        last_action TEXT NOT NULL,
        PRIMARY KEY(principal_id,project_id,kind,object_id,version),
        CHECK (
          (kind='request' AND last_action IN ('defer','clear_defer') AND saved_at IS NULL AND read_at IS NULL)
          OR (kind='candidate' AND task_id IS NOT NULL AND last_action IN ('save','restore') AND later_at IS NULL AND read_at IS NULL)
          OR (kind='inspection' AND last_action IN ('mark_read','mark_unread') AND later_at IS NULL AND saved_at IS NULL)
        )
      ) STRICT;
      CREATE INDEX today_views_task ON today_views(task_id);
      CREATE INDEX today_views_project ON today_views(project_id);`);
      if (ctx.backup)
        db.prepare(
          'INSERT INTO migration_log(id,from_version,to_version,backup_path,backup_sha256,migrated_ids,at) VALUES (?,?,?,?,?,?,?)',
        ).run(randomUUID(), 11, 12, ctx.backup.path, ctx.backup.sha256, '[]', ctx.now);
      db.prepare(
        "INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,'',NULL,'migration.applied',?)",
      ).run(
        `migration:v12:${ctx.now}`,
        JSON.stringify({ from: 11, to: 12, at: ctx.now, backup: ctx.backup }),
      );
    },
  },
  {
    to: 13,
    run(db, ctx) {
      // Both owners share the same resource and owner indexes. Preserve all v12 tickets.
      db.exec(`CREATE TABLE inspections(
        id TEXT PRIMARY KEY CHECK(id GLOB 'inspection:?*'),
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
        doc TEXT NOT NULL CHECK(json_valid(doc)),
        state TEXT GENERATED ALWAYS AS (json_extract(doc,'$.state')) STORED NOT NULL
          CHECK(state IN ('awaiting_confirmation','queued','running','reported','failed','cancelled')),
        updated_at INTEGER GENERATED ALWAYS AS (json_extract(doc,'$.updatedAt')) STORED NOT NULL,
        CHECK(json_extract(doc,'$.inspectionId') IS id AND json_extract(doc,'$.projectId') IS project_id)
      ) STRICT;
      CREATE INDEX inspections_project ON inspections(project_id,state,updated_at);
      CREATE TABLE inspection_commands(
        ticket TEXT PRIMARY KEY,
        inspection_id TEXT NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
        digest TEXT NOT NULL, receipt TEXT NOT NULL CHECK(json_valid(receipt))
      ) STRICT;
      CREATE INDEX inspection_commands_owner ON inspection_commands(inspection_id);

      CREATE TABLE operations_v13(
        id TEXT PRIMARY KEY, task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
        owner TEXT NOT NULL, resource TEXT NOT NULL, step TEXT NOT NULL, doc TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('pending','running','unknown','ready','applied','cancelled','stale')),
        created_at INTEGER NOT NULL, claimed_at INTEGER, finished_at INTEGER, consumed_at INTEGER,
        cancel_by TEXT, result_hash TEXT,
        inspection_id TEXT REFERENCES inspections(id) ON DELETE RESTRICT,
        CHECK ((task_id IS NOT NULL AND inspection_id IS NULL AND owner NOT GLOB 'inspection:*')
          OR (task_id IS NULL AND inspection_id IS NOT NULL AND owner=inspection_id AND step='inspect'))
      );
      INSERT INTO operations_v13(id,task_id,owner,resource,step,doc,state,created_at,claimed_at,finished_at,consumed_at,cancel_by,result_hash)
        SELECT id,task_id,owner,resource,step,doc,state,created_at,claimed_at,finished_at,consumed_at,cancel_by,result_hash
        FROM operations ORDER BY rowid;
      DROP TABLE operations;
      ALTER TABLE operations_v13 RENAME TO operations;
      CREATE UNIQUE INDEX operation_writer ON operations(resource) WHERE state IN ('pending','running','unknown');
      CREATE UNIQUE INDEX operation_owner ON operations(owner) WHERE state IN ('pending','running','unknown');
      CREATE INDEX operation_step ON operations(owner,step,state);
      CREATE INDEX operation_task ON operations(task_id,state);
      CREATE INDEX operation_inspection ON operations(inspection_id,state);`);
      if (ctx.backup)
        db.prepare(
          'INSERT INTO migration_log(id,from_version,to_version,backup_path,backup_sha256,migrated_ids,at) VALUES (?,?,?,?,?,?,?)',
        ).run(randomUUID(), 12, 13, ctx.backup.path, ctx.backup.sha256, '[]', ctx.now);
      db.prepare(
        "INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,'',NULL,'migration.applied',?)",
      ).run(
        `migration:v13:${ctx.now}`,
        JSON.stringify({ from: 12, to: 13, at: ctx.now, backup: ctx.backup }),
      );
    },
  },
];

/**
 * v7 backfills (Task 35.1, design §26): existing tasks default to `riskLevel: 'standard'`,
 * `minReviewerIndependence: 'L2'`, empty `invariants`, and `acceptanceItems` derived from
 * `acceptance`/`acceptanceIds`. Existing integrations default to `modelFamily: 'unknown'`.
 */
function backfillV7(db: DatabaseSync) {
  rewrite(db, 'tasks', (t) => {
    t.riskLevel ??= 'standard';
    t.minReviewerIndependence ??= 'L2';
    if (!Array.isArray(t.invariants)) t.invariants = [];
    if (!Array.isArray(t.acceptanceItems)) {
      const acceptance = Array.isArray(t.acceptance) ? t.acceptance.map(String) : [];
      const ids = Array.isArray(t.acceptanceIds) ? t.acceptanceIds.map(String) : [];
      t.acceptanceItems = acceptance.map((text, idx) => ({
        id: ids[idx] ?? `AC-${idx + 1}`,
        text,
        verify: { kind: 'review' },
      }));
    }
  });
  rewrite(db, 'integrations', (i) => {
    i.modelFamily ??= 'unknown';
  });
}

const realOr = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
};

/**
 * v6 backfills (design "v6" migration notes). Events carry no timestamp, so the first QUEUED time
 * and the last status change are not recoverable; both use the task's creation time, then the
 * migration time for tasks older than v5 (which had no createdAt). Ties keep `(queue_key, id)` order.
 */
function backfillV6(db: DatabaseSync, ctx: Context) {
  const queue = db.prepare('UPDATE tasks SET queue_key=? WHERE id=?');
  const tasks = db.prepare('SELECT id, doc FROM tasks ORDER BY rowid').all();
  for (const row of tasks) {
    const t = JSON.parse(String(row.doc)) as Doc;
    const at = typeof t.createdAt === 'number' ? t.createdAt : ctx.now;
    if (t.status !== 'DRAFT') queue.run(at, String(row.id));
    if (typeof t.statusChangedAt !== 'number') {
      t.statusChangedAt = at;
      db.prepare('UPDATE tasks SET doc=? WHERE id=?').run(JSON.stringify(t), String(row.id));
    }
  }
  const project = db.prepare('UPDATE projects SET repo_path=?, added_at=? WHERE id=?');
  for (const row of db.prepare('SELECT id, doc FROM projects ORDER BY id').all()) {
    const p = JSON.parse(String(row.doc)) as Doc;
    project.run(typeof p.repo === 'string' ? realOr(p.repo) : null, ctx.now, String(row.id));
  }
  // Task 35.1 (R32.5): backfill Memory.sources[] and Experience.sources[] with authorRole & stance.
  const authorRoleFor = (value: unknown): AuthorRole => {
    switch (value) {
      case 'owner':
      case 'user':
        return 'user';
      case 'developer':
      case 'reviewer':
      case 'coordinator':
      case 'external_agent':
      case 'program':
        return value;
      case 'discussion':
      case 'memory_reader':
        return 'external_agent';
      default:
        return 'coordinator';
    }
  };
  rewrite(db, 'knowledge', (m) => {
    if (Array.isArray(m.sources) && m.sources.length > 0) return;
    const at = typeof m.createdAt === 'number' ? m.createdAt : ctx.now;
    const spanHash = typeof m.sourceHash === 'string' ? m.sourceHash : undefined;
    if (m.kind === 'agent-proposal') {
      const refs =
        Array.isArray(m.sourceRefs) && m.sourceRefs.length
          ? m.sourceRefs.map(String)
          : [typeof m.source === 'string' && m.source ? m.source : String(m.id)];
      const role = authorRoleFor(m.proposerRole ?? m.authorRole);
      m.sources = refs.map(
        (ref): MemorySource => ({
          type: 'proposal',
          ref,
          ...(spanHash ? { spanHash } : {}),
          at,
          authorRole: role,
          stance: 'assessment',
        }),
      );
      return;
    }
    const ref =
      typeof m.originalSource === 'string' && m.originalSource
        ? m.originalSource
        : typeof m.source === 'string' && m.source
          ? m.source
          : String(m.id);
    m.sources = [
      {
        type: m.kind === 'user-rule' ? 'user_rule' : 'doc',
        ref,
        ...(spanHash ? { spanHash } : {}),
        at,
        authorRole: 'user',
        stance: 'fact',
      },
    ];
  });
  rewrite(db, 'experiences', (e) => {
    if (Array.isArray(e.sources) && e.sources.length > 0) return;
    const at = typeof e.createdAt === 'number' ? e.createdAt : ctx.now;
    const ref = typeof e.taskId === 'string' && e.taskId ? `task:${e.taskId}` : String(e.id);
    e.sources = [
      {
        type: 'experience',
        ref,
        at,
        authorRole: 'developer',
        stance: 'fact',
      },
    ];
  });
}

interface PrincipalRecord {
  id: string;
  role: string;
  projects: string[];
  taskIds?: string[];
  tokenHash: string;
  identity?: string;
  channelClass?: string;
  generation?: number;
}
const SAFE_ID = /^[A-Za-z0-9_-]+$/;
/**
 * mcp (coordinator) and agent (developer, reviewer) credentials become one per project; a
 * credential naming several projects is revoked (design 12.3, R23.9). Every principal also gets
 * its identity, channel class and generation (task 13.1). New tokens go to
 * `tokens/<id>.<projectId>.token`; auth.json is replaced atomically last, so a crash before the
 * rename leaves the old file in force and a rerun redoes the split. Idempotent: after the split no
 * such principal has more than one project. Principals whose project ids are unsafe as file names
 * are left as they are; the server refuses them (R23.9).
 */
export function splitPrincipals(dir: string): { from: string; to: string[] }[] {
  const path = resolve(dir, 'auth.json');
  if (!existsSync(path)) return [];
  const records = JSON.parse(readFileSync(path, 'utf8')) as PrincipalRecord[];
  const split: { from: string; to: string[] }[] = [];
  const out: PrincipalRecord[] = [];
  let changed = false;
  for (const p of records) {
    // Identity and channel class (design 1.2, R32.4): owner -> user/local,
    // coordinator/memory_reader -> mcp, developer and reviewer -> agent.
    if (!p.identity || !p.channelClass || p.generation === undefined) {
      p.identity ??= p.role === 'owner' ? 'user' : p.role;
      p.channelClass ??=
        p.role === 'owner'
          ? 'local'
          : p.role === 'coordinator' || p.role === 'memory_reader'
            ? 'mcp'
            : 'agent';
      p.generation ??= 0;
      changed = true;
    }
    if (p.role === 'owner' || p.projects.length <= 1 || !p.projects.every((x) => SAFE_ID.test(x))) {
      out.push(p);
      continue;
    }
    const to: string[] = [];
    for (const projectId of p.projects) {
      const id = `${p.id}.${projectId}`;
      const token = randomBytes(32).toString('base64url');
      mkdirSync(resolve(dir, 'tokens'), { recursive: true, mode: 0o700 });
      writeFileSync(resolve(dir, 'tokens', id + '.token'), token + '\n', { mode: 0o600 });
      chmodSync(resolve(dir, 'tokens', id + '.token'), 0o600);
      out.push({ ...p, id, projects: [projectId], tokenHash: tokenDigest(token) });
      to.push(id);
    }
    split.push({ from: p.id, to });
  }
  if (!split.length && !changed) return [];
  const tmp = path + '.v6';
  writeFileSync(tmp, JSON.stringify(out, null, 2), { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
  return split;
}

/**
 * Bring `db` to LATEST_VERSION one level at a time. An existing database is first copied with
 * `VACUUM INTO`; if that fails nothing is migrated and the caller must refuse to start.
 */
export function migrate(
  db: DatabaseSync,
  path: string,
  now: () => number = Date.now,
  /** Stop at this version. Only tests and the P5 drill use a lower target, to exercise the v5 rollback. */
  target: number = LATEST_VERSION,
): { from: number; to: number; backup: Backup | null } {
  const from = version(db);
  if (from > LATEST_VERSION) throw new Conflict('unsupported database schema');
  if (from >= target) return { from, to: from, backup: null };
  const at = now();
  const ctx: Context = {
    path,
    now: at,
    backup: from > 0 ? backup(db, path, from, at) : null,
    migrated: [],
    split: [],
  };
  let current = from;
  for (const step of steps) {
    if (step.to <= current || step.to > target) continue;
    try {
      step.prepare?.(ctx);
      transaction(db, step.to, () => step.run(db, ctx));
      step.finish?.(ctx);
    } catch (e) {
      const where = ctx.backup ? `; backup kept at ${ctx.backup.path}` : '';
      throw new Conflict(`migration v${current}->v${step.to} failed: ${message(e)}${where}`);
    }
    current = step.to;
  }
  return { from, to: current, backup: ctx.backup };
}

import { createHash } from 'node:crypto';
import { Conflict } from '../domain/types.js';
import type { Store } from './store.js';

export type DeliverySignal = {
  revision: string;
  kind: 'ci_failure' | 'revert' | 'hotfix';
  source: string;
};

/** Merge-time cohort. Multiple observations or replays of one delivery count only once. */
export function escapedDefectRate(store: Store, projectId: string, from?: number, to?: number) {
  const row = store.db
    .prepare(
      `SELECT count(*) AS merged, count(CASE WHEN state='reverted' OR EXISTS
    (SELECT 1 FROM delivery_signals s WHERE s.entry_id=m.id) THEN 1 END) AS affected
    FROM merge_entries m WHERE project_id=? AND state IN ('merged','reverted')
    AND (? IS NULL OR merged_at BETWEEN ? AND ?)`,
    )
    .get(projectId, from ?? null, from ?? null, to ?? null)!;
  const merged = Number(row.merged),
    affected = Number(row.affected);
  return { merged, affected, rate: merged ? affected / merged : null };
}

export interface DeliveryStream {
  status: 'unmonitored' | 'gap' | 'stale' | 'healthy';
  contiguous: number;
  highest: number;
  heartbeatAt: number | null;
  stale: boolean;
  pendingAttribution: number;
}

export const HEARTBEAT_TIMEOUT_MS = 180_000;

export function deliveryStream(store: Store, projectId: string, now = Date.now()): DeliveryStream {
  const row = store.db.prepare('SELECT * FROM delivery_streams WHERE project_id=?').get(projectId);
  const contiguous = Number(row?.contiguous ?? 0),
    highest = Number(row?.highest ?? 0);
  const heartbeatAt = row?.heartbeat_at == null ? null : Number(row.heartbeat_at);
  const stale = heartbeatAt !== null && now - heartbeatAt >= HEARTBEAT_TIMEOUT_MS;
  const pending = store.db
    .prepare('SELECT count(*) AS n FROM delivery_pending WHERE project_id=?')
    .get(projectId)!;
  return {
    status:
      contiguous < highest
        ? 'gap'
        : stale
          ? 'stale'
          : heartbeatAt === null
            ? 'unmonitored'
            : 'healthy',
    contiguous,
    highest,
    heartbeatAt,
    stale,
    pendingAttribution: Number(pending.n),
  };
}

export type DeliveryPacket = {
  branch: string;
  signals: DeliverySignal[];
  event: string;
  sequence?: number;
  heartbeat?: { highest: number; sentAt: number };
};

export function receiveDelivery(
  store: Store,
  projectId: string,
  packet: DeliveryPacket,
  openRepair: (taskId: string, revision: string, entryId: string) => string,
  now: number,
) {
  return store.tx(() => {
    const { heartbeat, sequence, branch, signals } = packet;
    if (heartbeat || sequence !== undefined) {
      store.sql('INSERT OR IGNORE INTO delivery_streams(project_id) VALUES (?)', projectId);
      if (heartbeat) {
        store.sql(
          'UPDATE delivery_streams SET highest=max(highest,?), heartbeat_at=max(coalesce(heartbeat_at,0),?) WHERE project_id=?',
          heartbeat.highest,
          heartbeat.sentAt,
          projectId,
        );
      } else if (sequence !== undefined) {
        const digest = createHash('sha256')
          .update(JSON.stringify([packet.event, branch, signals]))
          .digest('hex');
        const previous = store.db
          .prepare('SELECT digest FROM delivery_packets WHERE project_id=? AND seq=?')
          .get(projectId, sequence);
        if (previous && previous.digest !== digest)
          throw new Conflict('delivery sequence reused with different observations');
        store.sql(
          'INSERT OR IGNORE INTO delivery_packets VALUES (?,?,?)',
          projectId,
          sequence,
          digest,
        );
        // Advance only over the contiguous prefix; a heartbeat must never acknowledge a hole.
        const prefix = Number(
          store.db
            .prepare('SELECT contiguous FROM delivery_streams WHERE project_id=?')
            .get(projectId)!.contiguous,
        );
        if (sequence === prefix + 1) {
          let end = sequence;
          for (const row of store.db
            .prepare('SELECT seq FROM delivery_packets WHERE project_id=? AND seq>? ORDER BY seq')
            .iterate(projectId, sequence)) {
            if (Number(row.seq) !== end + 1) break;
            end++;
          }
          store.sql('UPDATE delivery_streams SET contiguous=? WHERE project_id=?', end, projectId);
        }
        store.sql(
          'UPDATE delivery_streams SET highest=max(highest,?) WHERE project_id=?',
          sequence,
          projectId,
        );
      }
    }
    for (const signal of signals)
      store.sql(
        'INSERT OR IGNORE INTO delivery_pending VALUES (?,?,?,?,?,?)',
        projectId,
        branch,
        signal.revision,
        signal.kind,
        signal.source,
        now,
      );
    const matches = store.db
      .prepare(
        `SELECT p.*, m.id AS entry, m.task_id AS original FROM delivery_pending p
      JOIN merge_entries m ON m.project_id=p.project_id AND m.target_branch=p.branch AND m.merged_revision=p.revision
      WHERE p.project_id=? AND m.state IN ('merged','reverted')`,
      )
      .all(projectId);
    let recorded = 0;
    const repairTaskIds = new Set<string>();
    for (const m of matches) {
      recorded += Number(
        store.sql(
          'INSERT OR IGNORE INTO delivery_signals VALUES (?,?,?,?)',
          m.entry,
          m.kind,
          m.source,
          m.received_at,
        ).changes,
      );
      const prior = store.db
        .prepare('SELECT repair_task_id FROM delivery_repairs WHERE entry_id=?')
        .get(m.entry);
      const id = prior
        ? String(prior.repair_task_id)
        : openRepair(String(m.original), String(m.revision), String(m.entry));
      if (!prior) store.sql('INSERT INTO delivery_repairs VALUES (?,?)', m.entry, id);
      repairTaskIds.add(id);
      store.sql(
        'DELETE FROM delivery_pending WHERE project_id=? AND branch=? AND revision=? AND kind=? AND source=?',
        projectId,
        m.branch,
        m.revision,
        m.kind,
        m.source,
      );
    }
    return {
      recorded,
      repairTaskIds: [...repairTaskIds],
      stream: deliveryStream(store, projectId, now),
    };
  });
}

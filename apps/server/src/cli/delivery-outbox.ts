import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { deliveryObservations } from '../server/delivery-observe.js';
import { hash } from '../domain/hash.js';

// Persist only the branch, attribution fields and source sequence. Raw push messages can contain secrets.
export function deliveryEnvelope(event: string, raw: Record<string, any>) {
  const { branch, signals } = deliveryObservations(event, raw);
  if (event === 'workflow_run') {
    const { id, head_sha, head_branch } = raw.workflow_run;
    return {
      event,
      payload: {
        action: signals.length ? 'completed' : 'ignored',
        workflow_run: {
          id,
          event: 'push',
          head_sha,
          head_branch,
          conclusion: signals.length ? 'failure' : null,
        },
      },
    };
  }
  return {
    event,
    payload: {
      ref: 'refs/heads/' + branch,
      commits: signals.map((s) => ({
        id: s.source,
        message:
          s.kind === 'revert'
            ? 'This reverts commit ' + s.revision + '.'
            : 'Baton-Hotfix-For: ' + s.revision,
      })),
    },
  };
}

/** A separate journal accepts the event even while the service database is closed. */
export async function flushDeliveryOutbox(
  directory: string,
  projectId: string,
  connect: () => Promise<(event: string, payload: unknown, sequence: number) => Promise<number>>,
  packet?: { sequence: number; envelope: ReturnType<typeof deliveryEnvelope> },
) {
  const dir = join(directory, 'delivery-outbox');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, hash(projectId) + '.sqlite');
  const db = new DatabaseSync(path);
  try {
    chmodSync(path, 0o600);
    db.exec(
      'PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS pending(seq INTEGER PRIMARY KEY, envelope TEXT NOT NULL)',
    );
    if (packet) {
      const body = JSON.stringify(packet.envelope);
      const saved = db
        .prepare(
          `INSERT INTO pending VALUES (?,?) ON CONFLICT(seq) DO UPDATE SET envelope=excluded.envelope
        WHERE pending.envelope=excluded.envelope RETURNING seq`,
        )
        .get(packet.sequence, body);
      if (!saved) throw new Error('pending delivery sequence has different contents');
    }
    const send = await connect();
    let recorded = 0;
    const read = db.prepare('SELECT seq,envelope FROM pending WHERE seq>=? ORDER BY seq LIMIT 1');
    let cursor = 0;
    // A regular submission sends only its own packet; explicit replay drains every outstanding packet.
    for (;;) {
      const row = packet
        ? db.prepare('SELECT seq,envelope FROM pending WHERE seq=?').get(packet.sequence)
        : read.get(cursor);
      if (!row) break;
      const seq = Number(row.seq);
      const { event, payload } = JSON.parse(String(row.envelope));
      try {
        recorded += await send(event, payload, seq);
      } catch (error) {
        // A definitively rejected reuse cannot fill a hole. Leave retryable transport failures queued.
        if (
          error instanceof Error &&
          error.message === 'delivery sequence reused with different observations'
        ) {
          db.prepare('DELETE FROM pending WHERE seq=? AND envelope=?').run(seq, row.envelope);
        }
        throw error;
      }
      db.prepare('DELETE FROM pending WHERE seq=? AND envelope=?').run(seq, row.envelope);
      if (packet || seq === Number.MAX_SAFE_INTEGER) break;
      cursor = seq + 1;
    }
    return { recorded };
  } finally {
    db.close();
  }
}

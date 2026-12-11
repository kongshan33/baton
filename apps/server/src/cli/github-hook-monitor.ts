import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';

export interface GithubDelivery {
  id: string;
  guid: string;
  event: string;
  delivered_at: string;
}
export interface HookHistory {
  page(cursor?: string): Promise<{ rows: GithubDelivery[]; next?: string }>;
  redeliver(id: string): Promise<void>;
}

/** Read only delivery metadata. GitHub itself must send every payload, including retries. */
export function githubHistory(repositoryId: string, hook: string): HookHistory {
  const endpoint = 'repositories/' + repositoryId + '/hooks/' + hook + '/deliveries';
  const gh = (args: string[]) =>
    promisify(execFile)('gh', ['api', '--hostname', 'github.com', ...args], {
      timeout: 15000,
      maxBuffer: 1024 * 1024,
    });
  return {
    async page(cursor) {
      const { stdout } = await gh([
        '--include',
        endpoint + '?per_page=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
      ]);
      const sep = /\r?\n\r?\n(?=\[)/.exec(stdout);
      if (!sep) throw new Error('invalid GitHub hook history');
      const head = stdout.slice(0, sep.index);
      // Delivery IDs exceed Number.MAX_SAFE_INTEGER. Preserve the original JSON integer token.
      const rows = JSON.parse(
        stdout.slice(sep.index + sep[0].length),
        (key, value, ctx?: { source?: string }) =>
          key === 'id' && typeof value === 'number' ? ctx?.source : value,
      ) as GithubDelivery[];
      const link = /^link:.*?<([^>]+)>;\s*rel="next"/im.exec(head);
      return {
        rows,
        next: link ? (new URL(link[1]).searchParams.get('cursor') ?? undefined) : undefined,
      };
    },
    async redeliver(id) {
      if (!/^\d+$/.test(id)) throw new Error('invalid GitHub delivery ID');
      await gh(['--method', 'POST', '--silent', endpoint + '/' + id + '/attempts']);
    },
  };
}

/** Reserve gaps durably even if the relay returned 200 before a local receiver was listening. */
export async function reconcileHook(db: DatabaseSync, history: HookHistory, now = Date.now()) {
  const { since } = db.prepare('SELECT since FROM reconciliation').get()!;
  let cursor: string | undefined;
  const visited = new Set<string>();
  do {
    const page = await history.page(cursor);
    let reachedBoundary = false;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const d of page.rows) {
        const at = Date.parse(d.delivered_at);
        if (!Number.isFinite(at)) throw new Error('invalid GitHub delivery timestamp');
        if (at < Number(since)) {
          reachedBoundary = true;
          continue;
        }
        if (d.event !== 'workflow_run' && d.event !== 'push') continue;
        if (!/^\d+$/.test(d.id) || !d.guid) throw new Error('invalid GitHub delivery identity');
        if (
          db
            .prepare(
              'SELECT 1 FROM receipts WHERE guid=? UNION ALL SELECT 1 FROM missing WHERE guid=?',
            )
            .get(d.guid, d.guid)
        )
          continue;
        const { highest } = db
          .prepare('UPDATE source SET highest=highest+1 RETURNING highest')
          .get()!;
        db.prepare('INSERT INTO missing VALUES(?,?,?,?)').run(d.guid, d.id, highest, at + 30_000);
      }
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    cursor = reachedBoundary ? undefined : page.next;
    if (cursor && visited.has(cursor)) throw new Error('repeated GitHub history cursor');
    if (cursor) visited.add(cursor);
  } while (cursor);
  // Overlap source listings to tolerate delayed visibility. Already claimed GUIDs are harmless.
  db.prepare('UPDATE reconciliation SET since=max(since,?)').run(now - 300_000);
  for (const row of db
    .prepare('SELECT guid,native_id FROM missing WHERE retry_at<=? ORDER BY seq LIMIT 20')
    .all(now)) {
    if (
      !db
        .prepare('UPDATE missing SET retry_at=? WHERE guid=? AND retry_at<=?')
        .run(now + 300_000, row.guid, now).changes
    )
      continue;
    await history.redeliver(String(row.native_id));
  }
}

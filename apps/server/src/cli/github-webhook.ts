import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { chmodSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hash } from '../domain/hash.js';
import { ownerTokenFile } from '../server/auth.js';
import { findService } from '../server/discovery.js';
import { call } from '../server/client.js';
import { githubHistory, reconcileHook, type HookHistory } from './github-hook-monitor.js';
import { deliveryEnvelope } from './delivery-outbox.js';

type Envelope = ReturnType<typeof deliveryEnvelope>;
type Send = (event: string, payload: unknown, sequence?: number) => Promise<unknown>;
const limit = 25 * 1024 * 1024;

function packets(event: string, body: Record<string, any>) {
  const envelope = deliveryEnvelope(event, body);
  if (!('commits' in envelope.payload) || !envelope.payload.commits?.length) return [envelope];
  // Keep every local RPC below the service body limit even for a multi-commit revert.
  const groups: Envelope[] = [];
  const commits = envelope.payload.commits;
  for (let i = 0; i < commits.length; i += 256)
    groups.push({
      event,
      payload: { ref: envelope.payload.ref, commits: commits.slice(i, i + 256) },
    });
  return groups;
}

export async function serveGithubWebhook(options: {
  directory: string;
  repositoryId: string;
  projectId: string;
  port: number;
  secret: Buffer;
  stream: () => Promise<{ highest: number; contiguous: number }>;
  send: Send;
}) {
  const { directory, repositoryId, projectId, secret, send } = options;
  if (!/^[1-9][0-9]*$/.test(repositoryId) || !projectId || secret.length < 16)
    throw new Error('expected a numeric GitHub repository ID, project and webhook secret');
  const inbox = join(directory, 'github-webhooks');
  mkdirSync(inbox, { recursive: true, mode: 0o700 });
  const path = join(inbox, hash(projectId) + '.sqlite');
  const db = new DatabaseSync(path);
  chmodSync(path, 0o600);
  try {
    db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS source(id INTEGER PRIMARY KEY CHECK(id=1), repository TEXT NOT NULL, highest INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts(guid TEXT PRIMARY KEY, event TEXT NOT NULL, digest TEXT NOT NULL, attempts INTEGER NOT NULL, first_at INTEGER NOT NULL, last_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS receipts_last_at ON receipts(last_at);
      CREATE TABLE IF NOT EXISTS missing(guid TEXT PRIMARY KEY,native_id TEXT NOT NULL,seq INTEGER NOT NULL UNIQUE,retry_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS reconciliation(id INTEGER PRIMARY KEY CHECK(id=1),since INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS pending(seq INTEGER PRIMARY KEY, envelope TEXT NOT NULL);`);
    db.prepare(
      'INSERT OR IGNORE INTO reconciliation SELECT 1,coalesce(min(first_at),?) FROM receipts',
    ).run(Date.now());
    if (!db.prepare('SELECT id FROM source').get()) {
      const previous = await options.stream();
      if (previous.highest !== previous.contiguous)
        throw new Error('complete previous source backlog before switching forwarders');
      db.prepare('INSERT OR IGNORE INTO source VALUES(1,?,?)').run(repositoryId, previous.highest);
    }
    if (db.prepare('SELECT repository FROM source').get()?.repository !== repositoryId)
      throw new Error('another repository is already bound to this project');
  } catch (e) {
    db.close();
    throw e;
  }
  let active: Promise<void> | undefined;
  let stopped = false;
  let failed = false;
  const drain = () => {
    if (active || stopped) return;
    active = (async () => {
      const highest = Number(db.prepare('SELECT highest FROM source').get()!.highest);
      // A running local process cannot prove that GitHub can reach the public endpoint.
      const sentAt = db.prepare('SELECT max(last_at) AS at FROM receipts').get()?.at;
      if (sentAt != null) await send('heartbeat', { highest, sentAt: Number(sentAt) });
      while (!stopped) {
        const row = db.prepare('SELECT seq,envelope FROM pending ORDER BY seq LIMIT 1').get();
        if (!row) break;
        const e = JSON.parse(String(row.envelope)) as Envelope;
        await send(e.event, e.payload, Number(row.seq));
        db.prepare('DELETE FROM pending WHERE seq=?').run(row.seq);
      }
      failed = false;
    })()
      .catch(() => {
        if (!failed)
          console.error('GitHub webhook forwarding unavailable; queued deliveries will retry.');
        failed = true;
      })
      .finally(() => {
        active = undefined;
      });
  };
  const server = createServer(async (req, res) => {
    const end = (code: number) => {
      res.writeHead(code, { 'Cache-Control': 'no-store' });
      res.end();
    };
    if (req.url !== '/github' || req.method !== 'POST') return end(404);
    const signature = req.headers['x-hub-signature-256'],
      guid = req.headers['x-github-delivery'],
      event = req.headers['x-github-event'];
    if (typeof signature !== 'string' || !/^sha256=[a-f0-9]{64}$/.test(signature)) return end(401);
    if (
      typeof guid !== 'string' ||
      !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(guid) ||
      typeof event !== 'string' ||
      !['workflow_run', 'push', 'ping'].includes(event)
    )
      return end(400);
    const chunks: Buffer[] = [];
    let size = 0;
    let storage = false;
    try {
      if (Number(req.headers['content-length']) > limit) return end(413);
      for await (const chunk of req) {
        size += chunk.length;
        if (size > limit) return end(413);
        chunks.push(chunk);
      }
      const raw = Buffer.concat(chunks);
      const mac = createHmac('sha256', secret).update(raw).digest();
      if (!timingSafeEqual(mac, Buffer.from(signature.slice(7), 'hex'))) return end(401);
      const body = JSON.parse(raw.toString('utf8'));
      if (String(body?.repository?.id) !== repositoryId) return end(403);
      if (
        event === 'ping' &&
        (typeof body.zen !== 'string' ||
          !Number.isSafeInteger(body.hook_id) ||
          body.hook?.id !== body.hook_id)
      )
        return end(400);
      const batch = event === 'ping' ? [] : packets(event, body);
      const digest = hash(JSON.stringify([event, batch]));
      const now = Date.now();
      storage = true;
      db.exec('BEGIN IMMEDIATE');
      try {
        const prior = db.prepare('SELECT digest FROM receipts WHERE guid=?').get(guid);
        if (prior && prior.digest !== digest) {
          db.exec('ROLLBACK');
          return end(409);
        }
        if (prior)
          db.prepare('UPDATE receipts SET attempts=attempts+1,last_at=? WHERE guid=?').run(
            now,
            guid,
          );
        else {
          db.prepare('INSERT INTO receipts VALUES(?,?,?,1,?,?)').run(guid, event, digest, now, now);
          const reserved = db.prepare('DELETE FROM missing WHERE guid=? RETURNING seq').get(guid);
          for (const [index, item] of batch.entries()) {
            const seq =
              reserved && index === 0
                ? reserved.seq
                : db.prepare('UPDATE source SET highest=highest+1 RETURNING highest').get()!
                    .highest;
            db.prepare('INSERT INTO pending VALUES(?,?)').run(seq, JSON.stringify(item));
          }
        }
        db.exec('COMMIT');
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
      end(202);
      drain();
    } catch {
      if (!res.headersSent) end(storage ? 503 : 400);
    }
  });
  try {
    await new Promise<void>((ok, fail) =>
      server.once('error', fail).listen(options.port, '127.0.0.1', ok),
    );
  } catch (e) {
    db.close();
    throw e;
  }
  drain();
  const timer = setInterval(drain, 30_000);
  let syncing: Promise<void> | undefined;
  return {
    server,
    async reconcile(history: HookHistory) {
      if (stopped) return;
      syncing ??= reconcileHook(db, history).finally(() => {
        syncing = undefined;
        drain();
      });
      await syncing;
    },
    async close() {
      stopped = true;
      clearInterval(timer);
      await new Promise<void>((ok) => server.close(() => ok()));
      await syncing?.catch(() => {});
      await active;
      db.close();
    },
  };
}

export async function runGithubWebhook(
  directory: string,
  projectId: string,
  repositoryId: string,
  secretFile: string,
  port: number,
  hookId?: string,
) {
  if (!secretFile || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('expected --secret-file and --port (1-65535)');
  if (hookId !== undefined && !/^[1-9]\d*$/.test(hookId))
    throw new Error('expected a numeric GitHub hook ID');
  const stat = statSync(secretFile);
  if (!stat.isFile() || (stat.mode & 0o077) !== 0)
    throw new Error('webhook secret file must be readable only by its owner');
  const secret = Buffer.from(readFileSync(secretFile, 'utf8').trimEnd());
  const rpc = async (method: string, params: object) => {
    const s = await findService(directory);
    if (s.status !== 'running') throw new Error('Baton service unavailable');
    return call(s.discovery.url, ownerTokenFile(directory), method, { projectId, ...params });
  };
  const h = await serveGithubWebhook({
    directory,
    projectId,
    repositoryId,
    secret,
    port,
    stream: async () =>
      (await rpc('delivery_stream_get', {})) as { highest: number; contiguous: number },
    send: (event, payload, sequence) => rpc('delivery_observe', { event, payload, sequence }),
  });
  const history = hookId ? githubHistory(repositoryId, hookId) : undefined;
  let pingActive = false;
  const ping = async () => {
    if (!hookId || !history || pingActive) return;
    pingActive = true;
    try {
      await promisify(execFile)(
        'gh',
        [
          'api',
          '--hostname',
          'github.com',
          '-X',
          'POST',
          'repositories/' + repositoryId + '/hooks/' + hookId + '/pings',
          '--silent',
        ],
        { timeout: 15000 },
      );
    } catch {
      console.error('GitHub hook ping request failed; upstream heartbeat will expire.');
    }
    try {
      await h.reconcile(history);
    } catch {
      console.error('GitHub delivery-history check unavailable; will retry.');
    } finally {
      pingActive = false;
    }
  };
  const pingTimer = hookId ? setInterval(() => void ping(), 60_000) : undefined;
  void ping();
  console.log('GitHub webhook listening on 127.0.0.1:' + port + '/github');
  await new Promise<void>((ok) => {
    const close = () => {
      clearInterval(pingTimer);
      process.off('SIGTERM', close);
      process.off('SIGINT', close);
      void h.close().then(ok);
    };
    process.on('SIGTERM', close);
    process.on('SIGINT', close);
  });
  return 0;
}

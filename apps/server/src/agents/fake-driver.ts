import { DatabaseSync } from 'node:sqlite';
import { NotApplied, type Driver, type Effect, type Query, type Receipt } from '../domain/types.js';

/** Separate durable execution world: controller restarts cannot erase its effects. */
export class FakeDriver implements Driver {
  readonly identity = { name: 'fake', version: '1', provider: null, model: null };
  readonly db: DatabaseSync;
  queryable = true;
  consumeAck: boolean | undefined = true;
  stopConfirmed = true;
  failBefore = 0;
  failAfter = 0;
  notifyAck = true;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS receipts(id TEXT PRIMARY KEY,doc TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,workspace TEXT NOT NULL,status TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS operations(seq INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL,key TEXT NOT NULL,payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS inbox(id TEXT PRIMARY KEY,payload TEXT NOT NULL);`);
  }
  close() {
    if (this.db.isOpen) this.db.close();
  }
  query(e: Effect): Query {
    if (!this.queryable) return { status: 'unknown' };
    const r = this.db
      .prepare('SELECT doc FROM receipts WHERE id=?')
      .get(`${e.key}:${e.generation}`);
    return r ? { status: 'found', receipt: JSON.parse(String(r.doc)) } : { status: 'not_applied' };
  }
  inspect(id: string): 'running' | 'stopped' | 'unknown' {
    if (!this.queryable) return 'unknown';
    return this.db.prepare('SELECT status FROM runs WHERE id=?').get(id)?.status === 'running'
      ? 'running'
      : 'stopped';
  }
  execute(e: Effect): Receipt {
    if (this.failBefore > 0) {
      this.failBefore--;
      throw new NotApplied('injected before effect');
    }
    const prior = this.db
      .prepare('SELECT doc FROM receipts WHERE id=?')
      .get(`${e.key}:${e.generation}`);
    if (prior) return JSON.parse(String(prior.doc));
    this.db.exec('BEGIN IMMEDIATE');
    let receipt: Receipt = { proof: `fake:${e.key}:${e.generation}` };
    try {
      if (e.kind === 'launch') {
        const writer = this.db
          .prepare("SELECT id FROM runs WHERE workspace=? AND status='running'")
          .get(String(e.payload.workspace));
        if (writer && writer.id !== e.runId) throw new NotApplied('second writer rejected');
        this.db
          .prepare('INSERT INTO runs VALUES (?,?,?)')
          .run(e.runId!, String(e.payload.workspace), 'running');
        receipt.sessionId = `fake-session:${e.runId}`;
      } else if (e.kind === 'cancel') {
        if (this.stopConfirmed)
          this.db.prepare("UPDATE runs SET status='stopped' WHERE id=?").run(e.runId!);
        receipt.stopped = this.stopConfirmed;
      } else if (e.kind === 'deliver') {
        if (this.inspect(e.runId!) !== 'running') throw new NotApplied('run is not active');
        receipt = {
          ...receipt,
          received: true,
          ...(this.consumeAck === undefined ? {} : { consumed: this.consumeAck }),
        };
      } else {
        this.db
          .prepare('INSERT OR IGNORE INTO inbox VALUES (?,?)')
          .run(String(e.payload.noticeId), JSON.stringify(e.payload));
        if (this.notifyAck) receipt.noticeId = String(e.payload.noticeId);
      }
      this.db
        .prepare('INSERT INTO operations(kind,key,payload) VALUES (?,?,?)')
        .run(e.kind, e.key, JSON.stringify(e.payload));
      this.db
        .prepare('INSERT INTO receipts VALUES (?,?)')
        .run(`${e.key}:${e.generation}`, JSON.stringify(receipt));
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    if (this.failAfter > 0) {
      this.failAfter--;
      throw new Error('injected lost receipt');
    }
    return receipt;
  }
  finish(runId: string) {
    this.db.prepare("UPDATE runs SET status='stopped' WHERE id=?").run(runId);
  }
  consume(effect: Effect) {
    const q = this.query(effect);
    if (q.status !== 'found') throw new Error('missing delivery');
    q.receipt.consumed = true;
    this.db
      .prepare('UPDATE receipts SET doc=? WHERE id=?')
      .run(JSON.stringify(q.receipt), `${effect.key}:${effect.generation}`);
  }
  operations(kind?: string) {
    return kind
      ? this.db.prepare('SELECT * FROM operations WHERE kind=? ORDER BY seq').all(kind)
      : this.db.prepare('SELECT * FROM operations ORDER BY seq').all();
  }
}

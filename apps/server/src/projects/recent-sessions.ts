import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { Worker } from 'node:worker_threads';
import { ImportError } from './repo.js';
import { rankRecent, type RecentRepo, type scanRecent } from './recent.js';
type Result = ReturnType<typeof scanRecent>;
function scanInWorker(home: string, signal: AbortSignal): Promise<Result> {
  const worker = new Worker(new URL('./recent-worker.js', import.meta.url), {
    workerData: { home },
  });
  return new Promise((ok, fail) => {
    const partial: RecentRepo[] = [];
    let progress: Pick<Result, 'listed' | 'unreadable' | 'skippedRoots'> = {
      listed: 0,
      unreadable: 0,
      skippedRoots: [],
    };
    let settled = false;
    function finish(result?: Result, error = new ImportError(404, 'wizard_session_missing')) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      void worker.terminate().catch(() => {});
      if (result) ok(result);
      else fail(error);
    }
    const abort = () => finish();
    const timer = setTimeout(
      () =>
        finish({
          items: rankRecent(partial),
          ...progress,
          limitHit: 'time',
        }),
      3500,
    );
    worker.on('message', (m) => {
      if (m.progress) progress = m.progress;
      else if (m.item) partial.push(m.item);
      else finish(m.result);
    });
    const failed = () => finish(undefined, new ImportError(500, 'repo_scan_failed'));
    worker.on('error', failed);
    worker.on('exit', failed);
    signal.addEventListener('abort', abort, { once: true });
  });
}
interface Session {
  owner: string;
  expires: number;
  abort: AbortController;
  cached?: Result;
  pending?: Promise<Result>;
}
export class RecentSessions {
  private readonly sessions = new Map<string, Session>();
  constructor(
    private readonly home = homedir(),
    private readonly scan = scanInWorker,
    private readonly now = Date.now,
  ) {}
  open(owner: string) {
    this.expire();
    const id = randomBytes(16).toString('hex');
    this.sessions.set(id, { owner, expires: this.now() + 1800000, abort: new AbortController() });
    return id;
  }
  get(owner: string, id: unknown) {
    this.expire();
    const s = typeof id === 'string' ? this.sessions.get(id) : undefined;
    if (!s || s.owner !== owner) throw new ImportError(404, 'wizard_session_missing');
    s.expires = this.now() + 1800000;
    return s;
  }
  async recent(owner: string, id: string, rescan: boolean) {
    const s = this.get(owner, id);
    if (s.pending) return s.pending;
    if (!rescan && s.cached) return s.cached;
    s.pending = this.scan(this.home, s.abort.signal)
      .then((r) => {
        this.get(owner, id);
        s.cached = r;
        return r;
      })
      .finally(() => {
        delete s.pending;
      });
    return s.pending;
  }
  close(id: string) {
    this.sessions.get(id)?.abort.abort();
    this.sessions.delete(id);
  }
  forget(owner: string) {
    for (const [id, s] of this.sessions) if (s.owner === owner) this.close(id);
  }
  expire() {
    for (const [id, s] of this.sessions) if (s.expires <= this.now()) this.close(id);
  }
  clear() {
    for (const id of this.sessions.keys()) this.close(id);
  }
}

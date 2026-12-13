import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { Auth, owner, projectAccess } from './auth.js';
import {
  DEFAULT_OPEN_CODE_TTL_MS,
  OpenCodeStore,
  isAllowedHostOrigin,
  redact,
  type OpenCodeOptions,
} from './access.js';
import { ApiError, type Principal } from './types.js';
import { App } from './app.js';
import { draftCapabilities, parseDraftExchange, prefillMarker } from './draft-prefill.js';
import { identityOf, viaOf } from './permissions.js';
import { PROTOCOL_VERSION, type Lifecycle } from './discovery.js';
import { serveStatic } from './static.js';
import { menubarStatus } from './menubar-status.js';
import { projectToday } from './today.js';
import { parseLocale, withLocale } from '../domain/i18n.js';
import { selectProject } from '../projects/projects.js';
import type { NotificationChannel } from './notify.js';
async function body(req: IncomingMessage, options: { allowEmpty?: boolean } = {}) {
  let data = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    data += chunk;
    if (Buffer.byteLength(data) > 262144) throw new ApiError(413, 'request too large');
  }
  if (options.allowEmpty && !data.trim()) return {};
  try {
    return JSON.parse(data);
  } catch {
    throw new ApiError(400, 'invalid JSON');
  }
}
export interface ServeOptions {
  /** Listen on a random port if the requested one is in use. */
  fallbackToRandomPort?: boolean;
  /** Lifetime of one-time browser links. */
  openLinkTtlMs?: number;
  /** Lifecycle notes (stop requested, refused, drained); defaults to no logging. */
  log?: (line: string) => void;
  /** Clock for open-code and session expiry (injectable in tests). */
  now?: () => number;
}
export type StopResult =
  | { status: 'refused'; activeExecutions: number }
  | { status: 'stopping'; activeExecutions: number; cancelFailures: number };
export async function serve(app: App, port = 0, options: ServeOptions = {}) {
  const auth = new Auth(app.directory),
    now = options.now ?? Date.now,
    sessions = new Map<string, { principal: Principal; expires: number }>(),
    openLinkTtlMs = options.openLinkTtlMs ?? DEFAULT_OPEN_CODE_TTL_MS,
    openCodes = new OpenCodeStore(openLinkTtlMs, now),
    streams = new Set<ServerResponse>();
  let origin = '',
    stopped = false,
    lifecycle: Lifecycle = 'running';
  const log = (line: string) => options.log?.(redact(line));
  const unsubReset = app.onCredentialReset((principalId) => {
    openCodes.clear(principalId);
    app.draftPrefills.clear(principalId);
    for (const [key, entry] of sessions) if (entry.principal.id === principalId) forgetSession(key);
  });
  const unsubStop = app.onStopRequested(() => {
    requestStop(false);
  });
  /**
   * Single stop path for `/stop`, `/shutdown` and signals. Without `cancelRunning`, active executions
   * refuse the stop and the service keeps scheduling. Otherwise the service drains: no new work is
   * launched, cancellation is requested, and it closes only once every execution confirms it stopped.
   */
  function requestStop(cancelRunning: boolean): StopResult {
    const active = app.activeExecutions().length;
    if (active && !cancelRunning && lifecycle === 'running') {
      log('stop refused: ' + active + ' active execution(s)');
      return { status: 'refused', activeExecutions: active };
    }
    if (lifecycle === 'running') log('stop requested; draining');
    lifecycle = 'draining';
    app.draining = true;
    app.emitServiceEvent('service.status', { draining: true });
    const failures = cancelRunning ? app.cancelActiveExecutions() : [];
    for (const f of failures) log('cancel not confirmed for task ' + f.taskId + ': ' + f.reason);
    return { status: 'stopping', activeExecutions: active, cancelFailures: failures.length };
  }
  const sessionKey = (value: string) => createHash('sha256').update(value).digest('hex');
  /** The request's channel, from credential and transport only (design 1.2). */
  function via(req: IncomingMessage, p: Principal) {
    const header = req.headers['x-baton-channel'];
    return viaOf(
      p,
      req.headers.authorization?.startsWith('Bearer ') ? 'bearer' : 'cookie',
      typeof header === 'string' ? header : undefined,
    );
  }
  function forgetSession(key: string) {
    sessions.delete(key);
    app.recentSessions.forget(key);
    app.draftPrefills.forget(key);
  }
  function cookieKey(req: IncomingMessage) {
    const token = (req.headers.cookie ?? '')
      .split(';')
      .map((s) => s.trim())
      .find((s) => s.startsWith('baton_session='))
      ?.slice('baton_session='.length);
    return token ? sessionKey(token) : undefined;
  }
  function principal(req: IncomingMessage) {
    const header = req.headers.authorization;
    if (header?.startsWith('Bearer ')) return auth.principal(header.slice(7));
    const key = cookieKey(req);
    const session = key ? sessions.get(key) : undefined;
    if (!session || session.expires < now()) throw new ApiError(401, 'login required');
    if (req.method === 'POST' && !origins().includes(req.headers.origin ?? ''))
      throw new ApiError(403, 'origin required for cookie mutations');
    return auth.current(session.principal);
  }
  function hasActiveSession(req: IncomingMessage) {
    const key = cookieKey(req);
    const session = key ? sessions.get(key) : undefined;
    if (!session || session.expires < now()) return false;
    try {
      auth.current(session.principal);
      return true;
    } catch {
      return false;
    }
  }
  function startSession(
    res: ServerResponse,
    p: Principal,
    prefillRef?: string,
    projectId?: string,
  ) {
    const cookie = randomBytes(32).toString('base64url');
    const key = sessionKey(cookie);
    if (prefillRef) {
      if (!projectId) throw new ApiError(410, 'draft prefill expired');
      app.requireDraftProject(p, projectId);
      app.draftPrefills.bind(prefillRef, p, projectId, key);
    }
    sessions.set(key, { principal: p, expires: now() + 8 * 3600000 });
    res.setHeader(
      'Set-Cookie',
      'baton_session=' + cookie + '; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800',
    );
  }
  /** Single-use, short-lived link that signs the browser in without showing a token. */
  function createOpenLink(p: Principal, linkOptions: OpenCodeOptions = {}) {
    owner(p);
    const { code, expiresAt } = openCodes.issue(p, linkOptions);
    return { url: origin + '/open?code=' + code, expiresAt };
  }
  /** The service answers as 127.0.0.1 and as localhost on the same port (R15.8). */
  const origins = () => {
    const port = new URL(origin).port;
    return [origin, 'http://localhost:' + port];
  };
  function json(res: ServerResponse, status: number, value: unknown) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(JSON.stringify(value));
  }
  const server = createServer((req, res) => {
    const reqLocale = parseLocale(req.headers['x-baton-locale']);
    void withLocale(reqLocale, async () => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      );
      try {
        if (!isAllowedHostOrigin(req.headers.host, req.headers.origin, origins()))
          throw new ApiError(403, 'untrusted host or origin');
        const url = new URL(req.url ?? '/', origin);
        if (req.method === 'GET' && url.pathname === '/health') {
          json(res, 200, {
            ok: true,
            pid: process.pid,
            protocolVersion: PROTOCOL_VERSION,
            ...draftCapabilities,
            lifecycle,
          });
          return;
        }
        if (req.method === 'GET' && url.pathname === '/open') {
          const redeemed = openCodes.redeemWithTarget(url.searchParams.get('code') ?? '');
          if (!redeemed) throw new ApiError(401, 'open link expired or already used');
          const currentPrincipal = auth.current(redeemed.principal);
          owner(currentPrincipal);
          if (identityOf(currentPrincipal) !== 'user')
            throw new ApiError(403, 'local user required');
          let redirectTo = redeemed.redirectTo;
          let target = new URL(redirectTo, origin).searchParams;
          if (
            redeemed.noticeTaskId &&
            target.get('needKind') !== 'expired' &&
            (target.has('itemId') || target.has('report'))
          ) {
            redirectTo = app.resolveExchangeTarget(currentPrincipal, {
              projectId: redeemed.selectProjectId,
              taskId: redeemed.noticeTaskId,
              itemId: target.get('itemId') ?? undefined,
              target: redirectTo,
            }).redirectTo;
            target = new URL(redirectTo, origin).searchParams;
          }
          const taskId =
            target.get('running') ??
            target.get('draft') ??
            target.get('report') ??
            target.get('task');
          if (taskId && app.task(currentPrincipal, taskId).projectId !== redeemed.selectProjectId)
            throw new ApiError(403, 'task access denied');
          if (redeemed.selectProjectId && !redeemed.prefillRef) {
            projectAccess(currentPrincipal, redeemed.selectProjectId);
            try {
              selectProject(app.store, redeemed.selectProjectId);
            } catch {
              // Still redirect even if the project was removed or unavailable.
            }
          }
          startSession(res, currentPrincipal, redeemed.prefillRef, redeemed.selectProjectId);
          res.writeHead(302, { Location: redirectTo || '/', 'Cache-Control': 'no-store' });
          res.end();
          return;
        }
        if (req.method === 'GET') {
          if (
            url.pathname === '/' &&
            !url.searchParams.has('handoff') &&
            !url.searchParams.has('prefill') &&
            !hasActiveSession(req)
          ) {
            const local = auth.localOwner();
            if (local) startSession(res, local);
          }
          if (serveStatic(url.pathname, res)) return;
        }
        if (req.method === 'POST' && url.pathname === '/session') {
          if (!origins().includes(req.headers.origin ?? ''))
            throw new ApiError(403, 'same-origin session required');
          const local = auth.localOwner();
          if (!local) throw new ApiError(401, 'no local owner credential');
          startSession(res, local);
          json(res, 200, { id: local.id, role: local.role });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/login') {
          if (!origins().includes(req.headers.origin ?? ''))
            throw new ApiError(403, 'same-origin login required');
          const data = await body(req),
            p = auth.principal(data.token);
          startSession(res, p);
          json(res, 200, { id: p.id, role: p.role });
          return;
        }
        const p = principal(req);
        if (req.method === 'POST' && url.pathname === '/logout') {
          const key = cookieKey(req);
          if (key) forgetSession(key);
          res.setHeader(
            'Set-Cookie',
            'baton_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
          );
          json(res, 200, { loggedOut: true });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/exchange') {
          // Only the local user's credential over the CLI channel may mint links; a browser session,
          // an MCP bridge or an agent cannot (R15.3).
          if (via(req, p) !== 'cli' || identityOf(p) !== 'user')
            throw new ApiError(403, 'local credential required');
          const payload = await body(req, { allowEmpty: true });
          if (!payload || typeof payload !== 'object' || Array.isArray(payload))
            throw new ApiError(400, 'invalid exchange');
          if (
            ['prefill', 'draftPrefillVersion', 'inputId', 'goal', 'attachments', 'intent'].some(
              (key) => key in payload,
            )
          ) {
            const current = auth.current(p);
            owner(current);
            if (via(req, current) !== 'cli' || identityOf(current) !== 'user')
              throw new ApiError(403, 'local credential required');
            const data = parseDraftExchange(payload);
            app.requireDraftProject(current, data.projectId);
            if (app.quickDraftId(current, data.projectId, data.inputId))
              throw new ApiError(409, 'draft already submitted', 'draft_already_submitted');
            const prefillRef = app.draftPrefills.stage(current, data, now, openLinkTtlMs);
            json(
              res,
              200,
              createOpenLink(current, {
                prefillRef,
                selectProjectId: data.projectId,
                redirectTo:
                  '/?' +
                  new URLSearchParams({
                    project: data.projectId,
                    prefill: prefillMarker(data.projectId, data.inputId),
                  }),
              }),
            );
            return;
          }
          const current = auth.current(p);
          owner(current);
          if (via(req, current) !== 'cli' || identityOf(current) !== 'user')
            throw new ApiError(403, 'local credential required');
          const resolved = app.resolveExchangeTarget(current, {
            projectId: typeof payload.projectId === 'string' ? payload.projectId : undefined,
            taskId: typeof payload.taskId === 'string' ? payload.taskId : undefined,
            itemId: typeof payload.itemId === 'string' ? payload.itemId : undefined,
            target: typeof payload.target === 'string' ? payload.target : undefined,
          });
          json(
            res,
            200,
            createOpenLink(current, {
              ...resolved,
              noticeTaskId: typeof payload.taskId === 'string' ? payload.taskId : undefined,
            }),
          );
          return;
        }
        if (req.method === 'GET' && url.pathname === '/menubar/status') {
          if (via(req, p) !== 'cli' || identityOf(p) !== 'user')
            throw new ApiError(403, 'local credential required');
          owner(p);
          const { body: statusBody, etag } = menubarStatus(
            app.store,
            p,
            app.activeExecutions(),
            lifecycle === 'draining',
            projectToday,
            app.flow.now(),
          );
          if (req.headers['if-none-match'] === etag) {
            res.writeHead(304, {
              ETag: etag,
              'Cache-Control': 'private, no-cache',
              Vary: 'Authorization',
            });
            res.end();
            return;
          }
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'private, no-cache',
            Vary: 'Authorization',
            ETag: etag,
          });
          res.end(JSON.stringify(statusBody));
          return;
        }
        const receiptMatch =
          req.method === 'POST' ? /^\/notices\/([^/]+)\/receipt$/.exec(url.pathname) : null;
        if (receiptMatch) {
          if (via(req, p) !== 'cli' || identityOf(p) !== 'user')
            throw new ApiError(403, 'local credential required');
          owner(p);
          const noticeId = decodeURIComponent(receiptMatch[1]!);
          const b = await body(req);
          const channel = b.channel as NotificationChannel;
          const status = b.status;
          if (channel !== 'desktop' && channel !== 'in_app') {
            throw new ApiError(400, 'invalid notification channel');
          }
          if (status !== 'sent' && status !== 'failed' && status !== 'unknown') {
            throw new ApiError(400, 'invalid receipt status');
          }
          const updated = app.notifier.recordReceipt(
            noticeId,
            channel,
            {
              status,
              error: typeof b.error === 'string' ? b.error : null,
              receipt: b.receipt && typeof b.receipt === 'object' ? b.receipt : null,
            },
            now(),
            p,
          );
          json(res, 200, updated);
          return;
        }
        if (req.method === 'POST' && (url.pathname === '/shutdown' || url.pathname === '/stop')) {
          owner(p);
          const b = url.pathname === '/stop' ? await body(req) : {};
          const result = requestStop(b.cancelRunning === true);
          json(res, result.status === 'refused' ? 409 : 202, result);
          return;
        }
        if (req.method === 'GET' && url.pathname === '/status') {
          owner(p);
          json(res, 200, { lifecycle, ...app.summary(p) });
          return;
        }
        if (req.method === 'POST' && url.pathname === '/api') {
          const b = await body(req);
          const caller = principal(req);
          const result = await app.dispatch(
            caller,
            b.method,
            b.params ?? {},
            via(req, caller),
            req.headers.authorization ? undefined : cookieKey(req),
          );
          app.syncEvents();
          json(res, 200, result);
          return;
        }
        if (req.method === 'GET' && url.pathname === '/events') {
          const scope = url.searchParams.get('scope');
          let cursor = Number(req.headers['last-event-id'] ?? url.searchParams.get('after') ?? 0);
          if (scope === 'service') {
            if (via(req, p) !== 'cli' || identityOf(p) !== 'user')
              throw new ApiError(403, 'local credential required');
            const initial = app.serviceEvents(p, cursor, { strictCursor: true });
            res.writeHead(200, {
              'Content-Type': 'text/event-stream',
              'Cache-Control': 'no-cache',
              Connection: 'keep-alive',
            });
            res.write(': connected\n\n');
            for (const e of initial) {
              res.write('id: ' + e.cursor + '\ndata: ' + JSON.stringify(e) + '\n\n');
              cursor = e.cursor;
            }
            streams.add(res);
            const timer = setInterval(() => {
              try {
                const current = principal(req);
                for (const e of app.serviceEvents(current, cursor, { strictCursor: true })) {
                  res.write('id: ' + e.cursor + '\ndata: ' + JSON.stringify(e) + '\n\n');
                  cursor = e.cursor;
                }
                res.write(': heartbeat\n\n');
              } catch {
                res.end();
              }
            }, 500);
            res.on('close', () => {
              clearInterval(timer);
              streams.delete(res);
            });
            return;
          }
          const projectId = url.searchParams.get('projectId') ?? '';
          app.events(p, projectId, cursor, { strictCursor: true });
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            Connection: 'keep-alive',
          });
          res.write(': connected\n\n');
          streams.add(res);
          const timer = setInterval(() => {
            try {
              const current = principal(req);
              for (const e of app.events(current, projectId, cursor, { strictCursor: true })) {
                res.write('id: ' + e.cursor + '\ndata: ' + JSON.stringify(e) + '\n\n');
                cursor = e.cursor;
              }
              res.write(': heartbeat\n\n');
            } catch {
              res.end();
            }
          }, 500);
          res.on('close', () => {
            clearInterval(timer);
            streams.delete(res);
          });
          return;
        }
        throw new ApiError(404, 'not found');
      } catch (error) {
        if (!res.headersSent)
          json(res, error instanceof ApiError ? error.status : 409, {
            error: error instanceof Error ? error.message : 'operation failed',
            ...(error instanceof ApiError && error.code ? { code: error.code } : {}),
            ...(error instanceof ApiError && error.details ? error.details : {}),
          });
        else res.end();
      }
    });
  });
  server.requestTimeout = 30000;
  server.headersTimeout = 10000;
  const listen = (p: number) =>
    new Promise<void>((ok, fail) => {
      server.once('error', fail);
      server.listen(p, '127.0.0.1', () => {
        server.off('error', fail);
        ok();
      });
    });
  try {
    await listen(port);
  } catch (e) {
    if (!options.fallbackToRandomPort || (e as NodeJS.ErrnoException).code !== 'EADDRINUSE')
      throw e;
    await listen(0);
  }
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  origin = 'http://127.0.0.1:' + address.port;
  const timer = setInterval(() => {
    try {
      for (const [key, entry] of sessions) if (entry.expires <= now()) forgetSession(key);
      app.recentSessions.expire();
      app.draftPrefills.sweep();
      app.tick();
      if (lifecycle === 'draining' && !app.activeExecutions().length) {
        log('all executions stopped; closing');
        void close();
      }
    } catch {
      app.store.tx(() =>
        app.store.put('service_meta', 'scheduler_error', {
          at: Date.now(),
          reason: 'scheduler blocked; inspect pending memory changes or process stop evidence',
        }),
      );
    }
  }, 250);
  async function close() {
    if (stopped) return;
    stopped = true;
    unsubReset();
    unsubStop();
    clearInterval(timer);
    app.draining = true;
    app.recentSessions.clear();
    app.draftPrefills.clear();
    openCodes.clear();
    await app.folderPicker.close();
    await app.finishBackgroundWork();
    for (const r of streams) r.end();
    await new Promise<void>((ok) => server.close(() => ok()));
  }
  return {
    url: origin,
    close,
    server,
    createOpenLink,
    requestStop,
    lifecycle: () => lifecycle,
    openCodeHashes: () => openCodes.storedHashes(),
    sessionCount: () => sessions.size,
  };
}

import { randomUUID } from 'node:crypto';
import { hash } from '../domain/hash.js';
import { scan } from '../domain/secrets.js';
import { projectAccess } from './auth.js';
import { PROTOCOL_VERSION } from './discovery.js';
import { ApiError, type DraftCapabilities, type DraftPrefill, type Principal } from './types.js';

export const draftCapabilities: DraftCapabilities = {
  draftPrefillVersion: 1,
  draftIntents: ['complete'],
};

// Public tab selector only. It cannot redeem a link or locate content without its cookie.
export function prefillMarker(projectId: string, inputId: string) {
  return hash(JSON.stringify([projectId, inputId]));
}

export function isQuickInput(input: unknown): input is string {
  return typeof input === 'string' && /^quick:[a-z0-9_-]{8,128}$/i.test(input);
}

function exact(value: unknown, allowed: string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).every((k) => allowed.includes(k))
  );
}

function safeText(v: unknown, limit: number): v is string {
  return (
    typeof v === 'string' && v.length <= limit && !!v.trim() && !v.includes('\0') && !scan(v).length
  );
}

/** No arbitrary callback, file path, credential or action in an exchange. */
export function parseDraftExchange(request: unknown): DraftPrefill {
  if (!exact(request, ['protocolVersion', 'draftPrefillVersion', 'prefill']))
    throw new ApiError(400, 'invalid draft exchange');
  if (
    request.protocolVersion !== PROTOCOL_VERSION ||
    request.draftPrefillVersion !== draftCapabilities.draftPrefillVersion
  )
    throw new ApiError(409, 'draft protocol mismatch', 'draft_protocol_mismatch');
  const v = request.prefill;
  if (
    !exact(v, ['projectId', 'inputId', 'intent', 'goal', 'attachments']) ||
    !safeText(v.projectId, 200) ||
    !isQuickInput(v.inputId) ||
    !safeText(v.goal, 32000)
  )
    throw new ApiError(400, 'invalid draft prefill');
  if (v.intent !== 'complete')
    throw new ApiError(409, 'unsupported draft intent', 'intent_unavailable');
  const attachments = v.attachments;
  if (
    attachments !== undefined &&
    (!Array.isArray(attachments) ||
      attachments.length > 4 ||
      attachments.some(
        (a) =>
          !exact(a, ['name', 'text']) ||
          !safeText(a.name, 128) ||
          /[\\/\r\n]/.test(a.name) ||
          !safeText(a.text, 12000),
      ))
  )
    throw new ApiError(400, 'invalid draft attachment');
  return {
    projectId: v.projectId,
    inputId: v.inputId,
    intent: v.intent,
    goal: v.goal,
    ...(attachments !== undefined ? { attachments } : {}),
  };
}

interface PendingDraft {
  user: string;
  generation: number;
  session?: string;
  data: DraftPrefill;
  expiresAt: number;
  now: () => number;
}

/** The browser code only carries a random reference. No pending text goes to SQLite. */
export class DraftPrefills {
  private readonly pending = new Map<string, PendingDraft>();
  private readonly taken = new Map<string, { user: string; marker: string }>();

  private authorize(p: Principal, projectId: string) {
    projectAccess(p, projectId);
    if (p.taskIds || p.role !== 'owner') throw new ApiError(403, 'project owner required');
  }

  sweep() {
    for (const [key, v] of this.pending) if (v.now() >= v.expiresAt) this.pending.delete(key);
  }

  has(p: Principal, projectId: string, inputId: string) {
    this.authorize(p, projectId);
    this.sweep();
    return Array.from(this.pending.values()).some(
      (v) =>
        v.user === p.id &&
        v.generation === (p.generation ?? 0) &&
        v.data.projectId === projectId &&
        v.data.inputId === inputId,
    );
  }

  stage(p: Principal, data: DraftPrefill, now: () => number, ttl: number) {
    if (this.has(p, data.projectId, data.inputId))
      throw new ApiError(409, 'draft exchange pending', 'draft_prefill_pending');
    if (this.pending.size >= 64) throw new ApiError(429, 'too many pending drafts');
    const ref = randomUUID();
    this.pending.set(ref, {
      user: p.id,
      generation: p.generation ?? 0,
      data,
      expiresAt: now() + Math.min(60000, ttl),
      now,
    });
    return ref;
  }

  bind(ref: string, p: Principal, projectId: string, session: string) {
    this.authorize(p, projectId);
    this.sweep();
    const v = this.pending.get(ref);
    if (
      !v ||
      v.session ||
      v.user !== p.id ||
      v.generation !== (p.generation ?? 0) ||
      v.data.projectId !== projectId
    )
      throw new ApiError(410, 'draft prefill expired', 'draft_prefill_expired');
    v.session = session;
  }

  requireTaken(p: Principal, projectId: string, inputId: string, session: string) {
    this.authorize(p, projectId);
    const grant = this.taken.get(session);
    if (grant?.user !== p.id || grant.marker !== prefillMarker(projectId, inputId))
      throw new ApiError(403, 'quick draft session required');
  }

  take(p: Principal, projectId: string, session: string, marker: string) {
    this.authorize(p, projectId);
    this.sweep();
    for (const [ref, v] of this.pending) {
      if (
        v.session === session &&
        v.user === p.id &&
        v.generation === (p.generation ?? 0) &&
        v.data.projectId === projectId &&
        marker === prefillMarker(projectId, v.data.inputId)
      ) {
        this.pending.delete(ref);
        this.taken.set(session, { user: p.id, marker });
        return v.data;
      }
    }
    throw new ApiError(410, 'draft prefill expired', 'draft_prefill_expired');
  }

  forget(session: string) {
    this.taken.delete(session);
    for (const [key, v] of this.pending) if (v.session === session) this.pending.delete(key);
  }

  clear(user?: string) {
    for (const [key, v] of this.taken)
      if (user === undefined || v.user === user) this.taken.delete(key);
    for (const [key, v] of this.pending)
      if (user === undefined || v.user === user) this.pending.delete(key);
  }
}

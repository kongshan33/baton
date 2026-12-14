import { api, ApiError } from '../api';
import { ACTION_TIMEOUT_MS, ActionTimeout } from '../hooks/useAction';
import { readConsolePage } from '../navigate';
import type { ResolveAction, ResolveReceipt, ResolveTarget } from '../types';

// A handle is a lookup hint only. Never persist a command, preview or role grant.
export interface ReceiptHandle {
  idempotencyKey: string;
  returnId: string;
  action: ResolveReceipt['action'];
  ticket?: string;
  attemptId?: string | null;
}

export function recoveryKey(actor: string, t: ResolveTarget) {
  return JSON.stringify(['resolve', actor, t.projectId, t.taskId, t.itemId, t.requestId]);
}

export function readHandle(key: string): ReceiptHandle | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    if (value?.idempotencyKey && value.returnId && value.action) return value;
  } catch {
    // Storage can be unavailable in a private window.
  }
  return null;
}

export function saveHandle(key: string, value: ReceiptHandle | null) {
  try {
    if (value) sessionStorage.setItem(key, JSON.stringify(value));
    else sessionStorage.removeItem(key);
  } catch {
    // The open page can still read its original receipt.
  }
}

function matches(t: ResolveTarget, actual: ResolveTarget) {
  return (
    actual?.projectId === t.projectId &&
    actual.taskId === t.taskId &&
    actual.itemId === t.itemId &&
    actual.requestId === t.requestId
  );
}

export function receiptMatches(target: ResolveTarget, handle: ReceiptHandle, row: ResolveReceipt) {
  if (
    !matches(target, row) ||
    !row.ticket ||
    row.action !== handle.action ||
    (handle.ticket && (row.ticket !== handle.ticket || row.attemptId !== handle.attemptId))
  )
    return false;
  // Never report a rejection together with a build, or a decision as a dispatch.
  if (row.action === 'reverify')
    return (
      !!row.attemptId && row.continuation !== 'none' && row.dependency === 'none' && !row.buildJobId
    );
  if (row.attemptId || row.certification !== 'none') return false;
  if (row.action === 'retry_routing')
    return row.continuation === 'requeued' && row.dependency === 'none' && !row.buildJobId;
  if (row.continuation !== 'none') return false;
  return row.action === 'approve_dependency'
    ? row.dependency === 'approved'
    : row.action === 'reject_dependency' && row.dependency === 'rejected' && !row.buildJobId;
}

export async function request<T>(method: string, params: object, signal: AbortSignal) {
  const deadline = new AbortController();
  const timeout = setTimeout(() => deadline.abort(new ActionTimeout()), ACTION_TIMEOUT_MS);
  const combined = AbortSignal.any([signal, deadline.signal]);
  try {
    return await Promise.race([
      api<T>(method, params, combined),
      new Promise<never>((_, reject) =>
        combined.addEventListener('abort', () => reject(combined.reason), { once: true }),
      ),
    ]);
  } finally {
    clearTimeout(timeout);
  }
}

export async function readOriginal(
  target: ResolveTarget,
  returnId: string | undefined,
  signal: AbortSignal,
) {
  const detail = await request<ResolveAction>(
    'resolve_action_get',
    { ...target, returnId },
    signal,
  );
  // Only follow a canonical, same-console path to this very request. A returned
  // link never grants the ability to select another project, task or decision.
  const page = detail?.path?.startsWith('/?') && readConsolePage(detail.path.slice(1));
  if (
    !matches(target, detail) ||
    !detail.version ||
    !detail.returnId ||
    (returnId && detail.returnId !== returnId) ||
    !page ||
    page.kind !== 'running' ||
    page.taskId !== target.taskId ||
    page.need?.projectId !== target.projectId ||
    page.need.itemId !== target.itemId ||
    page.need.requestId !== target.requestId
  )
    throw new ApiError('Original request changed', 409);
  return { detail, page };
}

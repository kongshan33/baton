import { ApiError } from './types.js';
import type { DeliverySignal } from '../store/delivery-signals.js';

const revision = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new ApiError(400, 'invalid delivery event');
  return value as Record<string, unknown>;
}

/** Native workflow_run and push payloads forwarded by a project-scoped local integration. */
export function deliveryObservations(
  event: unknown,
  payload: unknown,
): { branch: string; signals: DeliverySignal[] } {
  const body = object(payload);
  if (event === 'workflow_run') {
    const run = object(body.workflow_run);
    if (
      typeof run.head_branch !== 'string' ||
      typeof run.head_sha !== 'string' ||
      !revision.test(run.head_sha) ||
      typeof run.id !== 'number' ||
      !Number.isSafeInteger(run.id) ||
      run.id <= 0
    )
      throw new ApiError(400, 'invalid workflow run');
    const failed =
      body.action === 'completed' && run.event === 'push' && run.conclusion === 'failure';
    return {
      branch: run.head_branch,
      signals: failed
        ? [{ revision: run.head_sha, kind: 'ci_failure', source: String(run.id) }]
        : [],
    };
  }
  if (event !== 'push' || typeof body.ref !== 'string' || !Array.isArray(body.commits))
    throw new ApiError(400, 'invalid push event');
  if (!body.ref.startsWith('refs/heads/') || body.deleted === true)
    return { branch: '', signals: [] };
  const signals: DeliverySignal[] = [];
  for (const value of body.commits) {
    const c = object(value);
    if (typeof c.id !== 'string' || !revision.test(c.id) || typeof c.message !== 'string')
      throw new ApiError(400, 'invalid push commit');
    const message = c.message.replaceAll('\r\n', '\n').trimEnd();
    const reverted = message.match(
      /^This reverts commit ([0-9a-f]{40}(?:[0-9a-f]{24})?)(?:\.|, reversing\b.*)$/m,
    );
    if (reverted && reverted[1] !== c.id)
      signals.push({ revision: reverted[1], kind: 'revert', source: c.id });
    const trailers = message.split(/\n\s*\n/).at(-1) ?? '';
    for (const match of trailers.matchAll(
      /^Baton-Hotfix-For: ([0-9a-f]{40}(?:[0-9a-f]{24})?)$/gm,
    )) {
      if (match[1] !== c.id) signals.push({ revision: match[1], kind: 'hotfix', source: c.id });
    }
  }
  return { branch: body.ref.slice('refs/heads/'.length), signals };
}

export function deliveryPacket(event: unknown, payload: unknown, sequence: unknown, now: number) {
  if (event === 'heartbeat') {
    const { highest, sentAt } = object(payload);
    if (
      sequence !== undefined ||
      typeof highest !== 'number' ||
      !Number.isSafeInteger(highest) ||
      highest < 0 ||
      typeof sentAt !== 'number' ||
      !Number.isSafeInteger(sentAt) ||
      sentAt <= 0 ||
      sentAt > now
    )
      throw new ApiError(400, 'invalid delivery heartbeat');
    return { event, branch: '', signals: [], heartbeat: { highest, sentAt } };
  }
  if (
    sequence !== undefined &&
    (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 1)
  )
    throw new ApiError(400, 'invalid delivery sequence');
  return { ...deliveryObservations(event, payload), event: String(event), sequence };
}

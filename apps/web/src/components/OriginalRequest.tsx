import { useLayoutEffect, useRef, useState } from 'react';
import { ApiError } from '../api';
import { useI18n } from '../i18n';
import type { ConsolePage } from '../navigate';
import type { ResolveTarget } from '../types';
import b from '../styles/button.module.css';
import a from '../styles/alert.module.css';
import s from './OriginalRequest.module.css';
import { ReturnBanner } from './ReturnBanner';
import { hasPendingStop, TaskStopLookup } from './TaskStop';
import { ResolveSession } from './ResolveSession';
import { readHandle, recoveryKey, readOriginal } from './resolveRequest';

export function OriginalRequest({
  onInbox,
  lookup,
}: {
  onInbox: () => void;
  lookup?: {
    actor: string;
    target: ResolveTarget;
    returnId?: string;
    navigate: (page: ConsolePage) => void;
    refresh: () => void;
  };
}) {
  // Retain the read-only view after the stop hook retires its lookup key.
  const [operation] = useState(() => {
    if (!lookup) return;
    const { actor, target } = lookup;
    if (hasPendingStop(actor, target.projectId, target.taskId)) return 'stop';
    if (readHandle(recoveryKey(actor, target))) return 'receipt';
  });
  const { tr } = useI18n();
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => title.current?.focus(), []);
  return (
    <section className={s.expired}>
      {operation && lookup ? (
        <>
          <h2 ref={title} tabIndex={-1}>
            {tr('原操作回执', 'Original receipt')}
          </h2>
          {operation === 'stop' ? (
            <TaskStopLookup
              actorId={lookup.actor}
              taskId={lookup.target.taskId}
              projectId={lookup.target.projectId}
            />
          ) : (
            <ResolveSession {...lookup} />
          )}
        </>
      ) : (
        <>
          <span className={a.badge}>{tr('原通知', 'Original notification')}</span>
          <h2 ref={title} tabIndex={-1}>
            {tr('这个请求已失效', 'This request is no longer available')}
          </h2>
          <p role="status">
            {tr(
              '原事项已处理、已变化或不在当前权限范围内。新请求需要单独确认。',
              'This item was resolved, changed or is no longer accessible. New requests require a separate decision.',
            )}
          </p>
        </>
      )}
      <div className={s.buttons}>
        <button type="button" className={b.primary} onClick={onInbox}>
          {tr('查看最新待办', 'View current items')}
        </button>
      </div>
    </section>
  );
}

export function ReturnToRequest({
  target,
  returnId,
  navigate,
}: {
  target: ResolveTarget;
  returnId: string;
  navigate: (page: ConsolePage) => void;
}) {
  const { tr } = useI18n();
  const active = useRef<AbortController | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'error' | 'expired'>('idle');
  useLayoutEffect(() => () => active.current?.abort(), []);
  async function back() {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setState('busy');
    try {
      const { page } = await readOriginal(target, returnId, controller.signal);
      if (!controller.signal.aborted) {
        setState('idle');
        navigate({ ...page, need: { ...page.need!, returnId } });
      }
    } catch (error) {
      if (!controller.signal.aborted)
        setState(
          error instanceof ApiError && [400, 401, 403, 404, 409, 410].includes(error.status)
            ? 'expired'
            : 'error',
        );
    } finally {
      active.current = null;
    }
  }
  if (state === 'expired')
    return <OriginalRequest onInbox={() => navigate({ kind: 'home', focusNeeds: true })} />;
  return (
    <ReturnBanner
      tone={state === 'error' ? 'warn' : 'info'}
      statusRole={state === 'error' ? 'alert' : 'status'}
      context={
        state === 'error'
          ? tr('无法核对原事项，请检查连接后重试。', 'Check your connection and try again.')
          : tr(
              '返回时将重新核对原请求和资格，不会自动派工。',
              'Returning rechecks this request and eligibility. No automatic dispatch.',
            )
      }
      label={
        state === 'busy'
          ? tr('正在核对…', 'Checking…')
          : tr('返回任务 · 原事项', 'Return to task · Original item')
      }
      disabled={state === 'busy'}
      onReturn={() => void back()}
    />
  );
}

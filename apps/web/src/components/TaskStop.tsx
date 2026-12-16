import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { cx } from '../cx';
import { api, ApiError } from '../api';
import { useAction } from '../hooks/useAction';
import { useI18n } from '../i18n';
import b from '../styles/button.module.css';
import type { ExecutionView, Task, TaskStopReceipt } from '../types';
import { isExecuting } from './ExecutionStatus';
import { request } from './resolveRequest';
import s from './TaskStop.module.css';

function confirmed(receipt?: TaskStopReceipt) {
  return (
    receipt?.accepted &&
    receipt.status === 'CANCELLED' &&
    receipt.state === 'stopped' &&
    receipt.stopConfirmed === true &&
    receipt.executionHeld === false
  );
}

// Only the opaque receipt key survives a reload. It can never authorize a write.
function storedKey(scope: string, next?: string | null) {
  try {
    if (next === undefined) return sessionStorage.getItem(scope);
    if (next === null) sessionStorage.removeItem(scope);
    else sessionStorage.setItem(scope, next);
  } catch {
    // Storage can be unavailable. Live readback still uses this page's key.
  }
  return null;
}

function stopScope(actorId: string | undefined, projectId: string, taskId: string) {
  return 'stop:' + JSON.stringify([actorId, projectId, taskId]);
}

export function hasPendingStop(actorId: string, projectId: string, taskId: string) {
  return !!storedKey(stopScope(actorId, projectId, taskId));
}

type Target = { actorId?: string; projectId: string; taskId: string };

// An expired inbox item may read its existing receipt, but no current task,
// replacement request, workspace or fresh cancellation grant.
export function TaskStopLookup(target: Target) {
  const stop = useTaskStop({ ...target, authorized: true, userConsole: true, lookup: true });
  return <TaskStopProgress stop={stop} />;
}

export function useTaskStop({
  projectId,
  taskId,
  actorId,
  authorized,
  task,
  execution,
  refresh,
  userConsole,
  lookup = false,
}: Target & {
  authorized: boolean;
  userConsole: boolean;
  task?: Task | null;
  execution?: ExecutionView | null;
  refresh?: () => void;
  lookup?: boolean;
}) {
  const { tr } = useI18n();
  const client = useQueryClient();
  const target = { projectId, taskId };
  const scope = stopScope(actorId, projectId, taskId);
  const [key, setKey] = useState(() => (authorized ? storedKey(scope) : null));
  const [missing, setMissing] = useState(false);
  const [rejected, setRejected] = useState<number>();
  const current = task?.id === taskId && task.projectId === projectId;
  const operationId = execution?.operationId ?? null;
  const attemptId = execution?.attemptId ?? null;

  function readBack(ticket: string) {
    setKey(ticket);
    refresh?.();
  }
  const write = useAction(
    async (ticket: string, version: string) => {
      storedKey(scope, ticket);
      setMissing(false);
      const receipt = await api<TaskStopReceipt>('task_stop_request', {
        ...target,
        version,
        idempotencyKey: ticket,
      });
      if (
        receipt.projectId !== projectId ||
        receipt.taskId !== taskId ||
        receipt.operationId !== operationId ||
        receipt.attemptId !== attemptId ||
        !receipt.accepted
      )
        throw new ApiError('stale_stop', 409);
    },
    {
      onSuccess: readBack,
      onError(error, ticket) {
        if (error instanceof ApiError && [400, 401, 403, 404, 409].includes(error.status)) {
          storedKey(scope, null);
          setRejected(error.status);
          refresh?.();
        } else readBack(ticket);
      },
    },
  );
  const pending = write.state === 'pending';
  const cancellation = task?.status === 'CANCELLED' || task?.stopRequested === 'cancel';
  const readable = userConsole && (authorized || cancellation);
  // Keep reading the same operation even when Today stops listing this task.
  const query = useQuery({
    queryKey: [
      'task-stop',
      scope,
      key || [task?.version, task?.status, operationId, attemptId, task?.stopRequested, missing],
    ],
    enabled:
      readable &&
      !pending &&
      !rejected &&
      (lookup ? !!key : current && (!!key || !['DONE', 'FAILED', 'DRAFT'].includes(task.status))),
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const receipt = await request<TaskStopReceipt>(
        'task_stop_get',
        key ? { ...target, idempotencyKey: key } : target,
        signal,
      );
      if (
        receipt?.projectId !== projectId ||
        receipt.taskId !== taskId ||
        !receipt.version ||
        (key && !receipt.accepted)
      )
        throw new ApiError('stale_stop', 409);
      return receipt;
    },
    refetchInterval: ({ state: { data, error } }) =>
      !error &&
      !confirmed(data) &&
      (key || data?.accepted || data?.state === 'unknown' || data?.state === 'requested')
        ? 2000
        : false,
  });
  const receipt = readable && !query.error && query.isFetchedAfterMount ? query.data : undefined;
  const mismatch =
    !!receipt &&
    current &&
    (receipt.operationId !== operationId || receipt.attemptId !== attemptId);
  const status = rejected ?? (query.error instanceof ApiError ? query.error.status : undefined);
  const denied = status === 401 || status === 403;
  const stale = status === 409 || !!rejected || mismatch;
  const settled = confirmed(receipt);
  useEffect(() => {
    if (denied) void client.invalidateQueries({ queryKey: ['identity'] });
    if (!key) return;
    if (settled || stale || status === 404) storedKey(scope, null);
    if (status === 404) {
      setMissing(true);
      setKey(null);
    }
    if (settled || stale || status === 404) {
      void client.invalidateQueries({ queryKey: ['task-detail', taskId, projectId] });
      void client.invalidateQueries({ queryKey: ['today', projectId] });
      void client.invalidateQueries({ queryKey: ['needs-you'] });
    }
  }, [scope, key, settled, stale, denied, status, client, taskId, projectId]);

  const accepted =
    cancellation || (!stale && !denied && (!!receipt?.accepted || write.state === 'ok'));
  const stopped =
    !!settled && (lookup || task?.status === 'CANCELLED') && !mismatch && !isExecuting(execution);
  const unknown = receipt?.state === 'unknown' || execution?.state === 'unknown';
  const waiting =
    pending ||
    (!!key && !stopped) ||
    (accepted && !stopped) ||
    stale ||
    denied ||
    unknown ||
    receipt?.state === 'requested' ||
    (!!receipt?.executionHeld && !isExecuting(execution));
  const version =
    authorized &&
    !lookup &&
    current &&
    receipt?.status === task.status &&
    receipt.canCancel === true &&
    !waiting &&
    !key &&
    !rejected &&
    !accepted
      ? receipt.version
      : null;
  const error = denied
    ? tr(
        '没有权限核对这次取消。请返回今天检查访问权限。',
        'Access denied. Return to Today to review access.',
      )
    : stale
      ? tr(
          '取消目标已变化或请求被拒绝，请从今天重新打开任务。',
          'Cancellation rejected or execution changed. Reopen the task from Today.',
        )
      : query.error
        ? tr(
            '未能确认停写状态。请重新读取原操作。',
            'Stop status unavailable. Read the original operation again.',
          )
        : missing
          ? tr(
              '未找到这次取消的回执。没有重发取消，请从今天核对原任务。',
              'No receipt found. Cancellation was not resent. Check the original task from Today.',
            )
          : write.timedOut && !stopped
            ? tr(
                '取消请求超时，正在按原操作核对结果。',
                'Request timed out. Checking the original operation.',
              )
            : key && write.state === 'failed' && !stopped
              ? tr(
                  '连接中断，正在按原操作核对结果。',
                  'Connection interrupted. Checking the original operation.',
                )
              : null;
  return {
    version,
    blocked: stale || denied,
    waiting,
    pending,
    accepted,
    stopped,
    unknown,
    receipt,
    error,
    retry: query.error && !stale && !denied ? () => void query.refetch() : null,
    submit: () => {
      if (version) void write.run(crypto.randomUUID(), version);
    },
  };
}

export function TaskStopProgress({
  stop,
  embedded = false,
}: {
  stop: ReturnType<typeof useTaskStop>;
  embedded?: boolean;
}) {
  const { tr } = useI18n();
  const { accepted, stopped, receipt, unknown, error, retry } = stop;
  if (!error && !accepted && !stop.pending && !unknown && !stop.waiting) return null;
  return (
    <section
      className={cx(s.card, embedded && s.embedded)}
      aria-label={tr('停写进度', 'Stop progress')}
      aria-live="polite"
    >
      {error && (
        <div className={s.note} role="alert">
          {error}
          {retry && (
            <button type="button" className={b.secondary} onClick={retry}>
              {tr('重新读取', 'Read again')}
            </button>
          )}
        </div>
      )}
      {accepted ? (
        <>
          {!embedded && (
            <h2>
              {stopped
                ? tr('已确认停写，任务已取消', 'Stop confirmed. Task cancelled.')
                : tr('正在确认执行者已停止', 'Confirming that executors have stopped')}
            </h2>
          )}
          <ol data-stopped={!!stopped}>
            <li>{tr('已收到取消请求', 'Cancellation accepted')}</li>
            <li>
              {stopped
                ? tr('已确认停写，执行权已释放', 'Stop confirmed. Execution released.')
                : unknown
                  ? tr('执行状态未知，等待核对停写', 'Execution unknown. Awaiting confirmation.')
                  : tr(
                      '已受理，等待停写确认。',
                      'Cancellation accepted. Awaiting stop confirmation.',
                    )}
              {!stopped && (
                <p>
                  {receipt?.executionHeld
                    ? tr(
                        '工作区仍被占用，不派发替补。',
                        'The workspace remains reserved. No replacement is dispatched.',
                      )
                    : tr(
                        '等待核对执行权和工作区占用。',
                        'Checking execution and workspace ownership.',
                      )}
                </p>
              )}
            </li>
            <li>
              {stopped
                ? tr('任务已结束', 'Task ended')
                : tr(
                    '确认后结束任务，确认前不会冻结新候选。',
                    'The task ends after confirmation. No new candidate is frozen before then.',
                  )}
            </li>
          </ol>
          {!stopped && (
            <p className={s.note}>
              {tr(
                '无需再次取消，可以离开此页。',
                'No need to cancel again. You can leave this page.',
              )}
            </p>
          )}
        </>
      ) : stop.pending ? (
        tr('正在提交取消请求…', 'Requesting cancellation…')
      ) : unknown ? (
        tr(
          '尚未确认停写。工作区继续保留，不会派发替补。',
          'Stop unconfirmed. The workspace stays reserved and no replacement is dispatched.',
        )
      ) : stop.waiting && !error ? (
        tr('正在核对原操作的停写状态…', 'Checking the original operation…')
      ) : null}
    </section>
  );
}

import { useLayoutEffect, useRef, useState } from 'react';
import { ApiError } from '../api';
import { useI18n } from '../i18n';
import { resolveSettings, type ConsolePage } from '../navigate';
import type { ResolveAction, ResolveCommand, ResolveReceipt, ResolveTarget } from '../types';
import b from '../styles/button.module.css';
import { ResolvePanel, ResolveResult, type ResolveChoice } from './ResolvePanel';
import {
  readOriginal,
  readHandle,
  receiptMatches,
  recoveryKey,
  request,
  saveHandle,
  type ReceiptHandle,
} from './resolveRequest';
import s from './OriginalRequest.module.css';

interface Props {
  actor: string;
  target: ResolveTarget;
  returnId?: string;
  // An item that left the inbox may still have an outstanding receipt.
  kind?: ResolveAction['kind'];
  question?: string;
  navigate: (page: ConsolePage) => void;
  refresh: () => void;
  embedded?: boolean;
}

type Issue = 'denied' | 'changed' | 'rejected' | 'missing' | 'offline' | 'unconfirmed';

function allowed(detail: ResolveAction, choice: ResolveChoice) {
  if (detail.blockedBy) return false;
  switch (choice.action) {
    case 'retry_routing':
      return detail.kind === 'routing' && detail.canRetryRouting;
    case 'reverify':
      return (
        detail.kind === 'routing' &&
        (!choice.continueAfterPass || detail.canContinueAfterPass) &&
        detail.roles.some((r) => r.roleKey === choice.roleKey && r.canRetry)
      );
    default:
      return (
        detail.kind === 'dependency' &&
        !!choice.previewDigest &&
        choice.previewDigest === detail.dependency?.digest
      );
  }
}

export function ResolveSession(props: Props) {
  const storage = recoveryKey(props.actor, props.target);
  return (
    <Session
      key={JSON.stringify([storage, props.returnId, props.kind])}
      {...props}
      storage={storage}
    />
  );
}

function Session({
  storage,
  target,
  returnId,
  kind,
  question,
  navigate,
  refresh,
  embedded = false,
}: Props & { storage: string }) {
  const { tr } = useI18n();
  const [detail, setDetail] = useState<ResolveAction>();
  const [receipt, setReceipt] = useState<ResolveReceipt | null>(null);
  const [busy, setBusy] = useState(true);
  const [issue, setIssue] = useState<Issue>();
  const [checking, setChecking] = useState(false);
  const operation = useRef<ReceiptHandle | null>(null);
  const original = useRef(returnId);
  const current = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const { projectId, taskId } = target;

  function remember(handle: ReceiptHandle | null) {
    operation.current = handle;
    saveHandle(storage, handle);
  }

  // Reads and writes are serialized. A new mount starts with a read, including
  // after reconnect, and can never replay a saved write.
  async function sync(choice?: ResolveChoice) {
    if (current.current || (choice && (!detail || !kind || issue || !allowed(detail, choice))))
      return;
    clearTimeout(timer.current);
    const controller = new AbortController();
    const { signal } = controller;
    current.current = controller;
    setBusy(true);
    setChecking(false);
    setIssue(undefined);
    let result: ResolveReceipt | undefined;
    let missing = false;
    let writing = false;
    try {
      if (choice && detail) {
        const cmd: ResolveCommand = {
          ...target,
          ...choice,
          version: detail.version,
          idempotencyKey: crypto.randomUUID(),
        };
        remember({
          idempotencyKey: cmd.idempotencyKey,
          action: cmd.action,
          returnId: detail.returnId,
        });
        setReceipt(null);
        writing = true;
        try {
          result = await request<ResolveReceipt>('resolve_action_set', cmd, signal);
        } catch (error) {
          if (
            signal.aborted ||
            (error instanceof ApiError && error.status < 500 && error.status !== 408)
          )
            throw error;
          setChecking(true);
        }
        writing = false;
      }

      const handle = operation.current;
      if (handle) {
        if (original.current && original.current !== handle.returnId)
          throw new ApiError('Stale return', 409);
        original.current = handle.returnId;
        if (!result) {
          try {
            result = await request<ResolveReceipt>(
              'resolve_receipt_get',
              {
                projectId,
                taskId,
                idempotencyKey: handle.idempotencyKey,
              },
              signal,
            );
          } catch (error) {
            if (!(error instanceof ApiError && error.status === 404)) throw error;
            missing = true;
          }
        }
        if (signal.aborted) return;
        if (result) {
          if (!receiptMatches(target, handle, result)) throw new ApiError('Unrelated receipt', 409);
          remember({ ...handle, ticket: result.ticket, attemptId: result.attemptId });
          setReceipt(result);
          setChecking(false);
          if (result.continuation === 'requeued' || result.dependency !== 'none') {
            setDetail(undefined);
            if (kind) refresh();
            return;
          }
          if (result.certification === 'certifying' || result.continuation === 'pending') {
            setDetail(undefined);
            timer.current = setTimeout(() => void sync(), 2500);
            return;
          }
        }
      }
      if (!kind) {
        if (missing) setIssue('missing');
        return;
      }
      const fresh = await readOriginal(target, original.current, signal);
      if (signal.aborted) return;
      if (fresh.detail.kind !== kind) throw new ApiError('Different request type', 409);
      original.current = fresh.detail.returnId;
      setDetail(fresh.detail);
      if (missing) setIssue('missing');
    } catch (error) {
      if (signal.aborted) return;
      setDetail(undefined);
      const status = error instanceof ApiError ? error.status : 0;
      if ((writing && status >= 400 && status < 500) || [409, 410].includes(status)) remember(null);
      if (status === 401 || status === 403) {
        setReceipt(null);
        setIssue('denied');
      } else if (status === 404 || status === 409 || status === 410) {
        setIssue('changed');
      } else if (status === 400) setIssue('rejected');
      else setIssue(operation.current ? 'unconfirmed' : 'offline');
      if (kind && status >= 400 && status < 500) refresh();
    } finally {
      if (!signal.aborted) {
        setBusy(false);
        current.current = null;
      }
    }
  }

  useLayoutEffect(() => {
    operation.current = readHandle(storage);
    void sync();
    return () => {
      clearTimeout(timer.current);
      current.current?.abort();
      current.current = null;
    };
    // The parent keys a session by actor, locator, return token and active/closed state.
  }, []);

  const messages: Record<Issue, string> = {
    denied: tr(
      '权限不足或会话已失效，请重新登录或联系项目所有者。',
      'Access denied or session expired. Sign in or contact the project owner.',
    ),
    changed: tr(
      '原事项已处理、已变化或不再可见。请刷新并核对最新待办。',
      'The original item changed or closed. Refresh and check current items.',
    ),
    missing: tr(
      '尚未查到本次回执，未重新提交。请再查原操作或查看最新待办。',
      'No receipt yet. Nothing was resubmitted. Check again or review current items.',
    ),
    rejected: tr(
      '服务拒绝了这次操作。请重新核对原请求和可选操作。',
      'The service rejected this action. Recheck the original request and options.',
    ),
    unconfirmed: tr(
      '尚未确认操作结果。恢复连接后请查询原回执。',
      'Outcome unknown. Reconnect and check the original receipt.',
    ),
    offline: tr(
      '暂时无法读取原事项，请检查连接后重试。',
      'Cannot read the original item. Check the connection and try again.',
    ),
  };
  const inbox = () => navigate({ kind: 'home', focusNeeds: true });
  const terminal =
    receipt?.continuation === 'requeued' || (receipt && receipt.dependency !== 'none');
  if (!kind && !operation.current && !busy && !receipt && !issue) return null;
  if (!detail || issue)
    return (
      <>
        {receipt && <ResolveResult receipt={receipt} />}
        <div className={s.return}>
          {busy ? (
            <span role="status">
              {checking || operation.current
                ? tr('正在查询原操作回执…', 'Checking the original receipt…')
                : tr('正在核对原事项…', 'Checking the original request…')}
            </span>
          ) : (
            issue && <span role="alert">{messages[issue]}</span>
          )}
          {issue !== 'denied' &&
            (!terminal || (receipt?.dependency === 'approved' && !receipt.buildJobId)) && (
              <button className={b.secondary} disabled={busy} onClick={() => void sync()}>
                {operation.current ? tr('查询回执', 'Check receipt') : tr('重新核对', 'Recheck')}
              </button>
            )}
          {issue === 'missing' && detail && kind && !busy && (
            <button
              className={b.secondary}
              onClick={() => {
                remember(null);
                setReceipt(null);
                void sync();
              }}
            >
              {tr('重新核对后另行决定', 'Recheck before a new decision')}
            </button>
          )}
          {terminal && (
            <button className={b.secondary} onClick={() => navigate({ kind: 'running', taskId })}>
              {tr('查看任务进度', 'View progress')}
            </button>
          )}
          {kind && (
            <button className={b.ghost} onClick={inbox}>
              {tr('查看最新待办', 'View current items')}
            </button>
          )}
        </div>
      </>
    );
  return (
    <>
      {checking && (
        <p role="status">
          {tr(
            '未收到明确结果，正在查询原操作。',
            'No confirmation yet. Checking the original operation.',
          )}
        </p>
      )}
      <ResolvePanel
        key={detail.version}
        detail={detail}
        question={question}
        receipt={receipt}
        busy={busy}
        embedded={embedded}
        onRefresh={() => {
          if (receipt?.continuation === 'invalidated') {
            remember(null);
            setReceipt(null);
          }
          void sync();
        }}
        onSettings={() => navigate(resolveSettings(target, detail.returnId, 'settings'))}
        onFleet={() => navigate(resolveSettings(target, detail.returnId, 'agents'))}
        onSubmit={(choice) => void sync(choice)}
      />
    </>
  );
}

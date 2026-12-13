import { useCallback, useEffect, useRef, useState } from 'react';
import { tr } from '../i18n';
/** The three states of a write control (R13.6), plus `idle` before the first attempt. */
export type ActionState = 'idle' | 'pending' | 'ok' | 'failed';
/** A write with no result after this long is shown as failed, never as success (R13.10). */
export const ACTION_TIMEOUT_MS = 30_000;
export const TIMEOUT_REASON = '30 秒内没有收到服务的结果；按服务返回的事实显示，没有当作成功';
export function getTimeoutReason(): string {
  return tr(
    TIMEOUT_REASON,
    'No response from the service within 30s; displaying actual service state without assuming success',
  );
}
export class ActionTimeout extends Error {
  constructor() {
    super(getTimeoutReason());
  }
}
export interface Action<A extends unknown[]> {
  state: ActionState;
  /** Failure reason from the service, or the timeout reason. */
  error: string | null;
  timedOut: boolean;
  /** Starts the write unless one is already pending; resolves true on success. */
  run: (...args: A) => Promise<boolean>;
  reset: () => void;
}
/**
 * Runs one write at a time. Pending refuses a second run; no answer within `timeoutMs` turns the
 * control to failed, and a late answer to that attempt is ignored so it cannot flip the control
 * to success afterwards. Inputs live with the caller and are never cleared here.
 */
export function useAction<A extends unknown[]>(
  write: (...args: A) => Promise<unknown>,
  options: {
    timeoutMs?: number;
    onSuccess?: (...args: A) => void;
    onError?: (error: unknown, ...args: A) => void;
  } = {},
): Action<A> {
  const [state, setState] = useState<ActionState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const attempt = useRef(0);
  const busy = useRef(false);
  const latest = useRef({ write, options });
  latest.current = { write, options };
  useEffect(
    () => () => {
      attempt.current++;
    },
    [],
  );
  const run = useCallback(async (...args: A) => {
    if (busy.current) return false;
    busy.current = true;
    const mine = ++attempt.current;
    setState('pending');
    setError(null);
    setTimedOut(false);
    const { write, options } = latest.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, fail) => {
      timer = setTimeout(() => fail(new ActionTimeout()), options.timeoutMs ?? ACTION_TIMEOUT_MS);
    });
    try {
      await Promise.race([write(...args), timeout]);
      if (mine !== attempt.current) return false;
      setState('ok');
      latest.current.options.onSuccess?.(...args);
      return true;
    } catch (e) {
      if (mine !== attempt.current) return false;
      setState('failed');
      latest.current.options.onError?.(e, ...args);
      setTimedOut(e instanceof ActionTimeout);
      setError(e instanceof Error && e.message ? e.message : tr('操作失败', 'Operation failed'));
      return false;
    } finally {
      clearTimeout(timer);
      if (mine === attempt.current) busy.current = false;
    }
  }, []);
  const reset = useCallback(() => {
    attempt.current++;
    busy.current = false;
    setState('idle');
    setError(null);
    setTimedOut(false);
  }, []);
  return { state, error, timedOut, run, reset };
}

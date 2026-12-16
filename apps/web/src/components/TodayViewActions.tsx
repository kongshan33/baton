import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError } from '../api';
import { useAction } from '../hooks/useAction';
import { useI18n } from '../i18n';
import type {
  TodayViewAction,
  TodayViewChange,
  TodayViewControl,
  TodayViewReceipt,
} from '../types';
import b from '../styles/button.module.css';
import { cx } from '../cx';

interface Props {
  control: TodayViewControl;
  disabled: boolean;
  compact?: boolean;
}

export function TodayViewActions({ control, disabled, compact = true }: Props) {
  const { key, allowed, revision, laterAt, savedAt, readAt } = control;
  const action = allowed[0];
  const expected =
    key.kind === 'request'
      ? laterAt === null
        ? 'defer'
        : 'clear_defer'
      : key.kind === 'candidate'
        ? savedAt === null
          ? 'save'
          : 'restore'
        : readAt === null
          ? 'mark_read'
          : 'mark_unread';
  if (
    allowed.length !== 1 ||
    action !== expected ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  )
    return null;
  return (
    <ViewAction
      key={JSON.stringify([key, revision, action])}
      disabled={disabled}
      compact={compact}
      change={{ key, action, expectedRevision: revision }}
    />
  );
}

function ViewAction({
  disabled,
  compact,
  change,
}: {
  disabled: boolean;
  compact: boolean;
  change: TodayViewChange;
}) {
  const { tr } = useI18n();
  const client = useQueryClient();
  const [checking, setChecking] = useState(false);
  const labels: Record<TodayViewAction, string> = {
    defer: tr('稍后', 'Later'),
    clear_defer: tr('取消稍后', 'Undo later'),
    save: tr('暂存到历史', 'Save to history'),
    restore: tr('恢复待验收', 'Restore for review'),
    mark_read: tr('标为已阅', 'Mark as read'),
    mark_unread: tr('标为未读', 'Mark as unread'),
  };
  // A receipt never changes the displayed state. Even on a timeout, re-read
  // the same version and its permissions before allowing another attempt.
  function reconcile(error?: unknown) {
    setChecking(true);
    const denied = error instanceof ApiError && [401, 403, 404, 409, 410].includes(error.status);
    if (denied) void client.invalidateQueries({ queryKey: ['identity'] });
    const reload = (queryKey: unknown[]) =>
      denied
        ? client.resetQueries({ queryKey, type: 'active' })
        : client.invalidateQueries({ queryKey });
    void Promise.all([
      reload(['today', change.key.projectId]),
      reload(['needs-you']),
      reload(['task-report', change.key.taskId]),
    ]).finally(() => setChecking(false));
  }
  const write = useAction(
    async () => {
      const receipt = await api<TodayViewReceipt>('today_view_set', change);
      if (receipt?.applied !== true || receipt.revision !== change.expectedRevision + 1)
        throw Error(
          tr(
            '未能确认操作结果，请核对最新状态。',
            'Could not confirm this change. Check the current state.',
          ),
        );
    },
    { onSuccess: reconcile, onError: reconcile },
  );
  return (
    <span>
      <button
        type="button"
        className={compact ? cx(b.ghost, b.compact) : b.ghost}
        disabled={disabled || checking || write.state === 'pending' || write.state === 'ok'}
        onClick={() => void write.run()}
      >
        {checking ? tr('核对中…', 'Checking…') : labels[change.action]}
      </button>
      {write.error && <span role="alert">{write.error}</span>}
    </span>
  );
}

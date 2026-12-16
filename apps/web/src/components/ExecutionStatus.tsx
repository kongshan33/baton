import { type Locale, tr, useI18n } from '../i18n';
import type { ExecutionView } from '../types';

const actions = {
  launch: ['启动 Agent', 'Launch agent'],
  check: ['检查', 'Check'],
  fetch: ['获取远端记录', 'Fetch'],
  hooks: ['运行钩子', 'Run hooks'],
  commit: ['提交', 'Commit'],
  replay: ['重放', 'Replay'],
  sign: ['签名', 'Sign'],
  push: ['推送', 'Push'],
  sync: ['同步', 'Sync'],
} as const;

export function reviewTimeoutLabel(count: number | undefined, locale: Locale) {
  if (count == null || !Number.isInteger(count) || count < 0) return;
  return count === 0
    ? tr('审查超时', 'Review timed out', locale)
    : tr(
        `审查超时，已重试 ${count} 次`,
        `Review timed out, retried ${count} ${count === 1 ? 'time' : 'times'}`,
        locale,
      );
}

export function isExecuting(execution?: ExecutionView | null) {
  return !!execution && !(execution.state === 'stopped' && execution.stopConfirmed);
}

export function ExecutionStatus({
  execution,
  compact = false,
  className,
  foldConfirmed = false,
}: {
  execution?: ExecutionView | null;
  compact?: boolean;
  className?: string;
  foldConfirmed?: boolean;
}) {
  const { tr } = useI18n();
  if (!execution) return null;
  const running = execution.state === 'running' && !execution.stopRequested;
  if (compact && running && execution.action === 'launch') return null;
  const label = actions[execution.action];
  const status = !isExecuting(execution)
    ? tr('本次操作已确认停写', 'Stop confirmed for this operation')
    : execution.state === 'unknown'
      ? tr(
          '执行状态未知，仍保留占用，等待服务核对',
          'Execution unknown. Resources remain reserved pending reconciliation',
        )
      : execution.stopRequested || execution.state === 'stopping'
        ? tr('已请求停止，等待停写确认', 'Stop requested. Awaiting confirmation')
        : execution.state === 'pending'
          ? tr('等待启动', 'Pending')
          : execution.state === 'running'
            ? tr('执行中', 'Running')
            : tr('停写未确认', 'Stop unconfirmed');
  const ids = !compact && (
    <>
      {tr('操作', 'Operation')} <code>{execution.operationId}</code> · {tr('尝试', 'Attempt')}{' '}
      <code>{execution.attemptId}</code>
    </>
  );
  if (foldConfirmed && !isExecuting(execution)) {
    return (
      <details className={className}>
        <summary>
          <span>{tr('停写确认回执', 'Stop-confirmation receipt')}</span>
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M9 6l6 6-6 6" />
          </svg>
        </summary>
        <div>
          <div>
            {tr(label[0], label[1])} · {status}
          </div>
          <div>{ids}</div>
        </div>
      </details>
    );
  }
  return (
    <div className={className}>
      {compact && running && execution.action === 'check' ? (
        <span role="status">{tr('检查中', 'Checking')}</span>
      ) : (
        <span role="status">
          {execution.executor === 'git' ? 'Git · ' : ''}
          {tr(label[0], label[1])} ·{' '}
          {execution.state === 'unknown' &&
            execution.stopRequested &&
            tr('已请求停止 · ', 'Stop requested · ')}
          {status}
        </span>
      )}
      {!compact && (
        <details>
          <summary>{tr('执行记录', 'Execution details')}</summary>
          {ids}
        </details>
      )}
    </div>
  );
}

import { useI18n } from '../i18n';

// Read-only projection of ExecutionView (55e04e7, wired in 08fd2f9). This branch predates that
// server type. Absence of execution metadata does not grant execution actions.
export interface ExecutionSnapshot {
  operationId: string;
  attemptId: string;
  executor: 'agent' | 'check' | 'git';
  action: 'launch' | 'check' | 'fetch' | 'hooks' | 'commit' | 'replay' | 'sign' | 'push' | 'sync';
  state: 'pending' | 'running' | 'stopping' | 'unknown' | 'stopped';
  stopRequested: boolean;
  stopConfirmed: boolean;
  allowedActions: ('tasks_cancel' | 'merge_cancel')[];
}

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

export function isExecuting(execution?: ExecutionSnapshot | null) {
  return !!execution && !(execution.state === 'stopped' && execution.stopConfirmed);
}

export function ExecutionStatus({ execution }: { execution?: ExecutionSnapshot | null }) {
  const { tr } = useI18n();
  if (!execution) return null;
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
  return (
    <div>
      <span role="status">
        {execution.executor === 'git' ? 'Git · ' : ''}
        {tr(label[0], label[1])} ·{' '}
        {execution.state === 'unknown' &&
          execution.stopRequested &&
          tr('已请求停止 · ', 'Stop requested · ')}
        {status}
      </span>
      <details>
        <summary>{tr('执行记录', 'Execution details')}</summary>
        {tr('操作', 'Operation')} <code>{execution.operationId}</code> · {tr('尝试', 'Attempt')}{' '}
        <code>{execution.attemptId}</code>
      </details>
    </div>
  );
}

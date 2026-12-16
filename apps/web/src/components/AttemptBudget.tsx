import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError } from '../api';
import { useAction } from '../hooks/useAction';
import { useI18n } from '../i18n';
import type { AttemptBudgetView } from '../types';
import { ActionButton } from './ActionButton';
import { InlinePanel } from './TaskDetail';
import b from '../styles/button.module.css';
import t from './TaskDetail.module.css';

export type BudgetDetail = {
  attemptBudget?: AttemptBudgetView;
  attemptExtension?: { revision: string; remainingMs: number };
};

export function AttemptBudget({
  budget,
  draft = false,
}: {
  budget: AttemptBudgetView;
  draft?: boolean;
}) {
  const { tr } = useI18n();
  return (
    <span>
      {draft
        ? tr(`常规执行 ${budget.limit} 次`, `${budget.limit} regular attempts`)
        : tr(
            `常规执行剩余 ${budget.remaining}/${budget.limit} 次`,
            `${budget.remaining}/${budget.limit} regular attempts left`,
          )}
      {budget.separate && (
        <>
          {budget.reserved && tr('，另留 1 次修复后复审', ', plus 1 review after repair')}
          <br />
          {draft
            ? tr(
                `超时和基础设施故障单独计数，每阶段同一候选最多自动重试 ${budget.infraRetries} 次，仍计入总用时。`,
                `Timeouts and infrastructure failures count separately. Up to ${budget.infraRetries} automatic retries per phase and candidate. Time still counts.`,
              )
            : tr(
                `超时及基础设施故障 ${budget.infrastructure} 次`,
                `Timeouts and infrastructure failures: ${budget.infrastructure}`,
              )}
        </>
      )}
    </span>
  );
}

export function AttemptExtension({
  taskId,
  projectId,
  offer,
  reviewCheck = false,
}: {
  reviewCheck?: boolean;
  taskId: string;
  projectId: string;
  offer: NonNullable<BudgetDetail['attemptExtension']>;
}) {
  const client = useQueryClient();
  const { tr } = useI18n();
  const [confirm, setConfirm] = useState(false);
  const [checked, setChecked] = useState(false);
  const refresh = () => {
    for (const queryKey of [
      ['task-detail', taskId, projectId],
      ['task-report', taskId, projectId],
      ['today', projectId],
      ['needs-you'],
    ])
      void client.invalidateQueries({ queryKey });
  };
  const action = useAction(
    async () => {
      try {
        const result = await api<{ taskId: string; status: string }>('task_attempt_extend', {
          taskId,
          revision: offer.revision,
        });
        if (result?.taskId !== taskId || result.status !== 'QUEUED') throw new Error();
      } catch (e) {
        if (e instanceof ApiError && [401, 403, 409, 410].includes(e.status))
          throw new Error(
            tr(
              '权限或任务条件已变化，请刷新后核对。',
              'Access or task conditions changed. Refresh and check again.',
            ),
          );
        throw new Error(
          tr('无法确认是否排队，请刷新任务。', 'Could not confirm queueing. Refresh the task.'),
        );
      }
    },
    { onSuccess: refresh, onError: refresh },
  );
  const minutes = Math.floor(offer.remainingMs / 60000);
  if (action.state === 'ok')
    return (
      <p role="status">{tr('已追加 1 次，任务已排队。', 'One attempt added. Task queued.')}</p>
    );
  if (!confirm)
    return (
      <button type="button" className={b.primary} onClick={() => setConfirm(true)}>
        {reviewCheck
          ? tr('核对追加条件', 'Review extra attempt')
          : tr('追加执行次数', 'Add an attempt')}
      </button>
    );
  const body = (
    <>
      {reviewCheck && <strong>{tr('只追加 1 次执行', 'Add one attempt only')}</strong>}
      <p>
        {tr(
          '追加 1 次，从当前阶段继续，可能消耗模型用量。',
          'Add one attempt and continue this phase. Model usage may apply.',
        )}{' '}
        {minutes
          ? tr(
              `总时限不变，剩余约 ${minutes} 分钟。`,
              `The time limit stays the same. About ${minutes} min left.`,
            )
          : tr(
              '总时限不变，剩余不足 1 分钟。',
              'The time limit stays the same. Less than 1 min left.',
            )}
      </p>
      {reviewCheck && (
        <label className={t.checkLine}>
          <input
            type="checkbox"
            checked={checked}
            disabled={action.state === 'pending'}
            onChange={(event) => setChecked(event.target.checked)}
          />
          {tr('同意追加本次执行', 'Approve one additional attempt')}
        </label>
      )}
      <div className={reviewCheck ? t.actions : undefined}>
        <ActionButton
          type="button"
          disabled={reviewCheck && !checked}
          state={action.state}
          error={action.error}
          timedOut={action.timedOut}
          onClick={() => (!reviewCheck || checked) && void action.run()}
        >
          {tr('确认追加 1 次并继续', 'Confirm and continue with 1 more attempt')}
        </ActionButton>
        <button
          type="button"
          className={b.secondary}
          disabled={action.state === 'pending'}
          onClick={() => {
            action.reset();
            setChecked(false);
            setConfirm(false);
          }}
        >
          {tr('取消', 'Cancel')}
        </button>
      </div>
    </>
  );
  return reviewCheck ? (
    <InlinePanel
      disabled={action.state === 'pending'}
      onClose={() => {
        action.reset();
        setChecked(false);
        setConfirm(false);
      }}
    >
      {body}
    </InlinePanel>
  ) : (
    <div>{body}</div>
  );
}

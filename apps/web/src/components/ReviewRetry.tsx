import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError } from '../api';
import { useAction } from '../hooks/useAction';
import { useI18n } from '../i18n';
import { ActionButton } from './ActionButton';
import { ErrorLine } from './Message';
import { InlinePanel } from './TaskDetail';
import s from './ReportView.module.css';
import t from './TaskDetail.module.css';
import b from '../styles/button.module.css';

export interface ReviewRetryOffer {
  revision: string;
  limitMs: number;
}

// Keep the receipt on the task screen even when a live update removes the offer.
export function useReviewRetry(taskId: string, projectId: string) {
  const client = useQueryClient();
  const { tr } = useI18n();
  const [submitted, setSubmitted] = useState<string>();
  const [confirmRevision, setConfirmRevision] = useState<string>();
  function refresh() {
    for (const queryKey of [
      ['task-detail', taskId, projectId],
      ['task-report', taskId, projectId],
      ['today', projectId],
      ['needs-you'],
    ])
      void client.invalidateQueries({ queryKey });
  }
  const action = useAction(
    async (revision: string) => {
      setSubmitted(revision);
      try {
        const receipt = await api<{ taskId: string; status: 'QUEUED' }>('task_review_retry', {
          taskId,
          revision,
        });
        if (receipt?.taskId !== taskId || receipt.status !== 'QUEUED') throw new Error();
      } catch (error) {
        if (error instanceof ApiError && [401, 403, 409, 410].includes(error.status))
          throw new Error(
            tr(
              '审查条件或权限已变化，请核对最新任务。',
              'Review conditions or permissions changed. Check the latest task details.',
            ),
          );
        throw new Error(
          tr(
            '无法确认是否已排队，请刷新任务查看进度。',
            'Could not confirm queueing. Refresh the task to check progress.',
          ),
        );
      }
    },
    { onSuccess: refresh, onError: refresh },
  );

  function control(offer?: ReviewRetryOffer, confirm = false) {
    if (!offer?.revision || !Number.isFinite(offer.limitMs) || offer.limitMs <= 0)
      return action.error ? <ErrorLine text={action.error} /> : null;
    const { revision, limitMs } = offer;
    const minutes = limitMs / 60_000;
    const limit = Number.isInteger(minutes)
      ? tr(`${minutes} 分钟`, `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`)
      : tr(`${limitMs / 1000} 秒`, `${limitMs / 1000} ${limitMs === 1000 ? 'second' : 'seconds'}`);
    const state = action.state === 'pending' || revision === submitted ? action.state : 'idle';
    if (confirm && confirmRevision !== revision) {
      return (
        <button
          type="button"
          className={b.primary}
          disabled={state !== 'idle'}
          onClick={() => setConfirmRevision(revision)}
        >
          {tr('重新审查', 'Retry review')}
        </button>
      );
    }
    const inner = (
      <>
        {confirm && <strong>{tr('在原候选上重新审查', 'Retry review on this candidate')}</strong>}
        <p className={s.retryNote}>
          {tr(
            `保留现有改动，复用仍有效的检查结果。本次审查最多 ${limit}，受剩余总预算限制。`,
            `Keep existing changes and reuse valid check results. This review can take up to ${limit}, subject to the remaining task budget.`,
          )}
        </p>
        {confirm && (
          <p>{tr('重新审查可能消耗模型用量。', 'Retrying review may consume model quota.')}</p>
        )}
        <div className={t.actions}>
          <ActionButton
            type="button"
            variant="primary"
            state={state}
            disabled={state !== 'idle'}
            pendingLabel={tr('正在提交审查', 'Requesting review')}
            okLabel={tr('已排队', 'Queued')}
            error={action.error}
            onClick={() => void action.run(revision)}
          >
            {confirm ? tr('确认重新排队', 'Confirm retry') : tr('重新审查', 'Retry review')}
          </ActionButton>
          {confirm && (
            <button
              type="button"
              className={b.secondary}
              disabled={state === 'pending'}
              onClick={() => setConfirmRevision(undefined)}
            >
              {tr('取消', 'Cancel')}
            </button>
          )}
        </div>
      </>
    );
    return confirm ? (
      <InlinePanel disabled={state === 'pending'} onClose={() => setConfirmRevision(undefined)}>
        {inner}
      </InlinePanel>
    ) : (
      <div className={s.retryBox}>{inner}</div>
    );
  }
  return { control, queued: action.state === 'ok' };
}

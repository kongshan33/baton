import { useState } from 'react';
import { api, ApiError } from '../api';
import { useAction } from '../hooks/useAction';
import { useI18n } from '../i18n';
import { stateLabel, taskUrl } from '../model';
import f from '../styles/form.module.css';
import type { ReviewSplitView, Task } from '../types';
import { ActionButton } from './ActionButton';
import s from './RunningView.module.css';

interface Props {
  task: Task;
  view: ReviewSplitView;
  canConfirm: boolean;
  answered: boolean;
  refresh: () => Promise<unknown>;
  onResolved: () => void;
  embedded?: boolean;
}

export function ReviewSplit({
  task,
  view,
  canConfirm,
  answered,
  refresh,
  onResolved,
  embedded = false,
}: Props) {
  const { tr } = useI18n();
  const [count, setCount] = useState(2);
  const [groups, setGroups] = useState(() => task.acceptance.map((_, i) => (i < 2 ? i + 1 : 0)));
  const { limits, requestId, revision, children } = view;
  const confirm = useAction(
    async () => {
      try {
        await api('task_review_split', {
          projectId: task.projectId,
          taskId: task.id,
          requestId,
          revision,
          groups,
        });
      } catch (error) {
        if (error instanceof ApiError && error.status === 409)
          throw new Error(
            tr('方案已变化，请核对最新内容。', 'The plan changed. Check the latest details.'),
          );
        throw error;
      }
    },
    {
      onSuccess: () => {
        onResolved();
        void refresh();
      },
      onError: () => void refresh(),
    },
  );
  if (children)
    return (
      <section className={s.card} aria-label={tr('关联任务', 'Linked tasks')}>
        <strong role="status">
          {tr('原任务已暂停，改动已保留', 'Original task paused. Changes preserved.')}
        </strong>
        <p className={s.needQuestion}>
          {tr(
            '打开关联任务，分别核对进度或确认启动。',
            'Open a linked task to check its progress or confirm its start.',
          )}
        </p>
        {children.map((child) => (
          <a key={child.id} className={s.splitRow} href={taskUrl(task.projectId, child)}>
            <span>{child.title}</span>
            <span className={s.tag}>{stateLabel(child.status)}</span>
          </a>
        ))}
      </section>
    );

  const reasons = {
    owner: tr(
      '请由项目所有者在本机控制台核对拆分方案。',
      'The project owner can review the plan in the local console.',
    ),
    busy: tr(
      '请先处理其他待办、核对策略并等待停写确认，再刷新。',
      'Resolve other requests, check the policy and wait for execution to stop, then refresh.',
    ),
    protected: tr(
      '这项任务有单独绑定的审查或交付要求。请通过「修改契约」缩小范围，保留这些要求。',
      'This task has protected requirements. Revise the contract to narrow its scope while preserving them.',
    ),
    conditions: tr(
      '请通过「修改契约」补充至少两条可独立交付的验收条件。',
      'Revise the contract to include at least two independently deliverable criteria.',
    ),
  };
  const destinations = Array.from({ length: count }, (_, i) => i + 1);
  const missing = destinations.find((n) => !groups.includes(n));
  const locked = confirm.state === 'pending' || confirm.state === 'ok';
  const kib = limits.bytes / 1024;
  return (
    <section className={s.needCard} aria-label={tr('拆分方案', 'Split plan')}>
      {!embedded && (
        <div className={s.needHead}>
          <strong>{tr('改动超出审查上限', 'Change exceeds the review limit')}</strong>
        </div>
      )}
      <p>
        {answered &&
          tr('已收到你的回复，尚未创建草稿。', 'Your reply was saved. No drafts created yet. ')}
        {tr(
          `每份改动最多增删 ${limits.lines} 行，补丁不超过 ${kib} KiB。`,
          `Each change is limited to ${limits.lines} changed lines and a ${kib} KiB patch.`,
        )}
      </p>
      {!canConfirm || !revision ? (
        <p>{reasons[canConfirm ? (view.reason ?? 'busy') : 'owner']}</p>
      ) : (
        <>
          <label className={s.splitRow}>
            <strong>{tr('按需求分组', 'Group requirements')}</strong>
            <select
              className={f.control}
              aria-label={tr('拆分数量', 'Number of drafts')}
              disabled={locked}
              value={count}
              onChange={(e) => {
                const next = Number(e.target.value);
                const plan = groups.map((n) => (n > next ? 0 : n));
                for (let n = count + 1; n <= next; n++) {
                  const index = plan.indexOf(0);
                  if (index !== -1) plan[index] = n;
                }
                setGroups(plan);
                setCount(next);
                confirm.reset();
              }}
            >
              {Array.from({ length: Math.min(20, task.acceptance.length) - 1 }, (_, i) => (
                <option key={i} value={i + 2}>
                  {tr(`${i + 2} 份草稿`, `${i + 2} drafts`)}
                </option>
              ))}
            </select>
          </label>
          {task.acceptance.map((criterion, i) => (
            <label key={i} className={s.splitRow}>
              <span>{criterion}</span>
              <select
                className={f.control}
                disabled={locked}
                value={groups[i]}
                onChange={(e) => {
                  setGroups(groups.map((n, k) => (k === i ? Number(e.target.value) : n)));
                  confirm.reset();
                }}
              >
                {destinations.map((n) => (
                  <option key={n} value={n}>
                    {tr(`第 ${n} 份`, `Draft ${n}`)}
                  </option>
                ))}
                <option value={0}>{tr('共用', 'Shared')}</option>
              </select>
            </label>
          ))}
          <p>
            {tr(
              '共用条件适用于每份草稿。确认后原任务暂停，改动保留在原工作区。草稿不复制补丁，需分别核对和启动。',
              'Shared criteria apply to every draft. The original task pauses with its changes preserved. Drafts start without the patch and require individual confirmation.',
            )}
          </p>
          <ActionButton
            type="button"
            unavailable={
              missing
                ? tr(
                    `请为第 ${missing} 份分配独立需求。`,
                    `Assign a requirement to draft ${missing}.`,
                  )
                : null
            }
            state={confirm.state}
            timedOut={confirm.timedOut}
            error={confirm.error}
            disabled={locked}
            onClick={() => void confirm.run()}
            pendingLabel={tr('正在创建草稿…', 'Creating drafts…')}
            okLabel={tr('已创建，正在刷新…', 'Created. Refreshing…')}
          >
            {tr(`确认拆分为 ${count} 份草稿`, `Confirm split into ${count} drafts`)}
          </ActionButton>
        </>
      )}
    </section>
  );
}

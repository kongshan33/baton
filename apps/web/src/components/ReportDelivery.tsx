import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api';
import { useAction } from '../hooks/useAction';
import { useI18n } from '../i18n';
import type {
  MergeRecoveryAction,
  MergeRecoveryReply,
  MergeRecoveryRequest,
  ReportDecisionView,
} from '../types';
import type { ReportViewProps } from './ReportView';
import { useMergeQueue } from './deliveryStatus';
import {
  blockGuidance,
  blockReason,
  permitsRecovery,
  pushLabel,
  receiptSummary,
  syncLabel,
  validRecovery,
} from './mergeRecovery';
import {
  DetailBranch,
  DetailCode,
  DetailCopy,
  DetailSection,
  DetailStatus,
  InlinePanel,
  TaskFocus,
  type DetailIconName,
} from './TaskDetail';
import { formatTaskTime } from './TaskJournal';
import b from '../styles/button.module.css';
import d from './TaskDetail.module.css';

type Translate = ReturnType<typeof useI18n>['tr'];
function stateText(state: string, tr: Translate) {
  const states: Record<string, string> = {
    merged: tr('已合并', 'Merged'),
    queued: tr('排队中', 'Queued'),
    merging: tr('合并中', 'Merging'),
    verifying: tr('复验中', 'Verifying'),
    rebasing: tr('重放中', 'Replaying'),
    replaying: tr('重放中', 'Replaying'),
    pushing: tr('推送中', 'Pushing'),
    waiting_clean_worktree: tr('等待清理工作区', 'Waiting for a clean worktree'),
    signing_wait: tr('等待签名', 'Waiting for signature'),
    message_wait: tr('等待修改提交说明', 'Waiting for a commit message'),
    conflict: tr('合并冲突', 'Conflict'),
    failed: tr('合并失败', 'Merge failed'),
    reverted: tr('已撤销', 'Reverted'),
    cancelled: tr('已移出', 'Withdrawn'),
  };
  return states[state] ?? state;
}

// Queue grants never come from the completion report. Match the pinned result and
// the queue's own recovery binding before offering any operation on the entry.
export function useReportEntry(
  projectId: string,
  decision: ReportDecisionView | undefined,
  live: boolean,
) {
  const enqueued = decision?.disposition.enqueued;
  const enabled = live && !!enqueued && !!decision?.locator.candidateId;
  const query = useMergeQueue(projectId, enabled);
  const data = enabled && !query.error && query.isFetchedAfterMount ? query.data : undefined;
  const row = data && [...data.queue, ...data.merged].find((row) => row.id === enqueued?.entryId);
  const entry =
    row &&
    decision &&
    row.taskId === decision.locator.taskId &&
    row.candidateId === decision.locator.candidateId &&
    row.specVersion === decision.locator.specVersion &&
    validRecovery(row, projectId)
      ? row
      : undefined;
  const index = entry && data ? data.queue.indexOf(entry) : -1;
  return {
    entry,
    receipt: entry?.recovery?.receipt ?? decision?.disposition.delivery,
    state: entry?.state ?? enqueued?.state,
    stale: !!row && !entry,
    position: index < 0 ? undefined : (entry?.position ?? index + 1),
    checking: query.isFetching,
    recheck: () => void query.refetch({ cancelRefetch: false }),
  };
}
interface Props extends Pick<ReportViewProps, 'onOpenMergeQueue' | 'onOpenTask'> {
  decision: ReportDecisionView;
  current: ReturnType<typeof useReportEntry>;
}

export function ReportReceipts({
  decision,
  current,
  onOpenMergeQueue,
  onOpenTask,
  full = false,
  onEvidence,
}: Props & { full?: boolean; onEvidence?: () => void }) {
  const { tr } = useI18n();
  const { accepted, enqueued, returned } = decision.disposition;
  const { receipt, entry, state, stale } = current;
  const { revision, remoteName, localSync, push } = receipt ?? {};
  const target = receipt?.targetRef ?? decision.destination.targetRef;
  const blocked = entry?.recovery?.block;
  const unknown = tr('未确认', 'Unconfirmed');
  const details = (
    <>
      <div>
        <dt>{tr('目标分支', 'Target branch')}</dt>
        <dd>
          <DetailBranch name={target} fallback={tr('未配置', 'Not configured')} copyable />
        </dd>
      </div>
      <div>
        <dt>{tr('本次候选', 'Candidate')}</dt>
        <dd>
          <span className={d.copyGroup}>
            <DetailCode>{decision.locator.candidateId ?? unknown}</DetailCode>
            {decision.locator.candidateId && (
              <DetailCopy
                value={decision.locator.candidateId}
                label={tr('候选编号', 'candidate ID')}
              />
            )}
          </span>
        </dd>
      </div>
      {accepted && (
        <div>
          <dt>{tr('接受事件', 'Acceptance')}</dt>
          <dd>
            <DetailCode>{accepted.eventId}</DetailCode>{' '}
            {accepted.at != null && formatTaskTime(accepted.at)}
          </dd>
        </div>
      )}
      {enqueued && (
        <div>
          <dt>{tr('队列条目', 'Queue entry')}</dt>
          <dd>
            <span className={d.copyGroup}>
              <DetailCode>{enqueued.entryId}</DetailCode>
              <DetailCopy value={enqueued.entryId} label={tr('队列条目编号', 'queue entry ID')} />
              {enqueued.at != null && formatTaskTime(enqueued.at)}
            </span>
          </dd>
        </div>
      )}
      {returned && (
        <div>
          <dt>{tr('修复任务', 'Follow-up task')}</dt>
          <dd>
            <DetailCode>{returned.taskId}</DetailCode>{' '}
            {returned.at != null && formatTaskTime(returned.at)}
          </dd>
        </div>
      )}
      {revision && (
        <div>
          <dt>{tr('提交', 'Commit')}</dt>
          <dd>
            <span className={d.copyGroup}>
              <DetailCode>{revision}</DetailCode>
              <DetailCopy value={revision} label={tr('提交哈希', 'commit hash')} />
            </span>
          </dd>
        </div>
      )}
      {entry?.recovery && (
        <>
          <div>
            <dt>{tr('条目版本', 'Entry version')}</dt>
            <dd>
              <DetailCode>{entry.recovery.binding.entryVersion}</DetailCode>
            </dd>
          </div>
          {entry.recovery.binding.generation != null && (
            <div>
              <dt>{tr('阻塞代次', 'Block generation')}</dt>
              <dd>{entry.recovery.binding.generation}</dd>
            </div>
          )}
          {entry.recovery.binding.operationId && (
            <div>
              <dt>{tr('原操作', 'Original operation')}</dt>
              <dd>
                <DetailCode>{entry.recovery.binding.operationId}</DetailCode>
              </dd>
            </div>
          )}
        </>
      )}
      {entry?.pushError && (
        <div>
          <dt>{tr('推送记录', 'Push record')}</dt>
          <dd>{entry.pushError}</dd>
        </div>
      )}
    </>
  );
  return (
    <section aria-label={tr('本次处置记录', 'Result disposition')}>
      <DetailSection
        title={
          returned
            ? tr('本版处理结果', 'Disposition')
            : full
              ? tr('验收、入队与交付', 'Acceptance, queue and delivery')
              : tr('交付回执', 'Delivery receipt')
        }
      >
        {stale && (
          <p role="status">
            {tr(
              '原条目已变化，以下为报告中的回执。',
              'The entry changed. These are the receipts on the report.',
            )}
          </p>
        )}
        <dl className={d.dataList}>
          <div>
            <dt>{tr('人工验收', 'Manual acceptance')}</dt>
            <dd>
              <DetailStatus tone={accepted ? 'ok' : 'sub'}>
                {accepted ? tr('已接受', 'Accepted') : tr('无确认回执', 'No acceptance receipt')}
              </DetailStatus>
            </dd>
          </div>
          {returned ? (
            <div>
              <dt>{tr('本版候选', 'Candidate')}</dt>
              <dd>
                <DetailStatus tone="warn">{tr('已退回修复', 'Returned for rework')}</DetailStatus>
              </dd>
            </div>
          ) : (
            <>
              <div>
                <dt>{tr('合并队列', 'Queue')}</dt>
                <dd>
                  {enqueued && state ? (
                    <span data-testid="report-enqueued-banner">
                      <DetailStatus tone={blocked ? 'warn' : state === 'merged' ? 'ok' : 'info'}>
                        {blocked
                          ? tr('已阻塞', 'Blocked')
                          : tr('已入队', 'Enqueued') + ' · ' + stateText(state, tr)}
                      </DetailStatus>
                    </span>
                  ) : (
                    tr('无入队回执', 'No queue receipt')
                  )}
                </dd>
              </div>
              <div>
                <dt>{tr('本地目标', 'Local target')}</dt>
                <dd>
                  <DetailStatus
                    tone={localSync === 'synced' ? 'ok' : localSync === 'pending' ? 'warn' : 'sub'}
                  >
                    {syncLabel(localSync ?? null)}
                  </DetailStatus>{' '}
                  {revision && localSync === 'synced' && (
                    <DetailCode>{revision.slice(0, 8)}</DetailCode>
                  )}
                </dd>
              </div>
              <div>
                <dt>
                  {tr('远端', 'Remote')} {remoteName}
                </dt>
                <dd>
                  <DetailStatus
                    tone={
                      push === 'failed'
                        ? 'bad'
                        : push === 'pushed'
                          ? 'ok'
                          : push === 'unknown'
                            ? 'warn'
                            : push === 'pushing'
                              ? 'run'
                              : 'sub'
                    }
                  >
                    {pushLabel(push ?? null)}
                  </DetailStatus>
                </dd>
              </div>
            </>
          )}
          {full && details}
        </dl>
        <div className={d.actions}>
          {!full && onEvidence && (
            <button type="button" className={d.link} onClick={onEvidence}>
              {tr('查看条目和提交', 'Entry and commit details')}
            </button>
          )}
          {enqueued && onOpenMergeQueue && (
            <button
              type="button"
              className={d.link}
              onClick={() => onOpenMergeQueue(enqueued.entryId)}
            >
              {tr('查看合并条目', 'View merge entry')}
            </button>
          )}
          {returned && onOpenTask && (
            <button type="button" className={d.link} onClick={() => onOpenTask(returned.taskId)}>
              {tr('查看修复任务', 'View follow-up')}
            </button>
          )}
        </div>
      </DetailSection>
    </section>
  );
}

export function ReportDeliveryFocus({
  decision,
  current,
  canWrite,
  onEvidence,
  onDenied,
}: Props & { canWrite: boolean; onEvidence: () => void; onDenied: () => void }) {
  const { tr } = useI18n();
  const client = useQueryClient();
  const [panel, setPanel] = useState<MergeRecoveryAction>();
  const [checked, setChecked] = useState(false);
  const { entry, receipt, state, position, checking, recheck, stale } = current;
  const { push, localSync, revision } = receipt ?? {};
  const recovery = entry?.recovery;
  const block = recovery?.block;
  const permitted = (name: MergeRecoveryAction) =>
    canWrite &&
    !decision.disposition.returned &&
    !!entry &&
    !!recovery &&
    permitsRecovery(entry, name);
  const refresh = () => {
    recheck();
    for (const queryKey of [
      ['needs-you'],
      ['today', decision.locator.projectId],
      ['delivery-history', decision.locator.projectId],
      ['task-detail', decision.locator.taskId],
    ]) {
      void client.invalidateQueries({ queryKey });
    }
  };
  const write = useAction(
    async (request: MergeRecoveryRequest) => {
      const reply = await api<MergeRecoveryReply>('merge_recover', request);
      if (reply?.entryId !== request.entryId || reply.accepted !== true)
        throw Error(tr('本次操作尚未确认', 'Operation not confirmed'));
    },
    {
      onSuccess: refresh,
      onError(error) {
        if (error instanceof ApiError && [401, 403].includes(error.status)) {
          onDenied();
          void client.invalidateQueries({ queryKey: ['identity'] });
          return;
        }
        refresh();
      },
    },
  );
  const actions = (['recheck', 'retry_push', 'sync_local', 'withdraw'] as const).filter(permitted);
  const labels: Record<MergeRecoveryAction, string> = {
    recheck: tr('重新检查', 'Recheck'),
    retry_push: tr('重试推送', 'Retry push'),
    sync_local: tr('核对并同步', 'Check and sync'),
    withdraw: tr('移出队列', 'Withdraw'),
  };
  const confirmation: Record<MergeRecoveryAction, [string, string, string]> = {
    recheck: [
      tr('核对原目标分支', 'Check the original target'),
      tr(
        '条件恢复且授权有效时，继续原队列条目。',
        'Resume the same entry only if its prerequisites and access are valid.',
      ),
      tr('重新检查原目标', 'Recheck original target'),
    ],
    withdraw: [
      tr('移出这项合并？', 'Withdraw this merge?'),
      tr(
        '停止本次合并，保留候选。移出后不会自行入队。',
        'Keep the candidate and stop this merge. It will not rejoin automatically.',
      ),
      tr('确认移出', 'Confirm withdrawal'),
    ],
    retry_push: [
      tr('仅重试原提交', 'Retry the original commit'),
      tr(
        '核对引用后仅向原远端推送一次，不会强制推送。',
        'Check refs and retry the same commit once, without force.',
      ),
      tr('确认重试推送', 'Confirm push retry'),
    ],
    sync_local: [
      tr('本地快进同步', 'Fast-forward local target'),
      tr(
        '若本地仍有改动或分支分叉，将停止并保留现场。',
        'Stop on local changes or divergent branches and preserve the workspace.',
      ),
      tr('尝试快进同步', 'Try fast-forward'),
    ],
  };
  const returned = decision.disposition.returned;
  const summary = recovery && receiptSummary(recovery, actions.includes('retry_push'));
  let icon: DetailIconName = 'wait';
  let title = state ? stateText(state, tr) : tr('正在核对交付结果', 'Checking delivery');
  let body = tr(
    '请在队列条目中核对目标、状态和操作记录。',
    'Open the entry to check its target and history.',
  );
  if (returned) {
    icon = 'edit';
    title = tr('已退回修复，此版不能再入队', 'Returned for rework');
    body = tr(
      '已保留本版报告。新改动需要重新验证和验收。',
      'This report is preserved. Changes require new checks and acceptance.',
    );
  } else if (stale) {
    icon = 'warn';
    title = tr('原条目已变化', 'Queue entry changed');
  } else if (state === 'reverted' || entry?.revertedByTaskId) {
    icon = 'warn';
    title = tr('本次合并已撤销', 'Merge reverted');
  } else if (block) {
    icon = 'warn';
    title = blockReason(block);
    body = blockGuidance(block);
  } else if (
    push === 'unknown' ||
    push === 'failed' ||
    push === 'pushing' ||
    localSync === 'pending'
  ) {
    icon = push === 'failed' ? 'bad' : push === 'pushing' ? 'run' : 'warn';
    title =
      summary?.label ??
      (push === 'pushed' && localSync === 'pending'
        ? tr('远端已收到提交，本地还未同步', 'Remote updated, local sync pending')
        : pushLabel(push ?? null));
    body =
      summary?.detail ??
      tr(
        '请核对原操作回执，避免重复提交。',
        'Check the original receipt before taking further action.',
      );
  } else if (state === 'queued') {
    title = position
      ? tr(`已加入合并队列，排在第 ${position} 位`, `In queue at position ${position}`)
      : tr('已加入合并队列', 'Enqueued');
    body = tr(
      '轮到本任务时，会在目标分支上重放并重新检查。',
      'The change will be replayed and checked against the target when its turn comes.',
    );
  } else if (state === 'merged') {
    icon = 'ok';
    title =
      localSync === 'synced' && push === 'pushed'
        ? tr('本地和远端均已更新', 'Local and remote updated')
        : localSync === 'synced' && push === 'not_pushed'
          ? tr('已合并到本地，未推送', 'Merged locally, not pushed')
          : tr('已合并', 'Merged');
    body =
      summary?.detail ??
      tr('本地和远端分别以实际回执为准。', 'Check the separate local and remote receipts.');
  } else if (state === 'failed' || state === 'conflict') {
    icon = 'bad';
  } else if (
    state &&
    ['merging', 'rebasing', 'verifying', 'replaying', 'pushing'].includes(state)
  ) {
    icon = 'run';
    body = tr('请等待本次操作的结果。', 'Waiting for the operation to finish.');
  }
  const active = panel && actions.includes(panel) && write.state === 'idle' ? panel : undefined;
  function submit(name: MergeRecoveryAction) {
    if (
      !permitted(name) ||
      !recovery ||
      checking ||
      write.state !== 'idle' ||
      (name === 'sync_local' && !checked)
    )
      return;
    const { projectId, entryId, entryVersion, generation, operationId } = recovery.binding;
    void write.run({ projectId, entryId, entryVersion, generation, operationId, action: name });
  }
  return (
    <TaskFocus
      icon={icon}
      title={<span data-testid="report-l0">{title}</span>}
      body={body}
      actions={
        !active && (
          <>
            {write.state === 'idle' &&
              actions.map((name) => (
                <button
                  type="button"
                  key={name}
                  className={name === 'withdraw' ? b.secondary : b.primary}
                  disabled={checking}
                  onClick={() => {
                    setChecked(false);
                    setPanel(name);
                  }}
                >
                  {labels[name]}
                </button>
              ))}
            {entry && push === 'unknown' && (
              <button type="button" className={b.secondary} disabled={checking} onClick={recheck}>
                {tr('核对远端结果', 'Check remote result')}
              </button>
            )}
            {!actions.length && push !== 'unknown' && (
              <button type="button" className={b.secondary} onClick={onEvidence}>
                {returned
                  ? tr('查看处理记录', 'Review disposition')
                  : tr('查看交付回执', 'Delivery receipt')}
              </button>
            )}
          </>
        )
      }
    >
      {active && (
        <InlinePanel
          disabled={checking || write.state !== 'idle'}
          onClose={() => setPanel(undefined)}
        >
          <strong>{confirmation[active][0]}</strong>
          <p>{confirmation[active][1]}</p>
          <p>
            {receipt?.remoteName} <DetailCode>{receipt?.targetRef}</DetailCode>{' '}
            {revision && <DetailCode>{revision}</DetailCode>}
          </p>
          {active === 'sync_local' && (
            <label className={d.checkLine}>
              <input
                type="checkbox"
                checked={checked}
                onChange={(event) => setChecked(event.target.checked)}
              />
              {tr('已处理本地改动', 'Local changes resolved')}
            </label>
          )}
          <div className={d.actions}>
            <button
              type="button"
              className={b.primary}
              disabled={checking || (active === 'sync_local' && !checked)}
              onClick={() => submit(active)}
            >
              {confirmation[active][2]}
            </button>
            <button type="button" className={b.secondary} onClick={() => setPanel(undefined)}>
              {tr('取消', 'Cancel')}
            </button>
          </div>
        </InlinePanel>
      )}
      {write.state !== 'idle' && (
        <p role="status">
          {write.state === 'pending'
            ? tr('正在提交…', 'Submitting…')
            : write.state === 'ok'
              ? tr('请求已受理，请核对队列最新结果。', 'Request received. Check the latest entry.')
              : tr(
                  '结果尚未确认，正在核对原条目。',
                  'Outcome unconfirmed. Checking the original entry.',
                )}
        </p>
      )}
    </TaskFocus>
  );
}

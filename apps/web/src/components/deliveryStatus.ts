import { useQuery } from '@tanstack/react-query';
import { isExecuting } from './ExecutionStatus';
import {
  blockGuidance,
  blockReason,
  matchesBlock,
  receiptSummary,
  unknownPush,
  validRecovery,
} from './mergeRecovery';
import { api } from '../api';
import { tr } from '../i18n';
import type { NeedsYouItem } from '../types';
import type { TasksListResponse } from './AllTasksView';
import type { MergeQueueData, MergeQueueEntry } from './MergeQueueView';

// The queue window is not a complete history. Only a matching task row can
// establish that a completed task has never been merged.
async function taskHistory(projectId: string, taskId: string, signal: AbortSignal) {
  let cursor: string | null = null;
  do {
    const page: TasksListResponse = await api(
      'tasks_list',
      {
        projectId,
        statusFilter: 'done',
        limit: 100,
        ...(cursor ? { cursor } : {}),
      },
      signal,
    );
    const row = page.rows.find((r) => r.taskId === taskId);
    if (row) return row;
    cursor = page.nextCursor;
  } while (cursor);
  return null;
}

export function needEntryId(item: NeedsYouItem) {
  const params = new URLSearchParams(item.link.split('?')[1] ?? '');
  return params.get('view') === 'merge' && params.get('project') === item.projectId
    ? params.get('entry')
    : null;
}

export function entryNeedsSync(entry: MergeQueueEntry, needs?: NeedsYouItem[] | null) {
  if (entry.recovery) return entry.recovery.receipt?.localSync === 'pending';
  return needs?.some(
    (item) =>
      item.taskId === entry.taskId &&
      item.kind === 'local_sync_pending' &&
      needEntryId(item) === entry.id,
  );
}

export function useMergeQueue(projectId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['merge-queue', projectId],
    queryFn: ({ signal }) => api<MergeQueueData>('merge_queue_list', { projectId }, signal),
    enabled,
    refetchInterval: (q) => {
      const view = q.state.data;
      if (!view) return false;
      const entries = [...view.queue, ...view.merged];
      if (
        entries.some(
          (entry) =>
            isExecuting(entry.execution) ||
            (entry.recovery
              ? entry.recovery.receipt?.push === 'pushing'
              : entry.pushStatus === 'pushing'),
        )
      )
        return 2000;
      // A target, repository identity or checkout can change without a task event.
      return entries.some(
        (entry) =>
          unknownPush(entry) ||
          (entry.recovery &&
            (entry.state === 'queued' || entry.recovery.receipt?.localSync === 'pending')),
      )
        ? 5000
        : false;
    },
  });
}

interface TaskDelivery {
  label: string;
  detail?: string;
  entryId?: string;
  execution?: MergeQueueEntry['execution'];
  unmerged?: boolean;
  fromRecovery?: boolean;
}

export function useTaskDelivery(
  projectId: string,
  taskId: string,
  completed: boolean,
  needs?: NeedsYouItem[] | null,
): TaskDelivery | null {
  const queue = useMergeQueue(projectId, completed);
  const view = completed && !queue.error ? queue.data : undefined;
  const need = needs?.find(
    (n) =>
      n.projectId === projectId &&
      n.taskId === taskId &&
      (n.kind === 'merge_blocked' || needEntryId(n)),
  );
  const target = need && needEntryId(need);
  const matches = (row: MergeQueueEntry) => row.taskId === taskId && (!target || row.id === target);
  const active = view?.queue.find(matches);
  const merged = view?.merged.find(matches);
  const history = useQuery({
    queryKey: ['delivery-history', projectId, taskId],
    queryFn: ({ signal }) => taskHistory(projectId, taskId, signal),
    enabled: !!view && !active && !merged && !need,
  });
  const row = history.error ? null : history.data;
  if (!completed) return null;
  if (!view && need?.kind === 'merge_blocked')
    return {
      label: queue.error
        ? tr('合并状态未知', 'Merge status unknown')
        : tr('正在核对合并记录', 'Checking merge history'),
    };
  const entry = active ?? merged;
  if (
    (need?.kind === 'merge_blocked' && (!active || !matchesBlock(active, need))) ||
    (entry?.recovery && !validRecovery(entry, projectId))
  )
    return {
      label: tr('合并事项待核对', 'Check merge item'),
      detail: tr(
        '原条目已变化，请查看最新待办。',
        'The original entry changed. Check current items.',
      ),
    };
  if (entry?.recovery && entry.state !== 'reverted' && !entry.revertedByTaskId) {
    const { block, receipt } = entry.recovery;
    const link = { entryId: entry.id, execution: entry.execution, fromRecovery: true };
    if (block)
      return {
        ...link,
        label: tr('合并受阻', 'Merge blocked'),
        detail: [blockReason(block), receipt.targetRef, blockGuidance(block)].join(' · '),
      };
    if (!active || (receipt.push && receipt.push !== 'not_pushed')) {
      const { label, detail } = receiptSummary(entry.recovery);
      return {
        ...link,
        label,
        detail: [receipt.push === 'failed' && entry.pushError, detail].filter(Boolean).join(' · '),
      };
    }
  }
  if (
    need &&
    ((!active && !merged) ||
      (need.kind === 'push_failed' && merged?.pushStatus !== 'failed') ||
      (need.kind === 'local_sync_pending' && !merged))
  )
    return {
      label: tr('合并事项待核对', 'Check merge item'),
      entryId: target || undefined,
      detail: tr(
        '待办与队列记录尚未对齐，请刷新。',
        'Item and queue do not match yet. Refresh to check.',
      ),
    };
  if (merged) {
    const entryId = merged.id;
    if (merged.state === 'reverted' || merged.revertedByTaskId)
      return { label: tr('已撤销', 'Reverted'), entryId };
    if (unknownPush(merged))
      return {
        label: tr('推送结果未知', 'Push outcome unknown'),
        entryId,
        execution: merged.execution,
        detail: tr(
          '等待服务核对原推送记录，请勿重复推送。',
          'Awaiting reconciliation. Do not push again.',
        ),
      };
    if (merged.pushStatus === 'failed')
      return {
        label: tr('已合并 · 推送失败', 'Merged · Push failed'),
        execution: merged.execution,
        entryId,
        detail: [
          merged.pushError,
          tr(
            '本地提交已保留，请到队列核对远端。',
            'Local commit retained. Check the remote in the queue.',
          ),
        ]
          .filter(Boolean)
          .join(' · '),
      };
    if (entryNeedsSync(merged, needs))
      return {
        label: tr('本地待同步', 'Local sync pending'),
        execution: merged.execution,
        entryId,
        detail:
          merged.pushStatus === 'pushed'
            ? tr(
                '远端已收到提交，请核对本地工作区。',
                'Already pushed. Check your local workspace.',
              )
            : tr('请到队列核对本地同步状态。', 'Check local sync in the queue.'),
      };
    if (merged.pushStatus === 'pushed')
      return {
        label: tr('已合并 · 已推送', 'Merged · Pushed'),
        entryId,
        execution: merged.execution,
        detail:
          needs === null
            ? tr(
                '本地同步状态尚待核对，请刷新待办。',
                'Local sync status is unavailable. Refresh current items.',
              )
            : undefined,
      };
    if (merged.pushStatus === 'pushing')
      return {
        label: tr('已合并 · 推送中', 'Merged · Pushing'),
        entryId,
        execution: merged.execution,
      };
    return {
      label:
        merged.pushStatus === 'unpushed'
          ? tr('本地已合并 · 未推送', 'Merged locally · Unpushed')
          : tr('本地已合并', 'Merged locally'),
      entryId,
      execution: merged.execution,
    };
  }
  if (active)
    return {
      label: tr('已入队', 'In merge queue'),
      entryId: active.id,
      execution: active.execution,
      detail: tr('请在队列查看当前进度和等待原因。', 'Check progress and blockers in the queue.'),
    };
  if (!view || history.error || !row) {
    if (queue.isLoading || history.isLoading)
      return { label: tr('正在核对合并记录', 'Checking merge history') };
    return {
      label: tr('合并状态未知', 'Merge status unknown'),
      detail: tr(
        '未取得本任务的合并记录，请刷新后核对。',
        'Merge history unavailable for this task. Refresh to check.',
      ),
    };
  }
  if (row.reverted) return { label: tr('已撤销', 'Reverted') };
  if (row.merged)
    return {
      label: tr('已合并 · 推送状态未知', 'Merged · Push unknown'),
      detail: tr('请核对较早的合并记录。', 'Review older merges.'),
    };
  return row.merged === false
    ? { unmerged: true, label: tr('完成未合并', 'Completed · Not merged') }
    : { label: tr('合并状态未知', 'Merge status unknown') };
}

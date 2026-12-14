import { tr } from '../i18n';
import type {
  MergeBlock,
  MergeDeliveryReceipt,
  MergeQueueEntry,
  MergeRecoveryAction,
  MergeRecoveryBinding,
  MergeRecoveryView,
  NeedsYouItem,
} from '../types';
import { isExecuting } from './ExecutionStatus';

export function blockReason(block: MergeBlock) {
  switch (block.reason) {
    case 'target_missing':
      return tr(`找不到目标分支 ${block.targetRef}`, `Target branch ${block.targetRef} is missing`);
    case 'identity_missing':
      return tr('本仓库缺少 Git 提交身份', 'Git commit identity missing in this repository');
    default:
      return tr('无法核实合并条件', 'Merge prerequisites could not be verified');
  }
}

export function blockGuidance(block: MergeBlock) {
  switch (block.reason) {
    case 'target_missing':
      return tr(
        '请在仓库中恢复原目标分支。Baton 不会改用其他分支。',
        'Restore the original target in the repository. Baton will not switch branches.',
      );
    case 'identity_missing':
      return tr(
        '请在当前仓库核对并补齐 user.name 和 user.email。Baton 不会修改 Git 配置。',
        'Check user.name and user.email in this repository. Baton will not change your Git configuration.',
      );
    default:
      return tr(
        '请确认仓库可访问，等待重新核实。当前无法确定目标和提交身份是否可用。',
        'Check repository access. The target and commit identity still need verification.',
      );
  }
}

export function mergeNoticeText(item: NeedsYouItem) {
  const block = item.mergeBlock;
  if (item.kind !== 'merge_blocked' || !block) return item.summary;
  return [
    blockReason(block),
    block.reason !== 'target_missing' && block.targetRef,
    tr('队首暂停，后续合并等待', 'Queue paused at this entry'),
    blockGuidance(block),
  ]
    .filter(Boolean)
    .join(' · ');
}

function mergeLink(item: NeedsYouItem) {
  if (!item.link.startsWith('/?')) return null;
  const params = new URLSearchParams(item.link.slice(2));
  if (
    ['project', 'view', 'entry'].some((name) => params.getAll(name).length !== 1) ||
    params.get('view') !== 'merge' ||
    params.get('project') !== item.projectId
  )
    return null;
  return params;
}

export function validBlockNotice(item: NeedsYouItem) {
  const block = item.mergeBlock;
  const params = mergeLink(item);
  if (!block || !item.taskId || !params) return false;
  return (
    item.kind === 'merge_blocked' &&
    item.createdAt === block.firstSeen &&
    item.itemId === `merge:${block.entryId}:${block.generation}` &&
    params.get('entry') === block.entryId &&
    params.getAll('itemId').length === 1 &&
    params.getAll('generation').length === 1 &&
    params.get('itemId') === item.itemId &&
    params.get('generation') === String(block.generation)
  );
}

// A link identifies the open item. The queue supplies the task, current version and grants.
export function matchesBlock(entry: MergeQueueEntry, item: NeedsYouItem) {
  const block = entry.recovery?.block;
  const origin = item.mergeBlock;
  return (
    !!block &&
    !!origin &&
    validBlockNotice(item) &&
    validRecovery(entry, item.projectId) &&
    !['merged', 'reverted', 'cancelled', 'failed'].includes(entry.state) &&
    entry.taskId === item.taskId &&
    entry.id === origin.entryId &&
    block.generation === origin.generation &&
    block.reason === origin.reason &&
    block.firstSeen === origin.firstSeen &&
    block.expectedHead === origin.expectedHead &&
    block.targetRef === origin.targetRef &&
    block.operationId === origin.operationId
  );
}

export function matchesMergeNotice(entry: MergeQueueEntry, item: NeedsYouItem, projectId: string) {
  if (item.projectId !== projectId || !item.taskId || entry.taskId !== item.taskId) return false;
  if (item.kind === 'merge_blocked') return matchesBlock(entry, item);
  const params = mergeLink(item);
  if (!params || params.get('entry') !== entry.id || params.has('generation')) return false;
  if (entry.recovery && (!validRecovery(entry, projectId) || entry.recovery.block)) return false;
  if (entry.state === 'reverted' || entry.revertedByTaskId) return false;
  if (item.kind === 'push_unknown') return unknownPush(entry);
  if (item.kind === 'push_failed')
    return (
      !unknownPush(entry) &&
      (entry.recovery ? entry.recovery.receipt.push : entry.pushStatus) === 'failed'
    );
  if (item.kind === 'local_sync_pending')
    return entry.recovery
      ? entry.recovery.receipt.localSync === 'pending'
      : entry.state === 'merged';
  return entry.state === item.kind;
}

// Older projections encoded a missing remote receipt as a push error.
export function unknownPush(entry: MergeQueueEntry) {
  if (entry.recovery) return entry.recovery.receipt?.push === 'unknown';
  return missingPushProof(entry.pushError);
}

function missingPushProof(reason?: string) {
  return ['unconfirmed', 'awaiting_remote_proof', 'unknown', 'timeout', 'network'].includes(
    reason ?? '',
  );
}

export function sameRecovery(a: MergeRecoveryBinding, b?: MergeRecoveryBinding) {
  return (
    !!b &&
    a.projectId === b.projectId &&
    a.entryId === b.entryId &&
    a.entryVersion === b.entryVersion &&
    a.generation === b.generation &&
    a.operationId === b.operationId
  );
}

export function validRecovery(entry: MergeQueueEntry, projectId: string) {
  const view = entry.recovery;
  if (!view?.binding || !view.receipt || !Array.isArray(view.allowedActions)) return false;
  const { binding, block, receipt } = view;
  return (
    binding.projectId === projectId &&
    binding.entryId === entry.id &&
    typeof binding.entryVersion === 'string' &&
    binding.entryVersion.length > 0 &&
    (binding.operationId === null ||
      (typeof binding.operationId === 'string' && !!binding.operationId)) &&
    !!receipt.targetRef &&
    (!entry.targetBranch || entry.targetBranch === receipt.targetRef) &&
    (!entry.remoteName || entry.remoteName === receipt.remoteName) &&
    (!entry.commitHash || !receipt.revision || entry.commitHash === receipt.revision) &&
    (!missingPushProof(entry.pushError) || receipt.push === 'unknown') &&
    (block === null
      ? binding.generation === null
      : !!block &&
        block.entryId === entry.id &&
        block.targetRef === receipt.targetRef &&
        // The block preserves its first observation. The binding identifies the latest operation.
        block.generation === binding.generation &&
        Number.isSafeInteger(block.generation) &&
        block.generation > 0)
  );
}

// Only narrow explicit grants. Never infer them from a legacy push status or canCancel.
export function permitsRecovery(entry: MergeQueueEntry, action: MergeRecoveryAction) {
  const view = entry.recovery;
  if (
    !view?.allowedActions.includes(action) ||
    isExecuting(entry.execution) ||
    entry.cancelDisabledReason === 'stop_requested' ||
    entry.revertedByTaskId
  )
    return false;
  const { block, receipt } = view;
  if (entry.execution && entry.execution.operationId !== view.binding.operationId) return false;
  if (action === 'withdraw' || action === 'recheck') {
    return (
      (entry.state === 'queued' ||
        (!!block && ['verifying', 'rebasing', 'signing_wait'].includes(entry.state))) &&
      !receipt.revision &&
      !receipt.localSync &&
      (receipt.push === null || receipt.push === 'not_pushed') &&
      (action === 'withdraw'
        ? !!block || (entry.canCancel !== false && !entry.cancelDisabledReason)
        : !!block)
    );
  }
  if (block || entry.state !== 'merged' || !receipt.revision || !receipt.remoteName) return false;
  return action === 'sync_local'
    ? receipt.push === 'pushed' && receipt.localSync === 'pending'
    : action === 'retry_push' && receipt.push === 'failed' && receipt.localSync !== 'pending';
}

export function pushLabel(push: MergeDeliveryReceipt['push']) {
  switch (push) {
    case 'pushed':
      return tr('远端已收到提交', 'Remote received the commit');
    case 'failed':
      return tr('推送失败', 'Push failed');
    case 'unknown':
      return tr('推送结果未知', 'Push outcome unknown');
    case 'pushing':
      return tr('推送中', 'Pushing');
    case 'not_pushed':
      return tr('未推送', 'Not pushed');
    default:
      return tr('无推送回执', 'No push receipt');
  }
}

export function syncLabel(local: MergeDeliveryReceipt['localSync']) {
  return local === 'pending'
    ? tr('本地待同步', 'Local sync pending')
    : local === 'synced'
      ? tr('本地已同步', 'Local branch synced')
      : tr('无本地同步回执', 'No local sync receipt');
}

export function receiptSummary(
  view: MergeRecoveryView,
  retry = view.allowedActions.includes('retry_push'),
) {
  const { push, localSync, targetRef } = view.receipt;
  if (push === 'unknown')
    return {
      label: pushLabel(push),
      detail: tr(
        '正在核对原推送记录。结果明确前不会再次推送。',
        'Reconciling the original push. No retry until the outcome is known.',
      ),
    };
  if (push === 'failed')
    return {
      label:
        localSync === 'synced'
          ? tr('本地已合并 · 推送失败', 'Merged locally · Push failed')
          : tr('推送失败', 'Push failed'),
      detail: retry
        ? tr(
            '远端拒绝推送。原合并提交已保留。解决问题后只向原远端重试该提交，不会强制推送。',
            'The remote rejected the push. The merge commit is preserved. Resolve the cause before retrying that commit on the same remote. No force push.',
          )
        : tr('请核对推送记录，当前不能重试。', 'Review the push record. A retry is unavailable.'),
    };
  if (push === 'pushed' && localSync === 'pending')
    return {
      label: tr('远端已收到提交 · 本地待同步', 'Remote received the commit · Local sync pending'),
      detail: tr(
        '请先检查本地改动。只核对本地分支、索引和文件，无法安全快进时保留现场，无需再次推送。',
        'Check local changes first. Only the local branch, index and files are checked. If fast-forward is unsafe, your files stay in place. No further push.',
      ),
    };
  if (push === 'pushed' && localSync === 'synced')
    return {
      label: tr(`已合并并推送到 ${targetRef}`, `Merged and pushed to ${targetRef}`),
      detail: tr(
        '本地已同步。后续 CI 与交付质量需另行核对。',
        'Local branch synced. Subsequent CI and delivery quality require separate evidence.',
      ),
    };
  return {
    label:
      push === 'not_pushed' && localSync === 'synced'
        ? tr('本地已合并 · 未推送', 'Merged locally · Unpushed')
        : pushLabel(push),
    detail: syncLabel(localSync),
  };
}

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import { useAction } from '../hooks/useAction';
import { MergeRecoveryPanel } from './MergeRecoveryPanel';
import {
  matchesBlock,
  matchesMergeNotice,
  permitsRecovery,
  sameRecovery,
  unknownPush,
  validRecovery,
} from './mergeRecovery';
import { ExecutionStatus, isExecuting } from './ExecutionStatus';
import { entryNeedsSync, useMergeQueue } from './deliveryStatus';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import type {
  ExecutionView,
  MergeCancellationView,
  ProjectView,
  NeedsYouItem,
  MergeRecoveryAction,
  MergeRecoveryReply,
  MergeRecoveryRequest,
  MergeRecoveryView,
  ReportActions,
  ReportLocator,
} from '../types';
import { Mascot } from './Mascot';
import { ErrorLine } from './Message';
import a from '../styles/alert.module.css';
import b from '../styles/button.module.css';
import s from './MergeQueueView.module.css';
import { CloseIcon } from './CloseIcon';
import d from './Dialog.module.css';
import { closeOnBackdropClick } from './dialogUtils';
import { Empty } from './Empty';
import f from '../styles/form.module.css';
import p from '../styles/page.module.css';
import { PageHeader } from './PageHeader';
import { Skeleton } from './Skeleton';
import { SubpageTopline } from './TaskDetail';

export type MergeEntryState =
  | 'queued'
  | 'rebasing'
  | 'verifying'
  | 'merging'
  | 'waiting_clean_worktree'
  | 'signing_wait'
  | 'message_wait'
  | 'pushing'
  | 'conflict'
  | 'merged'
  | 'reverted'
  | 'failed';

export interface MergeWorktreeBlockReason {
  kind: 'dirty_tracked' | 'path_collision' | 'in_progress_operation';
  paths?: string[];
  operations?: string[];
}

export interface MergePolicyRecheck {
  status: 'passed' | 'mismatch' | 'pending' | 'failed';
  policyHash?: string;
  expectedPolicyHash?: string;
  reason?: string;
}

export interface MergeBatonTrailers {
  taskId: string;
  policyHash: string;
  gatesPassed: string[];
  reviewedBy: string;
  treeHash: string;
  evidenceDigest: string;
}

export interface MergeQueueEntry extends Partial<MergeCancellationView> {
  recovery?: MergeRecoveryView;
  candidateId?: string;
  specVersion?: number;
  execution?: ExecutionView | null;
  id: string;
  taskId: string;
  title: string;
  state: MergeEntryState;
  position?: number;
  targetBranch?: string;
  suggestedBranch?: string;
  files?: string[];
  previewStatus?: 'clean' | 'conflict_risk';
  previewNote?: string;
  /** `waiting_clean_worktree` details. */
  worktreePath?: string;
  blockingReasons?: MergeWorktreeBlockReason[];
  blockingReasonText?: string;
  /** `signing_wait` details. */
  signingReason?: string;
  /** `message_wait` details. */
  commitMessage?: string;
  messageHookError?: string;
  /** `conflict` details. */
  conflictFiles?: string[];
  conflictTaskId?: string;
  /** Sequential mission link: merging this entry unlocks `nextMissionTaskTitle`. */
  nextMissionTaskTitle?: string;
  /** Merge/push/revert metadata (for merged or pushing entries). */
  mergedAt?: string;
  commitHash?: string;
  signingStatus?: 'signed' | 'unsigned' | 'failed';
  pushStatus?: 'pushed' | 'unpushed' | 'pushing' | 'failed';
  pushError?: string;
  remoteName?: string;
  redirectedBranch?: string | null;
  revertedByTaskId?: string | null;
  revertOfTaskIds?: string[];
  overlappingLaterMerges?: { title: string; files: string[] }[];
  /** v0.8 fields (Task 37.4). */
  policyRecheck?: MergePolicyRecheck;
  trailers?: MergeBatonTrailers | null;
}

export interface MergeEnqueueRejection {
  taskId: string;
  taskTitle: string;
  reason: string;
}

export interface MergeQueueData {
  targetBranch: string;
  queue: MergeQueueEntry[];
  merged: MergeQueueEntry[];
  missionPrompt?: { currentTitle: string; nextTitle: string } | null;
  enqueueRejections?: MergeEnqueueRejection[];
}

export interface MergeQueueViewProps {
  project: ProjectView;
  entryId?: string;
  originTaskId?: string | null;
  originItem?: NeedsYouItem;
  needs?: NeedsYouItem[] | null;
  canWrite?: boolean;
  /** Optional pre-loaded queue data; when omitted, fetches via `merge_queue_list`. */
  data?: MergeQueueData | null;
  onBack?: () => void;
  backText?: string;
  backLabel?: string;
  onOpenTask?: (taskId: string) => void;
  onOpenReport?: (locator: ReportLocator) => void;
  onOpenOlderMerges?: () => void;
}

const STATE_LABEL: Record<
  MergeEntryState,
  { text: string; en: string; tone: 'neutral' | 'info' | 'ok' | 'warn' | 'bad' }
> = {
  queued: { text: '排队', en: 'Queued', tone: 'neutral' },
  rebasing: { text: '重放中', en: 'Rebasing', tone: 'info' },
  verifying: { text: '检查中', en: 'Verifying', tone: 'info' },
  merging: { text: '签名提交', en: 'Signing & committing', tone: 'info' },
  pushing: { text: '推送中', en: 'Pushing', tone: 'info' },
  waiting_clean_worktree: {
    text: '等待工作目录干净',
    en: 'Waiting for clean worktree',
    tone: 'warn',
  },
  signing_wait: { text: '等待签名解锁', en: 'Waiting for signing unlock', tone: 'warn' },
  message_wait: { text: '等待提交说明', en: 'Waiting for commit message', tone: 'warn' },
  conflict: { text: '冲突', en: 'Conflict', tone: 'bad' },
  merged: { text: '已合并', en: 'Merged', tone: 'ok' },
  reverted: { text: '已撤销', en: 'Reverted', tone: 'neutral' },
  failed: { text: '失败', en: 'Failed', tone: 'bad' },
};

const ACTIVE_STAGES: MergeEntryState[] = ['rebasing', 'verifying', 'merging', 'pushing'];
const STAGE_LABELS: readonly [string, string][] = [
  ['重放', 'Rebase'],
  ['检查', 'Verify'],
  ['签名提交', 'Sign & commit'],
  ['推送', 'Push'],
];

function formatTrailers(t: MergeBatonTrailers): string {
  return [
    `Baton-Task: ${t.taskId}`,
    `Baton-Policy-Hash: ${t.policyHash}`,
    `Baton-Gates-Passed: ${t.gatesPassed.join(',')}`,
    `Baton-Reviewed-By: ${t.reviewedBy}`,
    `Baton-Tree-Hash: ${t.treeHash}`,
    `Baton-Evidence-Digest: ${t.evidenceDigest}`,
  ].join('\n');
}

function renderPolicyRecheck(
  recheck: MergePolicyRecheck | undefined,
  tr: (zh: string, en: string) => string,
) {
  if (!recheck) return null;
  const label =
    recheck.status === 'passed'
      ? tr('策略复核通过', 'Policy check passed')
      : recheck.status === 'mismatch'
        ? tr('策略哈希不一致', 'Policy hash mismatch')
        : recheck.status === 'failed'
          ? tr('策略复核失败', 'Policy check failed')
          : tr('策略复核中', 'Checking policy');
  const chipClass =
    recheck.status === 'passed' ? s.chipOk : recheck.status === 'pending' ? s.chipInfo : s.chipBad;
  return (
    <div className={s.policyLine} data-testid="merge-policy-recheck">
      <span className={cx(s.chip, chipClass)}>{label}</span>
      {recheck.policyHash && <code>{recheck.policyHash.slice(0, 12)}</code>}
      {recheck.reason && <span className={s.warnLine}>{recheck.reason}</span>}
    </div>
  );
}

function renderTrailers(
  trailers: MergeBatonTrailers | null | undefined,
  tr: (zh: string, en: string) => string,
  defaultOpen = false,
) {
  if (!trailers) return null;
  return (
    <details className={s.trailerDetails} open={defaultOpen} data-testid="merge-trailers">
      <summary>{tr('Baton-* Trailer 凭证（6 项）', 'Baton-* trailers (6)')}</summary>
      <pre className={s.trailerPre}>{formatTrailers(trailers)}</pre>
    </details>
  );
}

// Only the focused entry needs report evidence. Never infer acceptance from
// queue membership or link a later candidate for the same task.
function useEntryReport(projectId: string, entry?: MergeQueueEntry) {
  return useQuery({
    queryKey: [
      'task-report',
      'queue',
      projectId,
      entry?.taskId,
      entry?.id,
      entry?.candidateId,
      entry?.specVersion,
      entry?.recovery?.binding?.entryVersion,
    ],
    enabled: !!entry?.candidateId && entry.specVersion != null,
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (!entry) return null;
      const result = await api<Partial<ReportActions> & { taskId: string }>(
        'task_report_get',
        { taskId: entry.taskId },
        signal,
      );
      const decision = result.decision;
      if (!decision)
        return result.taskId === entry.taskId &&
          result.candidateId === entry.candidateId &&
          result.specVersion === entry.specVersion
          ? ('history' as const)
          : null;
      const { locator, disposition } = decision;
      if (
        !locator ||
        locator.projectId !== projectId ||
        result.taskId !== entry.taskId ||
        locator.taskId !== entry.taskId ||
        locator.candidateId !== entry.candidateId ||
        locator.specVersion !== entry.specVersion ||
        locator.specVersion !== result.specVersion ||
        locator.candidateId !== result.candidateId ||
        !/^[0-9a-f]{64}$/.test(locator.reportVersion) ||
        locator.reportVersion !== result.reportVersion ||
        !/^[0-9a-f]{64}$/.test(locator.resultVersion) ||
        disposition?.enqueued?.entryId !== entry.id
      )
        return null;
      return { locator, accepted: disposition.accepted, enqueued: disposition.enqueued };
    },
  });
}

function ConfirmRemoval({
  entry,
  busy,
  active,
  onConfirm,
}: {
  entry: MergeQueueEntry;
  busy: boolean;
  active: boolean;
  onConfirm: () => void;
}) {
  const { tr } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  return (
    <>
      <button
        type="button"
        className={b.ghostCompact}
        disabled={busy}
        onClick={() => dialog.current?.showModal()}
      >
        {active ? tr('请求取消', 'Request cancellation') : tr('移出队列', 'Remove from queue')}
      </button>
      <dialog
        ref={dialog}
        className={cx(f.surface, d.dialog)}
        aria-labelledby={heading}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        onClick={(e) => {
          if (!busy) closeOnBackdropClick(e, () => dialog.current?.close());
        }}
      >
        <div className={s.dialogHead}>
          <h2 className={d.heading} id={heading}>
            {tr('移出本条合并？', 'Remove this merge?')}
          </h2>
          <button
            type="button"
            className={b.icon}
            aria-label={tr('关闭', 'Close')}
            disabled={busy}
            onClick={() => dialog.current?.close()}
          >
            <CloseIcon />
          </button>
        </div>
        <p>
          {entry.title} · <code>{entry.id}</code>
        </p>
        <p>
          {tr(
            '提交请求后仍需核对停写。移出后，有效候选会回到「等你验收」，再次入队需要重新确认。',
            'Wait for stop confirmation. Removed candidates return to review if still valid and need a new enqueue decision.',
          )}
        </p>
        <div className={s.actions}>
          <button type="button" className={b.ghost} onClick={() => dialog.current?.close()}>
            {tr('取消', 'Cancel')}
          </button>
          <button
            type="button"
            className={b.primary}
            disabled={busy}
            onClick={() => {
              dialog.current?.close();
              onConfirm();
            }}
          >
            {tr('确认移出', 'Confirm removal')}
          </button>
        </div>
      </dialog>
    </>
  );
}

function RevertMergeDialog({
  entry,
  busy,
  onConfirm,
  onClose,
}: {
  entry: MergeQueueEntry;
  busy: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { tr } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelBtn = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el) return;
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!el.open) el.showModal();
    cancelBtn.current?.focus({ preventScroll: true });
    return () => {
      if (el.open) el.close();
      if (prev?.isConnected) prev.focus({ preventScroll: true });
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      className={cx(f.surface, d.dialog, s.revertDialog)}
      aria-label={tr('撤销合并确认', 'Confirm revert merge')}
      data-testid={`revert-confirm-${entry.id}`}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
      onClick={(e) => {
        if (!busy) closeOnBackdropClick(e, onClose);
      }}
    >
      <div className={s.dialogHead}>
        <h2 className={d.heading}>{tr('撤销这次合并？', 'Revert this merge?')}</h2>
        <button
          type="button"
          className={b.icon}
          aria-label={tr('关闭', 'Close')}
          disabled={busy}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      {(entry.commitHash || entry.files?.length) && (
        <p className={s.revertSummary}>
          {entry.commitHash && (
            <>
              {tr('合并提交 ', 'Merge commit ')}
              <code>{entry.commitHash}</code>
            </>
          )}
          {entry.files?.length
            ? tr(
                `${entry.commitHash ? '，' : ''}将撤销 ${entry.files.length} 个文件：`,
                `${entry.commitHash ? ', ' : ''}reverting ${entry.files.length} ${entry.files.length === 1 ? 'file' : 'files'}:`,
              )
            : ''}
        </p>
      )}
      {entry.files && entry.files.length > 0 && (
        <ul className={s.revertFiles}>
          {entry.files.map((file) => (
            <li key={file}>
              <code>{file}</code>
            </li>
          ))}
        </ul>
      )}
      {entry.overlappingLaterMerges && entry.overlappingLaterMerges.length > 0 ? (
        <p className={cx(a.callout, a.warn, s.revertCallout)}>
          {tr(
            `之后合并的${entry.overlappingLaterMerges.map((x) => `「${x.title}」`).join('、')}也改动了重叠文件，撤销任务将在生成候选前停下来由你决定。`,
            `Later ${entry.overlappingLaterMerges.length === 1 ? 'merge' : 'merges'} ${entry.overlappingLaterMerges.map((x) => `"${x.title}"`).join(', ')} also touched overlapping files. The revert task will pause for your decision before generating a candidate.`,
          )}
        </p>
      ) : (
        <p className={s.revertClean}>
          <span className={cx(a.badge, a.badgeDone)}>
            {tr('之后的合并没有改动这些文件', 'No later merges touched these files')}
          </span>
        </p>
      )}
      <p className={cx(a.callout, a.warn, s.revertCallout)}>
        {tr(
          '外部副作用（已发送的通知、已发布的包、已发出的网络请求）不会随撤销回滚。',
          'External side effects (sent notifications, published packages, outbound requests) are not rolled back by a revert.',
        )}
      </p>
      <div className={s.actions}>
        <button
          ref={cancelBtn}
          type="button"
          className={b.secondaryCompact}
          disabled={busy}
          onClick={onClose}
        >
          {tr('不撤销', 'Cancel')}
        </button>
        <button type="button" className={b.dangerCompact} disabled={busy} onClick={onConfirm}>
          {tr('创建撤销任务', 'Create revert task')}
        </button>
      </div>
    </dialog>
  );
}

export function MergeQueueView({
  project,
  data: initialData,
  entryId,
  originTaskId,
  originItem,
  needs,
  canWrite: sessionCanWrite = false,
  onBack,
  backText,
  backLabel,
  onOpenTask,
  onOpenReport,
  onOpenOlderMerges,
}: MergeQueueViewProps) {
  const { tr } = useI18n();
  const client = useQueryClient();
  const queueQuery = useMergeQueue(project.id, initialData === undefined);

  const data =
    initialData !== undefined
      ? initialData
      : queueQuery.error || !queueQuery.isFetchedAfterMount
        ? null
        : (queueQuery.data ?? null);
  const target =
    entryId && data && [...data.queue, ...data.merged].find((entry) => entry.id === entryId);
  const hasTarget =
    !!target &&
    (!originTaskId || originTaskId === target.taskId) &&
    (!originItem || matchesMergeNotice(target, originItem, project.id));
  const targeted = !!(entryId || originTaskId || originItem);
  const report = useEntryReport(
    project.id,
    onOpenReport && hasTarget && target && validRecovery(target, project.id) ? target : undefined,
  );
  const lostReport =
    report.error instanceof ApiError && [401, 403, 404, 409, 410].includes(report.error.status);
  const resolved = !report.error && report.isFetchedAfterMount ? report.data : null;
  const facts = resolved === 'history' ? null : resolved;
  const canWrite =
    sessionCanWrite &&
    (!targeted || hasTarget) &&
    !lostReport &&
    !(report.isFetching && !report.isFetchedAfterMount);
  useEffect(() => {
    if (hasTarget) document.getElementById('merge-' + entryId)?.focus();
  }, [entryId, hasTarget]);
  const targetBranch =
    data?.targetBranch ?? project.targetBranch ?? tr('目标未知', 'Target unknown');

  const [stopReceipts, setStopReceipts] = useState<Record<string, boolean>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<Record<string, string | null>>({});
  const [actionFeedback, setActionFeedback] = useState<Record<string, string | null>>({});

  // Branch redirect editor state keyed by entryId
  const [branchEditorId, setBranchEditorId] = useState<string | null>(null);
  const [branchInput, setBranchInput] = useState('');

  // Commit message editor state for `message_wait` keyed by entryId
  const [messageEditorId, setMessageEditorId] = useState<string | null>(null);
  const [messageDraft, setMessageDraft] = useState('');

  // Revert confirmation state keyed by merged entryId
  const [revertConfirmId, setRevertConfirmId] = useState<string | null>(null);

  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ['merge-queue', project.id] }),
      client.invalidateQueries({ queryKey: ['today', project.id] }),
      client.invalidateQueries({ queryKey: ['needs-you'] }),
      client.invalidateQueries({ queryKey: ['delivery-history', project.id] }),
      client.invalidateQueries({ queryKey: ['task-report'] }),
    ]);

  const [deniedProject, setDeniedProject] = useState<string>();
  // Only a live attempt may trigger readback. Never replay a timed-out write.
  const readBack = () => void refresh().finally(() => setBusyId(null));
  const recovery = useAction(
    async (request: MergeRecoveryRequest) => {
      try {
        const reply = await api<MergeRecoveryReply>('merge_recover', request);
        if (reply?.entryId === request.entryId && reply.accepted === true) return;
      } catch (error) {
        if (error instanceof ApiError && [401, 403, 404, 409, 410].includes(error.status)) {
          throw new ApiError(
            tr(
              '条目或权限已变化，请核对最新记录。',
              'Entry or access changed. Review the latest record.',
            ),
            error.status,
          );
        }
      }
      throw new Error(
        tr('未确认受理，正在核对原条目。', 'Request unconfirmed. Checking the original entry.'),
      );
    },
    {
      onSuccess: readBack,
      // A late refusal after timeout or navigation cannot invalidate the new session.
      onError(error, request) {
        if (error instanceof ApiError && [401, 403].includes(error.status)) {
          setDeniedProject(request.projectId);
          void client.invalidateQueries({ queryKey: ['identity'] });
        }
        readBack();
      },
    },
  );
  const [attempted, setAttempted] = useState<MergeRecoveryRequest | null>(null);

  function recover(entry: MergeQueueEntry, action: MergeRecoveryAction) {
    if (
      busyId ||
      !canWrite ||
      !entry.recovery ||
      !validRecovery(entry, project.id) ||
      !permitsRecovery(entry, action)
    )
      return;
    // Explicitly whitelist the binding. Never echo the remote, target, or push options.
    const { projectId, entryId, entryVersion, generation, operationId } = entry.recovery.binding;
    const request = { projectId, entryId, entryVersion, generation, operationId, action };
    setAttempted(request);
    setBusyId(entry.id);
    void recovery.run(request);
  }

  async function runEntryAction(entryId: string, fn: () => Promise<unknown>, successMsg?: string) {
    if (!canWrite || busyId) return;
    setActionFeedback((prev) => ({ ...prev, [entryId]: null }));
    setBusyId(entryId);
    setActionError((prev) => ({ ...prev, [entryId]: null }));
    try {
      await fn();
      if (successMsg) setActionFeedback((prev) => ({ ...prev, [entryId]: successMsg }));
      await refresh();
    } catch (e) {
      const stale = e instanceof ApiError && [401, 403, 404, 409].includes(e.status);
      if (stale && [401, 403].includes(e.status))
        void client.invalidateQueries({ queryKey: ['identity'] });
      const msg = stale
        ? tr('条目或权限已变化，请刷新后核对。', 'Entry or access changed. Refresh to review.')
        : e instanceof Error
          ? e.message
          : tr('操作失败', 'Action failed');
      setActionError((prev) => ({ ...prev, [entryId]: msg }));
      await refresh();
    } finally {
      setBusyId(null);
    }
  }

  function push(entry: MergeQueueEntry) {
    if (entry.recovery || entry.state !== 'merged' || entry.revertedByTaskId || unknownPush(entry))
      return;
    return runEntryAction(entry.id, async () => {
      const result = await api<{ id: string; pushStatus?: string; pushError?: string }>(
        'merge_process_next',
        { entryId: entry.id, autoPush: true },
      );
      // Only the refreshed queue can confirm delivery for this entry.
      if (
        result.id === entry.id &&
        (result.pushStatus === 'pushing' || result.pushStatus === 'pushed')
      )
        return;
      throw new Error(
        result.id === entry.id && result.pushStatus === 'failed'
          ? [
              tr('推送仍失败，本地提交已保留。', 'Push still failed. Local commit retained.'),
              result.pushError,
            ]
              .filter(Boolean)
              .join(' ')
          : tr(
              '尚未确认推送成功，请核对项目远端及队列记录。',
              'Push not confirmed. Check the project remote and queue.',
            ),
      );
    });
  }

  function cancelEntry(entry: MergeQueueEntry) {
    if (entry.recovery?.block) return null;
    const execution = entry.execution;
    const active = isExecuting(execution);
    if (stopReceipts[entry.id] || entry.cancelDisabledReason === 'stop_requested')
      return (
        <p role="status" className={s.warnLine}>
          {tr('取消已受理，等待停写确认。', 'Cancellation accepted. Awaiting stop confirmation.')}
        </p>
      );
    if (entry.cancelDisabledReason === 'protected_state')
      return (
        <span className={s.sub}>
          {tr('当前操作期间不可移出', 'Removal unavailable during this operation')}
        </span>
      );
    if (entry.cancelDisabledReason === 'command_center_required')
      return (
        <span className={s.sub}>
          {tr('仅限用户在指挥台移出', 'Removal requires a Command Center user')}
        </span>
      );
    if (
      unmatchedNotice(entry) ||
      (entry.recovery && (!active || entry.recovery.block || !validRecovery(entry, project.id)))
    )
      return null;
    if (!canWrite || entry.canCancel !== true) return null;
    if (
      active &&
      (!execution?.allowedActions.includes('merge_cancel') ||
        execution.stopRequested ||
        execution.state === 'unknown' ||
        execution.state === 'stopping' ||
        (entry.recovery && entry.recovery.binding.operationId !== execution.operationId))
    )
      return null;
    return (
      <ConfirmRemoval
        key={JSON.stringify([
          project.id,
          entry.id,
          entry.taskId,
          entry.candidateId,
          entry.state,
          entry.recovery?.binding,
          execution?.operationId,
          execution?.attemptId,
        ])}
        entry={entry}
        active={active}
        busy={!!busyId}
        onConfirm={() =>
          void runEntryAction(entry.id, async () => {
            const result = await api<{
              cancelled: boolean;
              stopRequested?: true;
              entry: { id: string };
            }>('merge_cancel', { entryId: entry.id });
            if (result.entry.id === entry.id) {
              if (result.cancelled === true) return;
              if (result.cancelled === false && result.stopRequested === true) {
                // A worker may have started since the queue was displayed.
                setStopReceipts((previous) => ({ ...previous, [entry.id]: true }));
                return;
              }
            }
            throw new Error(
              tr('未确认取消结果，请刷新队列。', 'Cancellation unconfirmed. Refresh the queue.'),
            );
          })
        }
      />
    );
  }

  const queue = data?.queue ?? [];
  const merged = data?.merged ?? [];
  const needsAttention =
    [...queue, ...merged].some((entry) => entry.execution?.state === 'unknown') ||
    merged.some(
      (entry) => !entry.recovery && (entry.pushStatus === 'failed' || entryNeedsSync(entry, needs)),
    ) ||
    queue.some((e) =>
      ['waiting_clean_worktree', 'signing_wait', 'message_wait', 'conflict'].includes(e.state),
    );

  // Derive mission prompt either from top-level data.missionPrompt or from first entry with nextMissionTaskTitle
  const sequentialEntry = queue.find((e) => Boolean(e.nextMissionTaskTitle));
  const missionPrompt =
    data?.missionPrompt ??
    (sequentialEntry?.nextMissionTaskTitle
      ? { currentTitle: sequentialEntry.title, nextTitle: sequentialEntry.nextMissionTaskTitle }
      : null);

  const olderMergesHref = `/?project=${encodeURIComponent(project.id)}&view=tasks&f=merged`;

  const header = (
    <>
      {onBack && (
        <SubpageTopline
          sectionLabel={tr('合并队列', 'Merge queue')}
          backText={backText}
          backLabel={backLabel}
          onBack={onBack}
        />
      )}

      <PageHeader inTopBar title={tr('合并队列', 'Merge queue')} />
    </>
  );

  if (initialData === undefined && !data) {
    return (
      <div className={s.page} data-testid="merge-queue-view">
        {header}
        {queueQuery.error ? (
          <>
            <ErrorLine text={queueQuery.error.message} />
            <button type="button" className={b.secondary} onClick={() => void refresh()}>
              {tr('刷新', 'Refresh')}
            </button>
          </>
        ) : (
          <Skeleton label={tr('正在加载合并队列…', 'Loading merge queue…')} />
        )}
      </div>
    );
  }

  if (deniedProject === project.id)
    return (
      <div className={s.page} data-testid="merge-queue-view">
        {header}
        <ErrorLine
          text={tr(
            '条目或权限已变化，已隐藏原记录。请确认登录和项目权限后，从今天重新打开原事项。',
            'Entry or access changed. The record is hidden. Check sign-in and project access, then reopen the item from Today.',
          )}
        />
      </div>
    );

  const currentEntry =
    attempted && [...queue, ...merged].find((row) => row.id === attempted.entryId);
  const feedback = attempted?.projectId === project.id &&
    (!entryId || attempted.entryId === entryId) && (
      <div className={s.response}>
        <strong>
          {tr('原条目', 'Original entry')} <code>{attempted.entryId}</code>
          {attempted.generation !== null &&
            tr(
              ` · 第 ${attempted.generation} 次阻塞`,
              ` · Block generation ${attempted.generation}`,
            )}
        </strong>
        {recovery.error ? (
          <>
            <ErrorLine text={recovery.error} />
            {recovery.timedOut && (
              <p>
                {tr(
                  '正在回读原条目，未重发操作。请先核对最新的队列和交付记录。',
                  'Reading the original entry without resending the action. Check the latest queue and delivery record first.',
                )}
              </p>
            )}
            <button
              type="button"
              className={b.secondary}
              disabled={!!busyId}
              onClick={async () => {
                if (busyId) return;
                setBusyId(attempted.entryId);
                try {
                  await refresh();
                  recovery.reset();
                  setAttempted(null);
                } finally {
                  setBusyId(null);
                }
              }}
            >
              {tr('刷新队列', 'Refresh queue')}
            </button>
          </>
        ) : (
          <p role="status" className={s.sub}>
            {recovery.state === 'pending'
              ? tr('正在提交…', 'Sending…')
              : !sameRecovery(attempted, currentEntry?.recovery?.binding)
                ? tr(
                    '原记录已变化。请以最新的队列和交付记录为准。',
                    'The original record changed. Check the latest queue and delivery record.',
                  )
                : tr(
                    '请求已受理，结果以原条目的最新记录为准。',
                    'Request accepted. Check the latest record for the outcome.',
                  )}
          </p>
        )}
      </div>
    );
  if (targeted && data && (!hasTarget || lostReport))
    return (
      <div className={s.page} data-testid="merge-queue-view">
        {header}
        {feedback}
        <p role="status" className={s.warnLine}>
          {tr(
            '原条目已变化或不在当前列表，请回到今天核对最新待办。',
            'This entry changed or left the list. Return to Today to check current requests.',
          )}
        </p>
      </div>
    );

  const blocks = new Map<string, NeedsYouItem>();
  for (const item of needs ?? []) {
    if (item.projectId === project.id && item.kind === 'merge_blocked' && item.mergeBlock)
      blocks.set(item.mergeBlock.entryId, item);
  }

  function unmatchedNotice(entry: MergeQueueEntry) {
    const currentBlock = blocks.get(entry.id);
    return !!currentBlock && !matchesBlock(entry, currentBlock);
  }

  function recoveryPanel(entry: MergeQueueEntry, focused = false) {
    const view = entry.recovery;
    if (!view || !validRecovery(entry, project.id) || unmatchedNotice(entry))
      return (
        <p role="status" className={s.warnLine}>
          {tr('无法核实原条目，请刷新后核对。', 'Cannot verify this entry. Refresh to check.')}
          <button type="button" className={b.ghost} onClick={() => void refresh()}>
            {tr('刷新', 'Refresh')}
          </button>
        </p>
      );
    const { binding } = view;
    const sameAttempt = attempted && sameRecovery(attempted, binding);
    return (
      <MergeRecoveryPanel
        key={JSON.stringify([
          project.id,
          entry.taskId,
          binding.entryId,
          binding.entryVersion,
          binding.generation,
          binding.operationId,
        ])}
        entry={entry}
        view={view}
        project={project}
        order={focused && queue.includes(entry) ? queue : undefined}
        canWrite={
          canWrite && !(sameAttempt && recovery.state === 'failed') && !stopReceipts[entry.id]
        }
        busy={!!busyId}
        onRecover={(action) => void recover(entry, action)}
        accepted={focused ? facts?.accepted : undefined}
        enqueued={focused ? facts?.enqueued : undefined}
        historyOnly={focused && resolved === 'history'}
        onOpenTask={
          focused && onOpenReport
            ? facts
              ? () => onOpenReport(facts.locator)
              : resolved === 'history'
                ? onOpenTask
                : undefined
            : onOpenTask
        }
        onBack={focused ? onBack : undefined}
        backLabel={focused ? backLabel : undefined}
      >
        {entry.signingStatus === 'signed' && <div>{tr('已签名', 'Signed')}</div>}
        {renderPolicyRecheck(entry.policyRecheck, tr)}
        {renderTrailers(entry.trailers, tr)}
      </MergeRecoveryPanel>
    );
  }

  function showRecovery(entry: MergeQueueEntry) {
    if (unmatchedNotice(entry)) return true;
    return (
      entry.recovery &&
      !entry.revertedByTaskId &&
      entry.state !== 'reverted' &&
      (!validRecovery(entry, project.id) ||
        entry.recovery.block ||
        (target === entry && ACTIVE_STAGES.includes(entry.state)) ||
        entry.state === 'queued' ||
        entry.state === 'merged' ||
        unknownPush(entry) ||
        entry.recovery.receipt.push === 'pushed' ||
        entry.recovery.receipt.push === 'failed')
    );
  }

  const readOnly = !sessionCanWrite && (
    <p className={s.sub}>
      {tr(
        '当前仅可查看。请在有权限的用户指挥台处理。',
        'Read only. Use an authorized Command Center session.',
      )}
    </p>
  );
  if (target && showRecovery(target))
    return (
      <div className={s.page} data-testid="merge-queue-view">
        {header}
        {readOnly}
        {feedback}
        <section
          tabIndex={-1}
          id={'merge-' + target.id}
          className={s.focused}
          data-testid={`${target.state === 'merged' ? 'merged' : 'merge'}-entry-${target.id}`}
        >
          {recoveryPanel(target, true)}
          {target.state !== 'merged' && cancelEntry(target)}
          {actionError[target.id] && <ErrorLine text={actionError[target.id]} />}
        </section>
      </div>
    );

  return (
    <div className={s.page} data-testid="merge-queue-view">
      {header}
      {readOnly}
      {feedback}
      {needsAttention && (
        <section className={p.intro}>
          <Mascot mood="need" />
          <div className={p.bubble} aria-live="polite">
            {tr('有合并记录需要核对。', 'Some merge records need review.')}
          </div>
        </section>
      )}

      <ErrorLine text={queueQuery.error?.message} />

      {/* Sequential Mission prompt */}
      {missionPrompt && (
        <div className={s.missionBanner} data-testid="mission-sequential-prompt">
          <span className={cx(s.chip, s.chipInfo)}>{tr('顺序任务提示', 'Sequential mission')}</span>
          <span>
            {tr(
              `合并「${missionPrompt.currentTitle}」以启动「${missionPrompt.nextTitle}」`,
              `Merge "${missionPrompt.currentTitle}" to start "${missionPrompt.nextTitle}"`,
            )}
          </span>
        </div>
      )}

      {/* Enqueue rejections */}
      {data?.enqueueRejections && data.enqueueRejections.length > 0 && (
        <div className={s.rejectBanner} data-testid="enqueue-rejections">
          <strong>
            {tr(
              `无法入队的任务（${data.enqueueRejections.length}）`,
              `Cannot enqueue (${data.enqueueRejections.length})`,
            )}
          </strong>
          <ul className={s.rejectList}>
            {data.enqueueRejections.map((r) => (
              <li key={r.taskId}>
                <b>{r.taskTitle}</b>
                {tr('：', ': ')}
                {r.reason}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Queued / Active entries */}
      <h2 className={s.sectionTitle}>
        {tr('排队中', 'Queued')} <span className={s.countPill}>{queue.length}</span>
      </h2>
      <ol className={s.list} data-testid="merge-queue-list">
        {queue.length === 0 ? (
          <Empty as="li">{tr('当前没有排队中的任务。', 'No tasks are currently queued.')}</Empty>
        ) : (
          queue.map((entry, idx) => {
            if (showRecovery(entry))
              return (
                <li
                  key={entry.id}
                  id={'merge-' + entry.id}
                  tabIndex={-1}
                  className={s.row}
                  data-testid={`merge-entry-${entry.id}`}
                  data-state={entry.state}
                >
                  <span className={s.pos}>{entry.position ?? idx + 1}</span>
                  <div className={s.body}>
                    {recoveryPanel(entry)}
                    {cancelEntry(entry)}
                    {actionError[entry.id] && <ErrorLine text={actionError[entry.id]} />}
                  </div>
                </li>
              );
            const st = STATE_LABEL[entry.state];
            const executing = isExecuting(entry.execution);
            const isActive =
              ACTIVE_STAGES.includes(entry.state) &&
              (!entry.execution || entry.execution.state === 'running');
            const stageIdx = ACTIVE_STAGES.indexOf(entry.state);
            const isNeed = [
              'waiting_clean_worktree',
              'signing_wait',
              'message_wait',
              'conflict',
            ].includes(entry.state);
            const isBusy = !!busyId || executing;

            return (
              <li
                key={entry.id}
                id={'merge-' + entry.id}
                tabIndex={-1}
                className={cx(s.row, idx === 0 && isActive && s.rowHead, isNeed && s.rowNeed)}
                data-testid={`merge-entry-${entry.id}`}
                data-state={entry.state}
              >
                <span className={s.pos}>{entry.position ?? idx + 1}</span>
                <div className={s.body}>
                  <div className={s.titleRow}>
                    {onOpenTask ? (
                      <button
                        type="button"
                        className={s.titleBtn}
                        onClick={() => onOpenTask(entry.taskId)}
                      >
                        {entry.title}
                      </button>
                    ) : (
                      <strong>{entry.title}</strong>
                    )}
                    <span
                      className={cx(
                        s.chip,
                        st.tone === 'info' && s.chipInfo,
                        st.tone === 'ok' && s.chipOk,
                        st.tone === 'warn' && s.chipWarn,
                        st.tone === 'bad' && s.chipBad,
                      )}
                    >
                      {entry.execution?.state === 'unknown'
                        ? tr('待核对', 'Check status')
                        : entry.execution?.state === 'stopping'
                          ? tr('等待停写确认', 'Waiting for stop confirmation')
                          : tr(st.text, st.en)}
                    </span>
                    {entry.state === 'queued' && entry.previewStatus && (
                      <span
                        className={cx(
                          s.chip,
                          entry.previewStatus === 'clean' ? s.chipOk : s.chipWarn,
                        )}
                      >
                        {entry.previewStatus === 'clean'
                          ? tr('预演：干净', 'Preview: clean')
                          : tr('冲突风险', 'Conflict risk')}
                      </span>
                    )}
                  </div>

                  {/* Subtitle / state explanation */}
                  <div className={s.sub}>
                    <ExecutionStatus execution={entry.execution} />
                    {entry.state === 'queued' && !executing && (
                      <>
                        {entry.nextMissionTaskTitle
                          ? tr(
                              `合并「${entry.title}」以启动「${entry.nextMissionTaskTitle}」`,
                              `Merge "${entry.title}" to start "${entry.nextMissionTaskTitle}"`,
                            )
                          : entry.previewNote ||
                            (idx === 0
                              ? tr('已入队，等待核对目标分支', 'Queued for target verification')
                              : tr('等待前面的合并完成', 'Waiting for earlier merges to finish'))}
                      </>
                    )}
                    {entry.state === 'rebasing' &&
                      !entry.execution &&
                      tr(
                        '正在重放到最新主干并生成新候选…',
                        'Rebasing onto latest target branch and building new candidate…',
                      )}
                    {entry.state === 'verifying' &&
                      !entry.execution &&
                      tr(
                        '正在新候选上重跑必需检查与门禁…',
                        'Re-running required checks and gates on the new candidate…',
                      )}
                    {entry.state === 'merging' &&
                      !entry.execution &&
                      tr('正在生成压缩提交并签名…', 'Creating signed squash commit…')}
                    {entry.state === 'pushing' && !entry.execution && (
                      <>
                        {tr('正在推送到 ', 'Pushing to ')}
                        <code>
                          {entry.remoteName || tr('项目远端', 'Project remote')}/
                          {entry.redirectedBranch || entry.targetBranch || targetBranch}
                        </code>
                        {tr('（仅快进，不强制推送）', ' (fast-forward only, no force push)')}
                      </>
                    )}
                    {entry.state === 'conflict' && (
                      <>
                        {tr('重放时冲突', 'Rebase conflict')}
                        {entry.conflictFiles?.length ? (
                          <>
                            {tr('：', ': ')}
                            {entry.conflictFiles.map((f, i) => (
                              <span key={f}>
                                {i > 0 ? tr('、', ', ') : ''}
                                <code>{f}</code>
                              </span>
                            ))}
                          </>
                        ) : null}
                        {tr('。', '. ')}
                        <code>{targetBranch}</code>
                        {tr(' 未改动。', ' was not modified.')}
                        {entry.conflictTaskId && onOpenTask && (
                          <button
                            type="button"
                            className={cx(s.olderLink, s.conflictLink)}
                            onClick={() => onOpenTask(entry.conflictTaskId!)}
                          >
                            {tr('查看冲突解决任务', 'View conflict resolution task')}
                          </button>
                        )}
                      </>
                    )}
                  </div>

                  {/* Active progress bar */}
                  {stageIdx >= 0 && isActive && (
                    <>
                      {idx === 0 && (
                        <div
                          className={s.bar}
                          role="progressbar"
                          aria-label={tr('合并进度', 'Merge progress')}
                          aria-valuetext={tr(st.text, st.en)}
                        />
                      )}
                      <div className={s.stages}>
                        {STAGE_LABELS.map(([zhLbl, enLbl], i) => (
                          <span
                            key={zhLbl}
                            aria-current={i === stageIdx ? 'step' : undefined}
                            className={cx(i < stageIdx && s.stageOk, i === stageIdx && s.stageOn)}
                          >
                            {i < stageIdx ? '✓ ' : ''}
                            {tr(zhLbl, enLbl)}
                          </span>
                        ))}
                      </div>
                    </>
                  )}

                  {/* waiting_clean_worktree box */}
                  {entry.state === 'waiting_clean_worktree' && (
                    <div className={s.box} data-testid={`worktree-wait-${entry.id}`}>
                      <p>
                        <strong>{tr('需要你：', 'Action needed: ')}</strong>
                        {tr('目标分支 ', 'Target branch ')}
                        <code>{targetBranch}</code>
                        {entry.worktreePath ? (
                          <>
                            {tr(' 在主工作目录 ', ' is checked out at main worktree ')}
                            <code>{entry.worktreePath}</code>
                            {tr(' 检出，存在阻塞条件：', ' with blocking conditions:')}
                          </>
                        ) : (
                          tr(' 主工作目录存在阻塞条件：', ' main worktree has blocking conditions:')
                        )}
                      </p>
                      {entry.blockingReasons && entry.blockingReasons.length > 0 ? (
                        <ul>
                          {entry.blockingReasons.map((br, i) => (
                            <li key={i}>
                              {br.kind === 'dirty_tracked' && (
                                <>
                                  {tr('未提交改动：', 'Uncommitted changes: ')}
                                  {(br.paths ?? []).map((p, j) => (
                                    <span key={p}>
                                      {j > 0 ? tr('、', ', ') : ''}
                                      <code>{p}</code>
                                    </span>
                                  ))}
                                </>
                              )}
                              {br.kind === 'path_collision' && (
                                <>
                                  {tr(
                                    '未跟踪 / 忽略文件路径冲突：',
                                    'Untracked / ignored path collisions: ',
                                  )}
                                  {(br.paths ?? []).map((p, j) => (
                                    <span key={p}>
                                      {j > 0 ? tr('、', ', ') : ''}
                                      <code>{p}</code>
                                    </span>
                                  ))}
                                </>
                              )}
                              {br.kind === 'in_progress_operation' && (
                                <>
                                  {tr('正在进行的 Git 操作：', 'In-progress Git operations: ')}
                                  {(br.operations ?? []).join(tr('、', ', '))}
                                </>
                              )}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p>
                          {entry.blockingReasonText ||
                            tr(
                              '工作目录不干净，无法安全写入主干。',
                              'Worktree is dirty; cannot safely update target branch.',
                            )}
                        </p>
                      )}
                      <p className={s.warnLine}>
                        {tr(
                          'Baton 不会自动 stash、reset 或覆盖你的文件。',
                          'Baton will never automatically stash, reset, or overwrite your files.',
                        )}
                      </p>
                      {canWrite && (
                        <div className={s.btnRow}>
                          <button
                            type="button"
                            className={b.primaryCompact}
                            disabled={isBusy}
                            onClick={() =>
                              void runEntryAction(
                                entry.id,
                                () => api('merge_process_next', { entryId: entry.id }),
                                tr('已重新检查工作目录', 'Worktree re-checked'),
                              )
                            }
                          >
                            {tr('重新检查', 'Re-check')}
                          </button>
                          <button
                            type="button"
                            className={b.secondaryCompact}
                            disabled={isBusy}
                            onClick={() => {
                              setBranchEditorId(branchEditorId === entry.id ? null : entry.id);
                              setBranchInput(entry.suggestedBranch ?? '');
                            }}
                          >
                            {tr(
                              '合并到单独分支，不动 main',
                              'Merge to separate branch (keep main untouched)',
                            )}
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* signing_wait box */}
                  {entry.state === 'signing_wait' && (
                    <div className={s.box} data-testid={`signing-wait-${entry.id}`}>
                      <p>
                        <strong>{tr('等待签名解锁：', 'Waiting for signing unlock: ')}</strong>
                        {entry.signingReason ||
                          tr(
                            '需要解锁本地 GPG/SSH 签名密钥后才能生成压缩提交。',
                            'Unlock your local GPG/SSH signing key to create the squash commit.',
                          )}
                      </p>
                      {canWrite && (
                        <div className={s.btnRow}>
                          <button
                            type="button"
                            className={b.primaryCompact}
                            disabled={isBusy}
                            onClick={() =>
                              void runEntryAction(
                                entry.id,
                                () =>
                                  api('merge_process_next', {
                                    entryId: entry.id,
                                    requireSigning: true,
                                  }),
                                tr('已重试签名', 'Signing retried'),
                              )
                            }
                          >
                            {tr('重试签名', 'Retry signing')}
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* message_wait box */}
                  {entry.state === 'message_wait' && (
                    <div className={s.box} data-testid={`message-wait-${entry.id}`}>
                      <p>
                        <strong>{tr('提交说明被拒绝：', 'Commit message rejected: ')}</strong>
                        {entry.messageHookError ||
                          tr(
                            '提交说明未通过 commit-msg 钩子或仓库提交规范检查。',
                            'Commit message failed the commit-msg hook or repository convention check.',
                          )}
                      </p>
                      {canWrite &&
                        (messageEditorId !== entry.id ? (
                          <div className={s.btnRow}>
                            <button
                              type="button"
                              className={b.primaryCompact}
                              disabled={isBusy}
                              onClick={() => {
                                setMessageEditorId(entry.id);
                                setMessageDraft(entry.commitMessage ?? '');
                              }}
                            >
                              {tr('编辑提交说明', 'Edit commit message')}
                            </button>
                          </div>
                        ) : (
                          <div>
                            <textarea
                              className={s.msgTextarea}
                              rows={6}
                              aria-label={tr('编辑提交说明', 'Edit commit message')}
                              spellCheck={false}
                              value={messageDraft}
                              onChange={(e) => setMessageDraft(e.target.value)}
                            />
                            <div className={s.btnRow}>
                              <button
                                type="button"
                                className={b.primaryCompact}
                                disabled={isBusy || !messageDraft.trim()}
                                onClick={() =>
                                  void runEntryAction(
                                    entry.id,
                                    async () => {
                                      await api('commit_message_resolve', {
                                        entryId: entry.id,
                                        text: messageDraft,
                                        idempotencyKey: `msg-${entry.id}-${Date.now()}`,
                                      });
                                      setMessageEditorId(null);
                                    },
                                    tr(
                                      '已更新提交说明并继续合并',
                                      'Commit message updated; resuming merge',
                                    ),
                                  )
                                }
                              >
                                {tr('保存并继续', 'Save & continue')}
                              </button>
                              <button
                                type="button"
                                className={b.secondaryCompact}
                                onClick={() => setMessageEditorId(null)}
                              >
                                {tr('取消', 'Cancel')}
                              </button>
                            </div>
                          </div>
                        ))}
                    </div>
                  )}

                  {/* Redirect to separate branch form (available from waiting_clean_worktree or queued) */}
                  {canWrite &&
                    (entry.state === 'waiting_clean_worktree' || entry.state === 'queued') &&
                    branchEditorId === entry.id && (
                      <form
                        className={s.branchForm}
                        data-testid={`branch-redirect-form-${entry.id}`}
                        onSubmit={(e) => {
                          e.preventDefault();
                          const nextBranch = branchInput.trim().replace(/\s+/g, '-');
                          if (!nextBranch || nextBranch === targetBranch) {
                            setActionError((prev) => ({
                              ...prev,
                              [entry.id]: tr(
                                `请输入非 ${targetBranch} 的有效分支名`,
                                `Enter a valid branch name other than ${targetBranch}`,
                              ),
                            }));
                            return;
                          }
                          void runEntryAction(
                            entry.id,
                            async () => {
                              await api('merge_redirect_branch', {
                                entryId: entry.id,
                                newBranch: nextBranch,
                              });
                              setBranchEditorId(null);
                            },
                            tr(
                              `已改为合并到 ${nextBranch}，不动 ${targetBranch}`,
                              `Redirected merge to ${nextBranch} (${targetBranch} untouched)`,
                            ),
                          );
                        }}
                      >
                        <input
                          aria-label={tr('单独分支名', 'Separate branch name')}
                          value={branchInput}
                          onChange={(e) => setBranchInput(e.target.value)}
                        />
                        <button type="submit" className={b.primaryCompact} disabled={isBusy}>
                          {tr('确认分支', 'Confirm branch')}
                        </button>
                      </form>
                    )}

                  {/* Optional branch redirect trigger on queued entries too */}
                  {canWrite && entry.state === 'queued' && branchEditorId !== entry.id && (
                    <div className={s.btnRow}>
                      <button
                        type="button"
                        className={b.secondaryCompact}
                        disabled={isBusy}
                        onClick={() => {
                          setBranchEditorId(entry.id);
                          setBranchInput(entry.suggestedBranch ?? '');
                        }}
                      >
                        {tr(
                          '合并到单独分支，不动 main',
                          'Merge to separate branch (keep main untouched)',
                        )}
                      </button>
                    </div>
                  )}

                  {/* v0.8 Policy re-check & Trailers */}
                  {(entry.policyRecheck || entry.trailers) && (
                    <div className={s.v08Meta}>
                      {renderPolicyRecheck(entry.policyRecheck, tr)}
                      {renderTrailers(entry.trailers, tr)}
                    </div>
                  )}

                  {actionFeedback[entry.id] && (
                    <p className={s.feedback}>{actionFeedback[entry.id]}</p>
                  )}
                  {actionError[entry.id] && (
                    <p className={s.errInline} role="alert">
                      {actionError[entry.id]}
                    </p>
                  )}
                </div>

                {cancelEntry(entry)}
              </li>
            );
          })
        )}
      </ol>

      {/* Merged entries */}
      <h2 className={s.sectionTitle}>
        {tr('近期合并', 'Recent merges')} <span className={s.countPill}>{merged.length}</span>
        {onOpenOlderMerges ? (
          <button type="button" className={s.olderLink} onClick={onOpenOlderMerges}>
            {tr('更早的合并 →', 'Older merges →')}
          </button>
        ) : (
          <a className={s.olderLink} href={olderMergesHref}>
            {tr('更早的合并 →', 'Older merges →')}
          </a>
        )}
      </h2>

      <ul className={s.list} data-testid="merge-merged-list">
        {merged.length === 0 ? (
          <Empty as="li">{tr('暂无合并记录。', 'No merge records.')}</Empty>
        ) : (
          merged.map((m) => {
            const executing = isExecuting(m.execution);
            const isBusy = !!busyId || executing;
            const pendingSync = entryNeedsSync(m, needs);
            const isReverted = m.state === 'reverted' || Boolean(m.revertedByTaskId);
            const unknown = !isReverted && unknownPush(m);
            const pushFailed =
              !isReverted &&
              !unknown &&
              (m.recovery ? m.recovery.receipt?.push : m.pushStatus) === 'failed';
            const unpushed = !isReverted && !unknown && !m.recovery && m.pushStatus === 'unpushed';
            const canUndo =
              canWrite &&
              !executing &&
              !unmatchedNotice(m) &&
              !unknown &&
              (!m.recovery ||
                (validRecovery(m, project.id) &&
                  m.recovery.receipt.push !== 'pushing' &&
                  m.recovery.receipt.push !== 'failed' &&
                  !pendingSync)) &&
              !isReverted &&
              !m.revertOfTaskIds?.length &&
              !m.redirectedBranch;

            return (
              <li
                key={m.id}
                id={'merge-' + m.id}
                tabIndex={-1}
                className={cx(s.row, (pushFailed || pendingSync || unknown) && s.rowNeed)}
                data-testid={`merged-entry-${m.id}`}
              >
                <span className={cx(s.pos, s.posDone)}>✓</span>
                <div className={s.body}>
                  {showRecovery(m) ? (
                    recoveryPanel(m)
                  ) : (
                    <>
                      <div className={s.titleRow}>
                        {onOpenTask ? (
                          <button
                            type="button"
                            className={s.titleBtn}
                            onClick={() => onOpenTask(m.taskId)}
                          >
                            {m.title}
                          </button>
                        ) : (
                          <strong>{m.title}</strong>
                        )}
                        {isReverted ? (
                          <span className={s.chip}>{tr('已撤销', 'Reverted')}</span>
                        ) : unknown ? (
                          <span className={cx(s.chip, s.chipWarn)}>
                            {tr(
                              '推送结果未知，等待对账',
                              'Push outcome unknown. Awaiting reconciliation.',
                            )}
                          </span>
                        ) : pushFailed ? (
                          <span className={cx(s.chip, s.chipBad)}>
                            {tr('已合并 · 推送失败', 'Merged · Push failed')}
                          </span>
                        ) : pendingSync ? (
                          <span className={cx(s.chip, s.chipWarn)}>
                            {tr('本地待同步', 'Local sync pending')}
                          </span>
                        ) : unpushed ? (
                          <span className={cx(s.chip, s.chipWarn)}>
                            {tr('已合并 · 未推送', 'Merged · Unpushed')}
                          </span>
                        ) : (
                          <span className={cx(s.chip, s.chipOk)}>
                            {m.pushStatus === 'pushing'
                              ? tr('已合并 · 推送中', 'Merged · Pushing')
                              : tr('本地已合并', 'Merged locally')}
                          </span>
                        )}
                      </div>

                      <div className={s.sub}>
                        <ExecutionStatus execution={m.execution} />
                        {m.mergedAt ? `${m.mergedAt} · ` : ''}
                        {m.commitHash && (
                          <>
                            {tr('合并提交 ', 'Merge commit ')}
                            <code>{m.commitHash}</code>
                          </>
                        )}
                        {m.files && m.files.length > 0
                          ? tr(
                              ` · ${m.files.length} 个文件`,
                              ` · ${m.files.length} ${m.files.length === 1 ? 'file' : 'files'}`,
                            )
                          : ''}
                        {m.signingStatus === 'signed' ? tr(' · ✓ 已签名', ' · ✓ Signed') : ''}
                        {!unknown && !m.recovery && m.pushStatus === 'pushed' && (
                          <>
                            {' '}
                            · {tr('已推送到 ', 'Pushed to ')}
                            <code>
                              {m.remoteName || tr('项目远端', 'Project remote')}/
                              {m.redirectedBranch || targetBranch}
                            </code>
                          </>
                        )}
                        {m.redirectedBranch && (
                          <>
                            {' '}
                            · {tr('合并到 ', 'Merged into ')}
                            <code>{m.redirectedBranch}</code>
                            {tr(`，${targetBranch} 未改动`, `, ${targetBranch} untouched`)}
                          </>
                        )}
                        {isReverted && tr(' · 已被撤销任务撤回', ' · Reverted by revert task')}
                      </div>

                      {pendingSync && !unknown && !isReverted && (
                        <p className={s.warnLine}>
                          {m.pushStatus === 'pushed'
                            ? tr(
                                '远端已收到提交。请核对本地工作区，无需再次推送。',
                                'The remote received the commit. Check your local workspace. No further push is needed.',
                              )
                            : tr(
                                '请核对本地工作区的同步状态。',
                                'Check the sync status of your local workspace.',
                              )}
                        </p>
                      )}
                      {/* Push failed -> retry push */}
                      {pushFailed && (
                        <div className={cx(s.box, s.boxDanger)} data-testid={`push-failed-${m.id}`}>
                          <p>
                            <strong>{tr('已合并 · 推送失败：', 'Merged · Push failed: ')}</strong>
                            {m.pushError ||
                              tr(
                                '远程推送失败，本地主干提交已保留。',
                                'Remote push failed; local commit on target branch is preserved.',
                              )}
                          </p>
                          {canWrite && !pendingSync && (
                            <div className={s.btnRow}>
                              <button
                                type="button"
                                className={b.primaryCompact}
                                disabled={isBusy}
                                onClick={() => void push(m)}
                              >
                                {tr('重试推送', 'Retry push')}
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Unpushed -> push */}
                      {unpushed && !pendingSync && (
                        <div className={cx(s.box, s.boxPlain)} data-testid={`unpushed-${m.id}`}>
                          <p>
                            {tr(
                              '本地合并提交尚未推送到远程 ',
                              'Local merge commit has not been pushed to remote ',
                            )}
                            <code>
                              {m.remoteName || tr('项目远端', 'Project remote')}/
                              {m.redirectedBranch || targetBranch}
                            </code>
                            {tr('。', '.')}
                          </p>
                          {canWrite && !pendingSync && (
                            <div className={s.btnRow}>
                              <button
                                type="button"
                                className={b.primaryCompact}
                                disabled={isBusy}
                                onClick={() => void push(m)}
                              >
                                {tr('推送', 'Push')}
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                  {/* Revert merge confirmation dialog */}
                  {canUndo && revertConfirmId === m.id && (
                    <RevertMergeDialog
                      entry={m}
                      busy={isBusy}
                      onClose={() => setRevertConfirmId(null)}
                      onConfirm={() =>
                        void runEntryAction(
                          m.id,
                          async () => {
                            await api('merge_revert', {
                              entryId: m.id,
                              taskId: m.taskId,
                              idempotencyKey: `revert-${m.id}`,
                            });
                            setRevertConfirmId(null);
                          },
                          tr('已创建撤销任务', 'Revert task created'),
                        )
                      }
                    />
                  )}

                  {/* v0.8 Policy re-check & Trailers */}
                  {!showRecovery(m) && (m.policyRecheck || m.trailers) && (
                    <div className={s.v08Meta}>
                      {renderPolicyRecheck(m.policyRecheck, tr)}
                      {renderTrailers(m.trailers, tr)}
                    </div>
                  )}

                  {actionFeedback[m.id] && <p className={s.feedback}>{actionFeedback[m.id]}</p>}
                  {actionError[m.id] && (
                    <p className={s.errInline} role="alert">
                      {actionError[m.id]}
                    </p>
                  )}
                </div>

                {canUndo && revertConfirmId !== m.id && (
                  <button
                    type="button"
                    className={b.ghostCompact}
                    disabled={isBusy}
                    onClick={() => setRevertConfirmId(m.id)}
                  >
                    {tr('撤销合并', 'Revert merge')}
                  </button>
                )}
              </li>
            );
          })
        )}
      </ul>
    </div>
  );
}

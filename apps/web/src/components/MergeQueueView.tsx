import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import type { ProjectView } from '../types';
import { Mascot } from './Mascot';
import { ErrorLine } from './Message';
import s from './MergeQueueView.module.css';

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

export interface MergeQueueEntry {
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
  /** Optional pre-loaded queue data; when omitted, fetches via `merge_queue_list`. */
  data?: MergeQueueData | null;
  onBack?: () => void;
  onOpenTask?: (taskId: string) => void;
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
const STAGE_WIDTHS = [20, 48, 74, 94];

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

/**
 * Merge Queue View (Tasks 29.5 & 37.4).
 */
export function MergeQueueView({
  project,
  data: initialData,
  entryId,
  onBack,
  onOpenTask,
  onOpenOlderMerges,
}: MergeQueueViewProps) {
  const { tr } = useI18n();
  const client = useQueryClient();
  const queueQuery = useQuery({
    queryKey: ['merge-queue', project.id],
    queryFn: () => api<MergeQueueData>('merge_queue_list', { projectId: project.id }),
    enabled: initialData === undefined,
  });

  const data = initialData !== undefined ? initialData : (queueQuery.data ?? null);
  const hasTarget = Boolean(
    entryId &&
      (data?.queue.some((entry) => entry.id === entryId) ||
        data?.merged?.some((entry) => entry.id === entryId)),
  );
  useEffect(() => {
    if (hasTarget) document.getElementById('merge-' + entryId)?.focus();
  }, [entryId, hasTarget]);
  const targetBranch = data?.targetBranch ?? project.targetBranch ?? 'main';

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
    ]);

  async function runEntryAction(entryId: string, fn: () => Promise<unknown>, successMsg: string) {
    setBusyId(entryId);
    setActionError((prev) => ({ ...prev, [entryId]: null }));
    try {
      await fn();
      setActionFeedback((prev) => ({ ...prev, [entryId]: successMsg }));
      await refresh();
    } catch (e) {
      const msg = e instanceof Error ? e.message : tr('操作失败', 'Action failed');
      setActionError((prev) => ({ ...prev, [entryId]: msg }));
    } finally {
      setBusyId(null);
    }
  }

  const queue = data?.queue ?? [];
  const merged = data?.merged ?? [];
  const needsAttention = queue.some((e) =>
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
        <button type="button" className={s.back} onClick={onBack}>
          {tr('← 今天', '← Today')}
        </button>
      )}

      <div className={s.pageHead}>
        <h1>{tr('合并队列', 'Merge queue')}</h1>
        <p>
          {tr('合并到 ', 'Merging into ')}
          <span className={s.targetTag}>{targetBranch}</span>
          {tr(
            ' · 一次合并一个 · 只合并你加入的任务，不会自动合并',
            ' · one at a time · only tasks you enqueue, never auto-merged',
          )}
        </p>
      </div>
    </>
  );

  if (initialData === undefined && !data) {
    return (
      <div className={s.page} data-testid="merge-queue-view">
        {header}
        {queueQuery.error ? (
          <ErrorLine text={queueQuery.error.message} />
        ) : (
          <p role="status">{tr('正在加载合并队列…', 'Loading merge queue…')}</p>
        )}
      </div>
    );
  }

  return (
    <div className={s.page} data-testid="merge-queue-view">
      {header}
      <section className={s.intro}>
        <Mascot mood={needsAttention ? 'need' : queue.length > 0 ? 'work' : 'idle'} />
        <div className={s.bubble} aria-live="polite">
          {needsAttention
            ? tr(
                '队列中有需要你处理的阻塞项，请查看下方高亮条目。',
                'Some queued items need your attention. Check the highlighted entries below.',
              )
            : queue.length > 0
              ? tr(
                  `队列里有 ${queue.length} 个任务，按顺序重放、复核策略与门禁后合并。`,
                  `${queue.length} ${queue.length === 1 ? 'task' : 'tasks'} in queue — rebased, policy-checked, and gate-verified in order.`,
                )
              : tr(
                  '合并队列当前为空。任务通过门禁后，可在完成汇报中加入队列。',
                  'Merge queue is empty. Enqueue tasks from their completion report after gates pass.',
                )}
        </div>
      </section>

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
          <li className={s.empty}>
            {tr(
              '队列是空的。任务通过门禁后，在完成汇报里加入合并队列。',
              'Queue is empty. Enqueue tasks from their completion report once gates pass.',
            )}
          </li>
        ) : (
          queue.map((entry, idx) => {
            const st = STATE_LABEL[entry.state];
            const isActive = ACTIVE_STAGES.includes(entry.state);
            const stageIdx = ACTIVE_STAGES.indexOf(entry.state);
            const isNeed = [
              'waiting_clean_worktree',
              'signing_wait',
              'message_wait',
              'conflict',
            ].includes(entry.state);
            const isBusy = busyId === entry.id;
            const canRemove = entry.state !== 'merging' && entry.state !== 'pushing';

            return (
              <li
                key={entry.id}
                id={'merge-' + entry.id}
                tabIndex={-1}
                className={cx(s.row, isActive && s.rowHead, isNeed && s.rowNeed)}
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
                      {tr(st.text, st.en)}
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
                    {entry.state === 'queued' && (
                      <>
                        {entry.nextMissionTaskTitle
                          ? tr(
                              `合并「${entry.title}」以启动「${entry.nextMissionTaskTitle}」`,
                              `Merge "${entry.title}" to start "${entry.nextMissionTaskTitle}"`,
                            )
                          : entry.previewNote ||
                            tr('等待前面的合并完成', 'Waiting for earlier merges to finish')}
                      </>
                    )}
                    {entry.state === 'rebasing' &&
                      tr(
                        '正在重放到最新主干并生成新候选…',
                        'Rebasing onto latest target branch and building new candidate…',
                      )}
                    {entry.state === 'verifying' &&
                      tr(
                        '正在新候选上重跑必需检查与门禁…',
                        'Re-running required checks and gates on the new candidate…',
                      )}
                    {entry.state === 'merging' &&
                      tr('正在生成压缩提交并签名…', 'Creating signed squash commit…')}
                    {entry.state === 'pushing' && (
                      <>
                        {tr('正在推送到 ', 'Pushing to ')}
                        <code>
                          {entry.remoteName || 'origin'}/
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
                            className={s.olderLink}
                            style={{ marginLeft: 8 }}
                            onClick={() => onOpenTask(entry.conflictTaskId!)}
                          >
                            {tr('查看冲突解决任务', 'View conflict resolution task')}
                          </button>
                        )}
                      </>
                    )}
                  </div>

                  {/* Active progress bar */}
                  {stageIdx >= 0 && (
                    <>
                      <div className={s.bar}>
                        <i className={s.barFill} style={{ width: `${STAGE_WIDTHS[stageIdx]}%` }} />
                      </div>
                      <div className={s.stages}>
                        {STAGE_LABELS.map(([zhLbl, enLbl], i) => (
                          <span
                            key={zhLbl}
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
                      <div className={s.btnRow}>
                        <button
                          type="button"
                          className={s.btn}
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
                          className={cx(s.btn, s.btnLine)}
                          disabled={isBusy}
                          onClick={() => {
                            setBranchEditorId(branchEditorId === entry.id ? null : entry.id);
                            setBranchInput(entry.suggestedBranch || `baton/${entry.taskId}`);
                          }}
                        >
                          {tr(
                            '合并到单独分支，不动 main',
                            'Merge to separate branch (keep main untouched)',
                          )}
                        </button>
                      </div>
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
                      <div className={s.btnRow}>
                        <button
                          type="button"
                          className={s.btn}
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
                      {messageEditorId !== entry.id ? (
                        <div className={s.btnRow}>
                          <button
                            type="button"
                            className={s.btn}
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
                              className={s.btn}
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
                              className={cx(s.btn, s.btnLine)}
                              onClick={() => setMessageEditorId(null)}
                            >
                              {tr('取消', 'Cancel')}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Redirect to separate branch form (available from waiting_clean_worktree or queued) */}
                  {branchEditorId === entry.id && (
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
                      <button type="submit" className={s.btn} disabled={isBusy}>
                        {tr('确认分支', 'Confirm branch')}
                      </button>
                    </form>
                  )}

                  {/* Optional branch redirect trigger on queued entries too */}
                  {entry.state === 'queued' && branchEditorId !== entry.id && (
                    <div className={s.btnRow}>
                      <button
                        type="button"
                        className={cx(s.btn, s.btnLine)}
                        disabled={isBusy}
                        onClick={() => {
                          setBranchEditorId(entry.id);
                          setBranchInput(entry.suggestedBranch || `baton/${entry.taskId}`);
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

                <button
                  type="button"
                  className={s.mini}
                  disabled={!canRemove || isBusy}
                  title={
                    !canRemove
                      ? tr('正在签名或推送，不能移出', 'Cannot remove while signing or pushing')
                      : undefined
                  }
                  onClick={() =>
                    void runEntryAction(
                      entry.id,
                      () => api('merge_cancel', { entryId: entry.id }),
                      tr('已移出队列', 'Removed from queue'),
                    )
                  }
                >
                  {tr('移出', 'Remove')}
                </button>
              </li>
            );
          })
        )}
      </ol>

      {/* Merged entries */}
      <h2 className={s.sectionTitle}>
        {tr('今天已合并', 'Merged today')} <span className={s.countPill}>{merged.length}</span>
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
          <li className={s.empty}>{tr('今天还没有合并。', 'No merges today yet.')}</li>
        ) : (
          merged.map((m) => {
            const isBusy = busyId === m.id;
            const isReverted = m.state === 'reverted' || Boolean(m.revertedByTaskId);
            const pushFailed = m.pushStatus === 'failed';
            const unpushed = m.pushStatus === 'unpushed';
            const canUndo = !isReverted && !m.revertOfTaskIds?.length && !m.redirectedBranch;

            return (
              <li
                key={m.id}
                id={'merge-' + m.id}
                tabIndex={-1}
                className={cx(s.row, pushFailed && s.rowNeed)}
                data-testid={`merged-entry-${m.id}`}
              >
                <span className={cx(s.pos, s.posDone)}>✓</span>
                <div className={s.body}>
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
                    ) : pushFailed ? (
                      <span className={cx(s.chip, s.chipBad)}>
                        {tr('已合并 · 推送失败', 'Merged · Push failed')}
                      </span>
                    ) : unpushed ? (
                      <span className={cx(s.chip, s.chipWarn)}>
                        {tr('已合并 · 未推送', 'Merged · Unpushed')}
                      </span>
                    ) : (
                      <span className={cx(s.chip, s.chipOk)}>{tr('已合并', 'Merged')}</span>
                    )}
                  </div>

                  <div className={s.sub}>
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
                    {m.pushStatus === 'pushed' && (
                      <>
                        {' '}
                        · {tr('已推送到 ', 'Pushed to ')}
                        <code>
                          {m.remoteName || 'origin'}/{m.redirectedBranch || targetBranch}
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
                      <div className={s.btnRow}>
                        <button
                          type="button"
                          className={s.btn}
                          disabled={isBusy}
                          onClick={() =>
                            void runEntryAction(
                              m.id,
                              () =>
                                api('merge_process_next', {
                                  entryId: m.id,
                                  autoPush: true,
                                  remoteName: m.remoteName ?? undefined,
                                }),
                              tr('已重试推送', 'Push retried'),
                            )
                          }
                        >
                          {tr('重试推送', 'Retry push')}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Unpushed -> push */}
                  {unpushed && (
                    <div className={cx(s.box, s.boxPlain)} data-testid={`unpushed-${m.id}`}>
                      <p>
                        {tr(
                          '本地合并提交尚未推送到远程 ',
                          'Local merge commit has not been pushed to remote ',
                        )}
                        <code>
                          {m.remoteName || 'origin'}/{m.redirectedBranch || targetBranch}
                        </code>
                        {tr('。', '.')}
                      </p>
                      <div className={s.btnRow}>
                        <button
                          type="button"
                          className={s.btn}
                          disabled={isBusy}
                          onClick={() =>
                            void runEntryAction(
                              m.id,
                              () =>
                                api('merge_process_next', {
                                  entryId: m.id,
                                  autoPush: true,
                                  remoteName: m.remoteName ?? undefined,
                                }),
                              tr('已触发推送', 'Push triggered'),
                            )
                          }
                        >
                          {tr('推送', 'Push')}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Revert merge confirmation dialog/details */}
                  {revertConfirmId === m.id && (
                    <div
                      className={s.box}
                      role="dialog"
                      aria-label={tr('撤销合并确认', 'Confirm revert merge')}
                      data-testid={`revert-confirm-${m.id}`}
                    >
                      <p>
                        <strong>{tr('撤销这次合并？', 'Revert this merge?')}</strong>
                        {m.commitHash && (
                          <>
                            {tr('合并提交 ', ' Merge commit ')}
                            <code>{m.commitHash}</code>
                          </>
                        )}
                        {m.files?.length
                          ? tr(
                              `，将撤销 ${m.files.length} 个文件：`,
                              `, reverting ${m.files.length} ${m.files.length === 1 ? 'file' : 'files'}:`,
                            )
                          : ''}
                      </p>
                      {m.files && m.files.length > 0 && (
                        <ul>
                          {m.files.map((f) => (
                            <li key={f}>
                              <code>{f}</code>
                            </li>
                          ))}
                        </ul>
                      )}
                      {m.overlappingLaterMerges && m.overlappingLaterMerges.length > 0 ? (
                        <p className={s.warnLine}>
                          {tr(
                            `⚠ 之后合并的${m.overlappingLaterMerges.map((x) => `「${x.title}」`).join('、')}也改动了重叠文件，撤销任务将在生成候选前停下来由你决定。`,
                            `⚠ Later ${m.overlappingLaterMerges.length === 1 ? 'merge' : 'merges'} ${m.overlappingLaterMerges.map((x) => `"${x.title}"`).join(', ')} also touched overlapping files. The revert task will pause for your decision before generating a candidate.`,
                          )}
                        </p>
                      ) : (
                        <p>
                          {tr(
                            '✓ 之后的合并没有改动这些文件',
                            '✓ No later merges touched these files',
                          )}
                        </p>
                      )}
                      <p className={s.warnLine}>
                        {tr(
                          '外部副作用（已发送的通知、已发布的包、已发出的网络请求）不会随撤销回滚。',
                          'External side effects (sent notifications, published packages, outbound requests) are not rolled back by a revert.',
                        )}
                      </p>
                      <div className={s.btnRow}>
                        <button
                          type="button"
                          className={cx(s.btn, s.btnRed)}
                          disabled={isBusy}
                          onClick={() =>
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
                        >
                          {tr('创建撤销任务', 'Create revert task')}
                        </button>
                        <button
                          type="button"
                          className={cx(s.btn, s.btnLine)}
                          onClick={() => setRevertConfirmId(null)}
                        >
                          {tr('不撤销', 'Cancel')}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* v0.8 Policy re-check & Trailers */}
                  {(m.policyRecheck || m.trailers) && (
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
                    className={s.mini}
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

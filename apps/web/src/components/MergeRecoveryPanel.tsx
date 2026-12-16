import { useId, useRef, type ReactNode } from 'react';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import type {
  MergeQueueEntry,
  MergeRecoveryAction,
  MergeRecoveryView,
  ProjectView,
  ReportDisposition,
} from '../types';
import {
  blockGuidance,
  blockReason,
  permitsRecovery,
  pushLabel,
  receiptSummary,
  syncLabel,
} from './mergeRecovery';
import { ExecutionStatus, isExecuting } from './ExecutionStatus';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import { CloseIcon } from './CloseIcon';
import d from './Dialog.module.css';
import { closeOnBackdropClick } from './dialogUtils';
import s from './MergeQueueView.module.css';

interface Props {
  entry: MergeQueueEntry;
  view: MergeRecoveryView;
  project: ProjectView;
  order?: MergeQueueEntry[];
  accepted?: ReportDisposition['accepted'];
  enqueued?: ReportDisposition['enqueued'];
  canWrite: boolean;
  busy: boolean;
  onRecover: (action: MergeRecoveryAction) => void;
  onOpenTask?: (id: string) => void;
  historyOnly?: boolean;
  onBack?: () => void;
  backLabel?: string;
  children: ReactNode;
}

export function MergeRecoveryPanel({
  entry,
  view,
  project,
  order,
  accepted,
  enqueued,
  canWrite,
  busy,
  onRecover,
  onBack,
  backLabel,
  onOpenTask,
  historyOnly,
  children,
}: Props) {
  const { tr, locale } = useI18n();
  const { block, receipt, binding } = view;
  const { push, localSync, remoteName, targetRef, revision } = receipt;
  const queued = entry.state === 'queued' && !revision && (push === null || push === 'not_pushed');
  const preparing = ['rebasing', 'verifying', 'merging'].includes(entry.state) && !revision;
  const checkTarget = block || queued || preparing;
  const permitted = (action: MergeRecoveryAction) => canWrite && permitsRecovery(entry, action);
  const withdraw = permitted('withdraw');
  const primary = permitted('recheck')
    ? 'recheck'
    : permitted('sync_local')
      ? 'sync_local'
      : permitted('retry_push')
        ? 'retry_push'
        : null;
  const summary = receiptSummary(view, primary === 'retry_push');
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const active = isExecuting(entry.execution);
  const awaitingStop =
    entry.cancelDisabledReason === 'stop_requested' ||
    (active &&
      (entry.execution?.stopRequested ||
        entry.execution?.state === 'unknown' ||
        entry.execution?.state === 'stopping'));
  const completeReceipt = !!revision && !!remoteName && push === 'pushed' && localSync === 'synced';
  const done = entry.state === 'merged' && completeReceipt && !active && !awaitingStop && !block;
  const stamp = (at?: number | null) =>
    at != null && Number.isFinite(at) ? new Date(at).toLocaleString(locale) : null;
  const acceptedAt = accepted?.eventId ? stamp(accepted.at) : null;
  const enqueuedAt = stamp(enqueued?.at);
  const acceptance = accepted?.eventId
    ? tr('已明确接受', 'Explicitly accepted')
    : tr('接受记录待核对', 'Acceptance unverified');
  const first = order?.[0]?.id === entry.id;
  const failed = push === 'failed';
  const refusal =
    failed &&
    (entry.pushError === 'auth'
      ? tr(
          '远端认证失败。请先在原 Git 工具恢复登录和写入权限。',
          'Remote authentication failed. Restore sign-in and write access in your Git tool.',
        )
      : entry.pushError === 'protected'
        ? tr(
            '远端分支受保护。请先核对原分支的推送规则。',
            'The remote branch is protected. Review its push rules first.',
          )
        : entry.pushError === 'hook_failed'
          ? tr(
              '推送钩子未通过。请先核对仓库的钩子要求。',
              'A push hook failed. Review the repository hook requirements first.',
            )
          : null);
  const attention = !!block || push === 'unknown' || localSync === 'pending';

  return (
    <div className={s.recovery}>
      <div className={s.sub}>
        <span
          className={cx(s.chip, failed && s.chipBad, attention && s.chipWarn, done && s.chipOk)}
        >
          {block
            ? tr('合并受阻', 'Merge blocked')
            : done
              ? tr('交付完成', 'Delivered')
              : checkTarget
                ? tr('合并队列', 'Merge queue')
                : tr('交付回执', 'Delivery receipt')}
        </span>{' '}
        {project.name} · <code>{entry.id}</code> ·{' '}
        {onOpenTask && !done ? (
          <button type="button" className={s.titleBtn} onClick={() => onOpenTask(entry.taskId)}>
            {entry.title}
          </button>
        ) : (
          entry.title
        )}{' '}
        · {tr('原目标', 'Original target')} <code>{targetRef}</code>
      </div>
      <h3>
        {block
          ? blockReason(block)
          : awaitingStop
            ? tr('等待停写确认', 'Waiting for stop confirmation')
            : queued
              ? first
                ? tr('正在核对目标分支', 'Checking the target branch')
                : tr('已入队', 'Queued')
              : preparing
                ? entry.state === 'rebasing'
                  ? tr('正在重放改动', 'Replaying changes')
                  : entry.state === 'verifying'
                    ? tr('正在重新验证', 'Verifying changes')
                    : tr('正在准备合并提交', 'Preparing merge commit')
                : !done && push === 'pushed' && localSync === 'synced'
                  ? tr('交付记录待核对', 'Delivery needs verification')
                  : summary.label}
      </h3>
      {block && (
        <div className={s.guide}>
          <strong>
            {tr(
              '队首已暂停，原候选和排队位置已保留。本项目后续合并将等待。',
              'The queue is paused. The original candidate keeps its place. Later merges in this project will wait.',
            )}
          </strong>
          <span>{blockGuidance(block)}</span>
          <span>
            {tr(
              '恢复后会复核原授权。若目标分支已前进，Baton 会重放改动并重新验证。授权失效时需要你重新决定。',
              'Baton will check the original approval, replay and verify changes on an advanced target, and ask again if approval expires.',
            )}
          </span>
        </div>
      )}
      {checkTarget ? (
        <>
          {order && (
            <>
              <h4>{tr('当前顺序', 'Current order')}</h4>
              <ol className={s.record}>
                {order.map((row, i) => (
                  <li key={row.id} aria-current={entry.id === row.id || undefined}>
                    <span>
                      {String(i + 1).padStart(2, '0')}　{row.title}
                      {row.id === entry.id && row.candidateId && (
                        <span className={s.candidate}>
                          {tr('候选', 'Candidate')} <code>{row.candidateId.slice(0, 12)}</code> ·{' '}
                          {targetRef}
                        </span>
                      )}
                    </span>
                    <span>
                      {row.recovery?.block
                        ? tr('已暂停', 'Paused')
                        : i === 0
                          ? tr('队首', 'First')
                          : tr(`等待第 ${i} 项完成`, `Waiting for item ${i}`)}
                    </span>
                  </li>
                ))}
              </ol>
            </>
          )}
          {!block && (
            <div className={s.guide}>
              <strong>
                {acceptance} · {tr('已入队，尚未合并', 'Enqueued, not yet merged')}
              </strong>
              <span>
                {tr(
                  '目标分支前进后会重放并重新验证，原检查不能批准变化后的代码。',
                  'If the target advances, changes are replayed and verified again. Earlier checks cannot approve changed code.',
                )}
              </span>
            </div>
          )}
        </>
      ) : (
        <>
          <h4>{tr('交付记录', 'Delivery record')}</h4>
          <ul className={s.record}>
            <li>
              <span>{acceptance}</span>
              <span>{acceptedAt ?? accepted?.eventId ?? '—'}</span>
            </li>
            <li>
              <span>{tr('已入队', 'Enqueued')}</span>
              <span>
                {enqueuedAt && enqueuedAt + ' · '}
                {tr('原候选', 'Original candidate')} {entry.candidateId ?? tr('未知', 'Unknown')}
              </span>
            </li>
            <li>
              <span>
                {revision
                  ? tr('已生成合并提交', 'Merge commit created')
                  : tr('合并提交待核对', 'Merge commit unverified')}
              </span>
              <code>{revision ?? '—'}</code>
            </li>
            <li>
              <span>
                {push === 'unknown' ? tr('远端待核实', 'Remote unverified') : pushLabel(push)}
              </span>
              <code>
                <span>
                  {remoteName ?? tr('远端未知', 'Remote unknown')}/{targetRef}
                </span>
                {push === 'pushed' && revision && <span> · {revision.slice(0, 12)}</span>}
              </code>
            </li>
            <li>
              <span>{syncLabel(localSync)}</span>
              <code>
                {targetRef}
                {localSync === 'synced' && revision && ' · ' + revision.slice(0, 12)}
              </code>
            </li>
          </ul>
          {refusal && <p className={s.errInline}>{refusal}</p>}
          <div className={cx(s.guide, push === 'failed' && s.boxDanger)}>
            {done
              ? tr(
                  '后续 CI 结果尚需另行核对，交付回执不包含后续检查结论。',
                  'Check subsequent CI separately. This delivery receipt does not include later checks.',
                )
              : push === 'pushed' && localSync === 'synced' && !completeReceipt
                ? tr(
                    '交付记录缺少合并提交或远端信息，请先核对原条目。',
                    'The merge commit or remote is missing. Check the original entry.',
                  )
                : summary.detail}
          </div>
        </>
      )}
      <ExecutionStatus execution={entry.execution} />
      <details className={s.evidence}>
        <summary>{tr('核对目标和交付依据', 'Review target and delivery evidence')}</summary>
        <div>
          {project.name} · {tr('原目标', 'Original target')} <code>{targetRef}</code>
          {remoteName && (
            <span>
              {' '}
              → {remoteName}/{targetRef}
            </span>
          )}
        </div>
        {block && (
          <div>
            {tr(`第 ${block.generation} 次阻塞`, `Block generation ${block.generation}`)} ·{' '}
            {tr('首次发现', 'First seen')} {stamp(block.firstSeen) ?? '—'}
          </div>
        )}
        <div>
          {tr('条目', 'Entry')} <code>{entry.id}</code> · {tr('任务', 'Task')}{' '}
          <code>{entry.taskId}</code>
        </div>
        <div>
          {tr('原候选', 'Original candidate')} <code>{entry.candidateId ?? '—'}</code>
          {entry.specVersion != null &&
            tr(` · 契约 v${entry.specVersion}`, ` · Contract v${entry.specVersion}`)}
        </div>
        {block?.expectedHead && (
          <div>
            {tr('原预期提交', 'Expected head')} <code>{block.expectedHead}</code>
          </div>
        )}
        {binding.operationId && (
          <div>
            {tr('原操作', 'Original operation')} <code>{binding.operationId}</code>
          </div>
        )}
        {accepted?.eventId && (
          <div>
            {tr('接受事件', 'Acceptance event')} <code>{accepted.eventId}</code>
            {acceptedAt && ' · ' + acceptedAt}
          </div>
        )}
        {enqueuedAt && (
          <div>
            {tr('入队时间', 'Enqueued at')} {enqueuedAt}
          </div>
        )}
        {entry.mergedAt && (
          <div>
            {tr('合并记录', 'Merge record')} {entry.mergedAt}
          </div>
        )}
        {entry.previewStatus === 'conflict_risk' && (
          <div className={s.warnLine}>
            {tr('冲突风险', 'Conflict risk')} {entry.previewNote}
          </div>
        )}
        {children}
      </details>
      {!active &&
        !primary &&
        !withdraw &&
        !done &&
        canWrite &&
        push !== 'unknown' &&
        push !== 'pushing' && (
          <p className={s.sub}>
            {tr(
              '当前没有获准的恢复操作，请等待队列更新。',
              'No recovery action is currently authorized. Wait for a queue update.',
            )}
          </p>
        )}
      <div className={s.actions}>
        {done && onOpenTask && (
          <button type="button" className={b.ghost} onClick={() => onOpenTask(entry.taskId)}>
            {historyOnly
              ? tr('查看任务历史', 'View task history')
              : tr('查看交付依据', 'View evidence')}
          </button>
        )}
        {withdraw && (
          <>
            <button
              type="button"
              disabled={busy}
              className={b.secondary}
              onClick={() => dialog.current?.showModal()}
            >
              {tr('移出队列', 'Remove from queue')}
            </button>
            <dialog
              ref={dialog}
              className={cx(f.surface, d.dialog)}
              aria-labelledby={headingId}
              onCancel={(e) => {
                if (busy) e.preventDefault();
              }}
              onClick={(e) => {
                if (!busy) closeOnBackdropClick(e, () => dialog.current?.close());
              }}
            >
              <div className={s.titleRow}>
                <h2 id={headingId} className={d.heading}>
                  {tr('移出本条合并？', 'Remove this merge?')}
                </h2>
                <button
                  type="button"
                  className={b.icon}
                  aria-label={tr('关闭', 'Close')}
                  onClick={() => dialog.current?.close()}
                >
                  <CloseIcon />
                </button>
              </div>
              <p>
                {project.name} · {entry.title} → <code>{targetRef}</code>
              </p>
              <p className={s.sub}>
                {tr(
                  '移出后保留原候选，本条目不会继续写入目标。仍有效的候选将回到「等你验收」，再次入队需要重新确认。',
                  'Removal keeps the candidate and stops this entry from writing to the target. A valid candidate returns for review. Enqueueing again requires a new approval.',
                )}
              </p>
              <div className={s.actions}>
                <button type="button" className={b.ghost} onClick={() => dialog.current?.close()}>
                  {tr('取消', 'Cancel')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className={b.primary}
                  onClick={() => {
                    dialog.current?.close();
                    onRecover('withdraw');
                  }}
                >
                  {tr('移出', 'Remove')}
                </button>
              </div>
            </dialog>
          </>
        )}
        {primary ? (
          <button
            type="button"
            className={b.primary}
            disabled={busy}
            onClick={() => onRecover(primary)}
          >
            {primary === 'retry_push'
              ? tr('重试推送', 'Retry push')
              : primary === 'sync_local'
                ? tr('重新检查本地', 'Recheck local branch')
                : tr('重新检查', 'Re-check')}
          </button>
        ) : (
          onBack && (
            <button type="button" className={b.primary} onClick={onBack}>
              {backLabel ?? tr('返回今天', 'Back to Today')}
            </button>
          )
        )}
      </div>
    </div>
  );
}

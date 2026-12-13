import { useRef, useState } from 'react';
import { type Locale, tr as translate, useI18n } from '../i18n';
import type { ReportDecisionView } from '../types';
import type { ReportViewProps, TaskReportData } from './ReportView';
import type { useReportSession } from './ReportSession';
import { TodayViewActions } from './TodayViewActions';
import b from '../styles/button.module.css';
import s from './ReportView.module.css';
import d from './ReportDecision.module.css';

function validateCommitSubject(message: string, locale?: Locale): string | null {
  const first = message.split(/\r?\n/)[0]?.trim() ?? '';
  if (!first)
    return translate('提交说明首行不能为空', 'Commit subject line cannot be empty', locale);
  if (first.length > 72)
    return translate(
      `标题 ${first.length} 个字符，超过 72 字符限制`,
      `Subject is ${first.length} characters, exceeding the 72-character limit`,
      locale,
    );
  return null;
}

type Translate = ReturnType<typeof useI18n>['tr'];
interface Props extends Pick<ReportViewProps, 'onOpenMergeQueue' | 'onOpenTask'> {
  report: TaskReportData;
  decision: ReportDecisionView;
  session: ReturnType<typeof useReportSession>;
  criteria: Map<string, string>;
  canWrite: boolean;
}

function reasonFor(
  report: TaskReportData,
  action: 'enqueue' | 'rework',
  canWrite: boolean,
  tr: Translate,
) {
  const enqueue = action === 'enqueue';
  const reason = enqueue ? report.enqueueDisabledReason : report.reworkDisabledReason;
  if (reason) return reason;
  if (!report.decision?.locator.candidateId) return tr('缺少候选版本', 'No candidate');
  if (!canWrite) return tr('当前仅可查看', 'Read only');
  const allowed = enqueue ? report.canEnqueue : report.canRework;
  return allowed === true && reason === null
    ? null
    : tr('未确认操作权限', 'Permission unconfirmed');
}

export function decisionLabel(report: TaskReportData, canWrite: boolean, tr: Translate) {
  const facts = report.decision?.disposition;
  if (facts?.returned) return tr('已退回修复', 'Returned for rework');
  if (facts?.enqueued?.state === 'merged') return tr('已合并', 'Merged');
  if (facts?.enqueued) return tr('已有入队记录', 'Queue entry recorded');
  if (facts?.accepted) return tr('已接受', 'Accepted');
  return reasonFor(report, 'enqueue', canWrite, tr)
    ? tr('不能入队', 'Cannot enqueue')
    : tr('可入队', 'Ready to enqueue');
}

function Receipts({
  decision,
  onOpenMergeQueue,
  onOpenTask,
}: Pick<Props, 'decision' | 'onOpenMergeQueue' | 'onOpenTask'>) {
  const { tr } = useI18n();
  const { accepted, enqueued, returned, delivery } = decision.disposition;
  const push = {
    pushed: tr('已推送', 'Pushed'),
    failed: tr('推送失败', 'Push failed'),
    not_pushed: tr('未推送', 'Not pushed'),
    pushing: tr('推送中', 'Pushing'),
    unknown: tr('推送状态未知', 'Push status unknown'),
  };
  const unknown = tr('未确认', 'Unconfirmed');
  return (
    <section
      className={d.receipts}
      aria-label={tr('本次处置记录', 'Result disposition')}
      role="region"
    >
      <dl aria-live="polite">
        <div>
          <dt>{tr('接受', 'Acceptance')}</dt>
          <dd>
            {accepted ? (
              <>
                {tr('已接受', 'Accepted')} · <code>{accepted.eventId}</code>
              </>
            ) : (
              unknown
            )}
          </dd>
        </div>
        <div>
          <dt>{tr('入队', 'Queue')}</dt>
          <dd data-testid={enqueued ? 'report-enqueued-banner' : undefined}>
            {enqueued ? (
              <>
                {tr('已入队', 'Enqueued')} · <code>{enqueued.entryId}</code> · {enqueued.state}
                {onOpenMergeQueue && (
                  <button
                    className={s.linkBtn}
                    type="button"
                    onClick={() => onOpenMergeQueue(enqueued.entryId)}
                  >
                    {tr('查看合并条目', 'View merge entry')}
                  </button>
                )}
              </>
            ) : (
              unknown
            )}
          </dd>
        </div>
        <div>
          <dt>{tr('退回', 'Rework')}</dt>
          <dd>
            {returned ? (
              <>
                {tr('已退回', 'Returned')} · <code>{returned.taskId}</code>
                {onOpenTask && (
                  <button
                    className={s.linkBtn}
                    type="button"
                    onClick={() => onOpenTask(returned.taskId)}
                  >
                    {tr('查看修复任务', 'View follow-up')}
                  </button>
                )}
              </>
            ) : (
              unknown
            )}
          </dd>
        </div>
        <div>
          <dt>{tr('本地', 'Local')}</dt>
          <dd>
            {delivery?.localSync === 'synced'
              ? tr('本地已同步', 'Synced locally')
              : delivery?.localSync === 'pending'
                ? tr('本地待同步', 'Local sync pending')
                : unknown}
            {delivery?.revision && (
              <>
                {' '}
                · <code>{delivery.revision.slice(0, 8)}</code>
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>{tr('远端', 'Remote')}</dt>
          <dd>
            {push[delivery?.push ?? 'unknown']}
            {delivery?.remoteName && (
              <>
                {' '}
                · <code>{delivery.remoteName}</code>
              </>
            )}
          </dd>
        </div>
      </dl>
      {delivery?.targetRef && <code>{delivery.targetRef}</code>}
    </section>
  );
}

export function ReportDecision({
  report,
  decision,
  canWrite,
  session,
  criteria,
  onOpenMergeQueue,
  onOpenTask,
}: Props) {
  const { tr, locale } = useI18n();
  const { view, locator, destination, disposition } = decision;
  const [edit, setEdit] = useState(false);
  const [message, setMessage] = useState(report.commitMessage ?? '');
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = report.assurance?.acceptance.map(({ id, text }) => [id, text] as const) ?? [
    ...criteria,
  ];
  const feedback = [
    ...items.filter(([id]) => selected.includes(id)).map(([id, text]) => id + ' · ' + text),
    reason.trim(),
  ].join('\n');
  const commitError =
    report.commitMessage === undefined && !message.trim()
      ? null
      : edit || message !== report.commitMessage
        ? validateCommitSubject(message, locale)
        : null;
  const enqueueReason = reasonFor(report, 'enqueue', canWrite, tr);
  const reworkReason = reasonFor(report, 'rework', canWrite, tr);
  const canConfirm = !reworkReason && reason.trim() && feedback.length <= 4000;
  const matchingView =
    view &&
    locator.candidateId &&
    view.key.kind === 'candidate' &&
    view.key.projectId === locator.projectId &&
    view.key.taskId === locator.taskId &&
    view.key.objectId === locator.candidateId &&
    view.key.version === locator.resultVersion;
  const hasReceipt =
    disposition.enqueued || disposition.returned || disposition.accepted || disposition.delivery;
  return (
    <div className={d.decision}>
      {hasReceipt && (
        <Receipts decision={decision} onOpenMergeQueue={onOpenMergeQueue} onOpenTask={onOpenTask} />
      )}
      <div className={d.destination}>
        <strong>{tr('合并目标', 'Merge target')}</strong>
        <code>
          {destination.targetRef ?? tr('目标未知', 'Unknown target')}
          {destination.targetHead && ' · ' + destination.targetHead.slice(0, 8)}
        </code>
        <span>
          {destination.pushAfterMerge === null
            ? tr('尚未确认合并后是否推送。', 'Push policy unknown.')
            : destination.pushAfterMerge
              ? tr('合并成功后自动推送', 'Auto-push after merge') +
                (destination.remote
                  ? ' · ' + destination.remote
                  : tr('，远端未知', ', unknown remote'))
              : tr('合并后不自动推送。', 'No automatic push after merge.')}
        </span>
      </div>
      {destination.text && destination.pushAfterMerge !== null && (
        <p className={d.detail}>{destination.text}</p>
      )}
      {!enqueueReason && (
        <div className={s.commitSection} data-testid="report-commit-section">
          <p className={s.commitLine}>
            {tr('压缩为 1 个提交', 'Squash into one commit')}
            <button
              type="button"
              className={s.linkBtn}
              aria-expanded={edit}
              onClick={() => setEdit(!edit)}
            >
              {edit
                ? tr('收起提交说明', 'Hide commit message')
                : report.commitMessage === undefined
                  ? tr('填写提交说明（可选）', 'Add an optional commit message')
                  : tr('查看/编辑提交说明', 'View/edit commit message')}
            </button>
          </p>
          {edit && (
            <div className={s.commitEditor}>
              <textarea
                className={s.commitTextarea}
                rows={5}
                aria-label={tr('提交说明', 'Commit message')}
                spellCheck={false}
                value={message}
                maxLength={20000}
                onChange={(e) => setMessage(e.target.value)}
              />
              <p className={s.commitHint}>
                {report.commitMessage === undefined && !message.trim()
                  ? tr(
                      '留空将使用服务生成的提交说明。',
                      'Leave blank to use the service-generated message.',
                    )
                  : message === report.commitMessage
                    ? tr('使用默认生成的提交说明', 'Using the default commit message')
                    : tr(
                        '已修改提交说明，入队时将使用你的版本',
                        'Your edited message will be used when enqueued',
                      )}
              </p>
            </div>
          )}
          {commitError && (
            <p className={s.commitHintBad} role="alert">
              {commitError}
            </p>
          )}
        </div>
      )}
      {!open ? (
        <div className={d.controls}>
          {view && matchingView && <TodayViewActions control={view} disabled={!canWrite} />}
          <div>
            <button
              ref={trigger}
              type="button"
              className={b.secondary}
              disabled={!!reworkReason}
              aria-describedby={reworkReason ? 'rework-disabled' : undefined}
              onClick={() => setOpen(true)}
            >
              {tr('退回修复', 'Send back for rework')}
            </button>
            {reworkReason && <span id="rework-disabled">{reworkReason}</span>}
          </div>
          <div>
            <button
              type="button"
              className={b.primary}
              disabled={!!enqueueReason || !!commitError}
              aria-describedby={enqueueReason ? 'enqueue-disabled' : undefined}
              onClick={() =>
                session.submit({
                  method: 'merge_enqueue',
                  commitMessage: message.trim() || undefined,
                })
              }
            >
              {tr('加入合并队列', 'Add to merge queue')}
            </button>
            {enqueueReason && <span id="enqueue-disabled">{enqueueReason}</span>}
          </div>
        </div>
      ) : (
        <form
          className={d.form}
          onSubmit={(event) => {
            event.preventDefault();
            if (canConfirm) session.submit({ method: 'task_rework', reason: feedback });
          }}
        >
          <p className={d.detail}>
            {tr('候选', 'Candidate')} <code>{locator.candidateId?.slice(0, 8)}</code> ·{' '}
            {tr('保留原报告', 'Keep the original report')}
          </p>
          <h2>{tr('退回修复', 'Send back for rework')}</h2>
          <p>
            {tr(
              '说明尚未满足的行为，退回后将创建修复草稿。',
              'Keep this report and create a follow-up draft with the current scope.',
            )}
            {report.repairRounds !== undefined &&
              report.maxRepairs !== undefined &&
              tr(
                `修复轮已用 ${report.repairRounds}/${report.maxRepairs}。`,
                ` Repair rounds used: ${report.repairRounds}/${report.maxRepairs}.`,
              )}
          </p>
          {items.length > 0 && (
            <fieldset disabled={!canWrite}>
              <legend>{tr('哪些条件没有满足？', 'Which criteria were not met?')}</legend>
              {items.map(([id, text]) => (
                <label key={id}>
                  <input
                    type="checkbox"
                    checked={selected.includes(id)}
                    onChange={(event) =>
                      setSelected(
                        event.target.checked
                          ? [...selected, id]
                          : selected.filter((value) => value !== id),
                      )
                    }
                  />
                  {id} · {text}
                </label>
              ))}
            </fieldset>
          )}
          <label htmlFor="rework-reason">
            {tr(
              '请说明未满足的条件和期望的行为（必填）',
              'Describe the unmet condition and expected behavior (required)',
            )}
          </label>
          <textarea
            className={d.feedback}
            autoFocus
            required
            id="rework-reason"
            aria-label={tr('退回原因', 'Rework reason')}
            rows={4}
            readOnly={!canWrite}
            maxLength={4000}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <p className={d.scope}>
            {tr(
              '继续沿用当前范围。如需增加文件或改变验收标准，请单独修订契约。',
              'Keep the current scope. Revise the contract separately to add files or change criteria.',
            )}
          </p>
          {feedback.length > 4000 && (
            <p role="alert">
              {tr(
                '条件与说明合计最多 4000 字。',
                'Limit the criteria and feedback to 4,000 characters.',
              )}
            </p>
          )}
          {reworkReason && <p>{reworkReason}</p>}
          <div className={s.actions}>
            <button
              type="button"
              className={b.ghost}
              disabled={session.busy}
              onClick={() => {
                setOpen(false);
                setReason('');
                setSelected([]);
                requestAnimationFrame(() => trigger.current?.focus());
              }}
            >
              {tr('取消', 'Cancel')}
            </button>
            <button type="submit" className={b.primary} disabled={!canConfirm}>
              {tr('确认退回修复', 'Confirm rework')}
            </button>
          </div>
        </form>
      )}
      {session.error && <p role="alert">{session.error}</p>}
      {session.busy && (
        <div role="status" className={s.actions}>
          {!session.verifying ? (
            tr('正在提交…', 'Submitting…')
          ) : session.reading ? (
            tr('正在核对本次处置…', 'Verifying the disposition…')
          ) : (
            <>
              {tr(
                '尚未确认本次操作结果，请核对原记录。',
                'Outcome unconfirmed. Check the original record.',
              )}
              <button type="button" className={b.secondary} onClick={session.recheck}>
                {tr('重新核对', 'Check again')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

import { type ReactNode, useId, useRef, useState } from 'react';
import { type Locale, tr as translate, useI18n } from '../i18n';
import type { ReportDecisionView } from '../types';
import type { TaskReportData } from './ReportView';
import type { useReportSession } from './ReportSession';
import { TaskFocus, DetailBranch, DetailCode, InlinePanel } from './TaskDetail';
import t from './TaskDetail.module.css';
import { TodayViewActions } from './TodayViewActions';
import a from '../styles/alert.module.css';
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

function displayBranch(targetRef: string | null | undefined, locale?: Locale): string {
  if (!targetRef) return translate('目标未知', 'Unknown target', locale);
  return targetRef.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\//, '');
}

type Translate = ReturnType<typeof useI18n>['tr'];
interface Props {
  report: TaskReportData;
  decision: ReportDecisionView;
  session: ReturnType<typeof useReportSession>;
  criteria: Map<string, string>;
  canWrite: boolean;
  evidence?: ReactNode;
  onEvidence: () => void;
  warnings: string[];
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

export function ReportDecision({
  report,
  decision,
  canWrite,
  session,
  criteria,
  evidence,
  onEvidence,
  warnings,
}: Props) {
  const { tr, locale } = useI18n();
  const { view, locator, destination } = decision;
  const [edit, setEdit] = useState(false);
  const [message, setMessage] = useState(report.commitMessage ?? '');
  const [panel, setPanel] = useState<'return' | 'risks' | 'enqueue'>();
  const open = panel === 'return';
  const [reason, setReason] = useState('');
  const [reasonDirty, setReasonDirty] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const commitErrId = useId();
  const reworkErrId = useId();
  const returnTrigger = useRef<HTMLButtonElement>(null);
  const enqueueTrigger = useRef<HTMLButtonElement>(null);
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
  const reworkError =
    feedback.length > 4000
      ? tr('条件与说明合计最多 4000 字。', 'Limit the criteria and feedback to 4,000 characters.')
      : reasonDirty && !reason.trim()
        ? tr('请填写退回原因。', 'Please enter a rework reason.')
        : null;
  const canConfirm = !reworkReason && reason.trim() && feedback.length <= 4000;
  const matchingView =
    view &&
    locator.candidateId &&
    view.key.kind === 'candidate' &&
    view.key.projectId === locator.projectId &&
    view.key.taskId === locator.taskId &&
    view.key.objectId === locator.candidateId &&
    view.key.version === locator.resultVersion;
  const branch = displayBranch(destination.targetRef, locale);
  const pushSummary =
    destination.pushAfterMerge === null
      ? tr('尚未确认合并后是否推送。', 'Push policy unknown.')
      : destination.pushAfterMerge
        ? tr('合并成功后自动推送', 'Auto-push after merge') +
          (destination.remote ? ' · ' + destination.remote : tr('，远端未知', ', unknown remote'))
        : tr('合并后不自动推送。', 'No automatic push after merge.');

  const risk = warnings.length > 0;
  const missing = decision.review.missingEvidence.length;
  const title = session.verifying
    ? tr('本次操作结果待核对', 'Checking this operation')
    : !locator.candidateId
      ? tr('缺少本次候选，暂不能入队', 'Candidate unavailable for enqueueing')
      : !destination.targetRef
        ? tr('缺少合并目标', 'No merge target')
        : enqueueReason && missing
          ? tr(
              `缺少 ${missing} 项依据，暂不能入队`,
              `${missing} missing records prevent enqueueing`,
            )
          : enqueueReason
            ? tr('当前不能入队', 'Enqueueing unavailable')
            : risk
              ? tr('已完成，入队前请核对例外', 'Completed with exceptions to review')
              : tr('已完成，尚未合并', 'Completed, not merged');
  const cancel = () => {
    const trigger = open ? returnTrigger : enqueueTrigger;
    setPanel(undefined);
    setEdit(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };
  const verifyTarget = panel === 'enqueue' && !session.busy;
  return (
    <TaskFocus
      icon={session.busy ? 'wait' : enqueueReason || risk ? 'warn' : 'ok'}
      title={<span data-testid="report-l0">{title}</span>}
      body={
        !session.busy && (
          <>
            {evidence}
            <span>{pushSummary}</span>
            {enqueueReason && <p id="enqueue-disabled">{enqueueReason}</p>}
            {reworkReason && reworkReason !== enqueueReason && (
              <p id="rework-disabled">{reworkReason}</p>
            )}
          </>
        )
      }
      actions={
        (!panel || session.busy) && (
          <>
            {view && matchingView && <TodayViewActions control={view} disabled={!canWrite} />}
            {enqueueReason && !session.busy && (
              <button type="button" className={b.secondary} onClick={onEvidence}>
                {tr('核对交付条件', 'Check delivery requirements')}
              </button>
            )}
            <button
              ref={enqueueTrigger}
              type="button"
              className={b.primary}
              disabled={!!enqueueReason}
              aria-describedby={enqueueReason ? 'enqueue-disabled' : undefined}
              onClick={() => setPanel(risk ? 'risks' : 'enqueue')}
            >
              {risk && !enqueueReason
                ? tr('核对交付风险', 'Review delivery risks')
                : tr('加入合并队列', 'Add to merge queue')}
            </button>
            <button
              ref={returnTrigger}
              type="button"
              className={b.secondary}
              disabled={!!reworkReason}
              aria-describedby={
                reworkReason
                  ? reworkReason === enqueueReason
                    ? 'enqueue-disabled'
                    : 'rework-disabled'
                  : undefined
              }
              onClick={() => setPanel('return')}
            >
              {tr('退回修复', 'Send back for rework')}
            </button>
          </>
        )
      }
    >
      {panel === 'risks' && (
        <InlinePanel disabled={session.busy} returnFocus={enqueueTrigger} onClose={cancel}>
          <strong>{tr('核对交付风险', 'Review delivery risks')}</strong>
          {warnings.map((warning, i) => (
            <p key={i}>{warning}</p>
          ))}
          <button className={t.link} type="button" onClick={onEvidence}>
            {tr('查看批准与缺项', 'View approvals and omissions')}
          </button>
          <div className={t.actions}>
            <button
              type="button"
              className={b.primary}
              disabled={!!enqueueReason}
              onClick={() => setPanel('enqueue')}
            >
              {tr('继续核对目标', 'Review target')}
            </button>
            <button type="button" className={b.secondary} onClick={cancel}>
              {tr('取消', 'Cancel')}
            </button>
          </div>
        </InlinePanel>
      )}
      {verifyTarget && (
        <InlinePanel disabled={session.busy} returnFocus={enqueueTrigger} onClose={cancel}>
          <strong>{tr('确认交付目标', 'Confirm delivery target')}</strong>
          <dl className={t.dataList}>
            <div>
              <dt>{tr('本次候选', 'Candidate')}</dt>
              <dd>
                <DetailCode>{locator.candidateId}</DetailCode> {tr('契约', 'Contract')} v
                {locator.specVersion}
              </dd>
            </div>
            <div>
              <dt>{tr('目标分支', 'Target branch')}</dt>
              <dd>
                <DetailBranch name={destination.targetRef && branch} fallback={branch} />{' '}
                {destination.targetHead && <DetailCode>{destination.targetHead}</DetailCode>}
              </dd>
            </div>
            <div>
              <dt>{tr('自动推送', 'Auto-push')}</dt>
              <dd>{pushSummary}</dd>
            </div>
          </dl>
          <p>
            {tr(
              '入队后在目标分支上重放并复验，通过后才会提交。',
              'After enqueueing, the change is replayed and verified against the target before committing.',
            )}
          </p>
          <span data-testid="report-commit-section">
            <button
              type="button"
              className={t.link}
              aria-expanded={edit}
              onClick={() => setEdit(!edit)}
            >
              {edit
                ? tr('收起提交说明', 'Hide commit message')
                : report.commitMessage === undefined
                  ? tr('填写提交说明（可选）', 'Add an optional commit message')
                  : tr('查看/编辑提交说明', 'View/edit commit message')}
            </button>
          </span>
          {!enqueueReason && edit && (
            <div className={s.commitEditor}>
              <textarea
                className={s.commitTextarea}
                rows={5}
                aria-label={tr('提交说明', 'Commit message')}
                aria-invalid={commitError ? true : undefined}
                aria-describedby={commitError ? commitErrId : undefined}
                spellCheck={false}
                value={message}
                maxLength={20000}
                onChange={(e) => setMessage(e.target.value)}
              />
              <p className={s.commitHint}>
                {report.commitMessage === undefined && !message.trim()
                  ? tr(
                      '留空将使用服务生成的提交说明，合并时压缩为 1 个提交。',
                      'Leave blank to use the service-generated message. Squashed into one commit.',
                    )
                  : message === report.commitMessage
                    ? tr(
                        '使用默认生成的提交说明，合并时压缩为 1 个提交。',
                        'Using the default commit message. Squashed into one commit.',
                      )
                    : tr(
                        '已修改提交说明，入队时将使用你的版本。',
                        'Your edited message will be used when enqueued.',
                      )}
              </p>
              {commitError && (
                <p id={commitErrId} className={a.fieldError} role="alert">
                  {commitError}
                </p>
              )}
            </div>
          )}
          {!enqueueReason && !edit && commitError && (
            <p className={a.fieldError} role="alert">
              {commitError}
            </p>
          )}

          <div className={t.actions}>
            <button
              type="button"
              className={b.primary}
              disabled={!!enqueueReason || !!commitError}
              onClick={() =>
                session.submit({
                  method: 'merge_enqueue',
                  commitMessage: message.trim() || undefined,
                })
              }
            >
              {tr('确认入队', 'Confirm enqueue')}
            </button>
            <button type="button" className={b.secondary} onClick={cancel}>
              {tr('取消', 'Cancel')}
            </button>
          </div>
        </InlinePanel>
      )}
      {open && !session.busy && (
        <InlinePanel
          disabled={session.busy}
          returnFocus={returnTrigger}
          onClose={() => {
            cancel();
            setReason('');
            setReasonDirty(false);
            setSelected([]);
          }}
        >
          <form
            className={d.form}
            onSubmit={(event) => {
              event.preventDefault();
              setReasonDirty(true);
              if (canConfirm) session.submit({ method: 'task_rework', reason: feedback });
            }}
          >
            <h2>{tr('退回修复', 'Send back for rework')}</h2>
            <p className={d.formLead}>
              {tr(
                '说明尚未满足的行为，退回后将保留原报告并创建修复草稿。',
                'Describe what fell short. This report stays preserved and a follow-up draft is created.',
              )}
              {report.repairRounds !== undefined &&
                report.maxRepairs !== undefined &&
                tr(
                  ` 修复轮已用 ${report.repairRounds}/${report.maxRepairs}。`,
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
                    <span>
                      <span className={d.acCode}>{id}</span> {text}
                    </span>
                  </label>
                ))}
              </fieldset>
            )}
            <label className={d.fieldLabel} htmlFor="rework-reason">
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
              aria-invalid={reworkError ? true : undefined}
              aria-describedby={reworkError ? reworkErrId : undefined}
              rows={4}
              readOnly={!canWrite}
              maxLength={4000}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                if (!reasonDirty) setReasonDirty(true);
              }}
            />
            {reworkError && (
              <p id={reworkErrId} className={a.fieldError} role="alert">
                {reworkError}
              </p>
            )}
            <p className={d.scope}>
              {tr(
                '继续沿用当前范围。如需增加文件或改变验收标准，请单独修订契约。',
                'Keep the current scope. Revise the contract separately to add files or change criteria.',
              )}
            </p>
            {reworkReason && <p className={d.detail}>{reworkReason}</p>}
            <div className={t.actions}>
              <button type="submit" className={b.primary} disabled={!canConfirm}>
                {tr('确认退回修复', 'Confirm rework')}
              </button>
              <button
                type="button"
                className={b.secondary}
                disabled={session.busy}
                onClick={() => {
                  cancel();
                  setReason('');
                  setReasonDirty(false);
                  setSelected([]);
                }}
              >
                {tr('取消', 'Cancel')}
              </button>
            </div>
          </form>
        </InlinePanel>
      )}
      {session.error && (
        <p className={d.sessionError} role="alert">
          {session.error}
        </p>
      )}
      {session.busy && (
        <div role="status" className={d.sessionStatus}>
          {!session.verifying ? (
            tr('正在提交…', 'Submitting…')
          ) : session.reading ? (
            tr('正在核对本次处置…', 'Verifying the disposition…')
          ) : (
            <>
              <span>
                {tr(
                  '尚未确认本次操作结果，请核对原记录。',
                  'Outcome unconfirmed. Check the original record.',
                )}
              </span>
              <button type="button" className={b.secondaryCompact} onClick={session.recheck}>
                {tr('重新核对', 'Check again')}
              </button>
            </>
          )}
        </div>
      )}
    </TaskFocus>
  );
}

export function ReportSignoff({
  criteria,
  candidate,
  version,
  control,
  changesControl,
  busy,
  onReview,
}: {
  criteria: Array<[string, string]>;
  candidate: string;
  version: number;
  control: (checked: boolean) => ReactNode;
  changesControl: (text: string) => ReactNode;
  busy: boolean;
  onReview?: () => void;
}) {
  const { tr } = useI18n();
  const [checked, setChecked] = useState(false);
  const [mode, setMode] = useState<'approve' | 'changes'>();
  const [feedback, setFeedback] = useState('');
  const [feedbackDirty, setFeedbackDirty] = useState(false);
  const changesErrId = useId();
  const changesError =
    feedbackDirty && !feedback.trim()
      ? tr('请填写修改说明。', 'Please describe the requested changes.')
      : null;
  return (
    <TaskFocus
      icon="eye"
      title={
        <span data-testid="report-l0">
          {criteria.length
            ? tr(
                `还需你核对 ${criteria.length} 项验收条件`,
                `Review ${criteria.length} acceptance criteria`,
              )
            : tr('等待你核对当前候选', 'Review this candidate')}
        </span>
      }
      body={
        <span data-testid="report-human-acceptance-need">
          {tr(
            '请核对当前候选与证据，决定是否验收。通过后仍需单独决定是否入队。',
            'Review the candidate and evidence. Enqueueing requires a separate decision.',
          )}
        </span>
      }
      actions={
        !mode && (
          <>
            <button
              type="button"
              className={b.primary}
              disabled={busy}
              onClick={() => setMode('approve')}
            >
              {tr('核对并验收', 'Review and approve')}
            </button>
            <button
              type="button"
              className={b.secondary}
              disabled={busy}
              onClick={() => setMode('changes')}
            >
              {tr('要求修改', 'Request changes')}
            </button>
          </>
        )
      }
    >
      {mode === 'changes' && (
        <InlinePanel
          disabled={busy}
          onClose={() => {
            setMode(undefined);
            setFeedback('');
            setFeedbackDirty(false);
          }}
        >
          <strong>{tr('要求继续修改', 'Request changes')}</strong>
          <label>
            {tr(
              '未满足的条件或复现步骤（必填）',
              'Unmet criteria or reproduction steps (required)',
            )}
            <textarea
              className={d.feedback}
              rows={4}
              required
              autoFocus
              disabled={busy}
              aria-invalid={changesError ? true : undefined}
              aria-describedby={changesError ? changesErrId : undefined}
              value={feedback}
              onChange={(e) => {
                setFeedback(e.target.value);
                if (!feedbackDirty) setFeedbackDirty(true);
              }}
            />
          </label>
          {changesError && (
            <p id={changesErrId} className={a.fieldError} role="alert">
              {changesError}
            </p>
          )}
          <div className={t.actions}>
            {changesControl(feedback.trim())}
            <button
              type="button"
              className={b.secondary}
              disabled={busy}
              onClick={() => {
                setMode(undefined);
                setFeedback('');
                setFeedbackDirty(false);
              }}
            >
              {tr('取消', 'Cancel')}
            </button>
          </div>
        </InlinePanel>
      )}
      {mode === 'approve' && (
        <InlinePanel
          disabled={busy}
          onClose={() => {
            setMode(undefined);
            setChecked(false);
          }}
        >
          <strong>
            {tr('人工验收', 'Manual acceptance')} <DetailCode>{candidate}</DetailCode>{' '}
            {tr('契约', 'Contract')} v{version}
          </strong>
          {criteria.map(([id, text]) => (
            <p key={id}>
              <DetailCode>{id}</DetailCode> {text}
            </p>
          ))}
          {onReview && (
            <button type="button" className={t.link} onClick={onReview}>
              {tr('核对本版改动', 'Review this diff')}
            </button>
          )}
          <label className={t.checkLine}>
            <input
              type="checkbox"
              disabled={busy}
              checked={checked}
              onChange={(event) => setChecked(event.target.checked)}
            />
            {tr(
              '我已核对当前候选，符合验收条件',
              'I verified this candidate against the acceptance criteria',
            )}
          </label>
          <p>
            {tr(
              '本次只记录验收结果，不会加入合并队列。',
              'This records acceptance only. It will not enqueue the change.',
            )}
          </p>
          <div className={t.actions}>
            {control(checked)}
            <button
              type="button"
              className={b.secondary}
              disabled={busy}
              onClick={() => {
                setMode(undefined);
                setChecked(false);
              }}
            >
              {tr('取消', 'Cancel')}
            </button>
          </div>
        </InlinePanel>
      )}
    </TaskFocus>
  );
}

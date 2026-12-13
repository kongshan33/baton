import { useState } from 'react';
import { questionText, optionDetails, optionLabel } from '../draft-question';
import { tr as trStatic, useI18n, type Locale } from '../i18n';
import type {
  CoordinatorProgressView,
  CoordinatorToolCallView,
  InferredAnswer,
  OpenQuestion,
} from '../types';
import b from '../styles/button.module.css';
import s from './DraftView.module.css';

interface Props {
  question: OpenQuestion | null;
  inferredAnswer: InferredAnswer | null;
  allowDelegate: boolean;
  selected: string | null;
  onSelect: (option: string | null) => void;
  onLater: () => void;
  disabled: boolean;
  progress: CoordinatorProgressView | null;
  answering: boolean;
  retrying?: boolean;
  retryError?: string | null;
  agentsHref?: string;
  onAnswer: (
    questionId: string,
    choice: {
      optionId?: string;
      optionIndex?: number;
      coordinatorDecides?: boolean;
      inferred?: boolean;
    },
  ) => void;
  onManualEdit: () => void;
  onRetryAutoDraft?: () => void;
  onNavigate?: (href: string) => void;
}

function formatToolCall(call: CoordinatorToolCallView, locale: Locale): string {
  if (call.tool === 'Read' && call.target)
    return trStatic(`读了 ${call.target}`, `Read ${call.target}`, locale);
  if (call.tool === 'Grep' && call.target)
    return trStatic(`搜索 ${call.target}`, `Searched ${call.target}`, locale);
  if (call.tool === 'Glob' && call.target)
    return trStatic(`查找 ${call.target}`, `Found ${call.target}`, locale);
  return [call.tool, call.target].filter(Boolean).join(' ');
}

/**
 * Renders the top decision/progress zone on the Draft View (Task 29.2):
 * - Coordinator unavailable fallback + manual edit entry (R26.25)
 * - Coordinator budget exceeded notice (R26.7)
 * - Coordinator live progress tool calls + collapsed thinking summary labeled "摘要" (R26.14–15)
 * - Single blocking question with 2–4 options + 1 recommended + coordinator_decides (R6.4)
 * - Inferred answer confirmation "我理解你选的是 X，对吗？" (R26.23)
 */
export function DraftQuestionCard({
  question,
  inferredAnswer,
  allowDelegate,
  selected,
  onSelect,
  onLater,
  disabled,
  progress,
  answering,
  retrying = false,
  retryError = null,
  agentsHref,
  onAnswer,
  onManualEdit,
  onRetryAutoDraft,
  onNavigate,
}: Props) {
  const { locale, tr } = useI18n();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const suggestionKey = JSON.stringify(inferredAnswer);
  const inferredOption =
    inferredAnswer && question && inferredAnswer.questionId === question.id
      ? question.options[inferredAnswer.optionIndex]
      : undefined;
  const inferredLabel =
    inferredOption && (!inferredAnswer?.optionId || inferredAnswer.optionId === inferredOption.id)
      ? optionLabel(inferredOption)
      : '';
  const budget = progress?.status === 'budget_exceeded' || progress?.budgetExceeded;
  const canAnswer = !disabled && !answering;
  const choice = question?.options.find((option) => option.id === selected);
  const delegate = allowDelegate && selected === 'coordinator_decides';

  return (
    <section aria-live="polite">
      {(progress?.status === 'unavailable' || budget) && (
        <div className={s.unavailCard} role="status">
          <p className={s.unavailTitle}>
            {budget
              ? tr('自动整理已达本次上限', 'Auto-drafting reached its limit')
              : tr('协调者暂时不可用', 'Coordinator unavailable')}
          </p>
          <p className={s.unavailReason}>
            {progress?.unavailableReason ||
              tr(
                '已保留最近一次有效内容，可以手工填写或重试。',
                'The latest valid draft is available for manual editing or a retry.',
              )}
          </p>
          <div className={s.barActs}>
            <button
              type="button"
              className={b.primaryCompact}
              disabled={disabled}
              onClick={onManualEdit}
            >
              {tr('手工填写契约', 'Fill contract manually')}
            </button>
            {onRetryAutoDraft && (
              <button
                type="button"
                className={b.ghostCompact}
                disabled={retrying}
                onClick={onRetryAutoDraft}
              >
                {retrying ? tr('正在重试…', 'Retrying…') : tr('重试自动整理', 'Retry auto-draft')}
              </button>
            )}
            {agentsHref && (
              <a
                className={s.reasonLink}
                href={agentsHref}
                onClick={
                  onNavigate
                    ? (e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                        e.preventDefault();
                        onNavigate(agentsHref);
                      }
                    : undefined
                }
              >
                {tr('查看 Agent 状态', 'Check Agent status')}
              </a>
            )}
          </div>
          {retryError && (
            <p className={s.fine} role="alert">
              {retryError}
            </p>
          )}
        </div>
      )}

      {progress &&
        (progress.status === 'running' ||
          progress.toolCalls.length > 0 ||
          Boolean(progress.thinkingSummary)) && (
          <div className={s.invCard} data-testid="coordinator-progress">
            <div className={s.qhead}>
              <span className={s.kindNeutral}>
                {progress.status === 'running'
                  ? tr('协调者调查中', 'Coordinator inspecting')
                  : tr('协调者调查', 'Coordinator inspection')}
              </span>
              <span className={s.qwhy}>
                {tr(
                  '只读调查仓库内容，不修改文件',
                  'Read-only repository inspection; no files modified',
                )}
              </span>
            </div>
            {progress.toolCalls.length > 0 && (
              <ul className={s.tools}>
                {progress.toolCalls.map((call, idx) => (
                  <li key={idx}>
                    <code>{formatToolCall(call, locale)}</code>
                  </li>
                ))}
              </ul>
            )}
            {progress.thinkingSummary && (
              <details className={s.summaryDetails}>
                <summary>
                  {tr('思考摘要', 'Thinking summary')}{' '}
                  <span className={s.tag}>{tr('摘要', 'Summary')}</span>
                </summary>
                <p className={s.summaryText}>{progress.thinkingSummary}</p>
                <p className={s.fine}>
                  {tr(
                    '由协调者提供的摘要，不是原始思考过程；只用于显示，不作为契约依据。',
                    'Summary provided by the coordinator, not raw chain-of-thought; for display only and not part of the contract.',
                  )}
                </p>
              </details>
            )}
          </div>
        )}

      {question && (
        <article className={s.qcard} data-testid="blocking-question">
          <div className={s.qhead}>
            <span className={s.kind}>{tr('待确认问题', 'Blocking Question')}</span>
            <span className={s.qwhy}>
              {tr(
                '影响范围、验收或授权，一次只确认一个',
                'Affects scope, acceptance, or authorization; one at a time',
              )}
            </span>
          </div>
          <h2 className={s.qtext}>{questionText(question)}</h2>
          <p className={s.hintq}>
            {question.fromDiscussion
              ? tr('讨论中的选择需要再次确认。', 'Confirm the choice from your discussion.')
              : tr(
                  '确认只会记录答复并更新草稿。开工还需要你确认。',
                  'Your answer updates the draft. Starting requires a separate confirmation.',
                )}
          </p>
          <div className={s.opts} role="radiogroup" aria-label={questionText(question)}>
            {question.options.slice(0, 4).map((opt, idx) => {
              const { reason, patch } = optionDetails(opt);
              return (
                <label key={opt.id || idx}>
                  <input
                    type="radio"
                    name="blocking-answer"
                    checked={selected === opt.id}
                    disabled={!canAnswer || !opt.id || opt.id === 'coordinator_decides'}
                    onChange={() => onSelect(opt.id)}
                  />
                  <span>
                    <b>{optionLabel(opt)}</b>
                    {opt.recommended && <i className={s.recTag}>{tr('推荐', 'Recommended')}</i>}
                    {question.fromDiscussion && opt.recommended && (
                      <span className={s.tag}>{tr('讨论中选的', 'From discussion')}</span>
                    )}
                    {reason && <small>{reason}</small>}
                    {opt.recommended && !reason && (
                      <small>{tr('未提供推荐理由', 'No reason supplied')}</small>
                    )}
                    {patch != null && (
                      <small>
                        {tr('将更新', 'Will update')} · {JSON.stringify(patch)}
                      </small>
                    )}
                  </span>
                </label>
              );
            })}
            {allowDelegate && (
              <label>
                <input
                  type="radio"
                  name="blocking-answer"
                  checked={delegate}
                  disabled={!canAnswer}
                  onChange={() => onSelect('coordinator_decides')}
                />
                <span>
                  {tr('由协调者决定并记录', 'Let coordinator decide & record')}
                  <small>
                    {tr(
                      '采用推荐的验收行为，不扩大操作范围。',
                      'Use the recommended acceptance behavior within the current scope.',
                    )}
                  </small>
                </span>
              </label>
            )}
          </div>
          <div className={s.answerActions}>
            <button type="button" className={b.ghost} disabled={answering} onClick={onLater}>
              {tr('稍后回答', 'Answer later')}
            </button>
            <button
              type="button"
              className={b.primary}
              disabled={!canAnswer || (!choice && !delegate)}
              onClick={() =>
                onAnswer(
                  question.id,
                  delegate ? { coordinatorDecides: true } : { optionId: choice?.id },
                )
              }
            >
              {tr('确认并查看草稿', 'Confirm and review draft')}
            </button>
          </div>

          {!selected &&
            inferredAnswer &&
            inferredAnswer.questionId === question.id &&
            inferredLabel &&
            dismissed !== suggestionKey && (
              <div className={s.inferredBox} role="status" data-testid="inferred-answer">
                <span>
                  {tr(
                    `我理解你选的是 ${inferredLabel}，对吗？`,
                    `I understand you chose "${inferredLabel}", is that right?`,
                  )}
                </span>
                <button
                  type="button"
                  className={b.primaryCompact}
                  disabled={!canAnswer}
                  onClick={() =>
                    onAnswer(question.id, {
                      inferred: true,
                      optionIndex: inferredAnswer.optionIndex,
                    })
                  }
                >
                  {tr('确认选择', 'Confirm choice')}
                </button>
                <button
                  type="button"
                  className={b.secondaryCompact}
                  disabled={!canAnswer}
                  onClick={() => setDismissed(suggestionKey)}
                >
                  {tr('不对，我自己选', 'Choose another option')}
                </button>
                {inferredAnswer.quote && (
                  <span className={s.inferredQuote}>
                    {tr(
                      `来自你的讨论：“${inferredAnswer.quote}”`,
                      `From your discussion: "${inferredAnswer.quote}"`,
                    )}
                  </span>
                )}
              </div>
            )}
        </article>
      )}
    </section>
  );
}

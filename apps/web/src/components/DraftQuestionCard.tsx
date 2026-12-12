import { useState } from 'react';
import { cx } from '../cx';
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
  progress: CoordinatorProgressView | null;
  answering: boolean;
  answerError: string | null;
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
  progress,
  answering,
  answerError,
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
  const inferredLabel =
    inferredAnswer && question && inferredAnswer.questionId === question.id
      ? (inferredAnswer.optionText ?? question.options[inferredAnswer.optionIndex]?.text ?? '')
      : '';

  return (
    <section aria-live="polite">
      {progress?.status === 'unavailable' && (
        <div className={s.unavailCard} role="status">
          <p className={s.unavailTitle}>{tr('协调者暂时不可用', 'Coordinator unavailable')}</p>
          <p className={s.unavailReason}>
            {progress.unavailableReason ||
              tr(
                '当前无法自动整理契约，你可以直接手工填写，或稍后重试。',
                'Auto-drafting is currently unavailable. You can fill in the contract manually or retry.',
              )}
          </p>
          <div className={s.barActs}>
            <button type="button" className={b.primaryCompact} onClick={onManualEdit}>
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

      {(progress?.status === 'budget_exceeded' || progress?.budgetExceeded) && (
        <div className={s.unavailCard} role="status">
          <p className={s.unavailTitle}>
            {tr('自动整理已达本次上限', 'Auto-drafting reached its limit')}
          </p>
          <p className={s.unavailReason}>
            {tr(
              '已保留最近一次有效内容，你可以直接手工填写契约，或重新尝试自动整理。',
              'The latest valid draft has been kept. You can fill in the contract manually or retry auto-drafting.',
            )}
          </p>
          <div className={s.barActs}>
            <button type="button" className={b.primaryCompact} onClick={onManualEdit}>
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
          <p className={s.qtext}>{question.text}</p>
          {question.fromDiscussion && (
            <p className={s.hintq}>
              {tr(
                '该问题来自导入的讨论，点一下确认才算数。',
                'This question came from an imported discussion; click to confirm.',
              )}
            </p>
          )}
          <div className={s.opts}>
            {question.options.slice(0, 4).map((opt, idx) => (
              <button
                key={opt.id || idx}
                type="button"
                className={cx(
                  b.secondary,
                  question.fromDiscussion && opt.recommended && s.optFromd,
                )}
                disabled={answering}
                onClick={() => onAnswer(question.id, { optionId: opt.id, optionIndex: idx })}
              >
                <span>{opt.text}</span>
                {opt.recommended && <i className={s.recTag}>{tr('推荐', 'Recommended')}</i>}
                {question.fromDiscussion && opt.recommended && (
                  <span className={s.tag}>{tr('讨论中选的', 'From discussion')}</span>
                )}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={s.delegate}
            disabled={answering}
            onClick={() => onAnswer(question.id, { coordinatorDecides: true })}
          >
            {tr('由协调者决定并记录', 'Let coordinator decide & record')}
          </button>

          {inferredAnswer &&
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
                  disabled={answering}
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
                  disabled={answering}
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

          {answerError && (
            <p className={s.fine} role="alert">
              {answerError}
            </p>
          )}
        </article>
      )}
    </section>
  );
}

import { cx } from '../cx';
import type {
  CoordinatorProgressView,
  CoordinatorToolCallView,
  InferredAnswer,
  OpenQuestion,
} from '../types';
import s from './DraftView.module.css';

interface Props {
  question: OpenQuestion | null;
  inferredAnswer: InferredAnswer | null;
  progress: CoordinatorProgressView | null;
  answering: boolean;
  answerError: string | null;
  onAnswer: (
    questionId: string,
    choice: { optionId?: string; optionIndex?: number; coordinatorDecides?: boolean },
  ) => void;
  onManualEdit: () => void;
}

function formatToolCall(call: CoordinatorToolCallView): string {
  if (call.tool === 'Read' && call.target) return `读了 ${call.target}`;
  if (call.tool === 'Grep' && call.target) return `搜索 ${call.target}`;
  if (call.tool === 'Glob' && call.target) return `查找 ${call.target}`;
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
  onAnswer,
  onManualEdit,
}: Props) {
  const inferredLabel =
    inferredAnswer && question && inferredAnswer.questionId === question.id
      ? (inferredAnswer.optionText ?? question.options[inferredAnswer.optionIndex]?.text ?? '')
      : '';

  return (
    <section aria-live="polite">
      {progress?.status === 'unavailable' && (
        <div className={s.unavailCard} role="status">
          <p className={s.unavailTitle}>协调者暂时不可用</p>
          <p className={s.unavailReason}>
            {progress.unavailableReason ||
              '当前没有可用的已认证协调者，你可以直接手工填写契约字段。'}
          </p>
          <div>
            <button type="button" className={cx(s.mini, s.miniOk)} onClick={onManualEdit}>
              手工填写契约
            </button>
          </div>
        </div>
      )}

      {(progress?.status === 'budget_exceeded' || progress?.budgetExceeded) && (
        <div className={s.unavailCard} role="status">
          <p className={s.unavailTitle}>协调者未在预算内完成整理</p>
          <p className={s.unavailReason}>
            已保留最近一次有效输出或原始目标，你可以继续讨论或手工补全契约字段。
          </p>
          <div>
            <button type="button" className={cx(s.mini, s.miniOk)} onClick={onManualEdit}>
              手工编辑契约
            </button>
          </div>
        </div>
      )}

      {progress &&
        (progress.status === 'running' ||
          progress.toolCalls.length > 0 ||
          Boolean(progress.thinkingSummary)) && (
          <div className={s.invCard} data-testid="coordinator-progress">
            <div className={s.qhead}>
              <span className={cx(s.kind, s.kindNeutral)}>
                {progress.status === 'running' ? '协调者调查中' : '协调者调查'}
              </span>
              <span className={s.qwhy}>只读调查仓库内容，不修改文件</span>
            </div>
            {progress.toolCalls.length > 0 && (
              <ul className={s.tools}>
                {progress.toolCalls.map((call, idx) => (
                  <li key={idx}>
                    <code>{formatToolCall(call)}</code>
                  </li>
                ))}
              </ul>
            )}
            {progress.thinkingSummary && (
              <details className={s.summaryDetails}>
                <summary>
                  思考摘要 <span className={s.tag}>摘要</span>
                </summary>
                <p className={s.summaryText}>{progress.thinkingSummary}</p>
                <p className={s.fine}>
                  由协调者提供的摘要，不是原始思考过程；只用于显示，不作为契约依据。
                </p>
              </details>
            )}
          </div>
        )}

      {question && (
        <article className={s.qcard} data-testid="blocking-question">
          <div className={s.qhead}>
            <span className={s.kind}>待确认问题</span>
            <span className={s.qwhy}>影响范围、验收或授权，一次只确认一个</span>
          </div>
          <p className={s.qtext}>{question.text}</p>
          {question.fromDiscussion && (
            <p className={s.hintq}>该问题来自导入的讨论，点一下确认才算数。</p>
          )}
          <div className={s.opts}>
            {question.options.slice(0, 4).map((opt, idx) => (
              <button
                key={opt.id || idx}
                type="button"
                className={cx(s.opt, question.fromDiscussion && opt.recommended && s.optFromd)}
                disabled={answering}
                onClick={() => onAnswer(question.id, { optionId: opt.id, optionIndex: idx })}
              >
                <span>{opt.text}</span>
                {opt.recommended && <i className={s.recTag}>推荐</i>}
                {question.fromDiscussion && opt.recommended && (
                  <span className={s.tag}>讨论中选的</span>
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
            由协调者决定并记录
          </button>

          {inferredAnswer && inferredAnswer.questionId === question.id && inferredLabel && (
            <div className={s.inferredBox} role="status" data-testid="inferred-answer">
              <span>我理解你选的是 {inferredLabel}，对吗？</span>
              <button
                type="button"
                className={cx(s.mini, s.miniOk)}
                disabled={answering}
                onClick={() =>
                  onAnswer(question.id, {
                    optionId:
                      inferredAnswer.optionId ?? question.options[inferredAnswer.optionIndex]?.id,
                    optionIndex: inferredAnswer.optionIndex,
                  })
                }
              >
                确认选择
              </button>
              {inferredAnswer.quote && (
                <span className={s.inferredQuote}>来自你的讨论：“{inferredAnswer.quote}”</span>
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

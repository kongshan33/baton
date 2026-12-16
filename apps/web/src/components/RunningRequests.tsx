import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '../api';
import { useAction } from '../hooks/useAction';
import { useI18n } from '../i18n';
import type { TaskAuthorizationCheck } from '../types';
import type { RunningTaskDetail } from './RunningView';
import { ActionButton } from './ActionButton';
import { TaskFocus, DetailCode, DetailStatus, DetailIcon, InlinePanel } from './TaskDetail';
import { ErrorLine } from './Message';
import b from '../styles/button.module.css';
import s from './RunningView.module.css';
import t from './TaskDetail.module.css';

type RunningRequestItem = RunningTaskDetail['requests'][number];

function mentionsAgentContext(question: string): boolean {
  return /agent|qa|认证|额度|quota|reviewer|审查者|certif|harness/i.test(question);
}

function useRequestWrite(taskId: string) {
  const client = useQueryClient();
  const { tr } = useI18n();
  return async (method: 'tasks_approve' | 'tasks_answer', params: object) => {
    try {
      await api(method, { taskId, ...params });
    } catch (error) {
      if (error instanceof ApiError && [403, 409].includes(error.status)) {
        await Promise.all(
          [['task-detail', taskId], ['needs-you'], ['identity']].map((queryKey) =>
            client.invalidateQueries({ queryKey }),
          ),
        );
        throw new Error(
          tr(
            '请求或权限已变化，请刷新并核对最新待办。',
            'Request or access changed. Refresh and check current items.',
          ),
        );
      }
      throw error;
    }
  };
}

export function authorizationRequest(request: RunningRequestItem) {
  return (
    request.kind === 'blocker' &&
    (request.question === 'Current authorization no longer permits execution' ||
      request.question === 'Execution needs current authorization')
  );
}
export function AuthorizationFocus({
  request,
  check,
  canResolve,
  hasWorkspace,
  onRead,
  onResolved,
  onProof,
  children,
}: {
  request: RunningRequestItem;
  check?: TaskAuthorizationCheck;
  canResolve: boolean;
  hasWorkspace: boolean;
  onRead: () => Promise<TaskAuthorizationCheck | undefined>;
  onResolved: (msg: string) => Promise<void>;
  onProof: () => void;
  children: ReactNode;
}) {
  const { tr } = useI18n();
  const [expanded, setExpanded] = useState(false);
  const write = useRequestWrite(request.taskId);
  const refresh = useAction(onRead);
  const answer = useAction(async () => {
    const current = await onRead();
    if (
      !current?.allowed ||
      current.requestId !== request.id ||
      current.policyVersion !== check?.policyVersion
    )
      throw new Error(
        tr('授权已变化，请核对最新状态。', 'Authorization changed. Review it again.'),
      );
    await write('tasks_answer', {
      requestId: request.id,
      text: tr('已核对当前项目授权。', 'Current project authorization reviewed.'),
    });
    await onResolved(
      tr(
        '已记录核对结果。请单独确认是否继续任务。',
        'Review recorded. Resume separately when ready.',
      ),
    );
  });
  const state = (value?: boolean) => (
    <DetailStatus tone={value == null ? 'sub' : value ? 'ok' : 'warn'}>
      {value == null
        ? tr('未知', 'Unknown')
        : value
          ? tr('允许', 'Allowed')
          : tr('不允许', 'Denied')}
    </DetailStatus>
  );
  const locked = answer.state === 'ok' || answer.state === 'pending' || refresh.state === 'pending';
  return (
    <TaskFocus
      icon={check?.allowed ? 'info' : 'shield'}
      title={
        check?.allowed
          ? tr('当前授权核对通过，原请求仍待处理', 'Current policy checked. Request still open.')
          : tr('当前项目授权不允许继续执行', 'Current project authorization blocks execution')
      }
      body={
        check?.allowed ? (
          tr(
            '可以单独确认核对结果。继续时仍需检查原策略版本与派工条件。',
            'Record your review separately. Resuming requires the original policy and dispatch checks.',
          )
        ) : (
          <>
            {!hasWorkspace && tr('还没有创建工作区。', 'No workspace has been created. ')}
            {check?.launch && check.deliver && !check.workspace
              ? tr(
                  '请项目所有者核对工作区路径及其授权范围。',
                  'Ask the project owner to check workspace access.',
                )
              : tr(
                  '请项目所有者核对启动和交付权限。',
                  'Ask the project owner to check launch and delivery permissions.',
                )}
          </>
        )
      }
      actions={
        !expanded && (
          <button type="button" className={b.primary} onClick={() => setExpanded(true)}>
            {tr('查看授权要求', 'View required permissions')}
          </button>
        )
      }
    >
      {expanded ? (
        <InlinePanel disabled={locked} onClose={() => setExpanded(false)}>
          <strong>
            {!check
              ? tr(
                  '本次授权未通过，具体缺项未知',
                  'Authorization failed. Missing permissions are unknown.',
                )
              : check.allowed
                ? tr('本次核对已通过', 'Check passed')
                : tr('本次授权未通过', 'Authorization failed')}
          </strong>
          <dl className={t.dataList}>
            <div>
              <dt>{tr('启动权限', 'Launch')}</dt>
              <dd className={s.permission}>
                {state(check?.launch)} {tr('启动开发执行者', 'Launch an executor')}
              </dd>
            </div>
            <div>
              <dt>{tr('交付权限', 'Delivery')}</dt>
              <dd className={s.permission}>
                {state(check?.deliver)}
                {tr('向任务工作区发送指令', 'Deliver instructions to the workspace')}
              </dd>
            </div>
            <div>
              <dt>{tr('工作区', 'Workspace')}</dt>
              <dd>
                {check?.workspace
                  ? state(true)
                  : check
                    ? tr('尚未创建或未获准', 'Not created or unauthorized')
                    : state()}
              </dd>
            </div>
          </dl>
          <p>
            {tr(
              '重新核对只读取当前项目策略。文字答复无法授予权限。',
              'Checking only reads current project policy. Text replies cannot grant access.',
            )}
          </p>
          <button type="button" className={t.link} onClick={onProof}>
            {tr('查看原始记录', 'View original record')}
            <DetailIcon name="next" size={13} />
          </button>
          <div className={t.actions}>
            {check?.allowed && canResolve && (
              <ActionButton
                state={answer.state}
                error={answer.error}
                disabled={locked}
                onClick={() => void answer.run()}
              >
                {tr('确认已核对授权', 'Confirm authorization review')}
              </ActionButton>
            )}
            <button
              type="button"
              disabled={locked}
              className={check?.allowed ? b.secondary : b.primary}
              onClick={() => void refresh.run()}
            >
              {refresh.state === 'pending'
                ? tr('正在核对…', 'Checking…')
                : tr('重新核对授权', 'Recheck authorization')}
            </button>
            <button
              type="button"
              disabled={locked}
              className={b.ghost}
              onClick={() => setExpanded(false)}
            >
              {tr('收起', 'Close')}
            </button>
          </div>
          {refresh.error && <ErrorLine text={refresh.error} />}
          {refresh.state === 'ok' && (
            <div role="status">
              {check?.allowed
                ? tr('已重新核对，权限满足。', 'Rechecked. Permissions available.')
                : tr(
                    '已重新核对，仍无法确认所需权限。',
                    'Rechecked. Permissions remain unconfirmed.',
                  )}
            </div>
          )}
        </InlinePanel>
      ) : (
        children
      )}
    </TaskFocus>
  );
}
export function HumanAcceptanceNeedCard({
  taskId,
  candidateId,
  request,
  onResolved,
  children,
  manual,
}: {
  children: ReactNode;
  manual: string[];
  taskId: string;
  candidateId: string;
  request: RunningRequestItem;
  onResolved: (msg: string) => Promise<void>;
}) {
  const { tr } = useI18n();
  const write = useRequestWrite(taskId);

  const [mode, setMode] = useState<'accept' | 'changes' | null>(null);
  const [checked, setChecked] = useState(false);
  const [changesText, setChangesText] = useState('');

  const approveAction = useAction(async () => {
    await write('tasks_approve', {
      candidateId,
      ...(request.kind === 'acceptance' &&
      request.question === 'Human acceptance required for candidate ' + candidateId
        ? { requestId: request.id }
        : {}),
      source: 'command_center',
    });
    await onResolved(tr('已确认验收通过。', 'Candidate approved.'));
  });

  const requestChangesAction = useAction(async () => {
    const trimmed = changesText.trim();
    if (!trimmed) return;
    await write('tasks_answer', {
      requestId: request.id,
      text: trimmed,
    });
    setChangesText('');
    setMode(null);
    await onResolved(tr('已提交继续修改意见。', 'Change request submitted.'));
  });

  const submitted = [approveAction.state, requestChangesAction.state].some(
    (state) => state === 'pending' || state === 'ok',
  );

  return (
    <div data-testid="human-acceptance-need-card" data-request-id={request.id}>
      <TaskFocus
        icon="eye"
        title={
          manual.length
            ? tr(
                '还需你核对 ' + manual.length + ' 项条件',
                'Review ' + manual.length + ' remaining criteria',
              )
            : tr('需要你决定是否通过人工验收', 'Human acceptance required')
        }
        body={
          <>
            {manual.length === 1
              ? manual[0]
              : tr('请逐项核对当前候选 ', 'Review the current candidate ')}{' '}
            {manual.length !== 1 && <DetailCode>{candidateId}</DetailCode>}{' '}
            {tr('通过后仍需单独决定是否入队。', 'Queueing is a separate decision.')}
          </>
        }
        actions={
          !mode && (
            <>
              <button
                type="button"
                className={b.primary}
                disabled={submitted}
                onClick={() => setMode('accept')}
              >
                {tr('核对并验收', 'Review and approve')}
              </button>
              <button
                type="button"
                className={b.secondary}
                disabled={submitted}
                onClick={() => setMode('changes')}
              >
                {tr('要求修改', 'Request changes')}
              </button>
            </>
          )
        }
      >
        {mode === 'accept' ? (
          <InlinePanel
            disabled={submitted}
            onClose={() => {
              setChecked(false);
              setMode(null);
            }}
          >
            <strong>
              {tr('确认本版人工验收', 'Confirm acceptance')} <DetailCode>{candidateId}</DetailCode>
            </strong>
            {manual.map((text, i) => (
              <p key={i}>{text}</p>
            ))}
            <label className={s.checkLine}>
              <input
                type="checkbox"
                checked={checked}
                disabled={submitted}
                onChange={(event) => setChecked(event.target.checked)}
              />
              {tr('我已逐项核对本版验收条件', 'I checked each criterion for this candidate')}
            </label>
            <div className={t.actions}>
              <ActionButton
                type="button"
                state={approveAction.state}
                error={approveAction.error}
                timedOut={approveAction.timedOut}
                pendingLabel={tr('确认中…', 'Approving…')}
                disabled={submitted || !checked}
                onClick={() => void approveAction.run()}
              >
                {tr('确认验收通过', 'Approve & Complete')}
              </ActionButton>

              <button
                type="button"
                className={b.secondary}
                disabled={submitted}
                onClick={() => {
                  setChecked(false);
                  setMode(null);
                }}
              >
                {tr('返回', 'Back')}
              </button>
            </div>
          </InlinePanel>
        ) : mode === 'changes' ? (
          <InlinePanel disabled={submitted} onClose={() => setMode(null)}>
            <form
              className={s.answer}
              onSubmit={(e) => {
                e.preventDefault();
                if (!submitted && changesText.trim()) void requestChangesAction.run();
              }}
            >
              <label>
                {tr('修改意见', 'Requested changes')}
                <textarea
                  className={s.replyInput}
                  aria-label={tr('修改意见', 'Requested changes')}
                  placeholder={tr('输入需要继续修改的原因…', 'Describe the changes needed…')}
                  value={changesText}
                  onChange={(e) => setChangesText(e.target.value)}
                />
              </label>
              <div className={t.actions}>
                <ActionButton
                  type="submit"
                  variant="primary"
                  state={requestChangesAction.state}
                  error={requestChangesAction.error}
                  timedOut={requestChangesAction.timedOut}
                  pendingLabel={tr('发送中…', 'Sending…')}
                  disabled={submitted || !changesText.trim()}
                >
                  {tr('发送修改意见', 'Send feedback')}
                </ActionButton>
                <button
                  type="button"
                  className={b.secondary}
                  disabled={submitted}
                  onClick={() => setMode(null)}
                >
                  {tr('返回', 'Back')}
                </button>
              </div>
            </form>
          </InlinePanel>
        ) : (
          children
        )}
      </TaskFocus>
    </div>
  );
}
export function GenericNeedCard({
  taskId,
  request,
  onOpenAgents,
  onResolved,
  children,
}: {
  children?: ReactNode;
  taskId: string;
  request: RunningRequestItem;
  onOpenAgents?: () => void;
  onResolved: (msg: string) => Promise<void>;
}) {
  const { tr } = useI18n();
  const write = useRequestWrite(taskId);
  const [replyText, setReplyText] = useState('');

  const answerAction = useAction(async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    await write('tasks_answer', {
      requestId: request.id,
      text: trimmed,
    });
    setReplyText('');
    await onResolved(tr('已发送答复。', 'Reply sent.'));
  });

  const submitted = answerAction.state === 'pending' || answerAction.state === 'ok';
  const options = Array.isArray(request.options) ? request.options.filter(Boolean) : [];
  const showAgentsLink = Boolean(onOpenAgents && mentionsAgentContext(request.question));

  const [expanded, setExpanded] = useState(false);
  return (
    <div data-testid="decision-need-card" data-request-id={request.id}>
      <TaskFocus
        icon="info"
        title={tr('需要你决定', 'Needs your decision')}
        body={request.question}
        actions={
          !expanded && (
            <button className={b.primary} type="button" onClick={() => setExpanded(true)}>
              {tr('答复协调者', 'Reply to coordinator')}
            </button>
          )
        }
      >
        {expanded ? (
          <InlinePanel disabled={submitted} onClose={() => setExpanded(false)}>
            {options.length > 0 && (
              <div
                className={s.optionRow}
                role="group"
                aria-label={tr('快捷选项', 'Quick options')}
              >
                {options.map((opt) => (
                  <button
                    key={opt}
                    type="button"
                    className={b.secondary}
                    disabled={submitted}
                    onClick={() => void answerAction.run(opt)}
                  >
                    {opt}
                  </button>
                ))}
              </div>
            )}
            <form
              className={s.answer}
              onSubmit={(e) => {
                e.preventDefault();
                if (!submitted && replyText.trim()) void answerAction.run(replyText);
              }}
            >
              <textarea
                className={s.replyInput}
                aria-label={tr('输入答复', 'Enter reply')}
                placeholder={tr('输入你的决定或答复…', 'Type your decision or reply…')}
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
              />
              <div className={t.actions}>
                <ActionButton
                  type="submit"
                  state={answerAction.state}
                  error={answerAction.error}
                  timedOut={answerAction.timedOut}
                  pendingLabel={tr('发送中…', 'Sending…')}
                  disabled={submitted || !replyText.trim()}
                >
                  {tr('发送答复', 'Send reply')}
                </ActionButton>
                {showAgentsLink && (
                  <button type="button" className={b.ghostCompact} onClick={onOpenAgents}>
                    {tr('查看 Agent 状态', 'View Agent status')}
                  </button>
                )}
                <button
                  type="button"
                  className={b.secondary}
                  disabled={submitted}
                  onClick={() => setExpanded(false)}
                >
                  {tr('返回', 'Back')}
                </button>
              </div>
            </form>
          </InlinePanel>
        ) : (
          children
        )}
      </TaskFocus>
    </div>
  );
}

import { useState } from 'react';
import { api, ApiError } from '../api';
import { cx } from '../cx';
import { useAction } from '../hooks/useAction';
import { useConfirmLeave } from '../hooks/useConsolePage';
import { useI18n } from '../i18n';
import { stateLabel } from '../model';
import type {
  DraftPrefill,
  DraftPrefillTakeRequest,
  DraftResolveRequest,
  DraftStatusReply,
  ProjectView,
  Task,
} from '../types';
import { DraftEntryNotice, useLandingRead } from './DraftLanding';
import { ErrorLine } from './Message';
import a from '../styles/alert.module.css';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import s from './DraftLanding.module.css';

interface Props {
  project: ProjectView;
  offline: boolean;
  onBack: () => void;
  onCreated: (taskId: string) => void;
  onLocated: (entry: DraftResolveRequest) => void;
}

export function QuickDraft({ request, ...props }: Props & { request: DraftPrefillTakeRequest }) {
  const { tr } = useI18n();
  const result = useLandingRead<DraftPrefill>('draft_prefill_take', request);
  if (!result) return <p role="status">{tr('正在读取快速输入…', 'Opening quick input…')}</p>;
  const draft = result.data;
  if (
    !draft ||
    draft.intent !== 'complete' ||
    draft.projectId !== props.project.id ||
    !/^quick:[a-z0-9_-]{8,128}$/i.test(draft.inputId) ||
    typeof draft.goal !== 'string'
  ) {
    return <DraftEntryNotice prefill error={result.error} onBack={props.onBack} />;
  }
  return <QuickEditor draft={draft} {...props} />;
}

function QuickEditor({
  draft,
  project,
  offline,
  onBack,
  onCreated,
  onLocated,
}: Props & { draft: DraftPrefill }) {
  const { tr, locale } = useI18n();
  const { projectId, inputId } = draft;
  const [goal, setGoal] = useState(() =>
    [draft.goal, ...(draft.attachments ?? []).map(({ name, text }) => name + '\n' + text)].join(
      '\n\n',
    ),
  );
  const [status, setStatus] = useState<DraftStatusReply>();
  // A lookup proves which task owns the input ID, never which text arrived.
  // Keep a changed retry protected even when an earlier submit finishes late.
  const [original, setOriginal] = useState<string>();
  const [differentAttempt, setDifferentAttempt] = useState(false);
  const unconfirmedText = differentAttempt || goal !== original;
  const dirty = useConfirmLeave(
    !status?.found || unconfirmedText,
    tr(
      '放弃这次快速输入？内容未保存，无法再次取出。',
      'Discard this quick input? Unsaved text cannot be retrieved again.',
    ),
  );
  const lookup = useAction<[{ result?: DraftStatusReply }]>(
    async (request) => {
      const reply = await api<DraftStatusReply>('baton_task_status', {
        projectId,
        inputId,
        source: 'quick',
      });
      if (
        reply.found
          ? reply.handoff.projectId !== projectId ||
            !reply.handoff.taskId ||
            !/^[0-9a-f]{64}$/.test(reply.handoff.revision)
          : typeof reply.pending !== 'boolean'
      )
        throw new Error(tr('无法核对任务所属项目。', 'Could not verify the project.'));
      request.result = reply;
    },
    { onSuccess: ({ result }) => setStatus(result) },
  );
  const check = () => {
    setStatus(undefined);
    void lookup.run({});
  };
  const send = useAction<[{ taskId?: string }]>(
    async (request) => {
      const receipt = await api<Pick<Task, 'id' | 'projectId' | 'status'>>('tasks_submit', {
        projectId,
        inputId,
        goal,
      });
      if (
        !receipt?.id ||
        (receipt.projectId && receipt.projectId !== projectId) ||
        (receipt.status && receipt.status !== 'DRAFT')
      )
        throw new Error(tr('未收到匹配的草稿回执。', 'No matching draft receipt.'));
      request.taskId = receipt.id;
    },
    {
      onSuccess: ({ taskId }) => {
        if (!taskId) return;
        dirty.current = false;
        onCreated(taskId);
      },
      // A timeout or lost response may hide a successful write. Read the original input once.
      onError(error) {
        if (error instanceof ApiError && error.status === 409) setDifferentAttempt(true);
        check();
      },
    },
  );
  const pending = send.state === 'pending';
  const uncertain =
    send.state === 'failed' &&
    (!status || lookup.state !== 'ok' || (!status.found && status.pending));
  const located = status?.found && status.handoff;
  const canSubmit =
    !offline && !pending && !uncertain && !located && goal.trim() && goal.length <= 100000;
  return (
    <section className={s.card}>
      <p className={s.meta}>
        {project.name} · {tr('帮我完成', 'Complete a task')}
      </p>
      <h1>{tr('核对快速输入', 'Review quick input')}</h1>
      <label className={f.field}>
        {tr('将要发送的目标与上下文', 'Goal and context to send')}
        <textarea
          rows={10}
          autoComplete="off"
          spellCheck={false}
          value={goal}
          readOnly={pending || !!located || lookup.state === 'pending'}
          onChange={(event) => setGoal(event.target.value)}
        />
      </label>
      <p>
        {tr(
          '只创建草稿。核对工作范围后，再决定是否启动。',
          'This creates a draft. Review the scope before deciding whether to start.',
        )}
      </p>
      {goal.length > 100000 && (
        <ErrorLine
          text={tr('请将内容缩短到 100000 字符以内。', 'Shorten the text to 100,000 characters.')}
        />
      )}
      {offline && (
        <p className={cx(a.callout, a.warn)} role="status">
          {tr(
            '内容只保留在本页。重新连接后，请核对并手动提交。',
            'Your text stays on this page. Review and submit it yourself after reconnecting.',
          )}
        </p>
      )}
      {(!located || unconfirmedText) && <ErrorLine text={send.error} />}
      {located && unconfirmedText && (
        <p className={cx(a.callout, a.warn)} role="alert">
          {tr(
            '原输入已有任务，无法确认上面的修改已保存。离开前请保留这份文字。',
            'The original task exists. Your changes may be unsaved. Keep a copy before leaving.',
          )}
        </p>
      )}
      <ErrorLine text={lookup.error} />
      {lookup.state === 'pending' && (
        <p className={a.callout} role="status">
          {tr('正在查询原输入…', 'Checking the original input…')}
        </p>
      )}
      {status && (
        <p className={a.callout} role="status">
          {status.found
            ? tr('已找到原输入对应的任务', 'Found the task for the original input') +
              ' · ' +
              stateLabel(status.handoff.state, locale)
            : status.pending
              ? tr(
                  '原输入仍在等待取出，请稍后再查询。',
                  'The original input is pending. Check again later.',
                )
              : tr(
                  '暂未查到任务。已保留输入，不会自动提交。',
                  'No task found yet. Your text is preserved and will not be sent automatically.',
                )}
        </p>
      )}
      <div className={f.acts}>
        {located ? (
          located.state === 'DRAFT' && (
            <button
              type="button"
              className={b.primary}
              onClick={() =>
                onLocated({ projectId, taskId: located.taskId, revision: located.revision })
              }
            >
              {tr('查看草稿', 'View draft')}
            </button>
          )
        ) : (
          <button
            type="button"
            className={b.primary}
            disabled={!canSubmit}
            onClick={() => {
              setStatus(undefined);
              if (original === undefined) setOriginal(goal);
              else if (goal !== original) setDifferentAttempt(true);
              void send.run({});
            }}
          >
            {pending ? tr('正在创建…', 'Creating…') : tr('确认创建草稿', 'Create draft')}
          </button>
        )}
        {send.state === 'failed' && !located && (
          <button
            type="button"
            className={b.secondary}
            onClick={check}
            disabled={lookup.state === 'pending' || offline}
          >
            {tr('查询原输入', 'Check original input')}
          </button>
        )}
        <button type="button" className={b.ghost} disabled={pending} onClick={onBack}>
          {located ? tr('返回今天', 'Back to Today') : tr('取消', 'Cancel')}
        </button>
      </div>
    </section>
  );
}

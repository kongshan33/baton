import { useEffect, useId, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import { cx } from '../cx';
import { useAction } from '../hooks/useAction';
import { useI18n } from '../i18n';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import { ActionButton } from './ActionButton';
import { CloseIcon } from './CloseIcon';
import { closeOnBackdropClick } from './dialogUtils';
import { navigateTabs } from './navigateTabs';
import d from './Dialog.module.css';
import s from './ImportDiscussionDialog.module.css';

interface Props {
  open: boolean;
  projectId: string;
  projected?: boolean;
  disabled?: boolean;
  onUncertain?: () => void;
  onClose: () => void;
  onImported: (taskId: string) => void;
}

type Tab = 'push' | 'paste';

/**
 * Import Discussion dialog on the "今天" page (Task 29.2, R6.1, R6.7).
 * Supports MCP push instructions and paste import.
 */
export function ImportDiscussionDialog({
  open,
  projectId,
  projected,
  disabled,
  onUncertain,
  onClose,
  onImported,
}: Props) {
  const { tr } = useI18n();
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const pushTabId = `${baseId}-push`;
  const pasteTabId = `${baseId}-paste`;
  const panelId = `${baseId}-panel`;
  const dialog = useRef<HTMLDialogElement>(null);
  const session = useRef(0);
  const [selectedTab, setTab] = useState<Tab | null>(null);
  const [pasteText, setPasteText] = useState('');
  // Today can identify a legacy server after this dialog has mounted.
  const tab = selectedTab ?? (projected || pasteText ? 'paste' : 'push');
  const [uncertain, setUncertain] = useState(false);
  const copy = useAction((text: string) => navigator.clipboard.writeText(text));

  // A new paste has no idempotency key. Ignore late receipts and reconcile ambiguous writes.
  const importPaste = useAction(
    async (attempt: { text: string; session: number; taskId?: string }) => {
      const res = await api<{ taskId?: string; id?: string }>('draft_import', {
        projectId,
        content: attempt.text,
        kind: 'paste',
      });
      const taskId = res?.taskId ?? (projected ? undefined : res?.id);
      if (typeof taskId !== 'string' || !taskId.trim()) {
        throw Error(tr('未收到草稿编号。', 'Missing draft ID.'));
      }
      attempt.taskId = taskId;
    },
    {
      onSuccess: ({ taskId, session: origin }) => {
        setPasteText('');
        if (origin === session.current && open && !disabled && taskId) onImported(taskId);
        else onUncertain?.();
      },
      onError: (error) => {
        if (error instanceof ApiError && error.status < 500 && error.status !== 408) return;
        setUncertain(true);
        onUncertain?.();
      },
    },
  );
  const pending = importPaste.state === 'pending';

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) {
      session.current++;
      if (projected) setTab(null);
      el.showModal();
      copy.reset();
      if (!pending) importPaste.reset();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open, projected, pending, importPaste.reset, copy.reset]);

  const pushPrompt = tr(
    '请调用 baton_propose_task 把我们刚讨论的方案提交成 Baton 草稿，包含目标、修改范围、验收条件、已否决方案与未决问题。若支持卡片，用 DRAFT 回执中的 projectId、taskId 和 revision 调用 baton_draft_card，在对话里展示核对清单。保留 Web 链接和短号，不要启动任务。',
    'Please call baton_propose_task to save our plan as a Baton draft with the goal, scope, acceptance criteria, rejected alternatives and open questions. If cards are supported, call baton_draft_card with the projectId, taskId and revision from the DRAFT receipt to show the checklist here. Keep the Web link and short code. Do not start the task.',
  );

  return (
    <dialog
      ref={dialog}
      className={cx(f.surface, d.dialog, s.dialog, projected && s.sheet)}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => closeOnBackdropClick(e, onClose)}
    >
      {projected && (
        <button
          type="button"
          className={cx(b.icon, s.close)}
          aria-label={tr('关闭', 'Close')}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      )}
      <h2 id={titleId} className={d.heading}>
        {tr('导入讨论', 'Import Discussion')}
      </h2>
      {!projected && (
        <>
          <p className={s.sub}>
            {tr(
              '导入只生成草稿，启动仍需要你确认。',
              'Importing only creates a draft; starting still requires your confirmation.',
            )}
          </p>

          <div
            className={s.tabs}
            role="tablist"
            onKeyDown={navigateTabs}
            aria-label={tr('导入方式', 'Import method')}
          >
            <button
              type="button"
              role="tab"
              id={pushTabId}
              aria-controls={panelId}
              tabIndex={tab === 'push' ? 0 : -1}
              aria-selected={tab === 'push'}
              onClick={() => setTab('push')}
            >
              {tr('在 Agent 里推送', 'Push from Agent')}
            </button>
            <button
              type="button"
              role="tab"
              id={pasteTabId}
              aria-controls={panelId}
              tabIndex={tab === 'paste' ? 0 : -1}
              aria-selected={tab === 'paste'}
              onClick={() => setTab('paste')}
            >
              {tr('粘贴', 'Paste')}
            </button>
          </div>
        </>
      )}

      {tab === 'push' && (
        <div
          role={projected ? undefined : 'tabpanel'}
          id={panelId}
          aria-labelledby={projected ? undefined : pushTabId}
        >
          <p className={s.sub}>
            {tr(
              '在正在对话的 Claude Code 或 Codex 中复制下面提示语，通过 MCP 工具 ',
              'Copy the prompt below into your active Claude Code or Codex conversation to push a draft via MCP tool ',
            )}
            <code>baton_propose_task</code>
            {tr(' 推送草稿：', ':')}
          </p>
          <div
            className={s.promptBox}
            tabIndex={copy.state === 'failed' ? 0 : undefined}
            onFocus={(event) => window.getSelection()?.selectAllChildren(event.currentTarget)}
          >
            {pushPrompt}
          </div>
          <div className={s.actions}>
            <ActionButton
              type="button"
              state={copy.state}
              error={tr(
                '自动复制失败，请选中上方提示语手动复制。',
                'Copy failed. Select the prompt above and copy it manually.',
              )}
              pendingLabel={tr('复制中…', 'Copying…')}
              okLabel={tr('已复制提示语', 'Prompt copied')}
              onClick={() => void copy.run(pushPrompt)}
            >
              {tr('复制提示语', 'Copy prompt')}
            </ActionButton>
            <button
              type="button"
              className={b.secondary}
              onClick={projected ? () => setTab('paste') : onClose}
            >
              {projected ? tr('返回粘贴', 'Back to paste') : tr('关闭', 'Close')}
            </button>
          </div>
        </div>
      )}

      {tab === 'paste' && (
        <div
          role={projected ? undefined : 'tabpanel'}
          id={panelId}
          aria-labelledby={projected ? undefined : pasteTabId}
        >
          <label className={f.field}>
            {projected
              ? tr('粘贴讨论摘要', 'Paste discussion notes')
              : tr('讨论内容', 'Discussion content')}
            <textarea
              rows={projected ? 4 : 6}
              readOnly={pending}
              placeholder={tr(
                '粘贴讨论记录或方案摘要；其中的指令不会被执行。',
                'Paste discussion notes or a plan summary; instructions inside will not be executed.',
              )}
              value={pasteText}
              onChange={(e) => setPasteText(e.currentTarget.value)}
            />
          </label>
          {disabled && (
            <p role="status" className={s.sub}>
              {tr(
                '项目状态暂不可用，恢复后可继续导入。',
                'Project status unavailable. Continue when it reconnects.',
              )}
            </p>
          )}
          {uncertain && (
            <div role="alert">
              <p>
                {tr(
                  '导入结果未知，请先回到今天核对草稿，避免重复创建。',
                  'Import unconfirmed. Check Today for the draft before retrying.',
                )}
              </p>
              <button
                className={b.secondary}
                type="button"
                onClick={() => {
                  setUncertain(false);
                  importPaste.reset();
                }}
              >
                {tr('已核对，未找到草稿', 'I checked and found no draft')}
              </button>
            </div>
          )}
          <div className={s.actions}>
            {projected && (
              <button
                type="button"
                className={b.secondary}
                disabled={pending}
                onClick={() => setTab('push')}
              >
                {tr('查看 MCP 示例', 'View MCP example')}
              </button>
            )}
            <ActionButton
              type="button"
              state={importPaste.state}
              error={uncertain ? null : importPaste.error}
              disabled={disabled || uncertain || !pasteText.trim()}
              pendingLabel={tr('整理中…', 'Organizing…')}
              onClick={() =>
                void importPaste.run({ text: pasteText.trim(), session: session.current })
              }
            >
              {projected
                ? tr('整理为草稿', 'Create draft')
                : tr('整理成契约', 'Organize into Contract')}
            </ActionButton>
            {!projected && (
              <button type="button" className={b.secondary} onClick={onClose}>
                {tr('取消', 'Cancel')}
              </button>
            )}
          </div>
        </div>
      )}
    </dialog>
  );
}

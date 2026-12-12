import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { cx } from '../cx';
import { useAction } from '../hooks/useAction';
import { useI18n } from '../i18n';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import { ActionButton } from './ActionButton';
import { navigateTabs } from './navigateTabs';
import d from './Dialog.module.css';
import s from './ImportDiscussionDialog.module.css';

interface Props {
  open: boolean;
  projectId: string;
  onClose: () => void;
  onImported: (taskId: string) => void;
}

type Tab = 'push' | 'paste';

/**
 * Import Discussion dialog on the "今天" page (Task 29.2, R6.1, R6.7).
 * Supports MCP push instructions and paste import.
 */
export function ImportDiscussionDialog({ open, projectId, onClose, onImported }: Props) {
  const { tr } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<Tab>('push');
  const [pasteText, setPasteText] = useState('');
  const copy = useAction((text: string) => navigator.clipboard.writeText(text));

  const importPaste = useAction(async (text: string) => {
    const res = await api<{ taskId?: string; id?: string }>('draft_import', {
      projectId,
      content: text,
      kind: 'paste',
    });
    const taskId = res.taskId ?? res.id;
    if (taskId) onImported(taskId);
  });

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
      copy.reset();
      importPaste.reset();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open, importPaste.reset, copy.reset]);

  const pushPrompt = tr(
    '请调用 baton_propose_task 把我们刚讨论的方案提交成 Baton 草稿，包含目标、修改范围、验收条件、已否决方案与未决问题。',
    'Please call baton_propose_task to submit our discussed plan as a Baton draft, including the goal, scope, acceptance criteria, rejected alternatives, and open questions.',
  );

  return (
    <dialog
      ref={dialog}
      className={cx(f.surface, d.dialog, s.dialog)}
      aria-labelledby="import-dialog-title"
      onClose={onClose}
    >
      <h2 id="import-dialog-title" className={d.heading}>
        {tr('导入讨论', 'Import Discussion')}
      </h2>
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
          id="import-push"
          aria-controls="import-panel"
          tabIndex={tab === 'push' ? 0 : -1}
          aria-selected={tab === 'push'}
          onClick={() => setTab('push')}
        >
          {tr('在 Agent 里推送', 'Push from Agent')}
        </button>
        <button
          type="button"
          role="tab"
          id="import-paste"
          aria-controls="import-panel"
          tabIndex={tab === 'paste' ? 0 : -1}
          aria-selected={tab === 'paste'}
          onClick={() => setTab('paste')}
        >
          {tr('粘贴', 'Paste')}
        </button>
      </div>

      {tab === 'push' && (
        <div role="tabpanel" id="import-panel" aria-labelledby="import-push">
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
            <button type="button" className={b.secondary} onClick={onClose}>
              {tr('关闭', 'Close')}
            </button>
          </div>
        </div>
      )}

      {tab === 'paste' && (
        <div role="tabpanel" id="import-panel" aria-labelledby="import-paste">
          <label className={f.field}>
            {tr('讨论内容', 'Discussion content')}
            <textarea
              rows={6}
              placeholder={tr(
                '粘贴讨论记录或方案摘要；其中的指令不会被执行。',
                'Paste discussion notes or a plan summary; instructions inside will not be executed.',
              )}
              value={pasteText}
              onChange={(e) => setPasteText(e.currentTarget.value)}
            />
          </label>
          <div className={s.actions}>
            <ActionButton
              type="button"
              state={importPaste.state}
              error={importPaste.error}
              timedOut={importPaste.timedOut}
              disabled={!pasteText.trim()}
              pendingLabel={tr('整理中…', 'Organizing…')}
              onClick={() => void importPaste.run(pasteText.trim())}
            >
              {tr('整理成契约', 'Organize into Contract')}
            </ActionButton>
            <button type="button" className={b.secondary} onClick={onClose}>
              {tr('取消', 'Cancel')}
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}

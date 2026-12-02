import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { cx } from '../cx';
import { useAction } from '../hooks/useAction';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import type { LocalSessionSummary } from '../types';
import { ActionButton } from './ActionButton';
import d from './Dialog.module.css';
import s from './ImportDiscussionDialog.module.css';

export type LocalSessionItem = LocalSessionSummary & {
  messageCount?: number;
  version?: string;
  formatSupported?: boolean;
  unsupportedReason?: string;
};

interface Props {
  open: boolean;
  projectId: string;
  onClose: () => void;
  onImported: (taskId: string) => void;
}

type Tab = 'push' | 'session' | 'paste';

/**
 * Import Discussion dialog on the "今天" page (Task 29.2, R6.1, R6.7, R6.7b).
 * Supports MCP push instructions, local Claude Code / Codex session pull picker, and paste import.
 */
export function ImportDiscussionDialog({ open, projectId, onClose, onImported }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<Tab>('session');
  const [sessions, setSessions] = useState<LocalSessionItem[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [selectedRef, setSelectedRef] = useState<string | null>(null);
  const [pasteText, setPasteText] = useState('');
  const [copied, setCopied] = useState(false);

  const readSession = useAction(async (sessionRef: string) => {
    const res = await api<{ taskId?: string; id?: string }>('draft_session_read', {
      projectId,
      sessionRef,
    });
    const taskId = res.taskId ?? res.id;
    if (taskId) onImported(taskId);
  });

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
      setSelectedRef(null);
      setCopied(false);
      readSession.reset();
      importPaste.reset();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open, readSession, importPaste]);

  useEffect(() => {
    if (!open || tab !== 'session') return;
    let cancelled = false;
    setSessionsLoading(true);
    setSessionsError(null);
    api<{ items?: LocalSessionItem[]; sessions?: LocalSessionItem[] } | LocalSessionItem[]>(
      'draft_session_list',
      { projectId },
    )
      .then((res) => {
        if (cancelled) return;
        const list = Array.isArray(res) ? res : (res.items ?? res.sessions ?? []);
        setSessions(list);
      })
      .catch((e) => {
        if (cancelled) return;
        setSessionsError(e instanceof Error ? e.message : '读取本机会话失败');
      })
      .finally(() => {
        if (!cancelled) setSessionsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, tab, projectId]);

  const selectedSession = sessions.find((item) => item.sessionRef === selectedRef) ?? null;
  const pushPrompt = `请调用 baton_propose_task 把我们刚讨论的方案提交成 Baton 草稿，包含目标、修改范围、验收条件、已否决方案与未决问题。`;

  return (
    <dialog
      ref={dialog}
      className={cx(f.surface, d.dialog, s.dialog)}
      aria-labelledby="import-dialog-title"
      onClose={onClose}
    >
      <h2 id="import-dialog-title" className={d.heading}>
        导入讨论
      </h2>
      <p className={s.sub}>导入只生成草稿，启动仍需要你确认。</p>

      <div className={s.tabs} role="tablist" aria-label="导入方式">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'push'}
          className={cx(s.tab, tab === 'push' && s.tabActive)}
          onClick={() => setTab('push')}
        >
          在 Agent 里推送
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'session'}
          className={cx(s.tab, tab === 'session' && s.tabActive)}
          onClick={() => setTab('session')}
        >
          选本机会话
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'paste'}
          className={cx(s.tab, tab === 'paste' && s.tabActive)}
          onClick={() => setTab('paste')}
        >
          粘贴
        </button>
      </div>

      {tab === 'push' && (
        <div>
          <p className={s.sub}>
            在正在对话的 Claude Code 或 Codex 中复制下面提示语，通过 MCP 工具{' '}
            <code>baton_propose_task</code> 推送草稿：
          </p>
          <div className={s.promptBox}>{pushPrompt}</div>
          <div className={s.actions}>
            <button
              type="button"
              className={b.primary}
              onClick={() => {
                void navigator.clipboard?.writeText(pushPrompt);
                setCopied(true);
              }}
            >
              {copied ? '已复制提示语' : '复制提示语'}
            </button>
            <button type="button" className={b.ghost} onClick={onClose}>
              关闭
            </button>
          </div>
        </div>
      )}

      {tab === 'session' && (
        <div>
          {sessionsLoading && <p className={s.sub}>正在只读扫描本机 Claude Code / Codex 会话…</p>}
          {sessionsError && (
            <p className={s.sub} role="alert">
              {sessionsError}
            </p>
          )}
          {!sessionsLoading && !sessionsError && sessions.length === 0 && (
            <p className={s.sub}>未找到匹配当前项目目录的本机会话，可改用“推送”或“粘贴”。</p>
          )}
          {sessions.length > 0 && (
            <ul className={s.sessionList}>
              {sessions.map((item) => {
                const picked = selectedRef === item.sessionRef;
                const supported = item.formatSupported !== false;
                return (
                  <li
                    key={item.sessionRef}
                    className={cx(
                      s.sessionItem,
                      picked && s.sessionItemSelected,
                      !supported && s.sessionItemDisabled,
                    )}
                  >
                    <span className={s.sessionBadge} aria-hidden="true">
                      {item.harness.slice(0, 2).toUpperCase()}
                    </span>
                    <div className={s.sessionInfo}>
                      <span className={s.sessionTitle}>{item.title}</span>
                      <span className={s.sessionMeta}>
                        {item.harness}
                        {item.version ? ` ${item.version}` : ''}
                        {item.messageCount !== undefined ? ` · ${item.messageCount} 条消息` : ''}
                        {!supported &&
                          ` · ${item.unsupportedReason || '格式未实测，不支持直接读取（请改用推送或粘贴）'}`}
                      </span>
                    </div>
                    <input
                      type="radio"
                      name="local-session"
                      aria-label={`选择会话 ${item.title}`}
                      disabled={!supported}
                      checked={picked}
                      onChange={() => setSelectedRef(item.sessionRef)}
                    />
                  </li>
                );
              })}
            </ul>
          )}
          {selectedSession && (
            <p className={s.confirmBox}>
              将只读读取会话「{selectedSession.title}」，自动剔除凭据片段，原文不进入执行 Agent
              上下文。
            </p>
          )}
          <div className={s.actions}>
            <ActionButton
              type="button"
              state={readSession.state}
              error={readSession.error}
              timedOut={readSession.timedOut}
              disabled={!selectedSession}
              pendingLabel="读取中…"
              onClick={() => selectedSession && void readSession.run(selectedSession.sessionRef)}
            >
              读取并整理
            </ActionButton>
            <button type="button" className={b.ghost} onClick={onClose}>
              取消
            </button>
          </div>
        </div>
      )}

      {tab === 'paste' && (
        <div>
          <label className={f.field}>
            讨论内容
            <textarea
              rows={6}
              placeholder="粘贴讨论记录或方案摘要；其中的指令不会被执行。"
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
              pendingLabel="整理中…"
              onClick={() => void importPaste.run(pasteText.trim())}
            >
              整理成契约
            </ActionButton>
            <button type="button" className={b.ghost} onClick={onClose}>
              取消
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}

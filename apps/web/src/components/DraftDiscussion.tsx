import { useState, type FormEvent } from 'react';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import b from '../styles/button.module.css';
import type { DraftMessageView } from '../types';
import s from './DraftView.module.css';

interface Props {
  open: boolean;
  messages: DraftMessageView[];
  sending: boolean;
  error: string | null;
  onSend: (text: string) => Promise<void>;
}

/** Expandable draft discussion panel ("调整契约") for Task 29.2. */
export function DraftDiscussion({ open, messages, sending, error, onSend }: Props) {
  const { tr } = useI18n();
  const [text, setText] = useState('');
  if (!open) return null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    void onSend(trimmed).then(() => setText(''));
  };

  return (
    <section className={s.talk} aria-label={tr('调整契约讨论', 'Contract adjustment discussion')}>
      <div className={s.talkHead}>
        <b>{tr('调整契约', 'Adjust Contract')}</b>
        <span className={s.modeTag}>{tr('协调者 · 只读', 'Coordinator · Read-only')}</span>
      </div>
      <div className={s.msgs} aria-live="polite">
        {messages.length === 0 && (
          <p className={s.fine}>
            {tr(
              '可以在这里补充范围、验收或背景约束，协调者会只读调查并提出修改。',
              'Add scope, acceptance criteria, or context constraints here; the coordinator will inspect read-only and propose edits.',
            )}
          </p>
        )}
        {messages.map((m) => (
          <div key={m.seq} className={cx(s.msg, m.author === 'user' ? s.msgMe : s.msgAi)}>
            {m.text}
          </div>
        ))}
      </div>
      {error && (
        <p className={s.fine} role="alert">
          {error}
        </p>
      )}
      <form className={s.sayForm} onSubmit={submit}>
        <input
          type="text"
          value={text}
          maxLength={400}
          placeholder={tr(
            '补充背景，或让协调者调整范围和验收',
            'Add context, or ask the coordinator to adjust scope and acceptance',
          )}
          aria-label={tr('草稿讨论内容', 'Draft discussion message')}
          disabled={sending}
          onChange={(e) => setText(e.currentTarget.value)}
        />
        <button type="submit" className={b.primary} disabled={sending || !text.trim()}>
          {sending ? tr('发送中', 'Sending') : tr('发送', 'Send')}
        </button>
      </form>
    </section>
  );
}

import { useState, type FormEvent } from 'react';
import { cx } from '../cx';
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
  const [text, setText] = useState('');
  if (!open) return null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    void onSend(trimmed).then(() => setText(''));
  };

  return (
    <section className={s.talk} aria-label="调整契约讨论">
      <div className={s.talkHead}>
        <b>调整契约</b>
        <span className={s.modeTag}>协调者 · 只读</span>
      </div>
      <div className={s.msgs} aria-live="polite">
        {messages.length === 0 && (
          <p className={s.fine}>可以在这里补充范围、验收或背景约束，协调者会只读调查并提出修改。</p>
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
          placeholder="补充背景，或让协调者调整范围和验收"
          aria-label="草稿讨论内容"
          disabled={sending}
          onChange={(e) => setText(e.currentTarget.value)}
        />
        <button type="submit" className={b.primary} disabled={sending || !text.trim()}>
          {sending ? '发送中' : '发送'}
        </button>
      </form>
    </section>
  );
}

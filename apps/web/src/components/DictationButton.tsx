import { useEffect, useRef, useState, type RefObject } from 'react';
import { useI18n } from '../i18n';
import { useToast } from './Toast';
import s from './Hero.module.css';

// Keep the capability check next to the call. Browser defaults can use a remote service.
interface LocalRecognizer {
  processLocally: boolean;
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onerror: (event: { error: string }) => void;
  onend: () => void;
}
type Recognizer = new () => LocalRecognizer;

interface Props {
  input: RefObject<HTMLInputElement | null>;
  busy: boolean;
  onGoal: (value: string) => void;
}

export function DictationButton({ input, busy, onGoal }: Props) {
  const { tr, isEn } = useI18n();
  const { toast, notify } = useToast();
  const current = useRef<LocalRecognizer | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [listening, setListening] = useState(false);
  const label = listening ? tr('结束听写', 'Stop dictation') : tr('开始听写', 'Start dictation');
  const unavailable = tr(
    '本机听写不可用。请在输入框中使用系统听写。',
    'On-device speech recognition is unavailable. Use system dictation in the goal field.',
  );

  useEffect(() => {
    const field = input.current;
    const cancel = () => {
      const session = current.current;
      current.current = null;
      if (session) {
        session.abort();
        setListening(false);
      }
    };
    const hide = () => {
      if (document.hidden) cancel();
    };
    const leave = (event: FocusEvent) => {
      if (event.target !== button.current && event.target !== field) cancel();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') cancel();
    };
    // Never apply a delayed result over a keyboard edit or another page.
    field?.addEventListener('input', cancel);
    document.addEventListener('focusin', leave);
    document.addEventListener('keydown', escape);
    document.addEventListener('visibilitychange', hide);
    return () => {
      field?.removeEventListener('input', cancel);
      document.removeEventListener('focusin', leave);
      document.removeEventListener('keydown', escape);
      document.removeEventListener('visibilitychange', hide);
      cancel();
    };
  }, [input, busy, isEn]);

  function toggle() {
    const field = input.current;
    if (!field) return;
    if (current.current) {
      current.current.stop();
      return;
    }
    const host = window as Window & {
      SpeechRecognition?: Recognizer;
      webkitSpeechRecognition?: Recognizer;
    };
    const Speech = host.SpeechRecognition ?? host.webkitSpeechRecognition;
    const fallback = () => {
      field.focus();
      notify(unavailable, 'info');
    };
    if (!Speech || !('processLocally' in Speech.prototype)) return fallback();
    const start = field.selectionStart ?? field.value.length;
    const end = field.selectionEnd ?? start;
    try {
      const session = new Speech();
      session.processLocally = true;
      if (!session.processLocally) return fallback();
      session.lang = isEn ? 'en-US' : 'zh-CN';
      session.onresult = ({ results }) => {
        if (current.current !== session) return;
        const text = results[0]?.[0]?.transcript.trim();
        if (!text) return;
        onGoal(field.value.slice(0, start) + text + field.value.slice(end));
        field.focus();
        requestAnimationFrame(() => {
          if (field.isConnected && field === document.activeElement)
            field.setSelectionRange(start + text.length, start + text.length);
        });
      };
      session.onerror = ({ error }) => {
        if (current.current !== session) return;
        current.current = null;
        setListening(false);
        if (error === 'not-allowed' || error === 'audio-capture') {
          notify(
            tr(
              '无法使用麦克风，请检查权限和输入设备。',
              'Microphone unavailable. Check permissions and input device.',
            ),
            'error',
          );
        } else if (error === 'no-speech') {
          notify(tr('没有听到语音，请重试。', 'No speech detected. Try again.'), 'warning');
        } else if (error !== 'aborted') fallback();
      };
      session.onend = () => {
        if (current.current !== session) return;
        current.current = null;
        setListening(false);
      };
      current.current = session;
      notify(null);
      setListening(true);
      session.start();
    } catch {
      current.current = null;
      setListening(false);
      fallback();
    }
  }
  return (
    <>
      <button
        ref={button}
        className={s.mic}
        type="button"
        disabled={busy}
        onClick={toggle}
        aria-label={label}
        aria-pressed={listening}
      >
        <svg viewBox="0 0 20 20" aria-hidden="true">
          {listening ? (
            <rect x="5" y="5" width="10" height="10" rx="2" fill="currentColor" stroke="none" />
          ) : (
            <>
              <rect x="6.7" y="2.25" width="6.6" height="10" rx="3.3" />
              <path d="M4 10.2a6.25 6.25 0 0 0 12 0M10 14.75v3" />
            </>
          )}
        </svg>
      </button>
      {toast}
    </>
  );
}

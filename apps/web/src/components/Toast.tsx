import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../i18n';
import '../styles/toast.css';
import { CloseIcon } from './CloseIcon';
import s from './Toast.module.css';

type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'error';
interface Notice {
  id: number;
  text: string;
  tone: Tone;
}

export function useToast() {
  const { tr } = useI18n();
  const [notice, setNotice] = useState<Notice | null>(null);
  const nextId = useRef(0);
  const panel = useRef<HTMLDivElement>(null);
  const popoverShown = useRef(false);
  const previousFocus = useRef<HTMLElement | null>(null);

  const attachPanel = useCallback((element: HTMLDivElement | null) => {
    panel.current = element;
    if (!element) popoverShown.current = false;
  }, []);

  useEffect(() => {
    if (!notice) return;
    const element = panel.current;
    if (element) {
      if (popoverShown.current) {
        try {
          element.hidePopover?.();
        } catch {
          // Ignore environments without full Popover API support or already-hidden state.
        }
      }
      try {
        element.showPopover?.();
        popoverShown.current = true;
      } catch {
        // Ignore environments without full Popover API support.
      }
    }
    let timer: number;
    const pause = () => window.clearTimeout(timer);
    const resume = () => {
      pause();
      timer = window.setTimeout(() => {
        if (!element?.matches(':hover, :focus-within')) setNotice(null);
      }, 6000);
    };
    resume();
    element?.addEventListener('pointerenter', pause);
    element?.addEventListener('pointerleave', resume);
    element?.addEventListener('focusin', pause);
    element?.addEventListener('focusout', resume);
    return () => {
      pause();
      element?.removeEventListener('pointerenter', pause);
      element?.removeEventListener('pointerleave', resume);
      element?.removeEventListener('focusin', pause);
      element?.removeEventListener('focusout', resume);
    };
  }, [notice]);

  function notify(text: string | null, tone: Tone = 'success') {
    setNotice(text ? { id: ++nextId.current, text, tone } : null);
  }

  const toast = createPortal(
    <div role="status" aria-atomic="true">
      {notice && (
        <div
          ref={attachPanel}
          popover="manual"
          className={`batonToast ${s.panel}`}
          data-tone={notice.tone}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            aria-label={tr('关闭提示', 'Dismiss notification')}
            onFocus={(event) => {
              if (event.relatedTarget instanceof HTMLElement)
                previousFocus.current = event.relatedTarget;
            }}
            onClick={() => {
              setNotice(null);
              previousFocus.current?.focus({ preventScroll: true });
            }}
          >
            <CloseIcon />
          </button>
        </div>
      )}
    </div>,
    document.body,
  );
  return { notify, toast };
}

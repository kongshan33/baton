import { useEffect, useRef, type RefObject } from 'react';
import { useLocale } from '../i18n';
import type { Reaction } from '../hooks/useBatonReaction';
import { useMotion } from '../hooks/useMotion';
import type { Mood } from '../model';
import { getMoodLabel } from '../model';
import s from './Mascot.module.css';

type GoalRef = RefObject<HTMLInputElement | null>;

function useEyes(active: boolean, input?: GoalRef) {
  const eyes = useRef<SVGGElement>(null);
  const gaze = useRef<SVGGElement>(null);
  useEffect(() => {
    const lids = eyes.current;
    const pair = gaze.current;
    const face = lids?.ownerSVGElement;
    if (!active || !face || !lids || !pair) return;
    let blink: Animation | undefined;
    let timer: number;
    function schedule() {
      timer = window.setTimeout(
        () => {
          blink = lids?.animate?.(
            [{ transform: 'scaleY(1)' }, { transform: 'scaleY(.08)' }, { transform: 'scaleY(1)' }],
            140,
          );
          schedule();
        },
        2800 + Math.random() * 3500,
      );
    }
    schedule();

    const field = input?.current;
    let frame = 0;
    let measure: CanvasRenderingContext2D | null = null;
    const look = (x: number, y: number) => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = face.getBoundingClientRect();
        const dx = x - rect.left - rect.width / 2;
        const dy = y - rect.top - rect.height / 2;
        const distance = Math.max(80, Math.hypot(dx, dy));
        pair.setAttribute('transform', `translate(${(dx * 3) / distance} ${(dy * 3) / distance})`);
      });
    };
    const rest = () => {
      cancelAnimationFrame(frame);
      pair.removeAttribute('transform');
    };
    const point = (e: PointerEvent) => {
      if (e.pointerType !== 'touch') look(e.clientX, e.clientY);
    };
    const caret = () => {
      if (!field || field !== document.activeElement) return;
      measure ??= document.createElement('canvas').getContext('2d');
      if (!measure) return;
      measure.font = getComputedStyle(field).font;
      const prefix = field.value.slice(0, field.selectionStart ?? field.value.length);
      const rect = field.getBoundingClientRect();
      const offset = measure.measureText(prefix).width - field.scrollLeft;
      look(rect.left + Math.max(0, Math.min(rect.width, offset)), rect.top + rect.height / 2);
    };
    document.addEventListener('pointermove', point, { passive: true });
    document.documentElement.addEventListener('pointerleave', rest);
    field?.addEventListener('focus', caret);
    field?.addEventListener('selectionchange', caret);
    field?.addEventListener('input', caret);
    field?.addEventListener('blur', rest);
    return () => {
      clearTimeout(timer);
      blink?.cancel();
      rest();
      document.removeEventListener('pointermove', point);
      document.documentElement.removeEventListener('pointerleave', rest);
      field?.removeEventListener('focus', caret);
      field?.removeEventListener('selectionchange', caret);
      field?.removeEventListener('input', caret);
      field?.removeEventListener('blur', rest);
    };
  }, [active, input]);
  return { eyes, gaze };
}

export function Mascot({
  mood,
  input,
  reaction,
}: {
  mood: Mood;
  input?: GoalRef;
  reaction?: Reaction;
}) {
  const locale = useLocale();
  const motion = useMotion();
  const { eyes, gaze } = useEyes(motion && !reaction, input);
  return (
    <div
      className={s.mascot}
      role="img"
      aria-label={'Baton · ' + getMoodLabel(mood, locale)}
      data-mood={mood}
      data-reaction={motion ? reaction : undefined}
    >
      <svg viewBox="0 0 72 72" width="72" height="72" aria-hidden="true">
        {motion && reaction === 'celebrate' && (
          <g className={s.burst}>
            {Array.from({ length: 16 }, (_, i) => (
              <g key={i} transform={`rotate(${i * 22.5} 36 36)`}>
                <rect x="34.5" y="3" width="3" height="6" rx="1" />
              </g>
            ))}
          </g>
        )}
        {motion && mood === 'work' && !reaction && (
          <g className={s.orbit}>
            <circle cx="36" cy="4" r="2.4" />
          </g>
        )}
        <g className={s.body}>
          <rect x="8" y="10" width="56" height="56" rx="16" fill="#1A1A1A" />
          <circle className={s.tip} cx="54" cy="20" r="3.2" />
          <g ref={gaze} className={s.gaze}>
            <g ref={eyes} className={s.eyes} fill="#fff">
              <rect x="23" y="30" width="7" height="13" rx="3.5" />
              <rect x="42" y="30" width="7" height="13" rx="3.5" />
            </g>
          </g>
          <g transform="translate(8 10) scale(.875)">
            <path
              className={s.happy}
              d="m13 30 9 9m12 2 17-17"
              fill="none"
              stroke="#fff"
              strokeWidth="8"
              strokeLinecap="round"
            />
          </g>
        </g>
      </svg>
    </div>
  );
}

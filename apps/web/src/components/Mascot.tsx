import { useLocale } from '../i18n';
import type { Mood } from '../model';
import { getMoodLabel } from '../model';
import s from './Mascot.module.css';
export function Mascot({ mood }: { mood: Mood }) {
  const locale = useLocale();
  return (
    <div
      className={s.mascot}
      role="img"
      aria-label={'Baton · ' + getMoodLabel(mood, locale)}
      data-mood={mood}
    >
      <svg viewBox="0 0 72 72" width="72" height="72" aria-hidden="true">
        <g className={s.body}>
          <line
            x1="36"
            y1="15"
            x2="36"
            y2="6"
            stroke="#1A1A1A"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <circle className={s.tip} cx="36" cy="6" r="4" />
          <rect x="8" y="14" width="56" height="50" rx="22" fill="#1A1A1A" />
          <g>
            <g>
              <ellipse cx="26" cy="38" rx="7" ry="8" fill="#fff" />
              <circle cx="26" cy="39" r="3.6" fill="#1A1A1A" />
            </g>
            <g>
              <ellipse cx="46" cy="38" rx="7" ry="8" fill="#fff" />
              <circle cx="46" cy="39" r="3.6" fill="#1A1A1A" />
            </g>
          </g>
          <g className={s.happy} fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round">
            <path d="M20 40q6-8 12 0" />
            <path d="M40 40q6-8 12 0" />
          </g>
          <circle cx="16" cy="50" r="3.5" fill="#F3B7A8" opacity=".55" />
          <circle cx="56" cy="50" r="3.5" fill="#F3B7A8" opacity=".55" />
        </g>
      </svg>
    </div>
  );
}

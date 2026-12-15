import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { cx } from '../cx';
import { useMotion } from '../hooks/useMotion';
import { useI18n } from '../i18n';
import type { Mood } from '../model';
import type { DraftIntent } from '../types';
import { GoalOrb } from './GoalOrb';
import { DictationButton } from './DictationButton';
import { Mascot } from './Mascot';
import s from './Hero.module.css';
interface Props {
  mood: Mood;
  projected?: boolean;
  empty?: boolean;
  disabled?: boolean;
  celebrating?: boolean;
  startedGoal?: string;
  greeting: string;
  /** Only owners and coordinators can start tasks. */
  canAsk: boolean;
  goal: string;
  onGoal: (value: string) => void;
  onAsk: () => void;
  busy: boolean;
  onManual: () => void;
  onImport?: () => void;
  onInspect?: () => void;
  onFirst?: (intent: DraftIntent) => void;
}

/** Only confirmed starts land in the running list. The actual row is never hidden or delayed. */
function TaskFlight({ goal }: { goal: string }) {
  const label = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const chip = label.current;
    const heading = document.getElementById('h-run');
    if (!chip || !heading) return;
    const origin = chip.getBoundingClientRect();
    const target = heading.getBoundingClientRect();
    const x = target.left - origin.left;
    const y = target.bottom - origin.top;
    const animation = chip.animate?.(
      [
        { opacity: 0, transform: 'translateY(-6px) scale(.94)' },
        { opacity: 1, transform: 'translateY(8px)', offset: 0.18 },
        { opacity: 0.9, offset: 0.53 },
        { opacity: 0, transform: `translate(${x}px, ${y}px) scale(.55)` },
      ],
      { duration: 700, easing: 'cubic-bezier(.45,0,.35,1)' },
    );
    return () => animation?.cancel();
  }, []);
  return (
    <span ref={label} className={s.flight} aria-hidden="true">
      {goal}
    </span>
  );
}

function GoalInput({
  input,
  goal,
  busy,
  onGoal,
  projected,
}: Pick<Props, 'goal' | 'busy' | 'onGoal' | 'projected'> & {
  input: React.RefObject<HTMLInputElement | null>;
}) {
  const { tr, isEn } = useI18n();
  const motion = useMotion();
  const [focused, setFocused] = useState(false);
  const [example, setExample] = useState('');
  const [width, setWidth] = useState(Infinity);
  const compact = width < (isEn ? 306 : 162);
  const tiny = width < 100;
  useLayoutEffect(() => {
    if (!input.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      setWidth(entry.contentRect.width);
    });
    observer.observe(input.current);
    return () => observer.disconnect();
  }, [input]);
  const idle = !tiny && motion && !focused && !busy && !goal;
  useEffect(() => {
    if (!idle) return;
    const examples = compact
      ? [
          tr('修复登录页', 'Fix sign-in'),
          tr('补全测试', 'Add tests'),
          tr('更新文档', 'Update docs'),
        ]
      : [
          tr('修复登录页的布局', 'Fix the sign-in layout'),
          tr('给导出功能补测试', 'Test the export flow'),
          tr('更新安装说明', 'Update the setup guide'),
        ];
    let index = 0;
    let length = 0;
    const type = () => {
      const line = examples[index];
      setExample(line.slice(0, ++length));
      const complete = length === line.length;
      if (complete) {
        index = (index + 1) % examples.length;
        length = 0;
      }
      timer = window.setTimeout(type, complete ? 1800 : 90);
    };
    let timer = window.setTimeout(type, 1800);
    return () => {
      clearTimeout(timer);
      setExample('');
    };
  }, [idle, compact, tr]);
  return (
    <input
      ref={input}
      placeholder={
        (idle && example) ||
        (tiny
          ? tr('目标', 'Goal')
          : projected
            ? tr('写下你想完成的事…', 'What would you like to do?')
            : compact
              ? tr('描述任务目标', 'Task goal')
              : tr('用一句话描述任务目标', 'Describe your task goal in one sentence'))
      }
      disabled={busy}
      name="goal"
      required
      aria-label={tr('用一句话描述目标', 'Describe your goal in one sentence')}
      value={goal}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      onChange={(e) => onGoal(e.currentTarget.value)}
    />
  );
}

export function Hero({
  mood,
  projected,
  empty,
  disabled,
  celebrating,
  startedGoal,
  greeting,
  canAsk,
  goal,
  onGoal,
  onAsk,
  onImport,
  onInspect,
  onFirst,
  busy,
  onManual,
}: Props) {
  const { tr } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const manualLabel = tr('手工填写契约', 'Enter contract manually');
  const importLabel = tr('导入讨论', 'Import discussion');
  const [intent, setIntent] = useState<DraftIntent>('complete');
  const sendLabel = onFirst ? tr('继续准备', 'Continue setup') : tr('交给 Baton', 'Hand to Baton');
  const headline =
    projected && canAsk
      ? empty
        ? tr('第一件事，想交给我做什么？', 'What should we start with?')
        : tr('今天想完成什么？', 'What would you like to do today?')
      : greeting;
  const blocked = busy || disabled;
  const manual = (
    <button
      className={s.manual}
      type="button"
      disabled={blocked}
      onClick={onManual}
      aria-label={manualLabel}
      title={manualLabel}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true">
        <path d="M10 3v14M3 10h14" />
      </svg>
    </button>
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!blocked && onFirst) onFirst(intent);
    else if (!blocked && goal.trim()) onAsk();
  };
  return (
    <section className={cx(s.hero, projected && s.projected)}>
      <Mascot mood={mood} input={input} reaction={celebrating ? 'celebrate' : undefined} />
      <h1 className={s.title}>
        {/* Each clause wraps as a unit, so the line break falls after the comma. */}
        {headline.split(/(?<=[，,])\s*/).map((part, i) => (
          <span key={i} className={s.clause}>
            {part}
            {i === 0 && /,$/.test(part) ? ' ' : ''}
          </span>
        ))}
      </h1>
      {canAsk && (
        <form className={s.ask} autoComplete="off" onSubmit={submit}>
          {projected ? (
            <div className={s.mode}>
              {onFirst ? (
                (['complete', 'inspect', 'repair'] as const).map((choice, i) => (
                  <button
                    key={choice}
                    type="button"
                    disabled={blocked}
                    aria-pressed={choice === intent}
                    onClick={() => setIntent(choice)}
                  >
                    {
                      [
                        tr('帮我完成', 'Complete'),
                        tr('帮我检查', 'Inspect'),
                        tr('帮我修好', 'Repair'),
                      ][i]
                    }
                  </button>
                ))
              ) : (
                <strong>{tr('帮我完成', 'Complete a task')}</strong>
              )}
              {!onFirst && onInspect && (
                <button type="button" onClick={onInspect} disabled={blocked}>
                  {tr('帮我检查', 'Check changes')}
                </button>
              )}
            </div>
          ) : (
            <GoalOrb />
          )}
          {!projected && manual}
          <GoalInput input={input} goal={goal} busy={busy} onGoal={onGoal} projected={projected} />
          {projected && manual}
          {startedGoal && <TaskFlight goal={startedGoal} />}
          {onImport && (
            <button
              type="button"
              className={projected ? s.importIcon : s.importButton}
              disabled={blocked}
              onClick={onImport}
              aria-label={importLabel}
              title={importLabel}
              aria-haspopup="dialog"
            >
              {projected ? (
                <svg viewBox="0 0 20 20" aria-hidden="true">
                  <path d="M7 6 4 9a4.25 4.25 0 0 0 6 6l2-2M13 14l3-3a4.25 4.25 0 0 0-6-6L8 7M7 13l6-6" />
                </svg>
              ) : (
                <>
                  <span>{importLabel}</span>
                  <span>{tr('导入', 'Import')}</span>
                </>
              )}
            </button>
          )}
          <DictationButton input={input} busy={busy} onGoal={onGoal} />
          <button
            className={s.send}
            type="submit"
            disabled={blocked || (!onFirst && !goal.trim())}
            aria-label={sendLabel}
            title={sendLabel}
          >
            {projected && sendLabel}
            <svg viewBox="0 0 20 20" aria-hidden="true">
              <path d="M10 17V3M4 9l6-6 6 6" />
            </svg>
          </button>
        </form>
      )}
    </section>
  );
}

import type { FormEvent } from 'react';
import { useI18n } from '../i18n';
import type { Mood } from '../model';
import b from '../styles/button.module.css';
import { Mascot } from './Mascot';
import s from './Hero.module.css';
interface Props {
  mood: Mood;
  greeting: string;
  /** Only owners and coordinators can start tasks. */
  canAsk: boolean;
  goal: string;
  onGoal: (value: string) => void;
  onAsk: () => void;
  busy: boolean;
  onManual: () => void;
  onImport?: () => void;
}
export function Hero({
  mood,
  greeting,
  canAsk,
  goal,
  onGoal,
  onAsk,
  onImport,
  busy,
  onManual,
}: Props) {
  const { tr } = useI18n();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onAsk();
  };
  return (
    <section className={s.hero}>
      <Mascot mood={mood} />
      <h1 className={s.title}>{greeting}</h1>
      {canAsk && (
        <form className={s.ask} autoComplete="off" onSubmit={submit}>
          <input
            placeholder={tr('用一句话描述任务目标', 'Describe your task goal in one sentence')}
            disabled={busy}
            name="goal"
            required
            aria-label={tr('用一句话描述目标', 'Describe your goal in one sentence')}
            value={goal}
            onChange={(e) => onGoal(e.currentTarget.value)}
          />
          <button className={b.primary} type="submit" disabled={busy || !goal.trim()}>
            {tr('交给 Baton', 'Hand to Baton')}
          </button>
        </form>
      )}
      {canAsk && (
        <p className={s.hint}>
          {tr(
            '协调者会先调查仓库，草稿由你确认后启动。',
            'The coordinator inspects the repository. Review the draft before starting.',
          )}{' '}
          <button
            type="button"
            className={b.ghost}
            disabled={busy || !goal.trim()}
            onClick={onManual}
          >
            {tr('手工填写契约', 'Enter contract manually')}
          </button>
          {onImport && (
            <>
              {' '}
              <button type="button" className={b.ghost} onClick={onImport}>
                {tr('导入讨论', 'Import discussion')}
              </button>
            </>
          )}
        </p>
      )}
    </section>
  );
}

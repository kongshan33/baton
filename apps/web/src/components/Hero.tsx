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
  onImport?: () => void;
}
export function Hero({ mood, greeting, canAsk, goal, onGoal, onAsk, onImport }: Props) {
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
            required
            aria-label={tr('用一句话描述目标', 'Describe your goal in one sentence')}
            value={goal}
            onChange={(e) => onGoal(e.currentTarget.value)}
          />
          <button className={b.primary} type="submit" disabled={!goal.trim()}>
            {tr('交给 Baton', 'Hand to Baton')}
          </button>
        </form>
      )}
      {canAsk && (
        <p className={s.hint}>
          {tr(
            '接下来确认修改范围和验收条件，再启动任务。',
            'Next, confirm the scope and acceptance criteria before starting the task.',
          )}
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

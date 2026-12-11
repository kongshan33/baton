import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../api';
import { cx } from '../cx';
import { useAction } from '../hooks/useAction';
import { useI18n } from '../i18n';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import type { SubmitParams } from '../types';
import { ActionButton } from './ActionButton';
import d from './Dialog.module.css';
interface Props {
  open: boolean;
  projectId: string;
  /** Goal typed in the ask box; copied into the form each time the dialog opens. */
  goal: string;
  onBack: (goal: string) => void;
  onClose: () => void;
  onSubmitted: (goal: string) => void;
}
type Payload = Omit<SubmitParams, 'inputId'>;
/** Confirms scope and acceptance, then submits. A retry of the same content reuses its input id. */
export function ContractDialog({ open, projectId, goal, onBack, onClose, onSubmitted }: Props) {
  const { tr } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const scope = useRef<HTMLInputElement>(null);
  const retry = useRef<{ signature: string; id: string } | null>(null);
  const [fields, setFields] = useState({ goal: '', scope: '', acceptance: '' });
  // A timed-out attempt may still land, so a retry of the same content keeps its input id.
  const submit = useAction(
    async (payload: Payload) => {
      const signature = JSON.stringify(payload);
      if (retry.current?.signature !== signature)
        retry.current = { signature, id: crypto.randomUUID() };
      await api('tasks_submit', { ...payload, inputId: retry.current.id });
    },
    {
      onSuccess: (payload) => {
        retry.current = null;
        setFields({ goal: '', scope: '', acceptance: '' });
        onSubmitted(payload.goal);
      },
    },
  );
  const { reset } = submit;
  // The ask-box goal is read only at the moment the dialog opens, so later typing there does not
  // overwrite what is being edited here.
  const latestGoal = useRef(goal);
  latestGoal.current = goal;
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) {
      setFields((f) => ({ ...f, goal: latestGoal.current.trim() }));
      reset();
      el.showModal();
      scope.current?.focus();
    } else if (!open && el.open) el.close();
  }, [open, reset]);
  const busy = submit.state === 'pending';
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    void submit.run({
      projectId,
      goal: fields.goal.trim(),
      scope: fields.scope.trim(),
      acceptance: fields.acceptance
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean),
      start: true,
    });
  };
  return (
    <dialog
      ref={dialog}
      className={cx(f.surface, d.dialog)}
      aria-labelledby="contract-title"
      onCancel={(e) => busy && e.preventDefault()}
      onClose={onClose}
    >
      <h2 id="contract-title" className={d.heading}>
        {tr('确认任务', 'Confirm Task')}
      </h2>
      <form onSubmit={onSubmit}>
        <fieldset className={d.fieldset} disabled={busy}>
          <label className={f.field}>
            {tr('目标', 'Goal')}
            <input
              name="goal"
              required
              value={fields.goal}
              onChange={(e) => setFields({ ...fields, goal: e.currentTarget.value })}
            />
          </label>
          <label className={f.field}>
            {tr('修改范围', 'Scope')}
            <input
              name="scope"
              required
              ref={scope}
              value={fields.scope}
              onChange={(e) => setFields({ ...fields, scope: e.currentTarget.value })}
            />
          </label>
          <label className={f.field}>
            {tr('验收条件（每行一条）', 'Acceptance criteria (one per line)')}
            <textarea
              name="acceptance"
              required
              rows={3}
              value={fields.acceptance}
              onChange={(e) => setFields({ ...fields, acceptance: e.currentTarget.value })}
            />
          </label>
          <div className={f.acts}>
            <ActionButton state={submit.state} error={submit.error} timedOut={submit.timedOut}>
              {tr('确认并启动', 'Confirm & Start')}
            </ActionButton>
            <button type="button" className={b.ghost} onClick={() => onBack(fields.goal)}>
              {tr('返回', 'Back')}
            </button>
          </div>
        </fieldset>
      </form>
    </dialog>
  );
}

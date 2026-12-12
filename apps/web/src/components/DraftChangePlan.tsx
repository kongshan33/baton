import { useId, useState, type FormEvent } from 'react';
import type { DraftViewData } from '../types';
import { useI18n } from '../i18n';
import a from '../styles/alert.module.css';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import s from './DraftView.module.css';

export type ChangePlanInput = Pick<
  NonNullable<DraftViewData['task']['changePlan']>,
  'maintenance' | 'surfaces'
>;

function entries(text: string) {
  return text
    .split('\n')
    .filter((s) => s.trim())
    .map((line) => {
      const [first, second, ...rest] = line.split('|').map((part) => part.trim());
      return [first, second, rest.join('|').trim()];
    });
}

export function DraftChangePlan({
  plan,
  busy,
  onSave,
}: {
  plan?: ChangePlanInput;
  busy: boolean;
  onSave: (plan: ChangePlanInput) => Promise<void>;
}) {
  const { tr } = useI18n();
  const id = useId();
  const [maintenance, setMaintenance] = useState(
    plan?.maintenance.map((m) => [m.id, m.file, m.description].join(' | ')).join('\n') ?? '',
  );
  const [surfaces, setSurfaces] = useState(
    plan?.surfaces.map((a) => [a.target, a.file, a.key].join(' | ')).join('\n') ?? '',
  );
  const [invalid, setInvalid] = useState<string[]>([]);
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const m = entries(maintenance),
      a = entries(surfaces);
    const missing = (rows: string[][]) => rows.some((row) => row.some((v) => !v));
    const errors = [...(missing(m) ? ['maintenance'] : []), ...(missing(a) ? ['surfaces'] : [])];
    setInvalid(errors);
    if (errors.length) {
      const field = e.currentTarget.elements.namedItem(errors[0]);
      if (field instanceof HTMLTextAreaElement) field.focus();
      return;
    }
    void onSave({
      maintenance: m.map(([id, file, description]) => ({ id, file, description })),
      surfaces: a.map(([target, file, key]) => ({ target, file, key })),
    });
  }
  return (
    <details className={s.logDetails}>
      <summary id={id}>
        {tr('维护项与兼容性授权', 'Maintenance and compatibility authorizations')}
      </summary>
      <form className={f.field} aria-labelledby={id} onSubmit={submit}>
        <label htmlFor={id + '-m'}>
          {tr(
            '维护项，每行填写 M-编号 | 文件 | 授权的具体改动',
            'Maintenance, one per line: M-ID | file | authorized change',
          )}
        </label>
        <textarea
          className={f.control}
          id={id + '-m'}
          name="maintenance"
          value={maintenance}
          onChange={(e) => setMaintenance(e.target.value)}
          aria-invalid={invalid.includes('maintenance')}
          aria-describedby={invalid.includes('maintenance') ? id + '-err' : undefined}
        />
        <label htmlFor={id + '-s'}>
          {tr(
            '兼容性变更，每行填写 AC 或维护项编号 | 文件 | 门禁报告中的精确键',
            'Compatibility changes, one per line: AC or maintenance ID | file | exact gate key',
          )}
        </label>
        <textarea
          className={f.control}
          id={id + '-s'}
          name="surfaces"
          value={surfaces}
          onChange={(e) => setSurfaces(e.target.value)}
          aria-invalid={invalid.includes('surfaces')}
          aria-describedby={invalid.includes('surfaces') ? id + '-err' : undefined}
        />
        {invalid.length > 0 && (
          <p role="alert" id={id + '-err'} className={a.fieldError}>
            {tr('请用 | 隔开每行的三个字段。', 'Separate all three fields on each line with |.')}
          </p>
        )}
        <button type="submit" className={b.secondaryCompact} disabled={busy}>
          {tr('保存授权', 'Save authorizations')}
        </button>
      </form>
    </details>
  );
}

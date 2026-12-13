import { useId } from 'react';
import type { DraftViewData } from '../types';
import { useI18n } from '../i18n';
import a from '../styles/alert.module.css';
import f from '../styles/form.module.css';
import s from './DraftView.module.css';

export type ChangePlanInput = Pick<
  NonNullable<DraftViewData['task']['changePlan']>,
  'maintenance' | 'surfaces'
>;

export function planFields(plan?: ChangePlanInput) {
  return {
    maintenance:
      plan?.maintenance.map((m) => [m.id, m.file, m.description].join(' | ')).join('\n') ?? '',
    surfaces: plan?.surfaces.map((a) => [a.target, a.file, a.key].join(' | ')).join('\n') ?? '',
  };
}

type PlanFields = ReturnType<typeof planFields>;

function entries(text: string) {
  return text
    .split('\n')
    .filter((s) => s.trim())
    .map((line) => {
      const [first, second, ...rest] = line.split('|').map((part) => part.trim());
      return [first, second, rest.join('|').trim()];
    });
}

export function parsePlan({ maintenance, surfaces }: PlanFields) {
  const m = entries(maintenance),
    a = entries(surfaces);
  const missing = (rows: string[][]) => rows.some((row) => row.some((v) => !v));
  return {
    errors: [...(missing(m) ? ['maintenance'] : []), ...(missing(a) ? ['surfaces'] : [])],
    plan: {
      maintenance: m.map(([id, file, description]) => ({ id, file, description })),
      surfaces: a.map(([target, file, key]) => ({ target, file, key })),
    },
  };
}

export function DraftChangePlan({
  values,
  errors,
  onChange,
}: {
  values: PlanFields;
  errors: string[];
  onChange: (field: keyof PlanFields, value: string) => void;
}) {
  const { tr } = useI18n();
  const id = useId();
  return (
    <details className={s.logDetails}>
      <summary>{tr('维护项与兼容性授权', 'Maintenance and compatibility authorizations')}</summary>
      <div className={f.field}>
        {(
          [
            [
              'maintenance',
              tr(
                '维护项，每行填写 M-编号 | 文件 | 授权的具体改动',
                'Maintenance, one per line: M-ID | file | authorized change',
              ),
            ],
            [
              'surfaces',
              tr(
                '兼容性变更，每行填写 AC 或维护项编号 | 文件 | 门禁报告中的精确键',
                'Compatibility changes, one per line: AC or maintenance ID | file | exact gate key',
              ),
            ],
          ] as const
        ).map(([name, label]) => (
          <label key={name}>
            {label}
            <textarea
              className={f.control}
              name={name}
              value={values[name]}
              onChange={(e) => onChange(name, e.target.value)}
              aria-invalid={errors.includes(name)}
              aria-describedby={errors.includes(name) ? id : undefined}
            />
          </label>
        ))}
        {errors.length > 0 && (
          <p role="alert" id={id} className={a.fieldError}>
            {tr('请用 | 隔开每行的三个字段。', 'Separate all three fields on each line with |.')}
          </p>
        )}
      </div>
    </details>
  );
}

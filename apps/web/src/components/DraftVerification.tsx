import {
  verificationMethodLabel,
  verificationMethodLabels,
  type VerificationKind,
} from '../draft-model';
import { useI18n, tr, type Locale } from '../i18n';
import type { AcceptanceVerify } from '../types';
import f from '../styles/form.module.css';
import s from './DraftView.module.css';
import e from './DraftEditor.module.css';

function buildVerify(kind: VerificationKind, acId: string): AcceptanceVerify {
  if (kind === 'acceptance_test') return { kind, testTag: acId };
  if (kind === 'command') return { kind, checkId: '' };
  return { kind };
}

function caseLabels(locale: Locale) {
  return {
    boundary: tr('边界情况', 'Boundary', locale),
    errorPath: tr('错误路径', 'Error path', locale),
    counterexample: tr('反例', 'Counterexample', locale),
  };
}

export function describeVerification(verify: AcceptanceVerify | null, locale: Locale) {
  if (!verify) return tr('未单独绑定', 'No individual binding', locale);
  const method = verificationMethodLabel(verify.kind, locale);
  if (verify.kind === 'command') return method + ' · ' + verify.checkId;
  if (verify.kind !== 'acceptance_test') return method;
  const labels = caseLabels(locale);
  return [
    method + ' · ' + verify.testTag,
    verify.expectation === 'preserve'
      ? tr('保持兼容', 'Preserve', locale)
      : tr('行为变更', 'Change', locale),
    ...(Object.keys(labels) as (keyof typeof labels)[]).map(
      (key) => labels[key] + ' · ' + (verify.cases?.[key] || tr('未知', 'Unknown', locale)),
    ),
    ...(verify.oracleFiles ?? []),
  ].join('\n');
}

export function DraftVerification({
  id,
  text,
  verify,
  onChange,
}: {
  id: string;
  text: string;
  verify: AcceptanceVerify | null;
  onChange: (verify: AcceptanceVerify | null) => void;
}) {
  const { locale, tr } = useI18n();
  const labels = caseLabels(locale);
  return (
    <div className={e.controls}>
      <span className={s.itemVal}>
        {id} · {text}
      </span>
      <label>
        {tr('验证方式', 'Verification')}
        <select
          className={f.control}
          aria-label={tr(`${id} 验证方式`, `${id} verification method`)}
          value={verify?.kind ?? ''}
          onChange={(event) => {
            const kind = event.target.value as VerificationKind | '';
            onChange(kind ? buildVerify(kind, id) : null);
          }}
        >
          <option value="">{tr('未单独绑定', 'No individual binding')}</option>
          {(Object.keys(verificationMethodLabels) as VerificationKind[]).map((kind) => (
            <option key={kind} value={kind}>
              {verificationMethodLabel(kind, locale)}
            </option>
          ))}
        </select>
      </label>
      {verify?.kind === 'command' && (
        <label>
          {tr('检查标识', 'Check ID')}
          <input
            className={f.control}
            value={verify.checkId}
            required
            onChange={(event) => onChange({ ...verify, checkId: event.target.value })}
          />
        </label>
      )}
      {verify?.kind === 'acceptance_test' && (
        <>
          <label>
            {tr('预期行为', 'Expected behavior')}
            <select
              className={f.control}
              value={verify.expectation ?? 'change'}
              onChange={(event) =>
                onChange({ ...verify, expectation: event.target.value as 'change' | 'preserve' })
              }
            >
              <option value="change">
                {tr('行为变更（基线红、候选绿）', 'Change (red to green)')}
              </option>
              <option value="preserve">
                {tr('保持兼容（基线同绿）', 'Preserve (both green)')}
              </option>
            </select>
          </label>
          {(Object.keys(labels) as (keyof typeof labels)[]).map((key) => (
            <label key={key}>
              {labels[key]}
              <input
                className={f.control}
                value={verify.cases?.[key] ?? ''}
                onChange={(event) =>
                  onChange({
                    ...verify,
                    cases: {
                      boundary: '',
                      errorPath: '',
                      counterexample: '',
                      ...verify.cases,
                      [key]: event.target.value,
                    },
                  })
                }
              />
            </label>
          ))}
          <label>
            {tr('测试标签', 'Test tag')}
            <input
              className={f.control}
              value={verify.testTag}
              required
              onChange={(event) => onChange({ ...verify, testTag: event.target.value })}
            />
          </label>
          <label>
            {tr(
              '验收测试文件（每行一个仓库相对路径）',
              'Acceptance test files (one repository-relative path per line)',
            )}
            <textarea
              className={f.control}
              value={verify.oracleFiles?.join('\n') ?? ''}
              onChange={(event) =>
                onChange({ ...verify, oracleFiles: event.target.value.split('\n') })
              }
            />
          </label>
        </>
      )}
    </div>
  );
}

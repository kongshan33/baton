import { useEffect, useRef, useState, type FormEvent } from 'react';
import { cx } from '../cx';
import { fieldSourceLabel, riskLevelLabel } from '../draft-model';
import { useI18n } from '../i18n';
import type { DraftViewData, ReviewerIndependence } from '../types';
import a from '../styles/alert.module.css';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import { DraftChangePlan, parsePlan } from './DraftChangePlan';
import { DraftVerification, describeVerification } from './DraftVerification';
import {
  changedFields,
  editorFields,
  editPatch,
  lines,
  updateAcceptance,
  type EditorFields,
  type Field,
  type ManualEditPayload,
} from './draft-editor';
import s from './DraftView.module.css';
import e from './DraftEditor.module.css';

export interface EditorProps {
  draft: DraftViewData;
  busy: boolean;
  stale?: boolean;
  onRebase?: () => void;
  onToggleManualEdit: () => void;
  onSaveManualEdit: (patch: ManualEditPayload) => Promise<void>;
}

export function DraftEditor({
  draft,
  busy,
  stale,
  onRebase,
  onToggleManualEdit,
  onSaveManualEdit,
}: EditorProps) {
  const { tr, locale } = useI18n();
  // Mounted per open and task, never per revision. A background refetch may
  // advance the draft but must not move the baseline under the user's input.
  const [base, setBase] = useState(draft);
  const [values, setValues] = useState(() => editorFields(draft));
  const [validate, setValidate] = useState(false);
  const goal = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    goal.current?.closest('form')?.scrollIntoView?.({ block: 'start' });
    goal.current?.focus({ preventScroll: true });
  }, []);
  const original = editorFields(base);
  const latest = editorFields(draft);
  const changed = changedFields(original, values);
  const conflict = stale || base.revision !== draft.revision;
  const incoming = conflict ? changedFields(original, latest) : [];
  const patch = editPatch(base, values, changed);
  const errors = validate && patch?.changePlan ? parsePlan(values).errors : [];
  const locked = busy || draft.task.status !== 'DRAFT';
  const dirty = changed.length > 0;
  const canSave =
    !locked &&
    !conflict &&
    dirty &&
    patch !== null &&
    values.goal.trim() &&
    (values.scope.trim() || values.scopePaths.trim()) &&
    values.acceptance.text.trim();

  const labels = {
    goal: tr('目标', 'Goal'),
    title: tr('任务标题', 'Task title'),
    scope: tr('修改范围', 'Scope'),
    scopePaths: tr('允许修改的路径', 'Allowed paths'),
    acceptance: tr('验收条件与验证方式', 'Acceptance and verification'),
    riskLevel: tr('风险等级', 'Risk level'),
    invariants: tr('必须保留', 'Must preserve'),
    interfaceSignatures: tr('接口签名', 'Interface signatures'),
    minReviewerIndependence: tr('最低审查独立性', 'Minimum reviewer independence'),
    authorTestsEnabled: tr('编写验收测试', 'Author acceptance tests'),
    maintenance: tr('维护项', 'Maintenance'),
    surfaces: tr('兼容性变更', 'Compatibility changes'),
  } satisfies Record<Field, string>;

  function describe(fields: EditorFields, key: Field) {
    if (key === 'riskLevel') return riskLevelLabel(fields.riskLevel, locale);
    if (key === 'authorTestsEnabled')
      return fields.authorTestsEnabled ? tr('启用', 'Enabled') : tr('关闭', 'Off');
    if (key === 'acceptance') {
      const { text, checks } = fields.acceptance;
      return lines(text)
        .map((row, i) => row + ' · ' + describeVerification(checks[i], locale))
        .join('\n');
    }
    return fields[key] || tr('空', 'Empty');
  }

  function change<K extends Field>(key: K, value: EditorFields[K]) {
    setValues((prev) => ({ ...prev, [key]: value }));
  }

  function rebase() {
    const kept = Object.fromEntries(changed.map((key) => [key, values[key]]));
    setValues({ ...latest, ...kept });
    setBase(draft);
    onRebase?.();
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || !patch) return;
    setValidate(true);
    if (patch.changePlan) {
      const invalid = parsePlan(values).errors;
      if (invalid.length > 0) {
        const field = event.currentTarget.elements.namedItem(invalid[0]);
        if (field instanceof HTMLTextAreaElement) {
          const details = field.closest('details');
          if (details) details.open = true;
          field.focus();
        }
        return;
      }
    }
    void onSaveManualEdit(patch);
  }

  const onePerLine = tr('（每行一条）', ' (one per line)');
  const { acceptance } = values;
  return (
    <form
      className={e.editor}
      onSubmit={save}
      data-testid="manual-edit-form"
      onKeyDown={(event) => {
        if (
          event.key === 'Enter' &&
          event.target instanceof HTMLInputElement &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
        }
      }}
    >
      <div>
        <h2>{tr('调整任务要求', 'Edit requirements')}</h2>
        <p className={s.fine}>
          {tr(
            '保存后请核对确认卡。未确认前不会启动。',
            'Review the card after saving. Starting requires separate confirmation.',
          )}
        </p>
      </div>
      <fieldset disabled={locked} className={e.inputs}>
        <label>
          {labels.goal}
          <textarea
            ref={goal}
            className={f.control}
            rows={2}
            required
            value={values.goal}
            onChange={(event) => change('goal', event.target.value)}
          />
        </label>
        {base.fieldSources.goal && (
          <span className={s.fine}>{fieldSourceLabel(base.fieldSources.goal, locale)}</span>
        )}
        <label>
          {labels.scope}
          <input
            className={f.control}
            required={!values.scopePaths.trim()}
            value={values.scope}
            onChange={(event) => change('scope', event.target.value)}
          />
        </label>
        <label>
          {labels.scopePaths}
          {onePerLine}
          <textarea
            className={f.control}
            rows={3}
            required={!values.scope.trim()}
            value={values.scopePaths}
            onChange={(event) => change('scopePaths', event.target.value)}
          />
        </label>
        <label>
          {tr('验收条件', 'Acceptance criteria')}
          {onePerLine}
          <textarea
            className={f.control}
            rows={3}
            required
            value={acceptance.text}
            onChange={(event) =>
              change('acceptance', updateAcceptance(acceptance, event.target.value))
            }
          />
        </label>
        <label>
          {labels.invariants}
          {onePerLine}
          <textarea
            className={f.control}
            rows={2}
            value={values.invariants}
            onChange={(event) => change('invariants', event.target.value)}
          />
        </label>
        <span className={s.fine}>
          {tr(
            '你声明的不变量将纳入硬门禁。协调者提议的内容需在契约中单独确认。',
            'Your declarations are mandatory. Confirm coordinator proposals separately in the contract.',
          )}
        </span>
        <div
          className={s.riskGroup}
          role="radiogroup"
          aria-label={tr('任务风险等级', 'Task risk level')}
        >
          {(['standard', 'high'] as const).map((level) => {
            const active = level === values.riskLevel;
            return (
              <button
                key={level}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => {
                  change('riskLevel', level);
                  if (level === 'standard') change('authorTestsEnabled', false);
                }}
                className={cx(
                  b.secondaryCompact,
                  active && (level === 'high' ? s.riskHighActive : s.riskBtnActive),
                )}
              >
                {riskLevelLabel(level, locale)}
              </button>
            );
          })}
        </div>
        <details className={s.logDetails} open>
          <summary>{tr('验证方式与审查要求', 'Verification and review')}</summary>
          {lines(acceptance.text).map((text, index) => (
            <DraftVerification
              key={index}
              text={text}
              id={'AC-' + (index + 1)}
              verify={acceptance.checks[index]}
              onChange={(verify) =>
                change('acceptance', {
                  ...acceptance,
                  checks: acceptance.checks.with(index, verify),
                })
              }
            />
          ))}
          <div className={e.controls}>
            <label>
              {labels.minReviewerIndependence}
              <select
                className={f.control}
                value={values.minReviewerIndependence}
                onChange={(event) =>
                  change('minReviewerIndependence', event.target.value as ReviewerIndependence)
                }
              >
                {['L1', 'L2', 'L3'].map((level) => (
                  <option key={level}>{level}</option>
                ))}
              </select>
            </label>
            {values.riskLevel === 'high' ? (
              <label className={e.check}>
                <input
                  type="checkbox"
                  checked={values.authorTestsEnabled}
                  onChange={(event) => change('authorTestsEnabled', event.target.checked)}
                />
                {labels.authorTestsEnabled}
              </label>
            ) : (
              base.task.authorTestsEnabled && (
                <span className={s.srcWarn}>
                  {tr(
                    '标准风险会关闭编写验收测试。',
                    'Standard risk disables authoring acceptance tests.',
                  )}
                </span>
              )
            )}
            <label>
              {labels.interfaceSignatures}
              {onePerLine}
              <textarea
                className={f.control}
                value={values.interfaceSignatures}
                onChange={(event) => change('interfaceSignatures', event.target.value)}
              />
            </label>
            <label>
              {labels.title}
              <input
                className={f.control}
                value={values.title}
                onChange={(event) => change('title', event.target.value)}
              />
            </label>
          </div>
        </details>
        <DraftChangePlan values={values} errors={errors} onChange={change} />
      </fieldset>
      {!patch && (
        <p role="alert" className={a.fieldError}>
          {tr('请为每条验收条件选择验证方式。', 'Choose a verification method for each criterion.')}
        </p>
      )}
      {base.task.changePlan &&
        !patch?.changePlan &&
        changed.some((key) => ['scope', 'scopePaths', 'goal', 'acceptance'].includes(key)) && (
          <p role="status" className={cx(a.callout, a.warn)}>
            {tr(
              '修改目标、范围或验收将清除已有维护与兼容性授权。保存后请重新核对。',
              'Changing goal, scope or acceptance clears existing maintenance and compatibility authorizations. Review them after saving.',
            )}
          </p>
        )}
      {conflict && (
        <p role="alert" className={cx(a.callout, a.warn)}>
          {tr(
            '草稿版本已变。请核对最新值和本地改动，再继续编辑。',
            'The draft changed. Review the latest values and local edits before continuing.',
          )}
        </p>
      )}
      {(dirty || incoming.length > 0) && (
        <section className={e.diff} data-testid="draft-edit-diff">
          <strong>{tr('改动对比', 'Compare changes')}</strong>
          {[...new Set([...changed, ...incoming])].map((key) => (
            <div key={key} className={e.compare}>
              <b>{labels[key]}</b>
              <span>
                {tr('编辑前', 'Before')} · {describe(original, key)}
              </span>
              {incoming.includes(key) && (
                <span>
                  {tr('最新值', 'Latest')} · {describe(latest, key)}
                </span>
              )}
              {changed.includes(key) && (
                <strong>
                  {tr('本地修改', 'Local edit')} · {describe(values, key)}
                </strong>
              )}
              {changed.includes(key) && incoming.includes(key) && (
                <button
                  type="button"
                  className={b.ghostCompact}
                  disabled={locked}
                  onClick={() => change(key, latest[key])}
                >
                  {tr('改用最新值', 'Use latest value')}
                </button>
              )}
            </div>
          ))}
        </section>
      )}
      <div className={f.acts}>
        <button
          type="button"
          className={b.ghostCompact}
          disabled={busy}
          onClick={onToggleManualEdit}
        >
          {tr('取消编辑', 'Cancel edit')}
        </button>
        {conflict && (
          <button
            type="button"
            className={b.secondaryCompact}
            disabled={locked || !draft.revision || (stale && !onRebase)}
            onClick={rebase}
          >
            {tr('已核对，在最新版上继续编辑', 'Keep edits on the reviewed version')}
          </button>
        )}
        <button type="submit" disabled={!canSave} className={b.primaryCompact}>
          {tr('保存契约字段并核对', 'Save contract fields and review')}
        </button>
      </div>
    </form>
  );
}

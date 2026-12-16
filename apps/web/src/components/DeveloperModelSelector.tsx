import { useId, useState, type FormEvent } from 'react';
import { cx } from '../cx';
import { validateModelId } from '../draft-model';
import { useI18n } from '../i18n';
import type { IntegrationModelsView } from '../types';
import a from '../styles/alert.module.css';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import s from './DeveloperModelSelector.module.css';

export interface DeveloperPreferenceValue {
  integrationId: string;
  model?: string | null;
}

interface Props {
  preference: DeveloperPreferenceValue | null;
  integrations: IntegrationModelsView[];
  locked: boolean;
  agentsHref: string;
  customInput: string;
  onInput: (text: string) => void;
  onRepair?: () => void;
  onChange: (next: DeveloperPreferenceValue | null) => Promise<boolean>;
}

/**
 * Developer tool & model selector for DRAFT tasks (Task 29.2, R6.14–17, Decision 0021).
 * Defaults to "自动分配（按规则路由）". Uncertified dev integrations are disabled with a link to
 * the Agents view. Quota-limited certified integrations are selectable with a warning.
 */
export function DeveloperModelSelector({
  preference,
  integrations,
  locked,
  agentsHref,
  customInput,
  onInput,
  onRepair,
  onChange,
}: Props) {
  const { locale, tr } = useI18n();
  const panelId = useId();
  const errorId = useId();
  const [open, setOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const selected = preference
    ? (integrations.find((item) => item.integrationId === preference.integrationId) ?? null)
    : null;

  async function apply(next: DeveloperPreferenceValue | null) {
    setSaving(true);
    setError(null);
    try {
      return await onChange(next);
    } catch (e) {
      setError(
        e instanceof Error ? e.message : tr('保存开发模型失败', 'Failed to save developer model'),
      );
    } finally {
      setSaving(false);
    }
  }

  const handleCustomSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!preference) return;
    const validation = validateModelId(customInput, locale);
    if (validation) {
      setError(validation);
      return;
    }
    void apply({ integrationId: preference.integrationId, model: customInput.trim() }).then(
      (accepted) => {
        if (!accepted) return;
        setCustomOpen(false);
      },
    );
  };

  return (
    <section className={s.wrap} aria-label={tr('开发模型', 'Developer model')}>
      <div className={s.head}>
        <span className={s.label}>{tr('开发模型', 'Developer model')}</span>
        <span className={s.val}>
          {!preference ? (
            <>
              {tr('自动分配', 'Auto-assign')}{' '}
              <span className={s.sub}>{tr('（按规则路由）', '(route by rules)')}</span>
            </>
          ) : (
            <>
              <span>{selected?.integrationId ?? preference.integrationId}</span>
              <span className={s.sub}>
                · {preference.model ? preference.model : tr('跟随工具默认', 'Tool default')}
              </span>
              {selected?.quotaState === 'limited' && (
                <span className={s.warn}>
                  {tr(
                    '当前额度受限，启动时将自动改派',
                    'Quota limited; will auto-reassign on start',
                  )}
                </span>
              )}
            </>
          )}
          {locked && <span className={s.lock}>{tr('已锁定', 'Locked')}</span>}
        </span>
        {!locked && (
          <button
            type="button"
            className={s.toggle}
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => setOpen((v) => !v)}
          >
            {open
              ? tr('收起', 'Collapse')
              : preference
                ? tr('更改', 'Change')
                : tr('指定', 'Select')}
          </button>
        )}
      </div>

      {open && !locked && (
        <div id={panelId} className={s.panel}>
          <div className={s.sec}>
            <div className={s.secHead}>
              <span>{tr('1. 选择开发工具', '1. Choose developer tool')}</span>
              <small>
                {tr(
                  '仅作用于本任务的开发与修复阶段，不影响独立审查',
                  'Applies only to implementation and repair for this task; independent review is unaffected',
                )}
              </small>
            </div>
            <div className={s.grid}>
              <button
                type="button"
                className={cx(s.pill, !preference && s.pillOn)}
                disabled={saving || !!customInput}
                aria-pressed={!preference}
                onClick={() => void apply(null)}
              >
                {tr('自动分配', 'Auto-assign')}
                <span className={s.meta}>{tr('按规则路由', 'Route by rules')}</span>
              </button>
              {integrations.map((item) => {
                const active = preference?.integrationId === item.integrationId;
                if (!item.certifiedDeveloper) {
                  return (
                    <span key={item.integrationId} className={s.unver}>
                      <button
                        type="button"
                        className={s.pill}
                        disabled
                        title={tr(
                          '开发角色未通过认证，不可选',
                          'Developer role not certified; unavailable',
                        )}
                      >
                        {item.integrationId}
                        <span className={s.tag}>{tr('未认证', 'Uncertified')}</span>
                      </button>
                      <a
                        href={agentsHref}
                        data-inline-link=""
                        onClick={
                          onRepair
                            ? (e) => {
                                if (!e.metaKey && !e.ctrlKey && !e.shiftKey) {
                                  e.preventDefault();
                                  onRepair();
                                }
                              }
                            : undefined
                        }
                      >
                        {tr('去认证', 'Certify')}
                      </a>
                    </span>
                  );
                }
                return (
                  <button
                    key={item.integrationId}
                    type="button"
                    className={cx(s.pill, active && s.pillOn)}
                    disabled={saving || !!customInput}
                    aria-pressed={active}
                    onClick={() => void apply({ integrationId: item.integrationId, model: null })}
                  >
                    {item.integrationId}
                    {item.version && <span className={s.meta}>{item.version}</span>}
                    {item.quotaState === 'limited' && (
                      <span className={cx(s.tag, s.tagWarn)}>
                        {tr('额度受限', 'Quota limited')}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            {selected?.quotaState === 'limited' && (
              <p className={s.notice} role="status">
                {tr(
                  '当前额度受限，启动时将自动改派给其他合格开发工具（且不会跨工具透传模型名）。',
                  'Currently quota-limited; on start, the task will be automatically reassigned to another qualified developer tool (without passing model names across tools).',
                )}
              </p>
            )}
          </div>

          {preference && selected && (
            <div className={s.sec}>
              <div className={s.secHead}>
                <span>
                  {tr(
                    `2. 选择模型（${selected.integrationId}）`,
                    `2. Choose model (${selected.integrationId})`,
                  )}
                </span>
                <small>
                  {tr(
                    '仅读取本地配置或缓存列表，不发起推理',
                    'Reads local config or cached list only; does not run inference',
                  )}
                </small>
              </div>
              <div className={s.grid}>
                <button
                  type="button"
                  className={cx(s.pill, !preference.model && s.pillOn)}
                  disabled={saving || !!customInput}
                  aria-pressed={!preference.model}
                  onClick={() =>
                    void apply({ integrationId: preference.integrationId, model: null })
                  }
                >
                  {tr('跟随工具默认', 'Tool default')}
                </button>
                {selected.models.map((opt) => {
                  const active = preference.model === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      className={cx(s.pill, active && s.pillOn)}
                      disabled={saving || !!customInput}
                      aria-pressed={active}
                      onClick={() =>
                        void apply({ integrationId: preference.integrationId, model: opt.id })
                      }
                    >
                      <code>{opt.label ?? opt.id}</code>
                    </button>
                  );
                })}
                {selected.customModelAllowed && (
                  <button
                    type="button"
                    className={cx(s.pill, customOpen && s.pillOn)}
                    disabled={saving}
                    onClick={() => {
                      if (customOpen) {
                        onInput('');
                        setError(null);
                      }
                      setCustomOpen((v) => !v);
                    }}
                  >
                    {customOpen
                      ? tr('取消自定义', 'Cancel custom ID')
                      : tr('自定义模型 ID…', 'Custom model ID…')}
                  </button>
                )}
              </div>
              {customOpen && (
                <form className={s.custom} onSubmit={handleCustomSubmit}>
                  <input
                    className={f.control}
                    type="text"
                    value={customInput}
                    disabled={saving}
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? errorId : undefined}
                    placeholder={tr(
                      '例如 gpt-5.2-codex 或 claude-sonnet-4',
                      'e.g. gpt-5.2-codex or claude-sonnet-4',
                    )}
                    aria-label={tr('自定义模型 ID', 'Custom model ID')}
                    onChange={(e) => {
                      onInput(e.currentTarget.value);
                      setError(null);
                    }}
                  />
                  <button type="submit" className={b.primaryCompact} disabled={saving}>
                    {tr('应用模型 ID', 'Apply model ID')}
                  </button>
                </form>
              )}
            </div>
          )}

          {error && (
            <p id={errorId} className={a.fieldError} role="alert">
              {error}
            </p>
          )}
          <p className={s.foot}>
            {tr(
              '更换开发模型不会触发能力重测，也不计入人工介入。',
              'Changing the developer model does not trigger recertification or count as a human intervention.',
            )}
          </p>
        </div>
      )}
    </section>
  );
}

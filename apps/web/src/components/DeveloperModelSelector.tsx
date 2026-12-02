import { useState, type FormEvent } from 'react';
import { cx } from '../cx';
import { validateModelId } from '../draft-model';
import type { IntegrationModelsView } from '../types';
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
  onChange: (next: DeveloperPreferenceValue | null) => Promise<void>;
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
  onChange,
}: Props) {
  const [open, setOpen] = useState(false);
  const [customInput, setCustomInput] = useState('');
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
      await onChange(next);
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存开发模型失败');
    } finally {
      setSaving(false);
    }
  }

  const handleCustomSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!preference) return;
    const validation = validateModelId(customInput);
    if (validation) {
      setError(validation);
      return;
    }
    void apply({ integrationId: preference.integrationId, model: customInput.trim() }).then(() => {
      setCustomInput('');
      setCustomOpen(false);
    });
  };

  return (
    <section className={s.wrap} aria-label="开发模型">
      <div className={s.head}>
        <span className={s.label}>开发模型</span>
        <span className={s.val}>
          {!preference ? (
            <>
              自动分配 <span className={s.sub}>（按规则路由）</span>
            </>
          ) : (
            <>
              <span>{selected?.integrationId ?? preference.integrationId}</span>
              <span className={s.sub}>
                · {preference.model ? preference.model : '跟随工具默认'}
              </span>
              {selected?.quotaState === 'limited' && (
                <span className={s.warn}>当前额度受限，启动时将自动改派</span>
              )}
            </>
          )}
          {locked && <span className={s.lock}>已锁定</span>}
        </span>
        {!locked && (
          <button
            type="button"
            className={s.toggle}
            aria-expanded={open}
            aria-controls="dev-model-panel"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? '收起' : preference ? '更改' : '指定'}
          </button>
        )}
      </div>

      {open && !locked && (
        <div id="dev-model-panel" className={s.panel}>
          <div className={s.sec}>
            <div className={s.secHead}>
              <span>1. 选择开发工具</span>
              <small>仅作用于本任务的开发与修复阶段，不影响独立审查</small>
            </div>
            <div className={s.grid}>
              <button
                type="button"
                className={cx(s.pill, !preference && s.pillOn)}
                disabled={saving}
                aria-pressed={!preference}
                onClick={() => void apply(null)}
              >
                自动分配
                <span className={s.meta}>按规则路由</span>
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
                        title="开发角色未通过认证，不可选"
                      >
                        {item.integrationId}
                        <span className={s.tag}>未认证</span>
                      </button>
                      <a href={agentsHref}>去认证</a>
                    </span>
                  );
                }
                return (
                  <button
                    key={item.integrationId}
                    type="button"
                    className={cx(s.pill, active && s.pillOn)}
                    disabled={saving}
                    aria-pressed={active}
                    onClick={() => void apply({ integrationId: item.integrationId, model: null })}
                  >
                    {item.integrationId}
                    {item.version && <span className={s.meta}>{item.version}</span>}
                    {item.quotaState === 'limited' && (
                      <span className={cx(s.tag, s.tagWarn)}>额度受限</span>
                    )}
                  </button>
                );
              })}
            </div>
            {selected?.quotaState === 'limited' && (
              <p className={s.notice} role="status">
                当前额度受限，启动时将自动改派给其他合格开发工具（且不会跨工具透传模型名）。
              </p>
            )}
          </div>

          {preference && selected && (
            <div className={s.sec}>
              <div className={s.secHead}>
                <span>2. 选择模型（{selected.integrationId}）</span>
                <small>仅读取本地配置或缓存列表，不发起推理</small>
              </div>
              <div className={s.grid}>
                <button
                  type="button"
                  className={cx(s.pill, !preference.model && s.pillOn)}
                  disabled={saving}
                  aria-pressed={!preference.model}
                  onClick={() =>
                    void apply({ integrationId: preference.integrationId, model: null })
                  }
                >
                  跟随工具默认
                </button>
                {selected.models.map((opt) => {
                  const active = preference.model === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      className={cx(s.pill, active && s.pillOn)}
                      disabled={saving}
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
                    onClick={() => setCustomOpen((v) => !v)}
                  >
                    自定义模型 ID…
                  </button>
                )}
              </div>
              {customOpen && (
                <form className={s.custom} onSubmit={handleCustomSubmit}>
                  <input
                    type="text"
                    value={customInput}
                    placeholder="例如 gpt-5.2-codex 或 claude-sonnet-4"
                    aria-label="自定义模型 ID"
                    onChange={(e) => {
                      setCustomInput(e.currentTarget.value);
                      setError(null);
                    }}
                  />
                  <button type="submit" className={s.pill} disabled={saving}>
                    应用模型 ID
                  </button>
                </form>
              )}
            </div>
          )}

          {error && (
            <p className={s.err} role="alert">
              {error}
            </p>
          )}
          <p className={s.foot}>更换开发模型不会触发能力重测，也不计入人工介入。</p>
        </div>
      )}
    </section>
  );
}

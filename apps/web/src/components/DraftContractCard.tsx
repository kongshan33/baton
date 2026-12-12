import { useEffect, useRef, useState, type FormEvent } from 'react';
import { cx } from '../cx';
import {
  fieldSourceLabel,
  riskLevelLabel,
  verificationMethodLabel,
  verificationMethodLabels,
  type VerificationKind,
} from '../draft-model';
import { useI18n } from '../i18n';
import type {
  AcceptanceItem,
  AcceptanceVerify,
  DraftViewData,
  FieldSource,
  Invariant,
  RiskLevel,
} from '../types';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import s from './DraftView.module.css';

import { DraftChangePlan, type ChangePlanInput } from './DraftChangePlan';

export interface ManualEditPayload {
  changePlan?: ChangePlanInput;
  goal?: string;
  scope?: string;
  acceptance?: string[];
  riskLevel?: RiskLevel;
  invariants?: Invariant[];
  acceptanceItems?: AcceptanceItem[];
  interfaceSignatures?: string[];
}

interface Props {
  draft: DraftViewData;
  manualEditOpen: boolean;
  canLaunch: boolean;
  busy: boolean;
  onToggleManualEdit: () => void;
  onSaveManualEdit: (patch: ManualEditPayload) => Promise<void>;
  onAcceptSuggestion: (suggestionId: string) => Promise<void>;
  onConfirmInvariant: (invariantId: string, confirmed: boolean) => Promise<void>;
  onUpdateRiskLevel: (riskLevel: RiskLevel) => Promise<void>;
  onUpdateAcceptanceVerify: (acceptanceId: string, verify: AcceptanceVerify) => Promise<void>;
  children?: React.ReactNode;
}

function SourceTag({ source }: { source?: FieldSource | 'default' }) {
  const { locale } = useI18n();
  const key = source ?? 'coordinator';
  const label = fieldSourceLabel(key, locale);
  return <span className={cx(s.src, key === 'user' && s.srcUser)}>{label}</span>;
}

function formatSuggestionValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((v) => String(v)).join('；');
  if (value && typeof value === 'object') return JSON.stringify(value);
  return String(value ?? '');
}

function buildVerify(kind: VerificationKind, acId: string): AcceptanceVerify {
  if (kind === 'acceptance_test') return { kind: 'acceptance_test', testTag: acId };
  if (kind === 'command') return { kind: 'command', checkId: 'default' };
  if (kind === 'review') return { kind: 'review' };
  return { kind: 'manual' };
}

function verifyRefLabel(verify: AcceptanceVerify): string | null {
  if (verify.kind === 'acceptance_test') return verify.testTag;
  if (verify.kind === 'command') return verify.checkId;
  return null;
}

/**
 * Contract Card for Task Formation / Draft View (Tasks 29.2 & 37.4 draft part).
 */
export function DraftContractCard({
  draft,
  manualEditOpen,
  canLaunch,
  busy,
  onToggleManualEdit,
  onSaveManualEdit,
  onAcceptSuggestion,
  onConfirmInvariant,
  onUpdateRiskLevel,
  onUpdateAcceptanceVerify,
  children,
}: Props) {
  const { locale, tr } = useI18n();
  const { task } = draft;
  const [goalInput, setGoalInput] = useState(task.goal);
  const [scopeInput, setScopeInput] = useState(task.scope);
  const [acceptanceInput, setAcceptanceInput] = useState(task.acceptance.join('\n'));
  const wasManualEditOpen = useRef(false);
  useEffect(() => {
    if (manualEditOpen && !wasManualEditOpen.current) {
      setGoalInput(task.goal);
      setScopeInput(task.scope);
      setAcceptanceInput(task.acceptance.join('\n'));
    }
    wasManualEditOpen.current = manualEditOpen;
  }, [manualEditOpen, task.goal, task.scope, task.acceptance]);
  const [newInvariant, setNewInvariant] = useState('');
  const [newSignature, setNewSignature] = useState('');
  const [dismissedSuggestions, setDismissedSuggestions] = useState<string[]>([]);

  const modified = new Set(draft.modifiedFields ?? []);
  const suggestions = (draft.suggestions ?? []).filter(
    (sg) => !sg.accepted && !dismissedSuggestions.includes(sg.id),
  );
  const riskLevel: RiskLevel = draft.riskLevel ?? task.riskLevel ?? 'standard';
  const invariants = draft.invariants ?? [];
  const interfaceSignatures = draft.interfaceSignatures ?? [];
  const acceptanceItems: AcceptanceItem[] =
    draft.acceptanceItems && draft.acceptanceItems.length > 0
      ? draft.acceptanceItems
      : task.acceptance.map((text, idx) => ({
          id: `AC-${idx + 1}`,
          text,
          verify: { kind: 'command', checkId: 'default' },
        }));

  const isDraft = task.status === 'DRAFT';

  const renderSuggestionsFor = (field: string) =>
    suggestions
      .filter((sg) => sg.field === field)
      .map((sg) => (
        <div key={sg.id} className={s.sugg} data-testid={`suggestion-${sg.id}`}>
          <span className={s.suggText}>
            {tr('建议改为：', 'Suggested: ')}
            <b>{formatSuggestionValue(sg.value)}</b>
          </span>
          <button
            type="button"
            className={b.primaryCompact}
            disabled={busy || !isDraft}
            onClick={() => void onAcceptSuggestion(sg.id)}
          >
            {tr('接受', 'Accept')}
          </button>
          <button
            type="button"
            className={b.ghostCompact}
            disabled={busy}
            onClick={() => setDismissedSuggestions((prev) => [...prev, sg.id])}
          >
            {tr('忽略', 'Ignore')}
          </button>
        </div>
      ));

  const submitManualEdit = (e: FormEvent) => {
    e.preventDefault();
    const lines = acceptanceInput
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    void onSaveManualEdit({
      goal: goalInput.trim(),
      scope: scopeInput.trim(),
      acceptance: lines,
    });
  };

  const addInvariant = () => {
    const text = newInvariant.trim();
    if (!text) return;
    const next: Invariant[] = [
      ...invariants,
      {
        id: `INV-${invariants.length + 1}`,
        text,
        source: 'user',
        confirmedBy: 'user',
        verifier: 'review',
      },
    ];
    void onSaveManualEdit({ invariants: next }).then(() => setNewInvariant(''));
  };

  const addSignature = () => {
    const sig = newSignature.trim();
    if (!sig) return;
    const next: string[] = [...interfaceSignatures, sig];
    void onSaveManualEdit({ interfaceSignatures: next }).then(() => setNewSignature(''));
  };

  const ignoredFromImport = draft.importedDiscussion?.ignoredInstructions ?? [];
  const ignoredFromTask = (task.ignoredInstructions ?? []).map((item) =>
    item.path ? `${item.path}: ${item.excerpt}` : item.excerpt,
  );
  const allIgnored = [...ignoredFromImport, ...ignoredFromTask];

  return (
    <article className={s.contract} data-testid="draft-contract-card">
      <div className={s.ch}>
        <h1 className={s.title}>{task.title || task.goal || tr('未命名草稿', 'Untitled draft')}</h1>
        <span className={cx(s.state, canLaunch ? s.stateOk : s.stateWarn)}>
          {canLaunch
            ? tr('草稿 · 可启动', 'Draft · Ready')
            : tr('草稿 · 待你确认', 'Draft · Needs confirmation')}
        </span>
        {isDraft && (
          <button
            type="button"
            className={b.ghostCompact}
            onClick={() => {
              setGoalInput(task.goal);
              setScopeInput(task.scope);
              setAcceptanceInput(task.acceptance.join('\n'));
              onToggleManualEdit();
            }}
          >
            {manualEditOpen ? tr('取消编辑', 'Cancel edit') : tr('手工编辑', 'Edit manually')}
          </button>
        )}
      </div>

      {draft.importedDiscussion && (
        <div className={s.prov} data-testid="imported-discussion">
          <span className={s.provBadge} aria-hidden="true">
            {tr('导', 'IN')}
          </span>
          <span>
            <b>{draft.importedDiscussion.submitter || tr('导入的讨论', 'Imported discussion')}</b>
            {draft.importedDiscussion.title ? ` · ${draft.importedDiscussion.title}` : ''}
            {draft.importedDiscussion.mergedNote ? ` · ${draft.importedDiscussion.mergedNote}` : ''}
          </span>
          {allIgnored.length > 0 && (
            <div className={s.ignoredList} data-testid="ignored-instructions">
              {tr('已忽略的指令：', 'Ignored instructions: ')}
              {allIgnored.join(tr('；', '; '))}
            </div>
          )}
        </div>
      )}

      {!draft.importedDiscussion && allIgnored.length > 0 && (
        <div className={s.prov} data-testid="ignored-instructions">
          {tr('已忽略的指令：', 'Ignored instructions: ')}
          {allIgnored.join(tr('；', '; '))}
        </div>
      )}

      {manualEditOpen && isDraft && (
        <form className={s.manualForm} onSubmit={submitManualEdit} data-testid="manual-edit-form">
          <label>
            {tr('目标', 'Goal')}
            <input
              className={f.control}
              value={goalInput}
              required
              onChange={(e) => setGoalInput(e.currentTarget.value)}
            />
          </label>
          <label>
            {tr('修改范围', 'Scope')}
            <input
              className={f.control}
              value={scopeInput}
              required
              onChange={(e) => setScopeInput(e.currentTarget.value)}
            />
          </label>
          <label>
            {tr('验收条件（每行一条）', 'Acceptance criteria (one per line)')}
            <textarea
              className={f.control}
              rows={3}
              value={acceptanceInput}
              required
              onChange={(e) => setAcceptanceInput(e.currentTarget.value)}
            />
          </label>
          <div>
            <button type="submit" className={b.primaryCompact} disabled={busy}>
              {tr('保存契约字段', 'Save contract fields')}
            </button>
          </div>
        </form>
      )}

      <dl className={s.fields}>
        <div className={s.fieldRow}>
          <dt>{tr('目标', 'Goal')}</dt>
          <dd>
            <div className={cx(s.item, modified.has('goal') && s.itemChanged)}>
              <div className={s.itemBody}>
                <span className={cx(s.itemVal, !task.goal && s.itemValEmpty)}>
                  {task.goal || tr('未填写', 'Not set')}
                </span>
                {task.fieldWarnings?.goal?.map((w, i) => (
                  <span key={i} className={cx(s.src, s.srcWarn)}>
                    {w}
                  </span>
                ))}
                {renderSuggestionsFor('goal')}
              </div>
              <SourceTag source={draft.fieldSources.goal} />
              {modified.has('goal') && <span className={s.tag}>{tr('本轮修改', 'Updated')}</span>}
            </div>
          </dd>
        </div>

        <div className={s.fieldRow}>
          <dt>{tr('修改范围', 'Scope')}</dt>
          <dd>
            <div className={cx(s.item, modified.has('scope') && s.itemChanged)}>
              <div className={s.itemBody}>
                <span className={cx(s.itemVal, !task.scope && s.itemValEmpty)}>
                  {task.scope || tr('未填写', 'Not set')}
                </span>
                {task.fieldWarnings?.scope?.map((w, i) => (
                  <span key={i} className={cx(s.src, s.srcWarn)}>
                    {w}
                  </span>
                ))}
                {renderSuggestionsFor('scope')}
              </div>
              <SourceTag source={draft.fieldSources.scope} />
              {modified.has('scope') && <span className={s.tag}>{tr('本轮修改', 'Updated')}</span>}
            </div>
          </dd>
        </div>

        <div className={s.fieldRow}>
          <dt>{tr('验收条件', 'Acceptance Criteria')}</dt>
          <dd>
            {acceptanceItems.length === 0 ? (
              <div className={s.item}>
                <span className={s.itemValEmpty}>
                  {tr('尚未填写验收条件', 'No acceptance criteria yet')}
                </span>
                <SourceTag source={draft.fieldSources.acceptance} />
              </div>
            ) : (
              acceptanceItems.map((ac) => {
                const ref = verifyRefLabel(ac.verify);
                return (
                  <div
                    key={ac.id}
                    className={cx(s.item, modified.has('acceptance') && s.itemChanged)}
                  >
                    <span className={s.itemId}>{ac.id}</span>
                    <div className={s.itemBody}>
                      <span className={s.itemVal}>{ac.text}</span>
                      <div className={s.acMeta}>
                        <label>
                          <span className={s.fine}>{tr('验证方式：', 'Verification: ')}</span>
                          <select
                            className={f.control}
                            aria-label={tr(`${ac.id} 验证方式`, `${ac.id} verification method`)}
                            value={ac.verify.kind}
                            disabled={busy || !isDraft}
                            onChange={(e) =>
                              void onUpdateAcceptanceVerify(
                                ac.id,
                                buildVerify(e.currentTarget.value as VerificationKind, ac.id),
                              )
                            }
                          >
                            {(Object.keys(verificationMethodLabels) as VerificationKind[]).map(
                              (m) => (
                                <option key={m} value={m}>
                                  {verificationMethodLabel(m, locale)}
                                </option>
                              ),
                            )}
                          </select>
                        </label>
                        {ac.verify.kind === 'acceptance_test' &&
                          (() => {
                            const verify = ac.verify;
                            return (
                              <>
                                <label>
                                  {tr('预期行为', 'Expected behavior')}
                                  <select
                                    className={f.control}
                                    value={verify.expectation ?? 'change'}
                                    disabled={busy || !isDraft}
                                    onChange={(e) =>
                                      void onUpdateAcceptanceVerify(ac.id, {
                                        ...verify,
                                        expectation: e.currentTarget.value as 'change' | 'preserve',
                                      })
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
                                {(
                                  [
                                    ['boundary', tr('边界情况', 'Boundary')],
                                    ['errorPath', tr('错误路径', 'Error path')],
                                    ['counterexample', tr('反例', 'Counterexample')],
                                  ] as const
                                ).map(([key, label]) => (
                                  <label key={key}>
                                    {label}
                                    <input
                                      className={f.control}
                                      key={verify.cases?.[key]}
                                      defaultValue={verify.cases?.[key] ?? ''}
                                      disabled={busy || !isDraft}
                                      onBlur={(e) => {
                                        const value = e.currentTarget.value.trim();
                                        if (value !== (verify.cases?.[key] ?? ''))
                                          void onUpdateAcceptanceVerify(ac.id, {
                                            ...verify,
                                            cases: {
                                              boundary: '',
                                              errorPath: '',
                                              counterexample: '',
                                              ...verify.cases,
                                              [key]: value,
                                            },
                                          });
                                      }}
                                    />
                                  </label>
                                ))}
                                <label>
                                  {tr('测试标签', 'Test tag')}
                                  <input
                                    className={f.control}
                                    key={verify.testTag}
                                    defaultValue={verify.testTag}
                                    disabled={busy || !isDraft}
                                    onBlur={(e) => {
                                      const value = e.currentTarget.value.trim();
                                      if (value && value !== verify.testTag)
                                        void onUpdateAcceptanceVerify(ac.id, {
                                          ...verify,
                                          testTag: value,
                                        });
                                    }}
                                  />
                                </label>
                                <label>
                                  {tr(
                                    '验收测试文件（每行一个仓库相对路径）',
                                    'Acceptance test files (one repository-relative path per line)',
                                  )}
                                  <textarea
                                    className={f.control}
                                    key={verify.oracleFiles?.join('\n')}
                                    defaultValue={verify.oracleFiles?.join('\n') ?? ''}
                                    disabled={busy || !isDraft}
                                    onBlur={(e) => {
                                      const files = e.currentTarget.value
                                        .split(/\r?\n/)
                                        .map((s) => s.trim())
                                        .filter(Boolean);
                                      if (
                                        JSON.stringify(files) !==
                                        JSON.stringify(verify.oracleFiles ?? [])
                                      )
                                        void onUpdateAcceptanceVerify(ac.id, {
                                          ...verify,
                                          oracleFiles: files,
                                        });
                                    }}
                                  />
                                </label>
                              </>
                            );
                          })()}
                        {ref && ac.verify.kind !== 'acceptance_test' && (
                          <code className={s.tag}>{ref}</code>
                        )}
                      </div>
                    </div>
                    <SourceTag source={draft.fieldSources.acceptance} />
                  </div>
                );
              })
            )}
            {renderSuggestionsFor('acceptance')}
          </dd>
        </div>

        {/* v0.8 Risk Level (Task 37.4) */}
        <div className={s.fieldRow}>
          <dt>{tr('风险等级', 'Risk Level')}</dt>
          <dd>
            <div className={s.item}>
              <div className={s.itemBody}>
                <div
                  className={s.riskGroup}
                  role="radiogroup"
                  aria-label={tr('任务风险等级', 'Task risk level')}
                >
                  {(['standard', 'high'] as RiskLevel[]).map((level) => {
                    const active = riskLevel === level;
                    return (
                      <button
                        key={level}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={busy || !isDraft}
                        className={cx(
                          b.secondaryCompact,
                          active && (level === 'high' ? s.riskHighActive : s.riskBtnActive),
                        )}
                        onClick={() => void onUpdateRiskLevel(level)}
                      >
                        {riskLevelLabel(level, locale)}
                      </button>
                    );
                  })}
                </div>
              </div>
              <SourceTag source={draft.fieldSources.riskLevel ?? 'coordinator'} />
            </div>
          </dd>
        </div>

        {/* v0.8 Business Invariants with source & user confirmation (Task 37.4, R32.10) */}
        <div className={s.fieldRow}>
          <dt>{tr('业务不变量', 'Business Invariants')}</dt>
          <dd>
            {invariants.length === 0
              ? !isDraft && <span className={s.fine}>{tr('无', 'None')}</span>
              : invariants.map((inv) => {
                  const confirmed = inv.source === 'user' || Boolean(inv.confirmedBy);
                  return (
                    <div key={inv.id} className={s.invRow} data-testid={`invariant-${inv.id}`}>
                      <span className={s.itemId}>{inv.id}</span>
                      <div className={s.itemBody}>
                        <span className={s.itemVal}>{inv.text}</span>
                      </div>
                      <span className={cx(s.src, inv.source === 'user' && s.srcUser)}>
                        {inv.source === 'user'
                          ? tr('用户声明', 'User declared')
                          : tr('协调者提议', 'Coordinator proposed')}
                      </span>
                      <span className={cx(s.src, confirmed ? s.srcUser : s.srcWarn)}>
                        {confirmed
                          ? tr('已确认 · 硬门禁', 'Confirmed · Hard gate')
                          : tr('待确认 · 暂不进硬门禁', 'Pending · Not in hard gate yet')}
                      </span>
                      {isDraft && inv.source === 'coordinator' && (
                        <button
                          type="button"
                          className={confirmed ? b.ghostCompact : b.primaryCompact}
                          disabled={busy}
                          onClick={() => void onConfirmInvariant(inv.id, !confirmed)}
                        >
                          {confirmed
                            ? tr('取消确认', 'Unconfirm')
                            : tr('确认纳入硬门禁', 'Confirm for hard gate')}
                        </button>
                      )}
                    </div>
                  );
                })}
            {isDraft && (
              <div className={s.acMeta}>
                <input
                  type="text"
                  className={f.control}
                  placeholder={tr(
                    '新增业务不变量（如：余额不可为负）',
                    'Add business invariant (e.g. balance must never be negative)',
                  )}
                  aria-label={tr('新增业务不变量', 'Add business invariant')}
                  value={newInvariant}
                  onChange={(e) => setNewInvariant(e.currentTarget.value)}
                />
                <button
                  type="button"
                  className={b.ghostCompact}
                  disabled={busy || !newInvariant.trim()}
                  onClick={addInvariant}
                >
                  {tr('添加不变量', 'Add invariant')}
                </button>
              </div>
            )}
          </dd>
        </div>

        {/* v0.8 High-risk Interface Signatures (Task 37.4) */}
        {(riskLevel === 'high' || interfaceSignatures.length > 0) && (
          <div className={s.fieldRow} data-testid="interface-signatures-section">
            <dt>{tr('接口签名', 'Interface Signatures')}</dt>
            <dd>
              {interfaceSignatures.length === 0 ? (
                <span className={s.fine}>
                  {tr(
                    '高风险任务建议声明关键接口签名，以便门禁与独立审查核对兼容性。',
                    'For high-risk tasks, declare key interface signatures so gates and reviewers can check compatibility.',
                  )}
                </span>
              ) : (
                interfaceSignatures.map((sig, i) => (
                  <div key={i} className={s.sigCode}>
                    {sig}
                  </div>
                ))
              )}
              {isDraft && (
                <div className={s.acMeta}>
                  <input
                    type="text"
                    className={f.control}
                    placeholder={tr(
                      '声明接口签名（如 src/auth.ts: parseToken(raw: string) => Token）',
                      'Declare signature (e.g. src/auth.ts: parseToken(raw: string) => Token)',
                    )}
                    aria-label={tr('接口签名', 'Interface signature')}
                    value={newSignature}
                    onChange={(e) => setNewSignature(e.currentTarget.value)}
                  />
                  <button
                    type="button"
                    className={b.ghostCompact}
                    disabled={busy || !newSignature.trim()}
                    onClick={addSignature}
                  >
                    {tr('添加签名', 'Add signature')}
                  </button>
                </div>
              )}
            </dd>
          </div>
        )}

        {draft.assumptions.length > 0 && (
          <div className={s.fieldRow}>
            <dt>{tr('默认假设', 'Default Assumptions')}</dt>
            <dd>
              {draft.assumptions.map((a) => (
                <div key={a.id} className={s.item}>
                  <span className={s.itemVal}>{a.text}</span>
                  <SourceTag source="defaulted" />
                </div>
              ))}
            </dd>
          </div>
        )}

        {draft.notes.length > 0 && (
          <div className={s.fieldRow}>
            <dt>{tr('背景要点', 'Background Notes')}</dt>
            <dd>
              {draft.notes.map((n, i) => (
                <div key={n.id} className={s.item}>
                  <span className={s.itemId}>N-{i + 1}</span>
                  <span className={s.itemVal}>{n.text}</span>
                  <SourceTag source={n.source} />
                </div>
              ))}
            </dd>
          </div>
        )}
      </dl>

      {isDraft && (
        <DraftChangePlan
          key={JSON.stringify([task.id, task.changePlan])}
          plan={task.changePlan}
          busy={busy}
          onSave={(changePlan) => onSaveManualEdit({ changePlan })}
        />
      )}
      {children}

      {draft.rejectedAlternatives.length > 0 && (
        <details className={s.logDetails}>
          <summary>
            {tr(
              `已否决的方案 · ${draft.rejectedAlternatives.length} 条`,
              `Rejected alternatives · ${draft.rejectedAlternatives.length}`,
            )}
          </summary>
          <ul className={s.logList}>
            {draft.rejectedAlternatives.map((r) => (
              <li key={r.id}>
                <s>{r.text || r.optionId || r.id}</s>
                {typeof r.meta?.reason === 'string' ? ` — ${r.meta.reason}` : ''}
              </li>
            ))}
          </ul>
        </details>
      )}

      {draft.decisions.length > 0 && (
        <details className={s.logDetails}>
          <summary>
            {tr(
              `决定记录 · ${draft.decisions.length} 条`,
              `Decision log · ${draft.decisions.length}`,
            )}
          </summary>
          <ol className={s.logList}>
            {draft.decisions.map((d) => (
              <li key={d.id}>
                <b>{d.text || d.kind}</b>
                {d.decidedBy ? ` (${d.decidedBy} · ${d.via})` : ''}
              </li>
            ))}
          </ol>
        </details>
      )}
    </article>
  );
}

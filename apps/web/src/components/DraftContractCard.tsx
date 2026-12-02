import { useState, type FormEvent } from 'react';
import { cx } from '../cx';
import {
  fieldSourceLabels,
  riskLevelLabels,
  verificationMethodLabels,
  type VerificationKind,
} from '../draft-model';
import type {
  AcceptanceItem,
  AcceptanceVerify,
  DraftViewData,
  FieldSource,
  Invariant,
  RiskLevel,
} from '../types';
import s from './DraftView.module.css';

export interface ManualEditPayload {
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
  const key = source ?? 'coordinator';
  const label = fieldSourceLabels[key] ?? '协调者整理';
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
  const { task } = draft;
  const [goalInput, setGoalInput] = useState(task.goal);
  const [scopeInput, setScopeInput] = useState(task.scope);
  const [acceptanceInput, setAcceptanceInput] = useState(task.acceptance.join('\n'));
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
            建议改为：<b>{formatSuggestionValue(sg.value)}</b>
          </span>
          <button
            type="button"
            className={cx(s.mini, s.miniOk)}
            disabled={busy || !isDraft}
            onClick={() => void onAcceptSuggestion(sg.id)}
          >
            接受
          </button>
          <button
            type="button"
            className={cx(s.mini, s.miniNo)}
            disabled={busy}
            onClick={() => setDismissedSuggestions((prev) => [...prev, sg.id])}
          >
            忽略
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
        <h1 className={s.title}>{task.title || task.goal || '未命名草稿'}</h1>
        <span className={cx(s.state, canLaunch && s.stateOk)}>
          {canLaunch ? '草稿 · 可启动' : '草稿 · 待你确认'}
        </span>
        {isDraft && (
          <button
            type="button"
            className={cx(s.mini, s.miniNo)}
            onClick={() => {
              setGoalInput(task.goal);
              setScopeInput(task.scope);
              setAcceptanceInput(task.acceptance.join('\n'));
              onToggleManualEdit();
            }}
          >
            {manualEditOpen ? '完成编辑' : '手工编辑'}
          </button>
        )}
      </div>

      {draft.importedDiscussion && (
        <div className={s.prov} data-testid="imported-discussion">
          <span className={s.provBadge} aria-hidden="true">
            导
          </span>
          <span>
            <b>{draft.importedDiscussion.submitter || '导入的讨论'}</b>
            {draft.importedDiscussion.title ? ` · ${draft.importedDiscussion.title}` : ''}
            {draft.importedDiscussion.mergedNote ? ` · ${draft.importedDiscussion.mergedNote}` : ''}
          </span>
          {allIgnored.length > 0 && (
            <div className={s.ignoredList} data-testid="ignored-instructions">
              已忽略的指令：{allIgnored.join('；')}
            </div>
          )}
        </div>
      )}

      {!draft.importedDiscussion && allIgnored.length > 0 && (
        <div className={s.prov} data-testid="ignored-instructions">
          已忽略的指令：{allIgnored.join('；')}
        </div>
      )}

      <p className={s.note}>草稿不会执行，也不会创建工作区或启动 Agent。</p>

      {manualEditOpen && isDraft && (
        <form className={s.manualForm} onSubmit={submitManualEdit} data-testid="manual-edit-form">
          <label>
            目标
            <input
              value={goalInput}
              required
              onChange={(e) => setGoalInput(e.currentTarget.value)}
            />
          </label>
          <label>
            修改范围
            <input
              value={scopeInput}
              required
              onChange={(e) => setScopeInput(e.currentTarget.value)}
            />
          </label>
          <label>
            验收条件（每行一条）
            <textarea
              rows={3}
              value={acceptanceInput}
              required
              onChange={(e) => setAcceptanceInput(e.currentTarget.value)}
            />
          </label>
          <div>
            <button type="submit" className={cx(s.mini, s.miniOk)} disabled={busy}>
              保存手工修改
            </button>
          </div>
        </form>
      )}

      <dl className={s.fields}>
        <div className={s.fieldRow}>
          <dt>目标</dt>
          <dd>
            <div className={cx(s.item, modified.has('goal') && s.itemChanged)}>
              <div className={s.itemBody}>
                <span className={cx(s.itemVal, !task.goal && s.itemValEmpty)}>
                  {task.goal || '未填写'}
                </span>
                {task.fieldWarnings?.goal?.map((w, i) => (
                  <span key={i} className={cx(s.src, s.srcWarn)}>
                    {w}
                  </span>
                ))}
                {renderSuggestionsFor('goal')}
              </div>
              <SourceTag source={draft.fieldSources.goal} />
              {modified.has('goal') && <span className={s.tag}>本轮修改</span>}
            </div>
          </dd>
        </div>

        <div className={s.fieldRow}>
          <dt>修改范围</dt>
          <dd>
            <div className={cx(s.item, modified.has('scope') && s.itemChanged)}>
              <div className={s.itemBody}>
                <span className={cx(s.itemVal, !task.scope && s.itemValEmpty)}>
                  {task.scope || '未填写'}
                </span>
                {task.fieldWarnings?.scope?.map((w, i) => (
                  <span key={i} className={cx(s.src, s.srcWarn)}>
                    {w}
                  </span>
                ))}
                {renderSuggestionsFor('scope')}
              </div>
              <SourceTag source={draft.fieldSources.scope} />
              {modified.has('scope') && <span className={s.tag}>本轮修改</span>}
            </div>
          </dd>
        </div>

        <div className={s.fieldRow}>
          <dt>验收条件</dt>
          <dd>
            {acceptanceItems.length === 0 ? (
              <div className={s.item}>
                <span className={s.itemValEmpty}>尚未填写验收条件</span>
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
                          <span className={s.fine}>验证方式：</span>
                          <select
                            className={s.selectCompact}
                            aria-label={`${ac.id} 验证方式`}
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
                                  {verificationMethodLabels[m]}
                                </option>
                              ),
                            )}
                          </select>
                        </label>
                        {ref && <code className={s.tag}>{ref}</code>}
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
          <dt>风险等级</dt>
          <dd>
            <div className={s.item}>
              <div className={s.itemBody}>
                <div className={s.riskGroup} role="radiogroup" aria-label="任务风险等级">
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
                          s.riskBtn,
                          active && (level === 'high' ? s.riskHighActive : s.riskBtnActive),
                        )}
                        onClick={() => void onUpdateRiskLevel(level)}
                      >
                        {riskLevelLabels[level]}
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
          <dt>业务不变量</dt>
          <dd>
            {invariants.length === 0 ? (
              <span className={s.fine}>暂无业务不变量（可由用户添加或协调者提议）</span>
            ) : (
              invariants.map((inv) => {
                const confirmed = inv.source === 'user' || Boolean(inv.confirmedBy);
                return (
                  <div key={inv.id} className={s.invRow} data-testid={`invariant-${inv.id}`}>
                    <span className={s.itemId}>{inv.id}</span>
                    <div className={s.itemBody}>
                      <span className={s.itemVal}>{inv.text}</span>
                    </div>
                    <span className={cx(s.src, inv.source === 'user' && s.srcUser)}>
                      {inv.source === 'user' ? '用户声明' : '协调者提议'}
                    </span>
                    <span className={cx(s.src, confirmed ? s.srcUser : s.srcWarn)}>
                      {confirmed ? '已确认 · 硬门禁' : '待确认 · 暂不进硬门禁'}
                    </span>
                    {isDraft && inv.source === 'coordinator' && (
                      <button
                        type="button"
                        className={cx(s.mini, confirmed ? s.miniNo : s.miniOk)}
                        disabled={busy}
                        onClick={() => void onConfirmInvariant(inv.id, !confirmed)}
                      >
                        {confirmed ? '取消确认' : '确认纳入硬门禁'}
                      </button>
                    )}
                  </div>
                );
              })
            )}
            {isDraft && (
              <div className={s.acMeta}>
                <input
                  type="text"
                  className={s.selectCompact}
                  placeholder="新增业务不变量（如：余额不可为负）"
                  aria-label="新增业务不变量"
                  value={newInvariant}
                  onChange={(e) => setNewInvariant(e.currentTarget.value)}
                />
                <button
                  type="button"
                  className={cx(s.mini, s.miniNo)}
                  disabled={busy || !newInvariant.trim()}
                  onClick={addInvariant}
                >
                  添加不变量
                </button>
              </div>
            )}
          </dd>
        </div>

        {/* v0.8 High-risk Interface Signatures (Task 37.4) */}
        {(riskLevel === 'high' || interfaceSignatures.length > 0) && (
          <div className={s.fieldRow} data-testid="interface-signatures-section">
            <dt>接口签名</dt>
            <dd>
              {interfaceSignatures.length === 0 ? (
                <span className={s.fine}>
                  高风险任务建议声明关键接口签名，以便门禁与独立审查核对兼容性。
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
                    className={s.selectCompact}
                    placeholder="声明接口签名（如 src/auth.ts: parseToken(raw: string) => Token）"
                    aria-label="接口签名"
                    value={newSignature}
                    onChange={(e) => setNewSignature(e.currentTarget.value)}
                  />
                  <button
                    type="button"
                    className={cx(s.mini, s.miniNo)}
                    disabled={busy || !newSignature.trim()}
                    onClick={addSignature}
                  >
                    添加签名
                  </button>
                </div>
              )}
            </dd>
          </div>
        )}

        {draft.assumptions.length > 0 && (
          <div className={s.fieldRow}>
            <dt>默认假设</dt>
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
            <dt>背景要点</dt>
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

      {children}

      {draft.rejectedAlternatives.length > 0 && (
        <details className={s.logDetails}>
          <summary>已否决的方案 · {draft.rejectedAlternatives.length} 条</summary>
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
          <summary>决定记录 · {draft.decisions.length} 条</summary>
          <ol className={s.logList}>
            {draft.decisions.map((d) => (
              <li key={d.id}>
                <b>{d.text || d.kind}</b>
                {d.decidedBy ? `（${d.decidedBy} · ${d.via}）` : ''}
              </li>
            ))}
          </ol>
        </details>
      )}
    </article>
  );
}

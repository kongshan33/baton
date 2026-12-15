import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import { cx } from '../cx';
import { fieldSourceLabel, riskLevelLabel } from '../draft-model';
import { questionText } from '../draft-question';
import { useI18n } from '../i18n';
import type { Decision, DraftViewData, FieldSource, TaskFieldName } from '../types';
import b from '../styles/button.module.css';
import { DraftEditor, type EditorProps } from './DraftEditor';
import { planFields } from './DraftChangePlan';
import { describeVerification } from './DraftVerification';
import s from './DraftView.module.css';
import e from './DraftEditor.module.css';
import { isRepairDraft } from './repairEligibility';

export type { ManualEditPayload } from './draft-editor';

interface Props extends EditorProps {
  manualEditOpen: boolean;
  onAcceptSuggestion: (suggestionId: string) => Promise<void>;
  onConfirmInvariant: (invariantId: string, confirmed: boolean) => Promise<void>;
  children?: ReactNode;
}

function SourceTag({ source }: { source?: FieldSource | 'default' | 'unknown' | 'project' }) {
  const { locale, tr } = useI18n();
  const label =
    !source || source === 'unknown'
      ? tr('来源未知', 'Unknown source')
      : source === 'project'
        ? tr('项目设置', 'Project settings')
        : fieldSourceLabel(source, locale);
  return <span className={cx(s.src, source === 'user' && s.srcUser)}>{label}</span>;
}

function formatSuggestionValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(formatSuggestionValue).join('；');
  if (value && typeof value === 'object') return JSON.stringify(value);
  return String(value ?? '');
}

// Older MCP proposals store only the decision body in the JSON projection.
function alternative(decision: Decision) {
  const body =
    'doc' in decision && decision.doc && typeof decision.doc === 'object' ? decision.doc : decision;
  const option = 'option' in body && typeof body.option === 'string' ? body.option : undefined;
  const reason =
    'reason' in body && typeof body.reason === 'string' ? body.reason : decision.meta?.reason;
  return {
    text: option || decision.text || decision.optionId || decision.id,
    reason: typeof reason === 'string' ? reason : '',
    legacy: !decision.kind && !!option && typeof reason === 'string',
  };
}

function ImportText({ draft, importId }: { draft: DraftViewData; importId: string }) {
  const { tr } = useI18n();
  const [text, setText] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  async function read() {
    if (busy || !draft.revision) return;
    setBusy(true);
    try {
      const result = await api<{ importId: string; text: string }>('draft_import_read', {
        projectId: draft.task.projectId,
        taskId: draft.task.id,
        expectedRevision: draft.revision,
        importId,
      });
      if (result.importId !== importId || typeof result.text !== 'string') throw new Error();
      setText(result.text);
    } catch {
      setUnavailable(true);
    } finally {
      setBusy(false);
    }
  }
  if (!importId || !draft.revision || unavailable)
    return (
      <span className={s.fine}>
        {tr(
          '未能读取导入记录，请回原讨论核对。',
          'Open the original discussion to verify this import.',
        )}
      </span>
    );
  return (
    <div>
      <button
        type="button"
        className={b.ghost}
        disabled={busy}
        onClick={() => (text === undefined ? void read() : setText(undefined))}
      >
        {text === undefined
          ? tr('核对脱敏原文', 'Review redacted source')
          : tr('收起原文', 'Hide source')}
      </button>
      {text !== undefined && <pre className={s.importText}>{text}</pre>}
    </div>
  );
}

function Provenance({ draft }: { draft: DraftViewData }) {
  const { tr } = useI18n();
  const imports = draft.importedDiscussions?.length
    ? draft.importedDiscussions
    : draft.importedDiscussion
      ? [draft.importedDiscussion]
      : [];
  const ignored = [
    ...imports.flatMap((record) => record.ignoredInstructions ?? []),
    ...(draft.task.ignoredInstructions ?? []).map((item) =>
      item.path ? `${item.path}: ${item.excerpt}` : item.excerpt,
    ),
  ];
  return (
    <>
      {imports.length > 0 && (
        <div data-testid="imported-discussion">
          {imports.map((record, index) => (
            <div className={s.prov} key={record.id ?? index}>
              <span className={s.provBadge} aria-hidden="true">
                {tr('导', 'IN')}
              </span>
              <span>
                <b>{record.submitter || tr('导入的讨论', 'Imported discussion')}</b>
                {record.title ? ' · ' + record.title : ''}
                {record.mergedNote ? ' · ' + record.mergedNote : ''}
              </span>
              {record.sha256 && (
                <code>
                  {record.id} · {record.sha256.slice(0, 12)}
                </code>
              )}
              {'extractedFields' in record &&
                !!record.extractedFields &&
                typeof record.extractedFields === 'object' && (
                  <details>
                    <summary>{tr('核对导入时提取的字段', 'Check fields as imported')}</summary>
                    {Object.entries(record.extractedFields).map(([key, value]) => (
                      <div key={key}>
                        {key} · {formatSuggestionValue(value)}
                      </div>
                    ))}
                  </details>
                )}
              <ImportText key={draft.revision} draft={draft} importId={record.id} />
            </div>
          ))}
        </div>
      )}
      {ignored.length > 0 && (
        <div className={s.prov} data-testid="ignored-instructions">
          {tr('已忽略的指令：', 'Ignored instructions: ')}
          {ignored.join(tr('；', '; '))}
        </div>
      )}
      {draft.messages.length > 0 && (
        <details className={s.logDetails}>
          <summary>{tr('核对草稿对话原文', 'Review draft messages')}</summary>
          {draft.messages.map((message) => (
            <div key={message.seq} className={e.source}>
              <b>{message.author}</b>
              <span>{message.text}</span>
            </div>
          ))}
        </details>
      )}
      {draft.summary && draft.summary.length > 0 && (
        <details className={s.logDetails}>
          <summary>{tr('逐项核对摘要来源', 'Trace summary sources')}</summary>
          {draft.summary.map((row, index) => (
            <div key={index} className={e.source}>
              <code>
                {row.field} · {row.ref}
              </code>
              <SourceTag source={row.source} />
              <span>{row.text || tr('未知', 'Unknown')}</span>
            </div>
          ))}
        </details>
      )}
    </>
  );
}

export function DraftContractCard(props: Props) {
  const {
    draft,
    manualEditOpen,
    busy,
    stale,
    onToggleManualEdit,
    onAcceptSuggestion,
    onConfirmInvariant,
    children,
  } = props;
  const { locale, tr } = useI18n();
  const { task } = draft;
  const [dismissed, setDismissed] = useState<string[]>([]);
  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current && !manualEditOpen) editButton.current?.focus();
    wasEditing.current = manualEditOpen;
  }, [manualEditOpen]);
  const repair = isRepairDraft(draft);
  const suggestions = repair
    ? []
    : draft.suggestions.filter((item) => !item.accepted && !dismissed.includes(item.id));
  const modified = new Set(draft.modifiedFields);
  const unknown = tr('未知', 'Unknown');
  const none = tr('无', 'None');
  const isDraft = !repair && task.status === 'DRAFT';
  const locked = !isDraft || manualEditOpen || busy || stale;
  const authorizations = planFields(task.changePlan);
  const questions = [
    ...(draft.openQuestion ? [draft.openQuestion] : []),
    ...draft.openQuestions.filter((q) => !q.blocking && q.id !== draft.openQuestion?.id),
  ].filter((q) => q.state === 'open');
  const rejected = [
    ...draft.rejectedAlternatives,
    ...draft.decisions.filter((decision) => alternative(decision).legacy),
  ].map(alternative);
  const decisions = draft.decisions.filter((decision) => !alternative(decision).legacy);

  function field(name: TaskFieldName, label: string, content: ReactNode) {
    const warnings =
      name === 'goal' || name === 'scope' || name === 'acceptance'
        ? task.fieldWarnings?.[name]
        : undefined;
    const refs =
      name === 'goal' || name === 'scope' || name === 'acceptance'
        ? task.fieldRefs?.[name]
        : undefined;
    return (
      <div
        className={cx(s.fieldRow, modified.has(name) && s.itemChanged)}
        data-testid={name === 'interfaceSignatures' ? 'interface-signatures-section' : undefined}
      >
        <dt>{label}</dt>
        <dd>
          {content}
          <div className={s.acMeta}>
            <SourceTag source={draft.fieldSources[name]} />
            {refs?.length ? <code>{refs.join(' · ')}</code> : null}
            {modified.has(name) && <span className={s.tag}>{tr('本轮修改', 'Updated')}</span>}
          </div>
          {warnings?.map((warning, index) => (
            <span key={index} className={s.srcWarn}>
              {warning}
            </span>
          ))}
        </dd>
      </div>
    );
  }

  return (
    <div className={e.card} data-testid="draft-contract-card">
      {manualEditOpen ? (
        <DraftEditor key={task.id} {...props} />
      ) : (
        isDraft && (
          <button
            ref={editButton}
            type="button"
            className={b.secondaryCompact}
            disabled={busy || stale}
            onClick={onToggleManualEdit}
          >
            {tr('手工编辑', 'Edit manually')}
          </button>
        )
      )}
      {suggestions.map((sg) => (
        <div key={sg.id} className={s.sugg} data-testid={`suggestion-${sg.id}`}>
          <span className={s.suggText}>
            <code>{sg.field}</code> · {tr('建议改为：', 'Suggested: ')}
            <b>{formatSuggestionValue(sg.value)}</b>
            {sg.reason && <span> · {sg.reason}</span>}
          </span>
          <button
            type="button"
            className={b.primaryCompact}
            disabled={locked}
            onClick={() => void onAcceptSuggestion(sg.id)}
          >
            {tr('接受', 'Accept')}
          </button>
          <button
            type="button"
            className={b.ghostCompact}
            disabled={busy}
            onClick={() => setDismissed((prev) => [...prev, sg.id])}
          >
            {tr('忽略', 'Ignore')}
          </button>
        </div>
      ))}
      <details className={e.details}>
        <summary>{tr('完整契约和来源', 'Full contract and sources')}</summary>
        <Provenance draft={draft} />
        <dl className={s.fields}>
          {field('goal', tr('目标', 'Goal'), task.goal || unknown)}
          {field('scope', tr('修改范围', 'Scope'), task.scope || unknown)}
          <div className={s.fieldRow}>
            <dt>{tr('允许路径', 'Allowed paths')}</dt>
            <dd>{task.scopePaths?.join('\n') || unknown}</dd>
          </div>
          {field(
            'acceptance',
            tr('验收条件', 'Acceptance criteria'),
            <>
              {task.acceptance.length === 0 && unknown}
              {task.acceptance.map((text, index) => {
                const item = draft.acceptanceItems[index];
                return (
                  <div className={e.binding} key={index}>
                    <span>
                      {item?.id ?? 'AC-' + (index + 1)} · {text}
                    </span>
                    {item && item.text !== text && (
                      <span className={s.srcWarn}>
                        {tr('绑定的原文', 'Bound text')} · {item.text}
                      </span>
                    )}
                    <span className={s.fine}>
                      {describeVerification(item?.verify ?? null, locale)}
                    </span>
                  </div>
                );
              })}
            </>,
          )}
          {field(
            'riskLevel',
            tr('风险等级', 'Risk level'),
            draft.riskLevel ? riskLevelLabel(draft.riskLevel, locale) : unknown,
          )}
          {field(
            'invariants',
            tr('业务不变量', 'Business invariants'),
            draft.invariants.length
              ? draft.invariants.map((inv) => {
                  const confirmed = inv.source === 'user' || Boolean(inv.confirmedBy);
                  return (
                    <div key={inv.id} className={s.invRow} data-testid={`invariant-${inv.id}`}>
                      <span>
                        {inv.id} · {inv.text}
                      </span>
                      <span className={s.fine}>{inv.verifier}</span>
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
                          disabled={locked}
                          onClick={() => void onConfirmInvariant(inv.id, !confirmed)}
                        >
                          {confirmed
                            ? tr('取消确认', 'Unconfirm')
                            : tr('确认纳入硬门禁', 'Confirm for hard gate')}
                        </button>
                      )}
                    </div>
                  );
                })
              : none,
          )}
          {field(
            'interfaceSignatures',
            tr('接口签名', 'Interface signatures'),
            draft.interfaceSignatures.length
              ? draft.interfaceSignatures.map((sig, i) => (
                  <code key={i} className={s.sigCode}>
                    {sig}
                  </code>
                ))
              : none,
          )}
          <div className={s.fieldRow}>
            <dt>{tr('验证要求', 'Verification')}</dt>
            <dd>
              <span>
                {tr('独立审查', 'Independent review')} · {draft.minReviewerIndependence || unknown}
              </span>
              <span>
                {tr('编写验收测试', 'Author acceptance tests')} ·{' '}
                {task.authorTestsEnabled ? tr('启用', 'Enabled') : tr('关闭', 'Off')}
              </span>
              <span>
                {tr('盲测', 'Blind checks')} · {draft.blindChecks?.length ?? unknown}
              </span>
              {task.changePlan && (
                <span>
                  {tr('维护项与兼容性授权', 'Maintenance and compatibility authorizations')} ·{' '}
                  {task.changePlan.authorizedBy}
                </span>
              )}
              {authorizations.maintenance && <code>{authorizations.maintenance}</code>}
              {authorizations.surfaces && <code>{authorizations.surfaces}</code>}
            </dd>
          </div>
          <div className={s.fieldRow}>
            <dt>{tr('默认假设', 'Default assumptions')}</dt>
            <dd>
              {draft.assumptions.length
                ? draft.assumptions.map((item) => (
                    <span key={item.id}>
                      {item.id} · {item.text}
                    </span>
                  ))
                : none}
            </dd>
          </div>
          <div className={s.fieldRow}>
            <dt>{tr('背景要点', 'Background notes')}</dt>
            <dd>
              {draft.notes.length
                ? draft.notes.map((note) => (
                    <span key={note.id}>
                      {note.text} <SourceTag source={note.source} /> {note.refs?.join(' · ')}
                    </span>
                  ))
                : none}
            </dd>
          </div>
          <div className={s.fieldRow}>
            <dt>{tr('未决问题', 'Open questions')}</dt>
            <dd>
              {questions.length
                ? questions.map((q) => <span key={q.id}>{questionText(q) || unknown}</span>)
                : none}
            </dd>
          </div>
          <div className={s.fieldRow}>
            <dt>{tr('已否决的方案', 'Rejected alternatives')}</dt>
            <dd>
              {rejected.length
                ? rejected.map((r, index) => (
                    <span key={index}>
                      <s>{r.text || unknown}</s>
                      {r.reason ? ' — ' + r.reason : ''}
                    </span>
                  ))
                : none}
            </dd>
          </div>
        </dl>
        {children}
        {decisions.length > 0 && (
          <details className={s.logDetails}>
            <summary>
              {tr('决定记录', 'Decision log')} · {decisions.length}
            </summary>
            <ol className={s.logList}>
              {decisions.map((decision, index) => (
                <li key={decision.id ?? index}>
                  <b>{decision.text || decision.kind}</b> · {decision.id} · {decision.decidedBy} ·{' '}
                  {decision.via}
                </li>
              ))}
            </ol>
          </details>
        )}
      </details>
    </div>
  );
}

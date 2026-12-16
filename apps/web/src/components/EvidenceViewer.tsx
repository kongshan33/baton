import { useEffect, useState } from 'react';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import { phaseLabel } from '../model';
import type { ReportEvidenceCategory, ReportRedlineItem } from './ReportView';
import { REDLINE_LABELS } from './ReportFindings';
import { INDEPENDENCE_LABELS } from './gateLabels';
import { CodeBlock } from './CodeBlock';
import {
  buildEditorHref,
  editorLabel,
  openEditorHref,
  parseFileLocation,
  usePreferredEditor,
} from './editorLink';
import { formatTaskDuration } from './TaskJournal';
import s from './EvidenceViewer.module.css';

interface Props {
  category: ReportEvidenceCategory;
  content: string;
  basePath?: string | null;
  inline?: boolean;
}

interface ParsedReviewRedline {
  verdict: string;
  id: string;
  location?: string;
  evidence: string;
}

interface ParsedReviewFinding {
  severity: string;
  id: string;
  location: string;
  trigger: string;
  impact: string;
}

interface ParsedReviewAcceptance {
  status: string;
  id: string;
  evidence: string;
}

interface ParsedReviewRecheck {
  status: string;
  findingId: string;
  evidence: string;
}

interface ParsedReviewRound {
  round: number;
  id: string;
  integration: string;
  model?: string;
  kind?: string;
  independence?: string;
  valid?: boolean;
  verdict?: string;
  error?: string;
  redlines: ParsedReviewRedline[];
  findings: ParsedReviewFinding[];
  acceptance: ParsedReviewAcceptance[];
  rechecks: ParsedReviewRecheck[];
}

interface ParsedCheckRun {
  passed: boolean;
  key: string;
  meta: string;
  cmd?: string;
  error?: string;
  stdout?: string;
  stderr?: string;
}

interface ParsedSection {
  title: string;
  lines: string[];
}

function parseReviewContent(content: string): ParsedReviewRound[] | null {
  const blocks = content.trim().split(/\n\n(?=Review )/);
  if (!blocks.length || !blocks[0].startsWith('Review ')) return null;
  const rounds: ParsedReviewRound[] = [];

  for (let idx = 0; idx < blocks.length; idx++) {
    const lines = blocks[idx].split('\n');
    const head = lines[0].match(
      /^Review (\S+) · integration=([^\s(]+)(?: \(([^)]+)\))?(?: · kind=(\S+))?(?: · independence=(\S+))?(?: · valid=(\S+))?/,
    );
    if (!head) return null;

    const round: ParsedReviewRound = {
      round: idx + 1,
      id: head[1],
      integration: head[2],
      model: head[3],
      kind: head[4],
      independence: head[5],
      valid: head[6] ? head[6] === 'true' : undefined,
      redlines: [],
      findings: [],
      acceptance: [],
      rechecks: [],
    };

    let section: 'none' | 'redlines' | 'findings' | 'acceptance' | 'rechecks' = 'none';
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith('Verdict: ')) {
        round.verdict = line.slice('Verdict: '.length).trim();
        section = 'none';
      } else if (line.startsWith('Error: ')) {
        round.error = line.slice('Error: '.length).trim();
        section = 'none';
      } else if (line === 'Redlines:') {
        section = 'redlines';
      } else if (line === 'Findings:') {
        section = 'findings';
      } else if (line === 'Acceptance:') {
        section = 'acceptance';
      } else if (line === 'Rechecks:') {
        section = 'rechecks';
      } else if (section === 'redlines') {
        const m = line.match(/^\s+\[([^\]]+)\]\s+(\S+)(?:\s+\(([^)]+)\))?:\s*(.*)$/);
        if (m) {
          round.redlines.push({
            verdict: m[1],
            id: m[2],
            location: m[3],
            evidence: m[4],
          });
        }
      } else if (section === 'findings') {
        const m = line.match(/^\s+\[([^\]]+)\]\s+(\S+)\s+(\S+)\s+—\s+(.+?)\s+\|\s+(.*)$/);
        if (m) {
          round.findings.push({
            severity: m[1],
            id: m[2],
            location: m[3],
            trigger: m[4],
            impact: m[5],
          });
        }
      } else if (section === 'acceptance') {
        const m = line.match(/^\s+\[([^\]]+)\]\s+(\S+):\s*(.*)$/);
        if (m) {
          round.acceptance.push({
            status: m[1],
            id: m[2],
            evidence: m[3],
          });
        }
      } else if (section === 'rechecks') {
        const m = line.match(/^\s+\[([^\]]+)\]\s+(\S+):\s*(.*)$/);
        if (m) {
          round.rechecks.push({
            status: m[1],
            findingId: m[2],
            evidence: m[3],
          });
        }
      }
    }
    rounds.push(round);
  }
  return rounds.length ? rounds : null;
}

function parseChecksContent(content: string): ParsedCheckRun[] | null {
  const blocks = content.trim().split(/\n\n(?=\[(?:PASS|FAIL)\] )/);
  if (!blocks.length || !/^\[(?:PASS|FAIL)\] /.test(blocks[0])) return null;
  const runs: ParsedCheckRun[] = [];
  for (const block of blocks) {
    const lines = block.split('\n');
    const head = lines[0].match(/^\[(PASS|FAIL)\]\s+(.+?)(?:\s+\((.+)\))?$/);
    if (!head) return null;
    let cmd: string | undefined;
    let error: string | undefined;
    let mode: 'meta' | 'stdout' | 'stderr' = 'meta';
    const stdout: string[] = [];
    const stderr: string[] = [];
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (line === '--- stdout ---') {
        mode = 'stdout';
        continue;
      }
      if (line === '--- stderr ---') {
        mode = 'stderr';
        continue;
      }
      if (mode === 'stdout') stdout.push(line);
      else if (mode === 'stderr') stderr.push(line);
      else if (line.startsWith('cmd: ')) cmd = line.slice(5);
      else if (line.startsWith('error: ')) error = line.slice(7);
    }
    runs.push({
      passed: head[1] === 'PASS',
      key: head[2],
      meta: head[3] ?? '',
      cmd,
      error,
      stdout: stdout.length ? stdout.join('\n') : undefined,
      stderr: stderr.length ? stderr.join('\n') : undefined,
    });
  }
  return runs.length ? runs : null;
}

function parseDelimitedSections(content: string): ParsedSection[] | null {
  const trimmed = content.trim();
  if (!trimmed.startsWith('--- ')) return null;
  const parts = trimmed.split(/\n\n(?=--- [a-z_]+ ---)/);
  const sections: ParsedSection[] = [];
  for (const part of parts) {
    const lines = part.split('\n');
    const header = lines[0].match(/^--- ([a-z_]+) ---$/);
    if (!header) return null;
    sections.push({
      title: header[1],
      lines: lines.slice(1).filter((line) => line.length > 0),
    });
  }
  return sections.length ? sections : null;
}

const SECTION_LABELS: Record<string, [string, string]> = {
  attempts: ['执行回合', 'Attempts'],
  routing_decisions: ['派工记录', 'Routing decisions'],
  developer_history: ['故障改派记录', 'Developer reassignments'],
  pipeline_failures: ['流水线异常', 'Pipeline failures'],
  events: ['任务事件', 'Events'],
  decisions: ['人工决策记录', 'Decisions'],
  gate_check_results: ['门禁核查结果', 'Gate check results'],
};

function shortFindingId(id: string): string {
  // Strip redundant `<task-uuid>:` prefix while preserving full id in tooltips.
  return id.replace(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:/i, '');
}

function splitLeadingLocation(text: string): {
  location?: { file: string; line?: number; display: string; full: string };
  body: string;
} {
  const m = text.match(
    /^((?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]+)(?::(\d+)(?:-\d+)?)?\s*(.*)$/,
  );
  if (!m) return { body: text };
  const [, file, lineStr, rest] = m;
  const full = m[0].slice(0, m[0].length - rest.length).trim();
  const baseName = file.split('/').at(-1) ?? file;
  const lineRange = full.slice(file.length);
  const line = lineStr ? Number(lineStr) : undefined;
  return {
    location: {
      file,
      line: line && Number.isInteger(line) ? line : undefined,
      display: `${baseName}${lineRange}`,
      full,
    },
    body: rest.trim() || full,
  };
}

function FormattedText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g);
  return (
    <>
      {parts.map((part, idx) =>
        part.startsWith('`') && part.endsWith('`') && part.length > 2 ? (
          <code key={idx} className={s.inlineCode}>
            {part.slice(1, -1)}
          </code>
        ) : (
          <span key={idx}>{part}</span>
        ),
      )}
    </>
  );
}

function LocationChip({
  location,
  display,
  basePath,
  buttonMode = false,
}: {
  location: string;
  display?: string;
  basePath?: string | null;
  buttonMode?: boolean;
}) {
  const { tr } = useI18n();
  const [editor] = usePreferredEditor();
  const normalized = location.replace(/:\d+-\d+$/, (m) => m.split('-')[0]);
  const parsed = parseFileLocation(normalized);
  const href = buildEditorHref(editor, basePath, parsed.file, parsed.line);
  const name = editorLabel(editor);
  const label = display ?? location;
  if (!href)
    return (
      <code className={s.locCode} title={location}>
        {label}
      </code>
    );
  if (buttonMode) {
    return (
      <button
        type="button"
        className={s.locLink}
        onClick={() => openEditorHref(href)}
        title={tr(`在 ${name} 中打开 ${location}`, `Open ${location} in ${name}`)}
      >
        <code>{label}</code>
      </button>
    );
  }
  return (
    <a
      className={s.locLink}
      href={href}
      title={tr(`在 ${name} 中打开 ${location}`, `Open ${location} in ${name}`)}
    >
      <code>{label}</code>
    </a>
  );
}

function ReviewRoundCard({
  round,
  total,
  defaultOpen,
  basePath,
  inline,
}: {
  round: ParsedReviewRound;
  total: number;
  defaultOpen: boolean;
  basePath?: string | null;
  inline?: boolean;
}) {
  const { tr } = useI18n();
  const verdict = round.verdict;
  const verdictTone =
    verdict === 'pass'
      ? s.pillOk
      : verdict === 'changes_requested' || verdict === 'fail'
        ? s.pillBad
        : s.pillWarn;
  const verdictText =
    verdict === 'pass'
      ? tr('通过', 'Passed')
      : verdict === 'changes_requested'
        ? tr('需修改', 'Changes requested')
        : verdict === 'fail'
          ? tr('未通过', 'Failed')
          : verdict
            ? verdict
            : tr('未定', 'Pending');

  const indepKey = round.independence as keyof typeof INDEPENDENCE_LABELS | undefined;
  const indepText =
    indepKey && INDEPENDENCE_LABELS[indepKey]
      ? tr(...INDEPENDENCE_LABELS[indepKey])
      : round.independence;

  const isLatest = round.round === total;
  const header = (
    <div className={s.roundHead}>
      <span className={cx(s.pill, verdictTone)}>{verdictText}</span>
      <span className={s.roundWho}>
        <strong>{round.integration}</strong>
        {round.model && <span className={s.roundModel}>{round.model}</span>}
      </span>
      {indepText && <span className={s.metaPill}>{indepText}</span>}
      {total > 1 && (
        <span className={s.metaPill}>
          {isLatest
            ? tr(`第 ${round.round} 轮 · 最新`, `Round ${round.round} · Latest`)
            : tr(`第 ${round.round} 轮`, `Round ${round.round}`)}
        </span>
      )}
      {round.valid === false && (
        <span className={cx(s.pill, s.pillWarn)}>{tr('回执无效', 'Invalid receipt')}</span>
      )}
      <code className={s.roundId} title={round.id}>
        {round.id.replace(/^review:/, '').slice(0, 10)}
      </code>
    </div>
  );

  const body = (
    <div className={s.roundBody}>
      {round.error && (
        <div className={s.errorNote} role="alert">
          {round.error}
        </div>
      )}

      {round.findings.length > 0 && (
        <div className={s.group}>
          <h4 className={s.groupTitle}>
            {tr(`发现的问题（${round.findings.length}）`, `Findings (${round.findings.length})`)}
          </h4>
          <ul className={s.list}>
            {round.findings.map((f, i) => {
              const sevTone =
                f.severity === 'high' || f.severity === 'critical'
                  ? s.pillBad
                  : f.severity === 'medium'
                    ? s.pillWarn
                    : s.pillNeutral;
              const sevLabel =
                f.severity === 'critical'
                  ? tr('严重', 'Critical')
                  : f.severity === 'high'
                    ? tr('高', 'High')
                    : f.severity === 'medium'
                      ? tr('中', 'Medium')
                      : f.severity === 'low'
                        ? tr('低', 'Low')
                        : f.severity;
              return (
                <li key={`${f.id}-${i}`} className={s.findingCard}>
                  <div className={s.itemHead}>
                    <span className={cx(s.pill, sevTone)}>{sevLabel}</span>
                    <code className={s.itemId} title={f.id}>
                      {shortFindingId(f.id)}
                    </code>
                    <LocationChip location={f.location} basePath={basePath} buttonMode={inline} />
                  </div>
                  <p className={s.itemText}>
                    <FormattedText text={f.trigger} />
                  </p>
                  {f.impact && (
                    <p className={s.itemSub}>
                      <span>{tr('影响：', 'Impact: ')}</span>
                      <FormattedText text={f.impact} />
                    </p>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {round.acceptance.length > 0 && (
        <div className={s.group}>
          <h4 className={s.groupTitle}>{tr('验收条件核对', 'Acceptance review')}</h4>
          <ul className={s.list}>
            {round.acceptance.map((a, i) => {
              const tone =
                a.status === 'pass' ? s.pillOk : a.status === 'fail' ? s.pillBad : s.pillWarn;
              const label =
                a.status === 'pass'
                  ? tr('通过', 'Pass')
                  : a.status === 'fail'
                    ? tr('未通过', 'Fail')
                    : a.status === 'missing'
                      ? tr('缺少证据', 'Missing')
                      : a.status;
              const split = splitLeadingLocation(a.evidence);
              return (
                <li key={`${a.id}-${i}`} className={s.stackItem}>
                  <div className={s.itemHead}>
                    <code className={s.itemId}>{a.id}</code>
                    <span className={cx(s.pill, tone)}>{label}</span>
                    {split.location && (
                      <LocationChip
                        location={split.location.full}
                        display={split.location.display}
                        basePath={basePath}
                        buttonMode={inline}
                      />
                    )}
                  </div>
                  <p className={s.rowText}>
                    <FormattedText text={split.body} />
                  </p>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {round.redlines.length > 0 && (
        <div className={s.group}>
          <h4 className={s.groupTitle}>{tr('红线检查', 'Redlines')}</h4>
          <ul className={s.list}>
            {round.redlines.map((rl, i) => {
              const redlineKey = rl.id as ReportRedlineItem['id'];
              const name = REDLINE_LABELS[redlineKey] ? tr(...REDLINE_LABELS[redlineKey]) : rl.id;
              const tone =
                rl.verdict === 'pass'
                  ? s.pillOk
                  : rl.verdict === 'fail'
                    ? s.pillBad
                    : s.pillNeutral;
              const label =
                rl.verdict === 'pass'
                  ? tr('通过', 'Pass')
                  : rl.verdict === 'fail'
                    ? tr('未通过', 'Fail')
                    : rl.verdict === 'not_applicable'
                      ? tr('不适用', 'N/A')
                      : rl.verdict;
              return (
                <li key={`${rl.id}-${i}`} className={s.rowItem}>
                  <span className={cx(s.pill, tone)}>{label}</span>
                  <span className={s.rowMain}>
                    <span className={s.rowLabelRow}>
                      <strong>{name}</strong>
                      {rl.location && (
                        <LocationChip
                          location={rl.location}
                          basePath={basePath}
                          buttonMode={inline}
                        />
                      )}
                    </span>
                    {rl.evidence && <span className={s.rowText}>{rl.evidence}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {round.rechecks.length > 0 && (
        <div className={s.group}>
          <h4 className={s.groupTitle}>{tr('复检结果', 'Rechecks')}</h4>
          <ul className={s.list}>
            {round.rechecks.map((rc, i) => {
              const tone =
                rc.status === 'resolved' || rc.status === 'fixed' || rc.status === 'pass'
                  ? s.pillOk
                  : rc.status === 'open' || rc.status === 'unresolved' || rc.status === 'fail'
                    ? s.pillBad
                    : s.pillWarn;
              const label =
                rc.status === 'resolved'
                  ? tr('已解决', 'Resolved')
                  : rc.status === 'fixed'
                    ? tr('已修复', 'Fixed')
                    : rc.status === 'open' || rc.status === 'unresolved'
                      ? tr('未解决', 'Unresolved')
                      : rc.status === 'partial'
                        ? tr('部分修复', 'Partial')
                        : rc.status;
              const split = splitLeadingLocation(rc.evidence);
              return (
                <li key={`${rc.findingId}-${i}`} className={s.stackItem}>
                  <div className={s.itemHead}>
                    <span className={cx(s.pill, tone)}>{label}</span>
                    <code className={s.itemId} title={rc.findingId}>
                      {shortFindingId(rc.findingId)}
                    </code>
                    {split.location && (
                      <LocationChip
                        location={split.location.full}
                        display={split.location.display}
                        basePath={basePath}
                        buttonMode={inline}
                      />
                    )}
                  </div>
                  <p className={s.rowText}>
                    <FormattedText text={split.body} />
                  </p>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );

  if (total === 1) {
    return (
      <article className={s.roundCard}>
        {header}
        {body}
      </article>
    );
  }
  return (
    <details className={s.roundCard} open={defaultOpen}>
      <summary className={s.roundSummary}>{header}</summary>
      {body}
    </details>
  );
}

function AttemptLine({ line }: { line: string }) {
  const { tr, locale } = useI18n();
  const m = line.match(
    /^\[([^\]]+)\]\s+run=(\S+)\s+driver=(\S+)\s+status=(\S+)(?:\s+outcome=(\S+))?(?:\s+dur=(\S+))?(?:\s+failure=(\S+))?(?:\s+reason=(.+))?$/,
  );
  if (!m) return <code className={s.rawLine}>{line}</code>;
  const [, phase, , driver, status, outcome, dur, failure, reason] = m;
  const ms = dur?.endsWith('ms') ? Number(dur.slice(0, -2)) : NaN;
  const durLabel = Number.isFinite(ms)
    ? ms < 1000
      ? `${ms}ms`
      : formatTaskDuration(ms, locale)
    : dur === 'running'
      ? tr('进行中', 'Running')
      : dur;
  const tone =
    status === 'completed' || outcome === 'pass' || outcome === 'ok'
      ? s.pillOk
      : status === 'failed' || failure
        ? s.pillBad
        : s.pillNeutral;
  return (
    <div className={s.structRow}>
      <span className={s.phaseTag}>{phaseLabel(phase, locale)}</span>
      <span className={cx(s.pill, tone)}>{outcome ?? status}</span>
      <code className={s.driverText}>{driver}</code>
      {durLabel && <span className={s.mutedMeta}>{durLabel}</span>}
      {failure && <span className={cx(s.pill, s.pillBad)}>{failure}</span>}
      {reason && <span className={s.mutedMeta}>{reason}</span>}
    </div>
  );
}

function GenericStructuredLine({ section, line }: { section: string; line: string }) {
  const { locale } = useI18n();
  if (section === 'attempts') return <AttemptLine line={line} />;
  if (section === 'gate_check_results') {
    const m = line.match(
      /^\[([^\]]+)\]\s+(\S+)\s+(\S+)(?:\s+\(flaky\))?\s+·\s+(.*?)(?:\s+·\s+sha256=.*)?$/,
    );
    if (m) {
      const [, status, , ruleId, summary] = m;
      const tone =
        status === 'PASS'
          ? s.pillOk
          : status === 'FAIL' || status === 'ERROR'
            ? s.pillBad
            : s.pillWarn;
      return (
        <div className={s.structRow}>
          <span className={cx(s.pill, tone)}>{status}</span>
          <code className={s.itemId}>{ruleId}</code>
          <span className={s.rowText}>{summary}</span>
        </div>
      );
    }
  }
  if (section === 'routing_decisions') {
    const m = line.match(/^\[([^\]]+)\]\s+id=\S+\s+·\s+chosen=(\S+)(.*)$/);
    if (m) {
      const [, phase, chosen, rest] = m;
      return (
        <div className={s.structRow}>
          <span className={s.phaseTag}>{phaseLabel(phase, locale)}</span>
          <strong>{chosen}</strong>
          {rest && <span className={s.mutedMeta}>{rest.replace(/^\s*·\s*/, '')}</span>}
        </div>
      );
    }
  }
  if (section === 'events') {
    const m = line.match(/^(#\S+)\s+\[([^\]]+)\]\s*(.*)$/);
    if (m) {
      return (
        <div className={s.structRow}>
          <code className={s.mutedCode}>{m[1]}</code>
          <span className={s.metaPill}>{m[2]}</span>
          {m[3] && <span className={s.eventBody}>{m[3]}</span>}
        </div>
      );
    }
  }
  return <code className={s.rawLine}>{line}</code>;
}

/**
 * Renders L3 task evidence in a clean, readable light-canvas layout by category
 * (`review`, `checks`, `turns`, `events`), keeping `diff` in `CodeBlock` and
 * providing a verbatim raw-text + copy toggle for audit transparency.
 */
export function EvidenceViewer({ category, content, basePath, inline = false }: Props) {
  const { tr } = useI18n();
  const [showRaw, setShowRaw] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setShowRaw(false);
  }, [category, content]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  async function copyRaw() {
    try {
      if (!navigator.clipboard?.writeText) return;
      await navigator.clipboard.writeText(content);
      setCopied(true);
    } catch {
      // Ignore clipboard failures without claiming success.
    }
  }

  if (category === 'diff') {
    return <CodeBlock code={content} diff basePath={basePath} label={tr('差异', 'Diff')} />;
  }

  const reviewRounds = category === 'review' ? parseReviewContent(content) : null;
  const checkRuns = category === 'checks' ? parseChecksContent(content) : null;
  const sections =
    category === 'turns' || category === 'events' ? parseDelimitedSections(content) : null;

  const hasStructured = Boolean(reviewRounds || checkRuns || sections);

  if (!hasStructured) {
    // Plain / short / custom evidence text (e.g., empty notice or compact receipt)
    const isShortSingleLine = !content.includes('\n') && content.length < 180;
    if (isShortSingleLine) {
      return <p className={s.plainNote}>{content}</p>;
    }
    return <CodeBlock code={content} />;
  }

  const toolbar = (
    <div className={s.toolbar}>
      <span className={s.toolbarHint}>
        {reviewRounds
          ? tr(
              `共 ${reviewRounds.length} 轮审查`,
              `${reviewRounds.length} review round${reviewRounds.length === 1 ? '' : 's'}`,
            )
          : checkRuns
            ? tr(
                `共 ${checkRuns.length} 项检查`,
                `${checkRuns.length} check run${checkRuns.length === 1 ? '' : 's'}`,
              )
            : tr('结构化视图', 'Structured view')}
      </span>
      <div className={s.toolbarBtns}>
        <button
          type="button"
          className={s.toolBtn}
          aria-pressed={showRaw}
          onClick={() => setShowRaw((prev) => !prev)}
        >
          {showRaw ? tr('返回可读视图', 'Readable view') : tr('查看原文', 'Raw text')}
        </button>
        <button type="button" className={s.toolBtn} onClick={() => void copyRaw()}>
          {copied ? tr('已复制', 'Copied') : tr('复制', 'Copy')}
        </button>
      </div>
    </div>
  );

  if (showRaw) {
    return (
      <div className={s.wrap}>
        {toolbar}
        <CodeBlock code={content} />
      </div>
    );
  }

  if (reviewRounds) {
    const ordered = [...reviewRounds].reverse();
    return (
      <div className={s.wrap}>
        {toolbar}
        <div className={s.stack}>
          {ordered.map((round, index) => (
            <ReviewRoundCard
              key={`${round.id}-${round.round}`}
              round={round}
              total={reviewRounds.length}
              defaultOpen={index === 0}
              basePath={basePath}
              inline={inline}
            />
          ))}
        </div>
      </div>
    );
  }

  if (checkRuns) {
    return (
      <div className={s.wrap}>
        {toolbar}
        <div className={s.stack}>
          {checkRuns.map((run, index) => (
            <details key={`${run.key}-${index}`} className={s.roundCard} open={!run.passed}>
              <summary className={s.roundSummary}>
                <div className={s.roundHead}>
                  <span className={cx(s.pill, run.passed ? s.pillOk : s.pillBad)}>
                    {run.passed ? tr('通过', 'Pass') : tr('失败', 'Fail')}
                  </span>
                  <strong className={s.checkKey}>{run.key}</strong>
                  {run.cmd && <code className={s.checkCmd}>{run.cmd}</code>}
                </div>
              </summary>
              <div className={s.roundBody}>
                {run.meta && <p className={s.mutedMeta}>{run.meta}</p>}
                {run.error && (
                  <div className={s.errorNote} role="alert">
                    {run.error}
                  </div>
                )}
                {run.stdout && (
                  <CodeBlock
                    code={run.stdout}
                    label={tr('标准输出 (stdout)', 'stdout')}
                    maxHeight="300px"
                  />
                )}
                {run.stderr && (
                  <CodeBlock
                    code={run.stderr}
                    label={tr('错误输出 (stderr)', 'stderr')}
                    maxHeight="300px"
                  />
                )}
                {!run.stdout && !run.stderr && !run.error && (
                  <p className={s.mutedMeta}>{tr('无额外输出。', 'No additional output.')}</p>
                )}
              </div>
            </details>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className={s.wrap}>
      {toolbar}
      <div className={s.stack}>
        {sections!.map((section) => {
          const titlePair = SECTION_LABELS[section.title];
          return (
            <section key={section.title} className={s.sectionCard}>
              <h4 className={s.sectionTitle}>
                {titlePair ? tr(...titlePair) : section.title}
                <span className={s.metaPill}>{section.lines.length}</span>
              </h4>
              <div className={s.structList}>
                {section.lines.map((line, i) => (
                  <GenericStructuredLine key={i} section={section.title} line={line} />
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

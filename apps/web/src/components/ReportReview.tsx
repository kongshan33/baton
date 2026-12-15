import { useLayoutEffect, useRef } from 'react';
import { useI18n } from '../i18n';
import type { ReportDecisionView, ReportGate } from '../types';
import type { ReportEvidenceCategory, TaskReportData } from './ReportView';
import { GateRows, reviewPoints } from './ReportFindings';
import { gateLevels, INDEPENDENCE_LABELS } from './gateLabels';
import b from '../styles/button.module.css';
import s from './ReportView.module.css';
import d from './ReportDecision.module.css';

interface Props {
  report: TaskReportData;
  decision: ReportDecisionView;
  criteria: Map<string, string>;
  onEvidence: (category: ReportEvidenceCategory) => void;
  location: string | null;
  showCode: (location: string) => void;
  loadDiff: () => void;
  close: () => void;
  diff?: string;
  diffError?: string;
}

// The evidence endpoint provides a candidate patch, never an arbitrary filesystem read.
function patchForLocation(diff: string, location: string) {
  const file = location.replace(/:\d+$/, '');
  const section = diff
    .split(/^diff --git /m)
    .slice(1)
    .find((chunk) => {
      const header = chunk.split('\n@@ ', 1)[0].split('\n');
      return header.includes('+++ b/' + file) || header.includes('--- a/' + file);
    });
  if (!section) return null;
  const line = Number(location.slice(file.length + 1));
  const hunks = section.split(/^@@ /m).slice(1);
  const hunk = hunks.find((chunk) => {
    const match = chunk.match(/^[^\n]+?\+(\d+)(?:,(\d+))? @@/);
    return match && line >= Number(match[1]) && line < Number(match[1]) + Number(match[2] ?? 1);
  });
  if (line && !hunk) return null;
  return hunk ? '@@ ' + hunk : 'diff --git ' + section;
}

function CodeDialog({
  location,
  close,
  diff,
  diffError,
  onEvidence,
}: Pick<Props, 'close' | 'diff' | 'diffError' | 'onEvidence'> & { location: string }) {
  const { tr } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const trigger = document.activeElement;
    const dialog = ref.current!;
    dialog.showModal();
    return () => {
      dialog.close();
      if (trigger instanceof HTMLElement && trigger.isConnected)
        trigger.focus({ preventScroll: true });
    };
  }, []);
  const patch = diff && patchForLocation(diff, location);
  return (
    <dialog ref={ref} className={d.dialog} aria-labelledby="report-code-title" onCancel={close}>
      <header>
        <h2 id="report-code-title">
          <code>{location}</code>
        </h2>
        <button type="button" className={b.ghost} onClick={close}>
          {tr('关闭', 'Close')}
        </button>
      </header>
      {patch ? (
        <pre tabIndex={0}>
          {patch.split('\n').map((line, index) => (
            <span
              key={index}
              className={line.startsWith('+') ? d.add : line.startsWith('-') ? d.remove : undefined}
            >
              {line + '\n'}
            </span>
          ))}
        </pre>
      ) : (
        <p role="status">
          {diffError ??
            (diff === undefined
              ? tr('加载候选差异…', 'Loading candidate diff…')
              : tr('此位置没有可核对的代码片段。', 'No matching code excerpt at this location.'))}
        </p>
      )}
      <button
        className={b.secondary}
        type="button"
        onClick={() => {
          close();
          onEvidence('diff');
        }}
      >
        {tr('查看全部差异', 'View full diff')}
      </button>
    </dialog>
  );
}

export function ReportReview(props: Props) {
  const { tr } = useI18n();
  const { report, decision, criteria, showCode, onEvidence, location } = props;
  const { review } = decision;
  const unknown = tr('未知', 'Unknown');
  const actual =
    review.actual
      ?.map((level) => {
        const label = INDEPENDENCE_LABELS[level];
        return Array.isArray(label) ? tr(...label) : unknown;
      })
      .join(' / ') || unknown;
  const required = review.required ?? unknown;
  const baseline = {
    passed: tr('通过', 'Passed'),
    failed: tr('未通过', 'Failed'),
    unknown,
    not_required: tr('无需核对', 'Not required'),
  }[review.baseline];
  const insufficient =
    !!review.required &&
    (!review.actual?.length || review.actual.some((level) => level < review.required!));
  const outcomes = {
    execution: tr('执行通过', 'Passed tests'),
    review: tr('仅审查确认', 'Review only'),
    manual: tr('仅人工确认', 'Manual only'),
    unknown: tr('缺少证据', 'Missing evidence'),
    pass: tr('通过', 'Passed'),
    fail: tr('未通过', 'Failed'),
    missing: tr('缺少证据', 'Missing evidence'),
  };
  const gaps = [
    ...review.missingEvidence.map((text) => tr('缺证', 'Missing evidence') + ' · ' + text),
    ...review.waivers.map((text) => tr('豁免', 'Waiver') + ' · ' + text),
    ...review.deviations.map((text) => tr('偏差', 'Deviation') + ' · ' + text),
  ];
  const warning =
    insufficient ||
    !review.required ||
    !review.actual?.length ||
    gaps.length > 0 ||
    ['unknown', 'failed'].includes(review.baseline);
  const gates = (Object.keys(gateLevels) as ReportGate['gateLevel'][]).map(
    (level): ReportGate =>
      report.gates?.find((g) => g.gateLevel === level) ?? {
        gateLevel: level,
        status: 'MISSING',
        rules: [],
      },
  );
  const changes = report.assurance?.changeTrace ?? [];
  const files = new Set(changes.map((item) => item.file));
  // Show the server's diffstat verbatim for renamed, binary and quoted file names.
  const stat = props.diff?.split('--- diffstat ---\n')[1]?.split('\n--- diff ---')[0].trim();
  for (const path of props.diff?.matchAll(/^\+\+\+ b\/(.+)$/gm) ?? []) files.add(path[1]);
  const items =
    report.assurance?.acceptance.map((ac) => ({
      id: ac.id,
      text: ac.text,
      basis: ac.basis,
      evidence: ac.sourceRef,
    })) ??
    report.acceptanceTraceability?.items.map((ac) => ({
      id: ac.id,
      text: criteria.get(ac.id) ?? ac.text,
      basis: ac.status,
      evidence: ac.evidenceRef,
    })) ??
    [];
  const points = reviewPoints(report, criteria, tr);
  const canDiff =
    !report.evidencePurged &&
    !!decision.locator.candidateId &&
    (!report.l3Categories || report.l3Categories.includes('diff'));
  function code(where: string) {
    return (
      <div key={where} className={d.location}>
        <code>{where}</code>
        {canDiff && (
          <button
            type="button"
            className={s.linkBtn}
            onClick={() => {
              showCode(where);
              props.loadDiff();
            }}
          >
            {tr('查看代码', 'View code')}
          </button>
        )}
      </div>
    );
  }

  return (
    <div data-testid="decision-summary">
      <div className={warning ? d.warning : d.review}>
        <strong data-testid="report-independence-badge">
          {tr('审查独立性', 'Review independence')} · {tr('要求', 'Required')} {required} ·{' '}
          {tr('实际', 'Actual')} {actual}
        </strong>
        <span>
          {tr('基线', 'Baseline')} · {baseline}
        </span>
        {gaps.map((text, index) => (
          <span key={index}>{text}</span>
        ))}
      </div>
      <div className={d.layout}>
        <div>
          <section data-testid="report-results">
            <h2>{tr('验收结果', 'Acceptance results')}</h2>
            {report.coordinatorSummary && <p>{report.coordinatorSummary}</p>}
            {items.length ? (
              <ul className={d.panel}>
                {items.map(({ id, text, basis, evidence }) => (
                  <li key={id}>
                    <div className={d.result}>
                      <span>{text}</span>
                      <span
                        className={
                          basis === 'execution' || basis === 'pass' ? s.passed : s.exception
                        }
                      >
                        {outcomes[basis]}
                      </span>
                    </div>
                    <code>
                      {id}
                      {evidence && ' · ' + evidence}
                    </code>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{tr('暂无逐项验收记录。', 'No itemized acceptance evidence.')}</p>
            )}
          </section>
          <section data-testid="report-review-focus">
            <h2>{tr('建议你看这里', 'Where to review')}</h2>
            {review.actual?.some((level) => level !== 'L3') && (
              <p>
                {tr(
                  '未证实模型族不同。若要求 L3，需补审。',
                  'Different model families were not verified. L3 requires further review.',
                )}
              </p>
            )}
            {points.length ? (
              <ul className={d.panel}>
                {points.slice(0, 3).map(({ reason, behavior, files }, index) => (
                  <li key={index}>
                    <span className={d.detail}>{reason} · </span>
                    {behavior}
                    {files.length ? (
                      files.map(code)
                    ) : (
                      <span>{tr('未定位到文件', 'No file mapping')}</span>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p>
                {tr('未定位到文件，请对照任务差异核查。', 'No file mapping. Review the task diff.')}
              </p>
            )}
          </section>
          <details
            className={s.more}
            onToggle={(event) => {
              if (event.currentTarget.open && canDiff) props.loadDiff();
            }}
          >
            <summary>{tr('全部改动', 'All changes')}</summary>
            {canDiff && props.diff === undefined && (
              <p role="status">{props.diffError ?? tr('正在核对文件…', 'Checking files…')}</p>
            )}
            {stat && <pre className={d.stat}>{stat}</pre>}
            {[...files].map((file) => (
              <div key={file} className={d.file}>
                {code(file)}
                {[
                  ...new Set(
                    changes.filter((item) => item.file === file).map((item) => item.reason),
                  ),
                ].join(' · ')}
              </div>
            ))}
            {!stat && !files.size && (!canDiff || props.diff !== undefined) && (
              <p>{tr('缺少本次候选的文件清单。', 'No file inventory for this candidate.')}</p>
            )}
            {canDiff && (
              <button className={s.linkBtn} type="button" onClick={() => onEvidence('diff')}>
                {tr('查看完整差异', 'Open full diff')}
              </button>
            )}
          </details>
        </div>
        <section className={d.basis}>
          <h2>{tr('本次交付依据', 'Evidence for this result')}</h2>
          <div className={d.panel}>
            <GateRows gates={gates} />
          </div>
          <p>{tr('证据位置', 'Evidence references')}</p>
          {review.evidenceRefs.length ? (
            <ul>
              {review.evidenceRefs.map((ref, index) => (
                <li key={index}>
                  <code>{ref}</code>
                </li>
              ))}
            </ul>
          ) : (
            <p>{tr('未提供证据位置。', 'No evidence references.')}</p>
          )}
          <details className={s.more}>
            <summary>{tr('核对详细证据', 'Inspect detailed evidence')}</summary>
            <p>
              {tr('本次候选', 'Candidate')} · <code>{decision.locator.candidateId ?? unknown}</code>
            </p>
            <p>
              {tr('证据版本', 'Report version')} · <code>{decision.locator.reportVersion}</code>
            </p>
            {report.trailers && (
              <p>
                {tr('策略', 'Policy')} · <code>{report.trailers.policyHash}</code> ·{' '}
                {tr('候选树', 'Tree')} · <code>{report.trailers.treeHash}</code>
              </p>
            )}
            {report.assurance && (
              <p>
                <a href="#delivery-assurance">
                  {tr('核对候选、验收与豁免', 'Review candidate, evidence and waivers')}
                </a>
              </p>
            )}
            {report.evidencePurged ? (
              <p>{tr('证据已过期清除', 'Evidence purged')}</p>
            ) : (
              <div className={s.actions}>
                <p>
                  {tr(
                    '以下是任务历史，可能包含其他版本。请按上方证据编号核对本次候选。',
                    'Task history may include other versions. Use the evidence references above to verify this candidate.',
                  )}
                </p>
                <button className={s.linkBtn} type="button" onClick={() => onEvidence('review')}>
                  {tr('审查意见', 'Review comments')}
                </button>
                <button className={s.linkBtn} type="button" onClick={() => onEvidence('checks')}>
                  {tr('检查日志', 'Check logs')}
                </button>
                <button className={s.linkBtn} type="button" onClick={() => onEvidence('events')}>
                  {tr('事件', 'Events')}
                </button>
              </div>
            )}
          </details>
        </section>
      </div>
      {location && canDiff && <CodeDialog {...props} location={location} />}
    </div>
  );
}

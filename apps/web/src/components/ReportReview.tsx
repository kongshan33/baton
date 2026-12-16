import { ReviewRecords } from './VerificationRows';
import { useId, useLayoutEffect, useRef } from 'react';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import type { ReportGate, TaskVerification, Task } from '../types';
import type { ReportEvidenceCategory, TaskReportData } from './ReportView';
import { DisclosureChevron, GateRows, reviewPoints } from './ReportFindings';
import { gateLevels, INDEPENDENCE_LABELS } from './gateLabels';
import {
  DetailAC,
  DetailCode,
  DetailRow,
  DetailSection,
  DetailSplit,
  DetailStatus,
  type DetailTone,
} from './TaskDetail';
import { CloseIcon } from './CloseIcon';
import { CodeBlock } from './CodeBlock';
import { closeOnBackdropClick } from './dialogUtils';
import {
  buildEditorHref,
  editorLabel,
  openEditorHref,
  parseFileLocation,
  usePreferredEditor,
} from './editorLink';
import t from './TaskDetail.module.css';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import dlg from './Dialog.module.css';
import s from './ReportView.module.css';
import d from './ReportDecision.module.css';

interface Props {
  report: TaskReportData;
  task?: Task;
  verification?: TaskVerification;
  pendingApproval?: boolean;
  evidence?: boolean;
  omitAcceptance?: boolean;
  onRouting: () => void;
  criteria: Map<string, string>;
  onEvidence: (category: ReportEvidenceCategory) => void;
  onOpenAssurance?: () => void;
  showCode: (location: string) => void;
  loadDiff: () => void;
  close: () => void;
  diff?: string;
  diffError?: string;
  editorRoot?: string | null;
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

export function CodeDialog({
  location,
  close,
  diff,
  diffError,
  onEvidence,
  editorRoot,
}: Pick<Props, 'close' | 'diff' | 'diffError' | 'onEvidence' | 'editorRoot'> & {
  location: string;
}) {
  const { tr } = useI18n();
  const [editor] = usePreferredEditor();
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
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
  const parsedLoc = parseFileLocation(location);
  const openHref = buildEditorHref(editor, editorRoot, parsedLoc.file, parsedLoc.line);
  const activeEditor = editorLabel(editor);
  return (
    <dialog
      ref={ref}
      className={cx(f.surface, dlg.dialog, d.dialog)}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => closeOnBackdropClick(e, close)}
    >
      <header>
        <h2 id={titleId}>
          <code>{location}</code>
        </h2>
        <div className={d.dialogHeaderActions}>
          {openHref && (
            <a className={d.editorLink} href={openHref}>
              {tr(`在 ${activeEditor} 中打开`, `Open in ${activeEditor}`)}
            </a>
          )}
          <button type="button" className={b.icon} aria-label={tr('关闭', 'Close')} onClick={close}>
            <CloseIcon />
          </button>
        </div>
      </header>
      {patch ? (
        <CodeBlock
          code={patch}
          diff
          label={location}
          maxHeight="60dvh"
          basePath={editorRoot}
          filePath={parsedLoc.file}
        />
      ) : (
        <p className={d.dialogStatus} role="status">
          {diffError ??
            (diff === undefined
              ? tr('加载候选差异…', 'Loading candidate diff…')
              : tr('此位置没有可核对的代码片段。', 'No matching code excerpt at this location.'))}
        </p>
      )}
      <div className={d.dialogFooter}>
        <button
          className={b.secondaryCompact}
          type="button"
          onClick={() => {
            close();
            onEvidence('diff');
          }}
        >
          {tr('查看全部差异', 'View full diff')}
        </button>
      </div>
    </dialog>
  );
}

export function ReportReview(props: Props) {
  const { tr } = useI18n();
  const [editor] = usePreferredEditor();
  const { report, task, criteria, showCode, onEvidence, onOpenAssurance, editorRoot } = props;
  const { decision } = report;
  const verification =
    props.verification &&
    props.verification.specVersion === report.specVersion &&
    props.verification.candidateId === report.candidateId
      ? props.verification
      : undefined;
  const currentReview = verification?.review;
  const destination = decision?.destination;
  const review =
    decision?.review ??
    ({
      actual:
        currentReview?.actual ??
        (report.reviewerIndependence ? [report.reviewerIndependence] : null),
      required:
        currentReview?.required ??
        report.minReviewerIndependence ??
        task?.minReviewerIndependence ??
        null,
      baseline: 'unknown',
      missingEvidence: [],
      waivers: [],
      deviations: [],
      evidenceRefs: [],
    } as const);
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
  const contract = new Map(task?.acceptanceItems?.map((ac) => [ac.id, ac]));
  const ids = new Set([
    ...criteria.keys(),
    ...(report.assurance?.acceptance.map((ac) => ac.id) ?? []),
    ...(report.acceptanceTraceability?.items.map((ac) => ac.id) ?? []),
  ]);
  const items = [...ids].map((id) => {
    const proof = report.assurance?.acceptance.find((ac) => ac.id === id);
    const trace = report.acceptanceTraceability?.items.find((ac) => ac.id === id);
    const current = verification?.acceptance.find((ac) => ac.id === id);
    const text = criteria.get(id) ?? proof?.text ?? trace?.text ?? id;
    const kind =
      contract.get(id)?.verify?.kind ?? trace?.verifyKind ?? proof?.basis ?? current?.basis;
    const basis = proof?.basis ?? current?.basis;
    const result = trace?.status ?? current?.status;
    const manual = props.pendingApproval && kind === 'manual';
    const missing = basis === 'unknown' || (!basis && result !== 'pass');
    const failed = result === 'fail' || current?.status === 'fail';
    const tone: DetailTone = failed ? 'bad' : manual || missing ? 'warn' : 'ok';
    const state = failed
      ? tr('未通过', 'Failed')
      : manual
        ? tr('待人工验收', 'Pending sign-off')
        : missing
          ? tr('缺少依据', 'Missing evidence')
          : basis === 'manual'
            ? tr('已核对', 'Confirmed')
            : basis === 'review'
              ? tr('仅审查确认', 'Review only')
              : basis === 'execution'
                ? tr('执行通过', 'Executed and passed')
                : tr('已通过', 'Passed');
    const mapped = changes.filter((h) => h.target === id);
    return {
      id,
      text,
      kind,
      proof,
      source: proof?.sourceRef ?? trace?.evidenceRef,
      failed,
      tone,
      state,
      mapped,
      order: failed ? 0 : manual ? 1 : missing ? 2 : kind === 'manual' ? 3 : 4,
    };
  });
  if (!props.evidence) items.sort((a, b) => a.order - b.order);
  const points = reviewPoints(report, criteria, tr);
  const canDiff =
    !report.evidencePurged &&
    !!report.candidateId &&
    (!report.l3Categories || report.l3Categories.includes('diff'));
  function code(where: string) {
    const parsed = parseFileLocation(where);
    const editorHref = buildEditorHref(editor, editorRoot, parsed.file, parsed.line);
    const activeEditor = editorLabel(editor);
    return (
      <div key={where} className={d.location}>
        <code>{where}</code>
        {(canDiff || editorHref) && (
          <div className={d.locationActions}>
            {editorHref && (
              <button
                type="button"
                className={d.codeBtn}
                onClick={() => openEditorHref(editorHref)}
                title={tr(`在 ${activeEditor} 中打开 ${where}`, `Open ${where} in ${activeEditor}`)}
              >
                {tr(`用 ${activeEditor} 打开`, `Open in ${activeEditor}`)}
              </button>
            )}
            {canDiff && (
              <button
                type="button"
                className={d.codeBtn}
                onClick={() => {
                  showCode(where);
                  props.loadDiff();
                }}
              >
                {tr('查看代码', 'View code')}
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const count = items.filter((i) => i.tone === 'ok').length;
  const acceptance = (
    <div data-testid="report-results">
      <DetailSection
        title={
          <>
            {props.evidence ? tr('验收依据', 'Acceptance evidence') : tr('逐项验收', 'Acceptance')}{' '}
            {items.length > 0 && (
              <small>
                {count} / {items.length}
              </small>
            )}
          </>
        }
        action={
          canDiff && (
            <button type="button" className={t.link} onClick={() => onEvidence('diff')}>
              {tr('查看改动', 'View changes')}
            </button>
          )
        }
      >
        {!items.length && (
          <p className={t.muted}>{tr('暂无逐项验收记录。', 'No itemized acceptance evidence.')}</p>
        )}
        {items.map(({ id, text, kind, tone, state, mapped, source, proof }) => {
          const loc = mapped[0];
          return (
            <DetailAC
              key={id}
              id={id}
              text={text}
              kind={kind}
              tone={tone}
              state={state}
              location={
                loc && (kind === 'manual' || tone !== 'ok') ? `${loc.file}:${loc.line}` : undefined
              }
            >
              {mapped.map((h) => (
                <div key={h.hunk}>
                  {h.reason}
                  {code(h.file + ':' + h.line)}
                </div>
              ))}
              {proof?.pair && (
                <p>
                  {proof.pair.title} <DetailCode>{proof.pair.baseRunId}</DetailCode> →{' '}
                  <DetailCode>{proof.pair.candidateRunId}</DetailCode>
                </p>
              )}
              {source ? (
                <p>
                  <DetailCode>{source}</DetailCode>
                </p>
              ) : (
                !mapped.length && (
                  <p>
                    {tr(
                      '暂未取得本项的依据引用。',
                      'No evidence reference for this criterion yet.',
                    )}
                  </p>
                )
              )}
              {!report.evidencePurged && (
                <div className={t.actions}>
                  {kind !== 'manual' && (
                    <button
                      className={t.link}
                      type="button"
                      onClick={() => onEvidence(kind === 'review' ? 'review' : 'checks')}
                    >
                      {kind === 'review'
                        ? tr('查看审查意见', 'Review comments')
                        : tr('查看检查记录', 'Check records')}
                    </button>
                  )}
                  {canDiff && (
                    <button className={t.link} type="button" onClick={() => onEvidence('diff')}>
                      {tr('查看相关改动', 'Related changes')}
                    </button>
                  )}
                </div>
              )}
            </DetailAC>
          );
        })}
      </DetailSection>
    </div>
  );
  const reports = currentReview?.reports ?? [];
  const changesNeeded =
    report.redlines?.some((r) => r.verdict === 'fail') ||
    reports.some((r) => r.verdict === 'changes_requested');
  const passed =
    !!report.candidateId &&
    !!currentReview?.expected &&
    !!currentReview.required &&
    currentReview.required === review.required &&
    reports.length >= currentReview.expected &&
    reports.every(
      (r) =>
        r.verdict === 'pass' && r.independent && !!r.level && r.level >= currentReview.required!,
    );
  const [reviewTone, reviewState]: [DetailTone, string] = changesNeeded
    ? ['bad', tr('需修改', 'Changes needed')]
    : !review.actual?.length
      ? ['warn', tr('未核实', 'Not verified')]
      : insufficient
        ? ['warn', tr('独立性不足', 'Insufficient independence')]
        : passed
          ? ['ok', tr('已通过', 'Passed')]
          : currentReview
            ? ['warn', tr('待补充', 'Incomplete')]
            : ['info', tr('已有记录', 'Recorded')];
  const reviewRow = (
    <DetailRow
      icon="eye"
      title={tr('独立审查', 'Independent review')}
      value={<DetailStatus tone={reviewTone}>{reviewState}</DetailStatus>}
    >
      <dl className={t.dataList}>
        <div>
          <dt>{tr('独立性要求', 'Required')}</dt>
          <dd>{review.required ? tr(...INDEPENDENCE_LABELS[review.required]) : unknown}</dd>
        </div>
        <div>
          <dt>{tr('实际独立性', 'Actual')}</dt>
          <dd>{actual}</dd>
        </div>
        <div>
          <dt>{tr('基线', 'Baseline')}</dt>
          <dd>{baseline}</dd>
        </div>
      </dl>
      <ReviewRecords reports={reports} />
      {review.evidenceRefs.length > 0 && (
        <DetailRow
          icon="receipt"
          title={tr('审查回执', 'Review receipts')}
          value={review.evidenceRefs.length}
        >
          {review.evidenceRefs.map((ref, i) => (
            <DetailCode key={i}>{ref}</DetailCode>
          ))}
        </DetailRow>
      )}
      <div className={t.actions}>
        {!report.evidencePurged && (
          <button className={t.link} type="button" onClick={() => onEvidence('review')}>
            {tr('审查意见', 'Review comments')}
          </button>
        )}
        <button className={t.link} type="button" onClick={props.onRouting}>
          {tr('为什么这样派工', 'Routing details')}
        </button>
      </div>
    </DetailRow>
  );
  const verificationSummary = (
    <DetailSection title={tr('本次验证', 'Verification')}>
      <div className={t.verification}>
        <GateRows gates={gates} />
        {!report.gates?.length && !!report.checkResults?.length && (
          <div className={d.review}>
            {(['fail', 'baseline', 'unknown', 'pass'] as const).map((status) => {
              const selected = report.checkResults!.filter((c) => c.status === status);
              const labels = {
                fail: tr('未通过', 'Failed'),
                baseline: tr('已接受的失败', 'Accepted failures'),
                unknown: tr('缺少回执', 'Missing receipts'),
                pass: tr('通过', 'Passed'),
              };
              return selected.length ? (
                <span key={status}>
                  {labels[status]} {selected.length}
                  {status !== 'pass' && ' · ' + selected[0].id}
                </span>
              ) : null;
            })}
          </div>
        )}
        {reviewRow}
        <div className={d.reviewFacts} data-warning={warning || undefined}>
          <p data-testid="report-independence-badge">
            {tr('审查独立性', 'Review independence')} · {tr('要求', 'Required')} {required} ·{' '}
            {tr('实际', 'Actual')} {actual}
          </p>
          <p>
            {tr('基线', 'Baseline')} · {baseline}
          </p>
        </div>
      </div>
      <div className={warning ? d.warning : d.review}>
        {review.actual?.some((level) => level !== 'L3') && (
          <p>
            {tr(
              '未证实模型族不同。若要求 L3，需补审。',
              'Different model families were not verified. L3 requires further review.',
            )}
          </p>
        )}
        {gaps.map((text, i) => (
          <p key={i}>{text}</p>
        ))}
      </div>
    </DetailSection>
  );
  if (!props.evidence)
    return (
      <div data-testid={decision ? 'decision-summary' : 'report-overview'}>
        <DetailSplit main={acceptance} side={verificationSummary} />
      </div>
    );
  const needsL3Caution = Boolean(review.actual?.some((level) => level !== 'L3'));
  return (
    <div className={d.reviewWrap}>
      {report.coordinatorSummary && (
        <p className={d.summaryNote}>
          <span className={d.summaryBadge}>{tr('摘要', 'Summary')}</span>
          <span>{report.coordinatorSummary}</span>
        </p>
      )}

      {(points.length > 0 || needsL3Caution) && (
        <details className={s.more} data-testid="report-review-focus">
          <summary>
            <span className={s.summaryTitle}>{tr('人工审查重点', 'Where to review')}</span>
            <span className={s.summaryCount}>{points.length}</span>
            <DisclosureChevron />
          </summary>
          <div className={s.disclosureBody}>
            {needsL3Caution && (
              <p className={d.cautionLine}>
                {tr(
                  '未证实模型族不同。若要求 L3，需补审。',
                  'Different model families were not verified. L3 requires further review.',
                )}
              </p>
            )}
            {points.length ? (
              <ul className={d.panel}>
                {points.map(({ reason, behavior, files: pointFiles }, index) => (
                  <li key={index} className={d.focusRow}>
                    <div className={d.focusHead}>
                      <span className={d.focusBehavior}>{behavior}</span>
                      <span className={d.focusReason}>{reason}</span>
                    </div>
                    {pointFiles.length ? (
                      <div className={d.focusFiles}>{pointFiles.map(code)}</div>
                    ) : (
                      <span className={d.detail}>{tr('未定位到文件', 'No file mapping')}</span>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className={d.emptyHint}>
                {tr('未定位到文件，请对照任务差异核查。', 'No file mapping. Review the task diff.')}
              </p>
            )}
          </div>
        </details>
      )}
      <div className={d.basisDisclosures}>
        <details
          className={s.more}
          onToggle={(event) => {
            if (event.currentTarget.open && canDiff) props.loadDiff();
          }}
        >
          <summary>
            <span className={s.summaryTitle}>{tr('全部改动', 'All changes')}</span>
            {files.size > 0 && (
              <span className={s.summaryCount}>{tr(`${files.size} 个文件`, `${files.size}`)}</span>
            )}
            <DisclosureChevron />
          </summary>
          <div className={s.disclosureBody}>
            {canDiff && props.diff === undefined && (
              <p className={d.detail} role="status">
                {props.diffError ?? tr('正在核对文件…', 'Checking files…')}
              </p>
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
              <p className={d.detail}>
                {tr('缺少本次候选的文件清单。', 'No file inventory for this candidate.')}
              </p>
            )}
            {canDiff && (
              <div className={d.disclosureFooter}>
                <button
                  className={b.secondaryCompact}
                  type="button"
                  onClick={() => onEvidence('diff')}
                >
                  {tr('查看完整差异', 'Open full diff')}
                </button>
              </div>
            )}
          </div>
        </details>

        {decision && destination && (
          <details className={s.more}>
            <summary>
              <span className={s.summaryTitle}>
                {tr('核对详细证据', 'Inspect detailed evidence')}
              </span>
              <DisclosureChevron />
            </summary>
            <div className={s.disclosureBody}>
              <dl className={d.techList}>
                <div>
                  <dt>{tr('契约版本', 'Spec')}</dt>
                  <dd>v{decision.locator.specVersion}</dd>
                </div>
                <div>
                  <dt>{tr('本次候选', 'Candidate')}</dt>
                  <dd>
                    <code>{decision.locator.candidateId ?? unknown}</code>
                  </dd>
                </div>
                <div>
                  <dt>{tr('证据版本', 'Report version')}</dt>
                  <dd>
                    <code>{decision.locator.reportVersion}</code>
                  </dd>
                </div>
                {destination.targetRef && (
                  <div>
                    <dt>{tr('目标引用', 'Target ref')}</dt>
                    <dd>
                      <code>
                        {destination.targetRef}
                        {destination.targetHead ? ' · ' + destination.targetHead.slice(0, 8) : ''}
                      </code>
                    </dd>
                  </div>
                )}
                {report.trailers && (
                  <>
                    <div>
                      <dt>{tr('策略', 'Policy')}</dt>
                      <dd>
                        <code>{report.trailers.policyHash}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>{tr('候选树', 'Tree')}</dt>
                      <dd>
                        <code>{report.trailers.treeHash}</code>
                      </dd>
                    </div>
                  </>
                )}
              </dl>
              {review.evidenceRefs.length > 0 && (
                <div className={d.refBlock}>
                  <span className={d.detail}>{tr('证据位置', 'Evidence references')}</span>
                  <ul className={d.refList}>
                    {review.evidenceRefs.map((ref, index) => (
                      <li key={index}>
                        <code>{ref}</code>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {report.assurance && (
                <p className={d.assuranceJump}>
                  <a href="#delivery-assurance" onClick={onOpenAssurance}>
                    {tr('核对候选、验收与豁免', 'Review candidate, evidence and waivers')}
                  </a>
                </p>
              )}
              {report.evidencePurged ? (
                <p className={d.detail}>{tr('证据已过期清除', 'Evidence purged')}</p>
              ) : (
                <div className={d.evidenceLinks}>
                  <p className={d.detail}>
                    {tr(
                      '以下为完整任务历史，请按上方证据编号核对本次候选。',
                      'Full task history below. Match the evidence references above to this candidate.',
                    )}
                  </p>
                  <div className={s.actions}>
                    <button
                      className={b.secondaryCompact}
                      type="button"
                      onClick={() => onEvidence('review')}
                    >
                      {tr('审查意见', 'Review comments')}
                    </button>
                    <button
                      className={b.secondaryCompact}
                      type="button"
                      onClick={() => onEvidence('checks')}
                    >
                      {tr('检查日志', 'Check logs')}
                    </button>
                    <button
                      className={b.secondaryCompact}
                      type="button"
                      onClick={() => onEvidence('events')}
                    >
                      {tr('事件', 'Events')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          </details>
        )}
      </div>
      {verificationSummary}
      {!props.omitAcceptance && acceptance}
    </div>
  );
}

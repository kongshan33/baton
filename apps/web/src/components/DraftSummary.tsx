import { AttemptBudget } from './AttemptBudget';
import { useId, useRef, type ReactNode } from 'react';
import { cx } from '../cx';
import { fieldSourceLabel, riskLevelLabel } from '../draft-model';
import { useI18n } from '../i18n';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import type {
  DraftAssessment,
  DraftReadinessItem as Check,
  DraftStartMode,
  DraftSummaryRow as Row,
  DraftViewData,
  ProjectView,
} from '../types';
import { CloseIcon } from './CloseIcon';
import { closeOnBackdropClick } from './dialogUtils';
import d from './Dialog.module.css';
import s from './DraftSummary.module.css';
import { isRepairDraft, repairDraftBlock, validRepairLink } from './repairEligibility';
import { RepairSource } from './LinkedRepair';

interface Props {
  draft: DraftViewData;
  project: ProjectView;
  onNavigate?: (href: string) => void;
  onRepair?: (area: 'agents' | 'settings', href?: string) => void;
  disableStart?: boolean;
  allowDefaults?: boolean;
  children?: ReactNode;
}

const gates: Check['gate'][] = [
  'draft',
  'contract',
  'target',
  'identity',
  'policy',
  'checks',
  'developer',
  'reviewer',
  'qa',
  'capacity',
];

const stateLabels = {
  ready: ['已满足', 'Ready'],
  not_required: ['无需', 'Not required'],
  unavailable: ['不可用', 'Unavailable'],
  unknown: ['未知', 'Unknown'],
  missing: ['缺少', 'Missing'],
  approval_required: ['待批准', 'Approval required'],
  busy: ['暂时忙碌', 'Busy'],
} satisfies Record<Check['state'], [string, string]>;

function validCheck(item: Check) {
  return (
    !!item &&
    gates.includes(item.gate) &&
    typeof item.state === 'string' &&
    Object.hasOwn(stateLabels, item.state) &&
    typeof item.code === 'string' &&
    !!item.code &&
    typeof item.text === 'string' &&
    Array.isArray(item.blocks) &&
    item.blocks.every((mode) => mode === 'confirm' || mode === 'defaults')
  );
}

function validRow(row: Row) {
  return (
    !!row &&
    typeof row.field === 'string' &&
    typeof row.ref === 'string' &&
    typeof row.source === 'string' &&
    (row.text === null || typeof row.text === 'string')
  );
}

/** Completeness only. Each start mode also needs its own availability and block check. */
export function hasDraftAssessment(draft: DraftViewData): draft is DraftViewData & DraftAssessment {
  const { startFacts, summary, readiness } = draft;
  return (
    startFacts?.intent === (isRepairDraft(draft) ? 'repair' : 'complete') &&
    startFacts.projectId === draft.task.projectId &&
    typeof startFacts.pushAfterMerge === 'boolean' &&
    (startFacts.targetRef === null || typeof startFacts.targetRef === 'string') &&
    (startFacts.pushRemote === null || typeof startFacts.pushRemote === 'string') &&
    Array.isArray(summary) &&
    summary.length > 0 &&
    summary.every(validRow) &&
    Array.isArray(readiness) &&
    readiness.every(validCheck) &&
    gates.every((gate) => readiness.some((item) => item.gate === gate))
  );
}

/** Shared by the preview and controls. The caller checks local edits and default eligibility. */
export function draftModeAvailable(draft: DraftViewData, mode: DraftStartMode): boolean {
  if (
    !hasDraftAssessment(draft) ||
    (isRepairDraft(draft) && (mode !== 'confirm' || !!repairDraftBlock(draft))) ||
    draft.startAvailability?.[mode]?.available !== true ||
    draft.readiness.some(({ gate, state, blocks }) => {
      if (blocks.includes(mode)) return true;
      if (state === 'ready') return false;
      if (gate === 'capacity' && state === 'busy') return false;
      if ((gate === 'qa' || gate === 'policy') && state === 'not_required') return false;
      // An unanswered routine question can block confirm alone.
      return !(mode === 'defaults' && gate === 'contract' && blocks.includes('confirm'));
    })
  )
    return false;
  if (mode === 'defaults') return true;
  return (
    mode === 'confirm' &&
    !draft.openQuestion &&
    Array.isArray(draft.openQuestions) &&
    draft.openQuestions.every(
      (q) =>
        q?.state === 'answered' ||
        q?.state === 'defaulted' ||
        (q?.state === 'open' && q.blocking === false),
    )
  );
}

const icons = {
  file: 'M5 2h9l5 5v15H5z M14 2v6h5 M9 12h6 M9 16h4',
  lock: 'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
  check: 'M5 12l4 4L19 6',
};
function Mark({ name }: { name: keyof typeof icons }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d={icons[name]} />
    </svg>
  );
}

function Source({ source }: { source?: Row['source'] }) {
  const { tr, locale } = useI18n();
  if (!source || source === 'user') return null;
  const label =
    source === 'unknown'
      ? tr('来源未知', 'Unknown source')
      : source === 'project'
        ? tr('项目设置', 'Project settings')
        : fieldSourceLabel(source, locale);
  return <span className={s.source}>{label}</span>;
}

function Paths({ paths, expected }: { paths: string[]; expected: Row[] }) {
  const { tr } = useI18n();
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button
        type="button"
        className={b.ghostCompact}
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
      >
        {tr('查看路径', 'View paths')}
      </button>
      <dialog
        ref={dialog}
        className={cx(f.surface, d.dialog, s.dialog)}
        aria-labelledby={title}
        onClick={(e) => closeOnBackdropClick(e, () => dialog.current?.close())}
      >
        <div className={s.dialogHead}>
          <h2 id={title} className={d.heading}>
            {tr('本次允许的路径', 'Allowed paths')}
          </h2>
          <button
            type="button"
            className={b.icon}
            aria-label={tr('关闭', 'Close')}
            onClick={() => dialog.current?.close()}
          >
            <CloseIcon />
          </button>
        </div>
        {paths.length ? (
          <ul className={s.list}>
            {paths.map((path) => (
              <li key={path}>
                <Mark name="file" />
                <code>{path}</code>
              </li>
            ))}
          </ul>
        ) : (
          <p>
            {tr(
              '允许的路径未知，尚未设置路径限制。',
              'Allowed paths unknown. No path limit is set.',
            )}
          </p>
        )}
        <h3>{tr('预计文件', 'Expected files')}</h3>
        <p className={s.meta}>
          {tr('仅供估算，不扩大允许的修改范围。', 'Estimates do not extend the allowed scope.')}
        </p>
        {expected.length ? (
          <ul className={s.list}>
            {expected.map((row, index) => (
              <li key={index}>
                <Mark name="file" />
                <div>
                  {row.text || tr('未知', 'Unknown')} <Source source={row.source} />
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p>{tr('未知', 'Unknown')}</p>
        )}
        <div className={s.dialogFoot}>
          <button type="button" className={b.secondary} onClick={() => dialog.current?.close()}>
            {tr('知道了', 'Got it')}
          </button>
        </div>
      </dialog>
    </>
  );
}

function Repair({
  gate,
  project,
  onRepair,
  onNavigate,
}: Pick<Props, 'project' | 'onRepair' | 'onNavigate'> & { gate: Check['gate'] }) {
  const { tr } = useI18n();
  const roles = ['developer', 'reviewer', 'qa'].includes(gate);
  if (!roles && !['target', 'identity', 'policy', 'checks'].includes(gate)) return null;
  const label =
    gate === 'reviewer'
      ? tr('核对审查资格', 'Check reviewer eligibility')
      : roles
        ? tr('查看 Agent 舰队', 'Open agents')
        : tr('前往项目设置', 'Open project settings');
  // Build a project-local destination. A readiness link is never a redirect.
  const params = new URLSearchParams({ project: project.id, view: roles ? 'agents' : 'settings' });
  if (!roles) params.set('section', gate === 'checks' || gate === 'policy' ? gate : 'git');
  const href = '/?' + params;
  if (onRepair)
    return (
      <button
        type="button"
        className={b.secondaryCompact}
        onClick={() => (roles ? onRepair('agents') : onRepair('settings', href))}
      >
        {label}
      </button>
    );
  return (
    <a
      className={cx(b.secondaryCompact, b.link)}
      href={href}
      onClick={
        onNavigate
          ? (event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
              event.preventDefault();
              onNavigate(href);
            }
          : undefined
      }
    >
      {label}
    </a>
  );
}

export function useDraftDestination(draft: DraftViewData) {
  const { tr, locale } = useI18n();
  const unknown = tr('未知', 'Unknown');
  const startFacts =
    draft.startFacts?.projectId === draft.task.projectId ? draft.startFacts : undefined;
  const risk = draft.riskLevel ? riskLevelLabel(draft.riskLevel, locale) : unknown;
  const branch = startFacts?.targetRef || unknown;
  const target =
    !startFacts || typeof startFacts.pushAfterMerge !== 'boolean'
      ? unknown
      : startFacts.pushAfterMerge
        ? tr(
            `${branch} · 合并后推送到 ${startFacts.pushRemote || unknown}`,
            `${branch} · Push to ${startFacts.pushRemote || unknown} after merge`,
          )
        : tr(`${branch} · 仅本地合并`, `${branch} · Local merge only`);
  return { risk, target };
}

export function DraftPreflight({
  draft,
  project,
  onNavigate,
  onRepair,
  disableStart,
  allowDefaults = false,
}: Props) {
  const { risk, target } = useDraftDestination(draft);
  const { tr } = useI18n();
  const names: Record<Check['gate'], string> = {
    draft: tr('起草', 'Draft'),
    contract: tr('契约', 'Contract'),
    target: tr('目标分支', 'Target branch'),
    identity: tr('提交身份', 'Git identity'),
    policy: tr('项目策略', 'Project policy'),
    checks: tr('项目检查', 'Project checks'),
    developer: tr('开发', 'Developer'),
    reviewer: tr('独立审查', 'Independent review'),
    qa: 'QA',
    capacity: tr('容量', 'Capacity'),
  };
  const checks = Array.isArray(draft.readiness) ? draft.readiness.filter(validCheck) : [];
  const complete = project.id === draft.task.projectId && hasDraftAssessment(draft);
  const confirm = draftModeAvailable(draft, 'confirm');
  const canStart =
    complete &&
    !disableStart &&
    (confirm || (allowDefaults && draftModeAvailable(draft, 'defaults')));
  const canQueue =
    canStart && checks.some((item) => item.gate === 'capacity' && item.state === 'busy');
  function verdict() {
    if (!complete) return tr('预检不完整，暂不能启动', 'Incomplete preflight. Start unavailable.');
    if (disableStart) return tr('暂不能按此版本启动', 'This version cannot be started yet.');
    if (!canStart) return tr('目前只能起草', 'Draft only');
    if (canQueue) return tr('当前繁忙，启动后排队', 'At capacity. Work will queue.');
    return confirm
      ? tr('满足启动条件', 'Ready to start')
      : tr('仅满足按默认启动的条件', 'Only the defaults mode is ready');
  }
  const prominent = (item: Check) =>
    ['developer', 'reviewer', 'qa'].includes(item.gate) ||
    item.state !== 'ready' ||
    item.blocks?.length > 0;
  const renderCheck = (item: Check) => {
    const { gate, state, text } = item;
    const alert = state !== 'ready' && state !== 'not_required' && state !== 'busy';
    const label = tr(...stateLabels[state]);
    // A busy slot can coexist with a disqualifying gate. Do not promise queuing in that case.
    const detail = gate === 'capacity' && state === 'busy' && !canStart ? label : text || label;
    const needsLabel = state !== 'ready' && !detail.includes(label);
    return (
      <div key={gate + item.code}>
        <dt>{names[gate]}</dt>
        <dd>
          {gate === 'reviewer' && draft.minReviewerIndependence && (
            <>{draft.minReviewerIndependence} · </>
          )}
          {needsLabel && <>{label} · </>}
          <span>{detail}</span>
          {alert && (
            <div className={s.repair}>
              <Repair gate={gate} project={project} onNavigate={onNavigate} onRepair={onRepair} />
            </div>
          )}
        </dd>
      </div>
    );
  };
  return (
    <aside className={s.preflight} aria-label={tr('启动前核对', 'Before starting')}>
      <h2 className={s.title}>{tr('启动前核对', 'Before starting')}</h2>
      <dl className={s.facts}>
        <div>
          <dt>{tr('项目', 'Project')}</dt>
          <dd>{project.name}</dd>
        </div>
        <div>
          <dt>{tr('风险', 'Risk')}</dt>
          <dd>
            {risk} <Source source={draft.fieldSources?.riskLevel} />
          </dd>
        </div>
        {draft.attemptBudget && (
          <div>
            <dt>{tr('执行预算', 'Attempts')}</dt>
            <dd>
              <AttemptBudget budget={draft.attemptBudget} draft />
            </dd>
          </div>
        )}
        {checks.filter(prominent).map(renderCheck)}
        <div>
          <dt>{tr('交付目标', 'Delivery')}</dt>
          <dd>{target}</dd>
        </div>
      </dl>
      {checks.some((item) => !prominent(item)) && (
        <details className={s.details}>
          <summary>{tr('查看其他预检条件', 'View remaining checks')}</summary>
          <dl className={s.facts}>{checks.filter((item) => !prominent(item)).map(renderCheck)}</dl>
        </details>
      )}
      <div className={canStart ? s.success : s.warning} role="status">
        <strong>{verdict()}</strong>
        <span>
          {canStart
            ? tr(
                '启动后可关闭页面。合并入队仍需你确认。',
                'You can close this page after starting. Joining the merge queue still needs your approval.',
              )
            : tr(
                '可保留草稿，处理后回来重新核对。',
                'Keep the draft and return to check again after resolving the issue.',
              )}
        </span>
        <span>
          {tr(
            '预检不占额度，启动和派工时会复核。',
            'No quota is reserved. Eligibility is checked again at start and dispatch.',
          )}
        </span>
      </div>
    </aside>
  );
}

/** Show the saved contract, never an inferred replacement for its fields. */
export function DraftSummary(props: Props) {
  const { draft, children } = props;
  const { task, fieldSources } = draft;
  const { tr } = useI18n();
  const unknown = tr('未知', 'Unknown');
  const paths = task.scopePaths ?? [];
  const rows = Array.isArray(draft.summary) ? draft.summary.filter(validRow) : [];
  const expected = rows.filter((row) => row.field === 'expectedFiles');
  const excluded = rows.filter((row) => row.field === 'excluded' && row.text);
  const preserved =
    draft.invariants?.filter((item) => item.source === 'user' || item.confirmedBy) ?? [];
  const acceptance = task.acceptance;
  const { risk, target } = useDraftDestination(draft);
  const goal = task.goal.trim() || tr('目标未知', 'Goal unknown');
  const title = task.title?.trim() || goal;
  const link = task.linkedRepair;
  return (
    <div className={s.summary}>
      <h1 className={s.heading}>{title}</h1>
      {title !== goal && <p className={s.goal}>{goal}</p>}
      <Source source={fieldSources?.goal} />
      <div className={s.mobile}>
        {props.project.name} · {risk} · {target} · {tr('独立审查', 'Independent review')}{' '}
        {draft.minReviewerIndependence || unknown}
      </div>
      <div className={s.columns}>
        <div className={s.contract}>
          {link && validRepairLink(link) && (
            <>
              <RepairSource source={link} />
              <section>
                <h2 className={s.title}>{tr('原始失败', 'Original failure')}</h2>
                <p className={s.goal}>{link.failure}</p>
                <h2 className={s.title}>{tr('额外允许修改的文件', 'Additional allowed files')}</h2>
                {link.additionalPaths.length ? (
                  <ul className={s.list}>
                    {link.additionalPaths.map((path) => (
                      <li key={path}>
                        <code>{path}</code>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p>{tr('无，仅限原始差异。', 'None. Only the imported paths are in scope.')}</p>
                )}
                <details className={s.details}>
                  <summary>{tr('来源和修复版本', 'Source and repair versions')}</summary>
                  <dl className={s.facts}>
                    <div>
                      <dt>{tr('原检查', 'Inspection')}</dt>
                      <dd>{link.sourceInspectionId}</dd>
                    </div>
                    <div>
                      <dt>{tr('快照', 'Snapshot')}</dt>
                      <dd>
                        <code>{link.snapshotDigest}</code>
                      </dd>
                    </div>
                    <div>
                      <dt>{tr('报告', 'Report')}</dt>
                      <dd>
                        {link.reportVersion ?? tr('自行提交失败证据', 'User-provided failure')}
                      </dd>
                    </div>
                    <div>
                      <dt>{tr('修复摘要', 'Repair digest')}</dt>
                      <dd>
                        <code>{link.repairDigest}</code>
                      </dd>
                    </div>
                  </dl>
                </details>
              </section>
            </>
          )}
          <section>
            <h2 className={s.title}>
              {link
                ? tr('完整修改范围', 'Full change scope')
                : tr('这次改什么', 'What will change')}
            </h2>
            <ul className={s.list}>
              <li>
                <Mark name="file" />
                <div>
                  <strong>{task.scope || tr('修改范围未知', 'Scope unknown')}</strong>{' '}
                  <Source source={fieldSources?.scope} />
                  <div className={s.meta}>
                    {paths.length
                      ? tr(
                          `仅允许修改匹配 ${paths.length} 条路径的文件`,
                          `Limit changes to files matching the listed paths (${paths.length})`,
                        )
                      : tr(
                          '允许的路径未知，未设置路径限制。',
                          'Allowed paths unknown. No path limit is set.',
                        )}
                  </div>
                </div>
                <Paths paths={paths} expected={expected} />
              </li>
              <li>
                <Mark name="lock" />
                <div>
                  <strong>{tr('保持不变', 'Keep unchanged')}</strong>
                  {!excluded.length && !preserved.length && <div className={s.meta}>{unknown}</div>}
                  {excluded.map((row, i) => (
                    <div className={s.meta} key={i}>
                      {row.text} <Source source={row.source} />
                    </div>
                  ))}
                  {preserved
                    .filter((inv) => !excluded.some((row) => row.text === inv.text))
                    .map((inv) => (
                      <div className={s.meta} key={inv.id}>
                        {inv.text}
                      </div>
                    ))}
                </div>
              </li>
            </ul>
          </section>
          <section>
            <h2 className={s.title}>
              {tr('怎么验收', 'Acceptance criteria')} <Source source={fieldSources?.acceptance} />
            </h2>
            <ul className={s.list}>
              {acceptance.length ? (
                acceptance.map((text, index) => (
                  <li key={index}>
                    <Mark name="check" />
                    <strong>{text || unknown}</strong>
                  </li>
                ))
              ) : (
                <li>{tr('验收行为未知', 'Acceptance criteria unknown')}</li>
              )}
            </ul>
          </section>
          {!!draft.assumptions?.length && (
            <section>
              <h2 className={s.title}>{tr('默认假设', 'Default assumptions')}</h2>
              <ul className={s.list}>
                {draft.assumptions.map((item) => (
                  <li key={item.id}>{item.text || unknown}</li>
                ))}
              </ul>
            </section>
          )}
          {children}
        </div>
        <DraftPreflight {...props} />
      </div>
    </div>
  );
}

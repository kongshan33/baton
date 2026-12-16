import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import { stateLabel } from '../model';
import b from '../styles/button.module.css';
import type { RunningTaskDetail, Task, TaskJournalEntry, TaskStageProgress } from '../types';
import {
  DetailChevron,
  DetailCode,
  DetailIcon,
  DetailSection,
  useTaskDetailState,
  type DetailIconName,
  type DetailTone,
} from './TaskDetail';
import d from './TaskDetail.module.css';
import s from './TaskJournal.module.css';

export type JournalPhase = TaskJournalEntry['phase'];
export type JournalTarget = NonNullable<TaskJournalEntry['target']>;
export type InspectionJournalEntry = Omit<TaskJournalEntry, 'phase' | 'specVersion'> & {
  phase: 'INSPECTION';
};

export type DraftJournalEntry = Omit<TaskJournalEntry, 'phase' | 'specVersion'> & {
  phase: 'DRAFT';
  specVersion?: number;
};

type Entry = Omit<TaskJournalEntry, 'phase' | 'specVersion'> & {
  phase: JournalPhase | 'INSPECTION' | 'LEGACY';
  specVersion?: number;
};
type JournalDetail = Partial<
  Pick<RunningTaskDetail, 'routingDecisions' | 'activity' | 'authorTests' | 'candidates'>
> & {
  task?: Pick<
    Task,
    'id' | 'status' | 'phase' | 'specVersion' | 'riskLevel' | 'statusChangedAt' | 'stopRequested'
  >;
  progress?: TaskStageProgress;
  journal?: TaskJournalEntry[] | InspectionJournalEntry[] | DraftJournalEntry[];
};
type Props = {
  detail?: JournalDetail;
  stopped?: boolean;
  onOpenHistory?: (phase?: JournalPhase) => void;
};
type JournalProps = Props & {
  full?: boolean;
  phase?: JournalPhase;
  onTarget?: (target: JournalTarget) => void;
};
type Translate = ReturnType<typeof useI18n>['tr'];

const phaseNames: Record<Entry['phase'], [string, string]> = {
  DRAFT: ['起草与授权', 'Draft and authorization'],
  QUEUE: ['排队', 'Queue'],
  PLAN: ['整理任务', 'Planning'],
  AUTHOR_TESTS: ['编写验收测试', 'Acceptance tests'],
  BASELINE: ['基线检查', 'Baseline checks'],
  IMPLEMENT: ['开发', 'Development'],
  VERIFY: ['改动检查', 'Change checks'],
  REVIEW: ['独立审查', 'Independent review'],
  REPAIR: ['修复', 'Repair'],
  FINALIZE: ['最终核对', 'Final checks'],
  ACCEPTANCE: ['人工验收', 'Manual acceptance'],
  DELIVERY: ['合并与推送', 'Merge and push'],
  INSPECTION: ['只读检查', 'Read-only inspection'],
  LEGACY: ['任务记录', 'Task history'],
};

const sources: Record<Entry['source'], [string, string, DetailIconName]> = {
  system: ['系统记录', 'System event', 'receipt'],
  decision: ['用户决定', 'User decision', 'person'],
  execution: ['执行记录', 'Execution', 'agent'],
  tool: ['工具记录', 'Tool activity', 'terminal'],
  check: ['检查记录', 'Check', 'test'],
  review: ['审查记录', 'Review', 'eye'],
  checkpoint: ['检查点', 'Checkpoint', 'commit'],
  delivery: ['交付记录', 'Delivery', 'git'],
};

const tones: Record<Entry['tone'], DetailTone> = {
  neutral: 'sub',
  info: 'info',
  ok: 'ok',
  warn: 'warn',
  danger: 'bad',
};

export function formatTaskTime(at: number, seconds = false): string {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return '—';
  return date.toTimeString().slice(0, seconds ? 8 : 5);
}

export function formatTaskDuration(ms: number, locale = 'zh-CN'): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return locale === 'zh-CN' ? `${totalSec} 秒` : `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) {
    return locale === 'zh-CN'
      ? secs
        ? `${mins} 分 ${secs} 秒`
        : `${mins} 分钟`
      : secs
        ? `${mins}m ${secs}s`
        : `${mins}m`;
  }
  const hrs = Math.floor(mins / 60);
  const rem = mins % 60;
  return locale === 'zh-CN'
    ? rem
      ? `${hrs} 小时 ${rem} 分`
      : `${hrs} 小时`
    : rem
      ? `${hrs}h ${rem}m`
      : `${hrs}h`;
}

function currentIcon(detail: JournalDetail, stopped?: boolean): DetailIconName {
  const task = detail.task;
  if (task?.status === 'FAILED' || detail.progress?.failure) return 'bad';
  if (task?.status === 'CANCELLED') return 'stop';
  if (task?.status === 'DONE' && !stopped && !task.stopRequested) return 'ok';
  if (task?.status === 'PAUSED') return 'pause';
  if (task?.status === 'WAITING_INPUT' && !task.stopRequested) return 'warn';
  if (stopped || task?.stopRequested) return 'wait';
  switch (task?.status) {
    case 'RUNNING':
      return 'run';
    case 'DRAFT':
      return 'doc';
    default:
      return 'wait';
  }
}

export function TaskSteps({ detail, onOpenHistory, stopped }: Props) {
  const { tr } = useI18n();
  const task = detail?.task;
  if (!detail || !task) return null;

  const active = detail.progress?.phase ?? task.phase;
  const recorded = new Set(entriesFor(detail, tr).map((item) => item.phase));
  const qa = detail.authorTests;
  const steps: Array<[JournalPhase, string]> = [['PLAN', tr('整理', 'Plan')]];
  if (
    active === 'AUTHOR_TESTS' ||
    task.riskLevel === 'high' ||
    qa?.enabled ||
    recorded.has('AUTHOR_TESTS')
  ) {
    steps.push([
      'AUTHOR_TESTS',
      detail.journal ? tr('编写测试', 'Tests') : tr('先红测试', 'Red tests'),
    ]);
  }
  if (active === 'BASELINE') steps.push(['BASELINE', tr('基线', 'Baseline')]);
  steps.push(
    ['IMPLEMENT', tr('开发', 'Develop')],
    ['VERIFY', tr('检查', 'Verify')],
    ['REVIEW', tr('独立审查', 'Review')],
  );
  if (active === 'REPAIR') steps.push(['REPAIR', tr('修复', 'Repair')]);
  steps.push(['FINALIZE', tr('最终核对', 'Finalize')]);
  const complete = task.status === 'DONE' && !stopped && !task.stopRequested;
  const index =
    complete || active === 'ACCEPTANCE' || active === 'DELIVERY'
      ? steps.length
      : task.status === 'QUEUED' || task.status === 'DRAFT'
        ? -1
        : steps.findIndex(([phase]) => phase === active);
  const icon = currentIcon(detail, stopped);
  const qaNote =
    qa?.status === 'red_verified'
      ? tr('初始必红已校验', 'Initial red verified')
      : qa?.status === 'locked'
        ? tr('验收测试已锁定', 'Acceptance tests locked')
        : null;

  return (
    <>
      <div className={s.flow} role="list" aria-label={tr('阶段进度条', 'Phase progress')}>
        {steps.map(([phase, label], i) => {
          const here = i === index;
          const past = i < index;
          const review = phase === 'REVIEW' && active === 'REPAIR';
          const name = here ? icon : review ? 'warn' : past ? 'check' : 'dot';
          const stepTone: DetailTone | undefined = here
            ? icon === 'bad'
              ? 'bad'
              : icon === 'warn'
                ? 'warn'
                : icon === 'ok'
                  ? 'ok'
                  : icon === 'run'
                    ? 'info'
                    : 'sub'
            : review
              ? 'warn'
              : past
                ? 'ok'
                : undefined;
          const content = (
            <>
              <DetailIcon name={name} size={14} tone={stepTone} />
              <span>{label}</span>
            </>
          );
          return (
            <Fragment key={phase}>
              {i > 0 && (
                <span
                  aria-hidden="true"
                  className={cx(
                    s.connector,
                    i <= index && s.past,
                    here && icon === 'run' && s.moving,
                  )}
                />
              )}
              <div
                role="listitem"
                data-phase={phase}
                data-done={past && !review ? 'true' : undefined}
                aria-current={here ? 'step' : undefined}
                className={s.stage}
                title={phase === 'AUTHOR_TESTS' ? (qaNote ?? undefined) : undefined}
              >
                {recorded.has(phase) && onOpenHistory ? (
                  <button
                    type="button"
                    className={s.step}
                    onClick={() => onOpenHistory(phase)}
                    aria-label={tr(`查看${label}阶段记录`, `View ${label} history`)}
                    title={tr(`查看${label}阶段记录`, `View ${label} history`)}
                  >
                    {content}
                  </button>
                ) : (
                  <span className={s.step}>{content}</span>
                )}
              </div>
            </Fragment>
          );
        })}
      </div>
      {!detail.journal && qaNote && <small className={d.small}>{qaNote}</small>}
    </>
  );
}

// Older servers don't provide phase or contract bindings for activity strings.
function legacyEntries(detail: JournalDetail, tr: Translate): Entry[] {
  const base = { actor: 'Baton', source: 'system', phase: 'LEGACY', tone: 'neutral' } as const;
  if (detail.activity?.length) {
    return detail.activity.map(({ at, label }) => ({ ...base, at, label, id: `${at}-${label}` }));
  }
  const entries: Entry[] = [];
  for (const { id, chosen, createdAt, phase } of detail.routingDecisions ?? []) {
    if (chosen && createdAt != null)
      entries.push({
        ...base,
        id,
        at: createdAt,
        target: 'routing',
        phase: Object.hasOwn(phaseNames, phase) ? (phase as JournalPhase) : 'LEGACY',
        label: tr(`已选用 ${chosen}`, `${chosen} selected`),
      });
  }
  const candidate = detail.candidates?.findLast(
    (item) =>
      item.purpose !== 'baseline' &&
      item.kind !== 'replay' &&
      item.specVersion === detail.task?.specVersion &&
      item.createdAt != null,
  );
  if (candidate?.createdAt != null)
    entries.push({
      ...base,
      id: candidate.id,
      candidateId: candidate.id,
      specVersion: candidate.specVersion,
      at: candidate.createdAt,
      label: tr('已保存本轮改动', 'Changes saved for this round'),
    });
  const { task } = detail;
  if (task?.statusChangedAt != null) {
    const status =
      task.status === 'FAILED'
        ? tr('已失败', 'Failed')
        : task.status === 'CANCELLED'
          ? tr('已取消', 'Cancelled')
          : task.status === 'DONE'
            ? tr('已通过门禁', 'Gate passed')
            : stateLabel(task.status);
    entries.push({
      ...base,
      id: `status-${task.statusChangedAt}`,
      at: task.statusChangedAt,
      specVersion: task.specVersion,
      label: tr(`任务状态更新为${status}`, `Task status changed to ${status}`),
    });
  }
  return entries;
}

function entriesFor(detail: JournalDetail | undefined, tr: Translate): Entry[] {
  if (!detail) return [];
  return (detail.journal ?? legacyEntries(detail, tr)).filter(
    (item) => Number.isFinite(item.at) && Number.isFinite(new Date(item.at).getTime()),
  );
}

type Line = { entry: Entry; events: Entry[]; day: string };

// Keep the original receipts. Never combine a failure with successful checks,
// a new candidate with an old one, or actions spanning two local dates.
function linesFor(entries: Entry[], locale: string) {
  const lines: Line[] = [];
  const calendar = new Intl.DateTimeFormat(locale, { month: 'long', day: 'numeric' });
  const year = new Date().getFullYear();
  for (const entry of entries) {
    const date = new Date(entry.at);
    const day =
      date.getFullYear() === year ? calendar.format(date) : date.toLocaleDateString(locale);
    const last = lines.at(-1);
    const prev = last?.entry;
    if (
      last &&
      prev &&
      last.day === day &&
      prev.at - entry.at <= 90_000 &&
      (entry.source === 'tool' || entry.source === 'check') &&
      entry.tone !== 'danger' &&
      entry.tone !== 'warn' &&
      entry.source === prev.source &&
      entry.actor === prev.actor &&
      entry.tone === prev.tone &&
      entry.phase === prev.phase &&
      entry.target === prev.target &&
      entry.candidateId === prev.candidateId &&
      entry.specVersion === prev.specVersion
    ) {
      last.events.push(entry);
    } else {
      lines.push({ entry, day, events: [entry] });
    }
  }
  return lines;
}

function caption({ entry, events }: Line, tr: Translate) {
  if (events.length === 1) return entry.label;
  const count = events.length;
  return entry.source === 'check'
    ? tr(`${count} 条检查记录 · ${entry.label}`, `${count} check records · ${entry.label}`)
    : tr(`${count} 次工具操作 · ${entry.label}`, `${count} tool calls · ${entry.label}`);
}

function Time({ at, seconds = false }: { at: number; seconds?: boolean }) {
  const date = new Date(at);
  return (
    <time dateTime={date.toISOString()} title={date.toLocaleString()}>
      {formatTaskTime(at, seconds)}
    </time>
  );
}

function Stream({
  lines,
  onTarget,
  remember,
}: {
  lines: Line[];
  onTarget?: JournalProps['onTarget'];
  remember?: boolean;
}) {
  const { tr } = useI18n();
  const memory = useTaskDetailState();
  return (
    <div className={s.stream}>
      {lines.map((line) => {
        const { entry, events } = line;
        const { source, tone, target } = entry;
        const [zh, en, glyph] = sources[source];
        const icon =
          tone === 'warn'
            ? 'warn'
            : tone === 'danger'
              ? 'bad'
              : tone === 'ok' && source === 'check'
                ? 'ok'
                : glyph;
        const info =
          target === 'contract' ||
          target === 'routing' ||
          target === 'workspace' ||
          target === 'checkpoints';
        const hasRichBody = events.length > 1 || !!entry.details?.length || !!target;
        const hasAnyBody =
          hasRichBody ||
          !!entry.candidateId ||
          entry.specVersion != null ||
          entry.phase === 'INSPECTION' ||
          entry.phase === 'LEGACY';
        const head = (
          <>
            <span className={s.glyph}>
              <DetailIcon name={icon} tone={tones[tone]} size={16} />
            </span>
            <span className={s.actor}>
              <b>{entry.actor}</b>
              <span>{tr(zh, en)}</span>
              <Time at={entry.at} />
            </span>
            {hasAnyBody ? (
              <span className={cx(!hasRichBody && s.chevQuiet)}>
                <DetailChevron />
              </span>
            ) : (
              <span aria-hidden="true" />
            )}
            <span className={s.caption}>{caption(line, tr)}</span>
          </>
        );
        if (!hasAnyBody) {
          return (
            <div className={cx(s.item, s.leaf)} key={entry.id}>
              <div className={s.leafHead}>{head}</div>
            </div>
          );
        }
        return (
          <details
            className={s.item}
            key={entry.id}
            open={remember && memory?.journalOpen.has(entry.id) ? true : undefined}
            onToggle={
              remember && memory
                ? (event) => {
                    if (event.currentTarget.open) memory.journalOpen.add(entry.id);
                    else memory.journalOpen.delete(entry.id);
                  }
                : undefined
            }
          >
            <summary className={d.summary}>{head}</summary>
            <div className={s.body}>
              {events.length > 1 ? (
                <div className={s.mini}>
                  {events.map((event) => (
                    <div key={event.id} className={s.log}>
                      <Time at={event.at} seconds />
                      <DetailIcon name={glyph} size={14} />
                      <div>
                        {event.label}
                        {event.details?.map((text, i) => (
                          <p key={i}>{text}</p>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                entry.details?.map((text, i) => <p key={i}>{text}</p>)
              )}
              <div className={s.facts}>
                <span className={s.stamp}>
                  <DetailIcon name="wait" size={14} />
                  <Time at={entry.at} seconds />
                </span>
                {entry.phase !== 'LEGACY' && (
                  <DetailCode>{tr(...phaseNames[entry.phase])}</DetailCode>
                )}
                {entry.phase === 'INSPECTION'
                  ? tr('只读', 'Read only')
                  : entry.specVersion != null && (
                      <DetailCode>
                        {tr(`契约 v${entry.specVersion}`, `Contract v${entry.specVersion}`)}
                      </DetailCode>
                    )}
                {entry.candidateId && <DetailCode>{entry.candidateId}</DetailCode>}
              </div>
              {target && onTarget && (
                <button type="button" className={d.link} onClick={() => onTarget(target)}>
                  {info
                    ? tr('查看任务记录', 'View task record')
                    : tr('核对依据', 'Inspect evidence')}
                  <DetailIcon name="next" size={13} />
                </button>
              )}
            </div>
          </details>
        );
      })}
    </div>
  );
}

function byDayAndPhase(lines: Line[]) {
  const days = new Map<string, Map<Entry['phase'], Line[]>>();
  for (const line of lines) {
    const day = days.get(line.day) ?? new Map<Entry['phase'], Line[]>();
    const rows = day.get(line.entry.phase) ?? [];
    rows.push(line);
    day.set(line.entry.phase, rows);
    days.set(line.day, day);
  }
  return days;
}

function History({
  lines,
  detail,
  stopped,
  phase,
  onTarget,
  updates,
}: JournalProps & { lines: Line[]; updates: ReactNode }) {
  const { tr } = useI18n();
  const memory = useTaskDetailState();
  const selected = useRef<HTMLElement>(null);
  const first = lines.find((row) => row.entry.phase === phase) ?? lines[0];
  const active = detail?.progress?.phase ?? detail?.task?.phase;
  useEffect(() => {
    if (phase) {
      selected.current?.focus({ preventScroll: true });
      selected.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [phase]);
  return Array.from(byDayAndPhase(lines), ([day, groups]) => (
    <DetailSection
      key={day}
      action={day === lines[0].day ? updates : null}
      title={
        <>
          {day}
          <small className={d.small}>{tr('本地时间', 'Local time')}</small>
        </>
      }
    >
      {Array.from(groups, ([key, rows]) => {
        const newest = rows[0].entry;
        const last = rows[rows.length - 1].events;
        const start = last[last.length - 1].at;
        const current = detail && rows[0] === lines[0] && active === key;
        let icon: DetailIconName = current ? currentIcon(detail, stopped) : 'receipt';
        if (key === 'DELIVERY') icon = newest.tone === 'ok' ? 'ok' : 'git';
        if (newest.tone === 'warn') icon = 'warn';
        if (newest.tone === 'danger') icon = 'bad';
        const tone =
          icon === 'run'
            ? 'info'
            : icon === 'warn' || icon === 'bad' || icon === 'ok'
              ? icon
              : 'sub';
        const groupKey = `${day}:${key}`;
        const open = phase
          ? first === rows[0]
          : (memory?.journalGroups.get(groupKey) ?? first === rows[0]);
        return (
          <details
            key={key}
            className={s.group}
            data-phase={key}
            open={open}
            onToggle={
              memory
                ? (event) => {
                    memory.journalGroups.set(groupKey, event.currentTarget.open);
                  }
                : undefined
            }
          >
            <summary className={d.summary} ref={first === rows[0] ? selected : null}>
              <DetailIcon name={icon} size={current ? 17 : 16} tone={tone} />
              <span className={s.grow}>
                <span className={s.title}>
                  <b>{tr(...phaseNames[key])}</b>
                  <span className={s.count}>
                    {tr(
                      `${rows.length} 条`,
                      rows.length === 1 ? '1 entry' : `${rows.length} entries`,
                    )}
                  </span>
                </span>
                <small className={s.preview}>{caption(rows[0], tr)}</small>
              </span>
              <span className={s.range}>
                <Time at={start} />
                {formatTaskTime(start) !== formatTaskTime(newest.at) && (
                  <>
                    {' '}
                    – <Time at={newest.at} />
                  </>
                )}
              </span>
              <DetailChevron />
            </summary>
            <Stream lines={rows} onTarget={onTarget} remember />
          </details>
        );
      })}
    </DetailSection>
  ));
}

type JournalFilter = 'all' | 'issues' | 'decisions';

function JournalFeed({ entries, ...props }: JournalProps & { entries: Entry[] }) {
  const { full, onOpenHistory, onTarget } = props;
  const { tr, locale } = useI18n();
  const memory = useTaskDetailState();
  // Pin only the scroll position in the feed, not old receipts or permissions.
  const [anchor, setAnchor] = useState(full ? entries[0]?.id : undefined);
  const [filter, setFilterState] = useState<JournalFilter>(() =>
    full && memory ? memory.journalFilter : 'all',
  );
  function setFilter(next: JournalFilter) {
    setFilterState(next);
    if (full && memory) memory.journalFilter = next;
  }
  const pending = anchor
    ? Math.max(
        0,
        entries.findIndex((item) => item.id === anchor),
      )
    : 0;
  const visibleEntries = entries.slice(pending);
  const issueCount = visibleEntries.filter(
    (item) => item.tone === 'warn' || item.tone === 'danger',
  ).length;
  const decisionCount = visibleEntries.filter((item) => item.source === 'decision').length;
  const filteredEntries =
    !full || filter === 'all'
      ? visibleEntries
      : filter === 'issues'
        ? visibleEntries.filter((item) => item.tone === 'warn' || item.tone === 'danger')
        : visibleEntries.filter((item) => item.source === 'decision');
  const lines = linesFor(filteredEntries, locale);
  const latest = useRef<HTMLDivElement>(null);
  const updates = pending > 0 && (
    <button
      className={s.updatePill}
      type="button"
      onClick={() => {
        setAnchor(entries[0].id);
        requestAnimationFrame(() => {
          const item = latest.current?.querySelector('details');
          if (full && item) item.open = true;
          item?.querySelector('summary')?.focus();
        });
      }}
    >
      <span className={s.updateDot} aria-hidden="true" />
      {tr(`查看 ${pending} 条新进展`, `Show ${pending} new update${pending === 1 ? '' : 's'}`)}
      <DetailIcon name="next" size={13} />
    </button>
  );
  if (full) {
    const showFilters = visibleEntries.length > 1 && (issueCount > 0 || decisionCount > 0);
    return (
      <div ref={latest}>
        {showFilters && (
          <div
            className={s.filters}
            role="group"
            aria-label={tr('筛选执行记录', 'Filter activity')}
          >
            <button
              type="button"
              className={b.filter}
              aria-pressed={filter === 'all'}
              onClick={() => setFilter('all')}
            >
              {tr(`全部 (${visibleEntries.length})`, `All (${visibleEntries.length})`)}
            </button>
            {issueCount > 0 && (
              <button
                type="button"
                className={b.filter}
                aria-pressed={filter === 'issues'}
                onClick={() => setFilter('issues')}
              >
                {tr(`异常与警告 (${issueCount})`, `Warnings & failures (${issueCount})`)}
              </button>
            )}
            {decisionCount > 0 && (
              <button
                type="button"
                className={b.filter}
                aria-pressed={filter === 'decisions'}
                onClick={() => setFilter('decisions')}
              >
                {tr(`用户决定 (${decisionCount})`, `Decisions (${decisionCount})`)}
              </button>
            )}
          </div>
        )}
        {lines.length ? (
          <History lines={lines} updates={updates} {...props} />
        ) : (
          <DetailSection title={tr('执行记录', 'Activity')} action={updates}>
            <p className={d.muted}>{tr('当前筛选下无匹配记录。', 'No matching entries.')}</p>
          </DetailSection>
        )}
      </div>
    );
  }

  const all = lines.length > 3 && onOpenHistory && (
    <button type="button" className={d.link} onClick={() => onOpenHistory()}>
      {tr('全部记录', 'All activity')}
      <DetailIcon name="next" size={13} />
    </button>
  );
  function pin() {
    if (!anchor) setAnchor(entries[0].id);
  }
  return (
    <DetailSection
      title={tr('最新进展', 'Latest progress')}
      action={
        <>
          {updates}
          {all}
        </>
      }
    >
      <div
        ref={latest}
        className={s.recent}
        onFocusCapture={pin}
        onClickCapture={(event) => {
          if (event.target instanceof Element && event.target.closest('summary')) pin();
        }}
        onBlur={(event) => {
          if (
            !pending &&
            !event.currentTarget.contains(event.relatedTarget) &&
            !event.currentTarget.querySelector('details[open]')
          )
            setAnchor(undefined);
        }}
      >
        <Stream lines={lines.slice(0, 3)} onTarget={onTarget} />
      </div>
    </DetailSection>
  );
}

export function TaskJournal(props: JournalProps) {
  const { tr, locale } = useI18n();
  const { detail, phase, full } = props;
  const entries = entriesFor(detail, tr).sort((a, b) => b.at - a.at);
  if (!entries.length) {
    return (
      <DetailSection title={full ? tr('执行记录', 'Activity') : tr('最新进展', 'Latest progress')}>
        <p className={d.muted}>{tr('暂无执行记录。', 'No activity recorded yet.')}</p>
      </DetailSection>
    );
  }
  return (
    <JournalFeed
      key={JSON.stringify([detail?.task?.id, detail?.task?.specVersion, full, phase, locale])}
      entries={entries}
      {...props}
    />
  );
}

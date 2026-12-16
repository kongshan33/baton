import { useEffect, useMemo, useRef, useState } from 'react';
import { cx } from '../cx';
import { useArrivals, noticeId } from '../hooks/useArrivals';
import { useTodayProjection } from '../hooks/useTodayProjection';
import { useI18n } from '../i18n';
import type {
  NeedsYouItem,
  ProjectView,
  TodayMenuCounts,
  TodayProjection,
  TodayResult,
  TodaySection,
} from '../types';
import { NeedsItems } from './NeedsItems';
import { CheckCircleIcon, ChevronRightIcon, DocumentIcon, WarningOutlineIcon } from './StatusIcons';
import s from './NoticePanel.module.css';
import b from '../styles/button.module.css';

interface ProjectList {
  projection?: TodayProjection;
  loading: TodaySection | null;
  onMore: (section: TodaySection) => void;
}
export interface NoticeData {
  items: NeedsYouItem[] | null;
  allProjects: boolean;
  error: string | null;
  account?: TodayMenuCounts;
  current: ProjectList;
  projects: ProjectView[];
  scope: string;
}
interface Props {
  data: NoticeData;
  currentProjectId: string;
  onOpen: (item: NeedsYouItem, href: string) => void;
  onResult: (item: TodayResult) => void;
  onClose: (restoreFocus: boolean) => void;
  anchor: HTMLElement | null;
}

function CloseIcon() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="m5.5 5.5 9 9m0-9-9 9" />
    </svg>
  );
}

function EmptyBellIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="m8.75 12.25 2.25 2.25 4.5-5" />
    </svg>
  );
}

type ResultsProps = { name: string; onResult: Props['onResult'] };
function Results({ name, list, onResult }: ResultsProps & { list: ProjectList }) {
  const { tr } = useI18n();
  const page = list.projection?.sections.acceptance;
  if (!page)
    return (
      <p className={s.loadingRow}>
        {name} · {tr('正在核对结果…', 'Checking results…')}
      </p>
    );
  return (
    <div className={s.resultList}>
      {page.items.map((row) => (
        <button type="button" className={s.result} key={row.key} onClick={() => onResult(row)}>
          <span className={s.resultIcon} aria-hidden="true">
            {row.kind === 'inspection' ? (
              <DocumentIcon />
            ) : row.invalidReason ? (
              <WarningOutlineIcon />
            ) : (
              <CheckCircleIcon />
            )}
          </span>
          <span className={s.resultMain}>
            <strong className={s.resultTitle}>
              <span className={s.resultProject}>{name}</span>
              <span className={s.sep} aria-hidden="true">
                ·
              </span>
              <span>{row.title}</span>
            </strong>
            <small className={s.resultSub}>
              {row.kind === 'inspection'
                ? tr('检查报告 · 只读', 'Read-only inspection report')
                : row.invalidReason || tr('候选结果', 'Candidate')}{' '}
              · {row.summary}
            </small>
          </span>
          <span className={s.resultAction}>
            <span>
              {row.kind === 'inspection' || row.invalidReason
                ? tr('查看', 'View')
                : tr('验收', 'Review')}
            </span>
            <ChevronRightIcon />
          </span>
        </button>
      ))}
      {page.nextCursor && (
        <button
          type="button"
          className={cx(b.ghostCompact, s.moreBtn)}
          disabled={!!list.loading}
          onClick={() => list.onMore('acceptance')}
        >
          {tr('加载更多', 'Load more')} · {name}
        </button>
      )}
    </div>
  );
}

// Read acceptance only for visible projects with pending results, while the panel is open.
function OtherResults({
  projectId,
  scope,
  ...props
}: ResultsProps & { projectId: string; scope: string }) {
  const { tr } = useI18n();
  const list = useTodayProjection(projectId, scope, true);
  if (list.today.error || (list.today.isSuccess && !list.projection))
    return (
      <p role="status" className={s.error}>
        {tr('此项目的验收结果暂时不可用。', 'Reviews for this project are unavailable.')}
      </p>
    );
  return <Results {...props} list={list} />;
}

export function NoticePanel({ data, currentProjectId, onOpen, onResult, onClose, anchor }: Props) {
  const { tr } = useI18n();
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [filter, setFilter] = useState('');
  useEffect(() => {
    panel.current?.querySelector<HTMLElement>('select, a, button')?.focus({ preventScroll: true });
    const key = (e: KeyboardEvent) => e.key === 'Escape' && close.current(true);
    const click = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!panel.current?.contains(target) && !anchor?.contains(target)) close.current(false);
    };
    document.addEventListener('keydown', key);
    document.addEventListener('mousedown', click);
    return () => {
      document.removeEventListener('keydown', key);
      document.removeEventListener('mousedown', click);
    };
  }, [anchor]);
  const { account, current, projects } = data;
  const selected = data.allProjects ? filter : currentProjectId;
  const foreign = !!selected && selected !== currentProjectId;
  const target = foreign ? account?.projects.find((p) => p.projectId === selected) : undefined;
  const filtered = useTodayProjection(
    selected,
    JSON.stringify([data.scope, target?.snapshotId]),
    true,
    !!target,
  );
  const items = useMemo(
    () =>
      foreign && !filtered.projection
        ? null
        : selected
          ? (data.items?.filter((item) => item.projectId === selected) ?? null)
          : data.items,
    [data.items, selected, foreign, filtered.projection],
  );
  const added = useArrivals(data.items, noticeId);
  const counts =
    selected === currentProjectId
      ? current.projection?.counts
      : selected
        ? filtered.projection?.counts
        : account;
  const scoped = !selected ? account?.projects : undefined;
  const projected = !!(account || current.projection);
  const unknown = items === null || (projected && !counts);
  const decisions = counts?.decisions ?? (projected ? tr('未知', 'Unknown') : items?.length);
  const acceptance = counts?.acceptance;
  const decisionCount = typeof decisions === 'number' ? decisions : 0;
  const hasFooter = projected || !data.allProjects;
  const isEmpty = projected && !unknown && !items?.length && !decisions && acceptance === 0;
  return (
    <div
      ref={panel}
      className={s.panel}
      data-projected={projected}
      role="dialog"
      aria-labelledby="notice-title"
    >
      <div className={s.head}>
        <b id="notice-title" className={s.title}>
          {tr('通知', 'Notifications')}
        </b>
        <div className={s.headControls}>
          {data.allProjects && projected ? (
            <span className={s.selectWrap}>
              <select
                className={s.select}
                value={selected}
                onChange={(e) => setFilter(e.target.value)}
                aria-label={tr('筛选通知项目', 'Filter notifications by project')}
              >
                <option value="">{tr('全部项目', 'All projects')}</option>
                {projects
                  .filter(
                    (p) =>
                      p.id === currentProjectId ||
                      account?.projects.some((entry) => entry.projectId === p.id),
                  )
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
              <svg
                className={s.selectChevron}
                width="12"
                height="12"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m6 8 4 4 4-4" />
              </svg>
            </span>
          ) : (
            <span className={s.scope}>
              {data.allProjects
                ? tr('全部项目', 'All projects')
                : tr('当前项目', 'Current project')}
            </span>
          )}
          <button
            type="button"
            className={s.closeBtn}
            aria-label={tr('关闭通知', 'Close notifications')}
            onClick={() => onClose(true)}
          >
            <CloseIcon />
          </button>
        </div>
      </div>
      {data.error && (
        <div className={s.errorWrap}>
          <p className={s.error} role="alert">
            {data.error}
          </p>
        </div>
      )}
      {unknown && (
        <div className={s.empty}>
          <p className={s.emptyText}>
            {tr('待决定和待验收数量未知。', 'Decision and review counts unavailable.')}
          </p>
        </div>
      )}
      {items && (
        <div className={s.body}>
          {(projected || items.length > 0) && (
            <section className={s.section}>
              <h2 className={s.group}>
                <span>
                  {projected ? tr('需要你决定', 'Needs your decision') : tr('需要你', 'Needs You')}
                </span>{' '}
                <span className={cx(s.count, decisionCount > 0 && s.countWarn)}>{decisions}</span>
              </h2>
              <NeedsItems
                items={items}
                added={added}
                currentProjectId={currentProjectId}
                onOpen={onOpen}
              />
            </section>
          )}
          {projected && (
            <section className={s.section}>
              <h2 className={s.group}>
                <span>{tr('等你验收', 'Ready for review')}</span>{' '}
                <span className={s.count}>{acceptance ?? tr('未知', 'Unknown')}</span>
              </h2>
              {(!selected || selected === currentProjectId) && current.projection && (
                <Results
                  list={current}
                  name={projects.find((p) => p.id === currentProjectId)?.name ?? currentProjectId}
                  onResult={onResult}
                />
              )}
              {foreign && filtered.projection && (
                <Results
                  list={filtered}
                  name={projects.find((p) => p.id === selected)?.name ?? selected}
                  onResult={onResult}
                />
              )}
              {scoped?.map(({ projectId, counts, snapshotId }) => {
                const project = projects.find((p) => p.id === projectId);
                if (!project || projectId === currentProjectId || !counts.acceptance) return null;
                return (
                  <OtherResults
                    key={JSON.stringify([projectId, snapshotId])}
                    scope={JSON.stringify([data.scope, snapshotId])}
                    name={project.name}
                    projectId={projectId}
                    onResult={onResult}
                  />
                );
              })}
            </section>
          )}
          {!projected && (
            <p className={s.hint}>{tr('待验收数量未知。', 'Review count unavailable.')}</p>
          )}
          {isEmpty && (
            <div className={s.empty}>
              <span className={s.emptyIcon} aria-hidden="true">
                <EmptyBellIcon />
              </span>
              <p className={s.emptyText}>
                {tr('没有待处理的通知。', 'No notifications need attention.')}
              </p>
            </div>
          )}
        </div>
      )}
      {hasFooter && (
        <div className={s.foot}>
          {projected && (
            <p className={s.footLine}>
              {tr(
                '按事项统计。处理后，项目首页会同步更新。',
                'Counted by item. Project pages update after each decision.',
              )}
            </p>
          )}
          {!data.allProjects && (
            <p className={s.footLine}>
              {tr(
                '查看跨项目通知需全部项目权限。',
                'Viewing all notifications requires access to every project.',
              )}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

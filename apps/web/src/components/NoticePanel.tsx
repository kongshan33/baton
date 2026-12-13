import { useEffect, useMemo, useRef, useState } from 'react';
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

type ResultsProps = { name: string; onResult: Props['onResult'] };
function Results({ name, list, onResult }: ResultsProps & { list: ProjectList }) {
  const { tr } = useI18n();
  const page = list.projection?.sections.acceptance;
  if (!page)
    return (
      <p className={s.group}>
        {name} · {tr('正在核对结果…', 'Checking results…')}
      </p>
    );
  return (
    <>
      {page.items.map((row) => (
        <button type="button" className={s.result} key={row.key} onClick={() => onResult(row)}>
          <span>
            <strong>
              {name} · {row.title}
            </strong>
            <small>
              {row.kind === 'inspection'
                ? tr('检查报告 · 只读', 'Read-only inspection report')
                : row.invalidReason || tr('候选结果', 'Candidate')}{' '}
              · {row.summary}
            </small>
          </span>
          <span>
            {row.kind === 'inspection' || row.invalidReason
              ? tr('查看', 'View')
              : tr('验收', 'Review')}{' '}
            ›
          </span>
        </button>
      ))}
      {page.nextCursor && (
        <button
          type="button"
          className={b.ghostCompact}
          disabled={!!list.loading}
          onClick={() => list.onMore('acceptance')}
        >
          {tr('加载更多', 'Load more')} · {name}
        </button>
      )}
    </>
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
  return (
    <div
      ref={panel}
      className={s.panel}
      data-projected={projected}
      role="dialog"
      aria-labelledby="notice-title"
    >
      <div className={s.head}>
        <b id="notice-title">{tr('通知', 'Notifications')}</b>
        {data.allProjects && projected ? (
          <select
            className={s.scope}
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
        ) : (
          <span className={s.scope}>
            {data.allProjects ? tr('全部项目', 'All projects') : tr('当前项目', 'Current project')}
          </span>
        )}
      </div>
      {data.error && <p className={s.error}>{data.error}</p>}
      {unknown && (
        <p className={s.empty}>
          {tr('待决定和待验收数量未知。', 'Decision and review counts unavailable.')}
        </p>
      )}
      {items && (
        <div className={s.body}>
          {projected && (
            <p className={s.hint}>
              {tr(
                '按事项统计。处理后，项目首页会同步更新。',
                'Counted by item. Project pages update after each decision.',
              )}
            </p>
          )}
          {(projected || items.length > 0) && (
            <h2 className={s.group}>
              {projected ? tr('需要你决定', 'Needs your decision') : tr('需要你', 'Needs You')}{' '}
              {decisions}
            </h2>
          )}
          <NeedsItems
            items={items}
            added={added}
            currentProjectId={currentProjectId}
            onOpen={onOpen}
          />
          {projected && (
            <h2 className={s.group}>
              {tr('等你验收', 'Ready for review')} {acceptance ?? tr('未知', 'Unknown')}
            </h2>
          )}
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
          {!projected && (
            <p className={s.hint}>{tr('待验收数量未知。', 'Review count unavailable.')}</p>
          )}
          {projected && !unknown && !items.length && !decisions && acceptance === 0 && (
            <p className={s.empty}>
              {tr('没有待处理的通知。', 'No notifications need attention.')}
            </p>
          )}
        </div>
      )}
      {!data.allProjects && (
        <p className={s.foot}>
          {tr(
            '查看跨项目通知需全部项目权限。',
            'Viewing all notifications requires access to every project.',
          )}
        </p>
      )}
    </div>
  );
}

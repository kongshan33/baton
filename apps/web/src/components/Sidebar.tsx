import type { MouseEvent } from 'react';
import { buildConsolePageUrl, openIn, projectHref, type ConsolePage } from '../navigate';
import { projectLabel } from '../model';
import { useI18n } from '../i18n';
import type { ProjectView, TodayView } from '../types';
import s from './Sidebar.module.css';

export interface SidebarProps {
  project?: ProjectView;
  projects?: ProjectView[];
  page: ConsolePage;
  onNavigate: (page: ConsolePage) => void;
  canSelect?: boolean;
  mergeCount?: number;
  mergeNeedsCount?: number;
  summary?: TodayView['summary'] | null;
}

type Destination = 'home' | 'merge' | 'all-tasks' | 'agents' | 'settings' | 'onboarding';
const icons: Record<Destination, string> = {
  home: 'M3 10l9-7 9 7 M5 9v11h14V9 M10 20v-7h4v7',
  merge: 'M6 20V5 M17 5v3c0 5-11 4-11 10 M13 7l4-4 4 4',
  'all-tasks': 'M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1',
  agents:
    'M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z M9 1v4m6-4v4M9 19v4m6-4v4M1 9h4m-4 6h4m14-6h4m-4 6h4 M9 10v2m6-2v2m-6 3h6',
  settings: 'M3 6h5m5 0h8M3 12h11m5 0h2M3 18h3m5 0h10 M8 4h4v4H8z M14 10h4v4h-4z M6 16h4v4H6z',
  onboarding: 'M12 5v14M5 12h14',
};

export function SidebarIcon({ open = false }: { open?: boolean }) {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="3" y="4" width="14" height="12" rx="2.5" stroke="currentColor" strokeWidth="1.5" />
      <rect x="5.25" y="6.25" width={open ? 1.7 : 5} height="7.5" rx="1" fill="currentColor" />
    </svg>
  );
}

export function Sidebar({
  project,
  projects = [],
  page,
  onNavigate,
  canSelect = false,
  mergeCount = 0,
  mergeNeedsCount = 0,
  summary,
  onClose,
  onCollapse,
}: SidebarProps & { onClose?: () => void; onCollapse?: () => void }) {
  const { locale, tr } = useI18n();
  const labels: Record<Destination, string> = {
    home: tr('今天', 'Today'),
    merge: tr('合并队列', 'Merge Queue'),
    'all-tasks': tr('全部任务', 'All tasks'),
    agents: tr('Agent 舰队', 'Agent Fleet'),
    settings: tr('设置', 'Settings'),
    onboarding: tr('导入项目', 'Import project'),
  };
  const queueCountText = mergeNeedsCount
    ? tr(
        `${mergeCount}，${mergeNeedsCount} 需处理`,
        `${mergeCount}, ${mergeNeedsCount} need attention`,
      )
    : String(mergeCount);
  function navigate(event: MouseEvent<HTMLAnchorElement>, target: ConsolePage) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
      return;
    event.preventDefault();
    onClose?.();
    onNavigate(target);
  }
  function link(kind: Destination) {
    const target = { kind };
    const href = buildConsolePageUrl(target);
    return (
      <a
        key={kind}
        className={s.item}
        href={href}
        aria-label={
          kind === 'merge' && mergeCount > 0 ? `${labels.merge} (${queueCountText})` : undefined
        }
        aria-current={
          page.kind === kind ||
          (kind === 'home' && (page.kind === 'inspection' || page.kind === 'inspect'))
            ? 'page'
            : undefined
        }
        onClick={(event) => navigate(event, target)}
      >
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
          <path d={icons[kind]} />
        </svg>
        {labels[kind]}
        {kind === 'merge' && mergeCount > 0 && <span className={s.count}>{queueCountText}</span>}
      </a>
    );
  }
  return (
    <div className={s.content}>
      <div className={s.brandRow}>
        <span className={s.brand}>
          <svg width="24" height="24" viewBox="0 0 64 64" aria-hidden="true">
            <rect width="64" height="64" rx="16" fill="currentColor" />
            <path d="m13 30 9 9m12 2 17-17" stroke="white" strokeWidth="8" strokeLinecap="round" />
          </svg>
          Baton
        </span>
        {(onClose || onCollapse) && (
          <button
            className={s.close}
            type="button"
            onClick={onClose ?? onCollapse}
            aria-label={tr('关闭导航', 'Close navigation')}
          >
            <SidebarIcon open />
          </button>
        )}
      </div>
      {project && (
        <span className={s.projectWrap}>
          <select
            className={s.project}
            aria-label={tr('当前项目', 'Current project')}
            title={project.repoPath ?? undefined}
            value={project.id}
            onChange={(event) => {
              const id = event.currentTarget.value;
              onClose?.();
              if (id) void openIn(id, projectHref(id), project.id, { canSelect });
              else onNavigate({ kind: 'onboarding' });
            }}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id} disabled={!!p.lifecycle && p.lifecycle !== 'active'}>
                {projectLabel(p, locale)}
              </option>
            ))}
            {canSelect && <option value="">{tr('添加项目…', 'Add project…')}</option>}
          </select>
          <svg
            className={s.chevron}
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="m7 15 5 5 5-5M7 9l5-5 5 5" />
          </svg>
        </span>
      )}
      {(project || canSelect) && (
        <nav className={s.group} aria-label={tr('工作区域', 'Workspace regions')}>
          <span className={s.caption}>{tr('工作区', 'Workspace')}</span>
          {project ? (['home', 'merge', 'all-tasks'] as const).map(link) : link('onboarding')}
        </nav>
      )}
      <nav className={s.group} aria-label={tr('平台', 'Platform')}>
        <span className={s.caption}>{tr('平台', 'Platform')}</span>
        {link('agents')}
        {project && link('settings')}
      </nav>
      {summary && (
        <p className={s.summary}>
          {tr(
            `今天交付 ${summary.delivered} 个任务，你介入了 ${summary.interventions} 次`,
            `Delivered ${summary.delivered} tasks today · ${summary.interventions} interventions`,
          )}
        </p>
      )}
    </div>
  );
}

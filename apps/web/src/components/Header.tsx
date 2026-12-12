import type { ReactNode } from 'react';
import { openIn, projectHref } from '../navigate';
import { projectLabel } from '../model';
import type { Connection } from '../hooks/useTodayEvents';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import type { ProjectView } from '../types';
import s from './Header.module.css';
export type PanelKind = 'agents' | 'settings' | 'add-project';
interface Props {
  projects: ProjectView[];
  project: ProjectView | null;
  /** Show the page navigation (after sign-in). */
  nav: boolean;
  agentsActive?: boolean;
  settingsActive?: boolean;
  /** Show the notification bell with this count (null hides it). */
  needs: number | null | undefined;
  connection: Connection;
  children?: ReactNode;
  canSelect?: boolean;
  onToday?: () => void;
  onBell: (anchor: HTMLButtonElement) => void;
  onPanel: (kind: PanelKind) => void;
}
export function Header({
  projects,
  project,
  nav,
  agentsActive,
  settingsActive,
  needs,
  connection,
  onBell,
  onToday,
  onPanel,
  children,
  canSelect = false,
}: Props) {
  const { locale, tr } = useI18n();
  const todayHref = project ? '/?' + new URLSearchParams({ project: project.id }) : '/';
  return (
    <header className={s.top}>
      <div className={s.brand}>
        <svg width="22" height="22" viewBox="0 0 64 64" aria-hidden="true">
          <rect width="64" height="64" rx="18" fill="#1A1A1A" />
          <g stroke="#fff" strokeWidth="8" strokeLinecap="round">
            <line x1="13" y1="30" x2="22" y2="39" />
            <line x1="34" y1="41" x2="51" y2="24" />
          </g>
        </svg>
        Baton
        {project && (
          <select
            className={s.project}
            aria-label={tr('当前项目', 'Current project')}
            value={project.id}
            onChange={(e) => {
              if (e.currentTarget.value === '') onPanel('add-project');
              else
                void openIn(e.currentTarget.value, projectHref(e.currentTarget.value), project.id, {
                  canSelect,
                });
            }}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id} disabled={!!p.lifecycle && p.lifecycle !== 'active'}>
                {projectLabel(p, locale)}
              </option>
            ))}
            {canSelect && <option value="">{tr('添加项目…', 'Add project…')}</option>}
          </select>
        )}
      </div>
      {nav && (
        <nav className={s.nav} aria-label={tr('页面', 'Pages')}>
          <a
            href={todayHref}
            aria-current={agentsActive || settingsActive ? undefined : 'page'}
            onClick={(event) => {
              if (
                !onToday ||
                event.metaKey ||
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey ||
                event.button !== 0
              )
                return;
              event.preventDefault();
              onToday();
            }}
          >
            {tr('今天', 'Today')}
          </a>
          <button
            type="button"
            aria-current={agentsActive ? 'page' : undefined}
            onClick={() => onPanel('agents')}
          >
            {tr('Agent', 'Agents')}
          </button>
          <button
            type="button"
            aria-current={settingsActive ? 'page' : undefined}
            onClick={() => onPanel('settings')}
          >
            {tr('设置', 'Settings')}
          </button>
        </nav>
      )}
      <div className={s.spacer} />
      <span
        className={cx(s.svc, connection.connected && s.connected)}
        title={tr(
          '服务在本机后台运行，关闭页面后任务继续执行',
          'Service runs in the background locally; tasks keep running if you close this page',
        )}
      >
        {connection.text}
      </span>
      <span className={s.tag}>{tr('本地模式', 'Local Mode')}</span>
      {needs !== null && (
        <button
          className={s.bell}
          type="button"
          aria-label={
            needs === undefined
              ? tr('需要你处理的事项', 'Items needing your attention')
              : tr('需要你处理的事项，' + needs + ' 项', `Items needing your attention, ${needs}`)
          }
          aria-expanded={!!children}
          aria-haspopup="dialog"
          onClick={(e) => onBell(e.currentTarget)}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#1A1A1A"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
            <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
          </svg>
          {needs !== undefined && needs > 0 && <span className={s.badge}>{needs}</span>}
        </button>
      )}
      {children}
    </header>
  );
}

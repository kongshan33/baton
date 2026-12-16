import { useEffect, useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useI18n } from '../i18n';
import { buildConsolePageUrl } from '../navigate';
import { Header, type HeaderProps } from './Header';
import { HeaderTitleContext, TaskHeaderSlot } from './TaskHeaderSlot';
import { Sidebar, SidebarIcon, type SidebarProps } from './Sidebar';
import s from '../App.module.css';

const narrowQuery = '(width < 1024px)';
function subscribeViewport(notify: () => void) {
  const media = window.matchMedia?.(narrowQuery);
  media?.addEventListener('change', notify);
  return () => media?.removeEventListener('change', notify);
}
function isNarrow() {
  return window.matchMedia?.(narrowQuery).matches ?? false;
}

interface Props extends SidebarProps, Omit<HeaderProps, 'title'> {
  banners?: ReactNode;
  children: ReactNode;
}
export function AppShell({
  children,
  banners,
  notices,
  connection,
  needs,
  counts,
  onBell,
  ...navigation
}: Props) {
  const { tr } = useI18n();
  const narrow = useSyncExternalStore(subscribeViewport, isNarrow);
  const dialogId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const sidebar = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [headerSlot, setHeaderSlot] = useState<HTMLDivElement | null>(null);
  const [titleOverride, setTitleOverride] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const focusOnToggle = useRef(false);
  useEffect(() => {
    if (!focusOnToggle.current) return;
    focusOnToggle.current = false;
    const target = collapsed ? opener.current : sidebar.current?.querySelector('button');
    target?.focus({ preventScroll: true });
  }, [collapsed]);
  const { page, project } = navigation;
  const route = buildConsolePageUrl(page, '', '/');
  useEffect(() => {
    if (dialog.current?.open) dialog.current.close();
  }, [route, project?.id]);
  useEffect(() => {
    if (!narrow && expanded) {
      if (collapsed) {
        opener.current?.focus();
        setExpanded(false);
        return;
      }
      const target =
        sidebar.current?.querySelector<HTMLElement>('[aria-current="page"]') ??
        sidebar.current?.querySelector('a');
      target?.focus({ preventScroll: true });
      setExpanded(false);
    }
  }, [narrow, expanded, collapsed]);
  const titles = {
    home: tr('今天', 'Today'),
    merge: tr('合并队列', 'Merge Queue'),
    'all-tasks': tr('全部任务', 'All tasks'),
    agents: tr('Agent 舰队', 'Agent Fleet'),
    settings: tr('设置', 'Settings'),
    onboarding: tr('添加项目', 'Add project'),
    draft: tr('任务草稿', 'Task draft'),
    task: tr('任务', 'Task'),
    running: tr('进行中', 'In progress'),
    report: tr('任务汇报', 'Task report'),
    inspect:
      page.kind === 'inspect' && page.inspectionId
        ? tr('只读检查', 'Read-only check')
        : tr('检查已有改动', 'Check existing changes'),
    inspection: tr('检查报告', 'Inspection report'),
    waiver: tr('熔断处理', 'Circuit break'),
  };
  const title =
    'taskId' in page
      ? `${titles[page.kind]} / ${page.taskId.slice(0, 8)}`
      : project && (page.kind === 'settings' || page.kind === 'all-tasks')
        ? `${titles[page.kind]} · ${project.name}`
        : titles[page.kind];
  return (
    <div className={s.shell} data-collapsed={!narrow && collapsed}>
      {narrow ? (
        <dialog
          ref={dialog}
          id={dialogId}
          className={s.drawer}
          aria-label={tr('侧边导航', 'Sidebar navigation')}
          onClose={() => setExpanded(false)}
          onClick={(e) => {
            if (e.target === e.currentTarget) dialog.current?.close();
          }}
        >
          <Sidebar {...navigation} onClose={() => dialog.current?.close()} />
        </dialog>
      ) : (
        <aside
          ref={sidebar}
          inert={collapsed}
          id={dialogId}
          className={s.sidebar}
          aria-label={tr('侧边导航', 'Sidebar navigation')}
        >
          <Sidebar
            {...navigation}
            onCollapse={() => {
              focusOnToggle.current = true;
              setCollapsed(true);
            }}
          />
        </aside>
      )}
      <div className={s.workspace}>
        <div className={s.chrome}>
          <Header
            title={titleOverride ?? title}
            detailRef={setHeaderSlot}
            connection={connection}
            notices={notices}
            needs={needs}
            counts={counts}
            onBell={onBell}
          >
            {(narrow || collapsed) && (
              <button
                ref={opener}
                className={s.menu}
                type="button"
                aria-label={tr('打开导航', 'Open navigation')}
                aria-haspopup={narrow ? 'dialog' : undefined}
                aria-controls={dialogId}
                aria-expanded={narrow ? expanded : !collapsed}
                onClick={() => {
                  if (!narrow) {
                    focusOnToggle.current = true;
                    setCollapsed(false);
                    return;
                  }
                  dialog.current?.showModal();
                  setExpanded(true);
                }}
              >
                <SidebarIcon />
              </button>
            )}
          </Header>
          {banners}
        </div>
        <main className={s.main} data-page={page.kind}>
          <HeaderTitleContext.Provider value={setTitleOverride}>
            <TaskHeaderSlot.Provider value={headerSlot}>{children}</TaskHeaderSlot.Provider>
          </HeaderTitleContext.Provider>
        </main>
      </div>
    </div>
  );
}

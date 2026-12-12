import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from './api';
import { AllTasksView } from './components/AllTasksView';
import { CircuitBreakWaiverView } from './components/CircuitBreakWaiverView';
import { DraftView } from './components/DraftView';
import { Header } from './components/Header';
import { Hero } from './components/Hero';
import { ImportDiscussionDialog } from './components/ImportDiscussionDialog';
import { MergeQueueView } from './components/MergeQueueView';
import { ErrorLine, ResultLine } from './components/Message';
import { NeedsYou } from './components/NeedsYou';
import { OnboardingWizard } from './components/OnboardingWizard';
import { AgentFleet } from './components/AgentFleet';
import { PolicyBanner } from './components/PolicyBanner';
import { PolicyDiffDrawer } from './components/PolicyDiffDrawer';
import { ReportView } from './components/ReportView';
import { RunningTasks } from './components/RunningTasks';
import { RunningView } from './components/RunningView';
import { SettingsView } from './components/SettingsView';
import { useRescueFocus } from './hooks/useRescueFocus';
import { useAction } from './hooks/useAction';
import { useTodayEvents } from './hooks/useTodayEvents';
import { ConnectionBanner } from './components/ConnectionBanner';
import { NoticePanel } from './components/NoticePanel';
import { useNeedsYou, canReadAllProjects } from './hooks/useNeedsYou';
import {
  buildConsolePageUrl,
  openIn,
  projectHref,
  readConsolePage,
  type ConsolePage,
} from './navigate';
import { useI18n } from './i18n';
import { deriveRows, greeting, mood } from './model';
import type { IdentityView, PolicyStatusView, ProjectView, TodayView } from './types';
import s from './App.module.css';

interface Props {
  page: ConsolePage;
  openPage: (page: ConsolePage, replace?: boolean) => void;
  identity: IdentityView;
  projects: ProjectView[];
  project: ProjectView;
}
function pageKindForStatus(status: string | undefined): 'draft' | 'report' | 'running' {
  if (status === 'DRAFT') return 'draft';
  if (status === 'DONE' || status === 'FAILED' || status === 'CANCELLED') return 'report';
  return 'running';
}

/** The signed-in "today" page for one project. */
export function Console({ identity, projects, project, page, openPage }: Props) {
  const { locale, isEn, tr } = useI18n();
  const client = useQueryClient();
  const today = useQuery({
    queryKey: ['today', project.id],
    queryFn: () => api<TodayView>('today_get', { projectId: project.id }),
  });
  const policyStatus = useQuery({
    queryKey: ['policy-status', project.id],
    queryFn: async () => {
      try {
        return await api<PolicyStatusView>('policy_status', { projectId: project.id });
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
  });
  const needsQuery = useNeedsYou(identity, project.id);
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ['today', project.id] }),
      client.invalidateQueries({ queryKey: ['draft'], type: 'active' }),
      client.invalidateQueries({ queryKey: ['policy-status', project.id] }),
      client.invalidateQueries({ queryKey: ['merge-queue', project.id] }),
      client.invalidateQueries({ queryKey: ['needs-you'] }),
      client.invalidateQueries({ queryKey: ['projects'] }),
      ...['task-detail', 'checkpoints', 'task-report', 'agents'].map((key) =>
        client.invalidateQueries({ queryKey: [key] }),
      ),
    ]);
  const live = useTodayEvents(identity.id, project.id, refresh, async () => {
    await refresh();
    if (client.getQueryState(['today', project.id])?.status !== 'success')
      throw new Error('snapshot unavailable');
  });
  const [bell, setBell] = useState<HTMLButtonElement | null>(null);
  const data = live.stale ? null : (today.data ?? null);
  const rows = useMemo(() => (data ? deriveRows(data, locale) : null), [data, locale]);
  const items = live.stale ? null : needsQuery.items;
  const needs = useMemo(
    () => items?.filter((item) => item.projectId === project.id) ?? null,
    [items, project.id],
  );
  const [hour] = useState(() => new Date().getHours());
  const hello = greeting(hour, locale);
  const [goal, setGoal] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [policyDrawerOpen, setPolicyDrawerOpen] = useState(false);
  const openDraft = useCallback(
    (id: string | null) => {
      openPage(id ? { kind: 'draft', taskId: id } : { kind: 'home' });
    },
    [openPage],
  );
  const draftRequest = useRef<{
    goal: string;
    manual: boolean;
    inputId: string;
    taskId?: string;
  } | null>(null);
  const createDraft = useAction<[string, boolean?]>(
    async (value: string, manual = false) => {
      if (draftRequest.current?.goal !== value || draftRequest.current.manual !== manual)
        draftRequest.current = { goal: value, manual, inputId: crypto.randomUUID() };
      const request = draftRequest.current;
      const task = await api<{ id: string }>('tasks_submit', {
        projectId: project.id,
        goal: value,
        ...(manual ? { manual: true } : {}),
        inputId: request.inputId,
        start: false,
      });
      request.taskId = task.id;
    },
    {
      onSuccess: () => {
        if (draftRequest.current?.taskId) openDraft(draftRequest.current.taskId);
        draftRequest.current = null;
        setGoal('');
        void refresh();
      },
    },
  );
  const openTask = useCallback(
    (taskId: string) => {
      const found = data?.tasks.find((t) => t.id === taskId);
      if (found) {
        openPage({ kind: pageKindForStatus(found.status), taskId });
      } else {
        openPage({ kind: 'task', taskId });
      }
    },
    [data, openPage],
  );
  useEffect(() => {
    if (page.kind !== 'task') return;
    const found = data?.tasks.find((t) => t.id === page.taskId);
    if (found) {
      openPage({ kind: pageKindForStatus(found.status), taskId: page.taskId }, true);
      return;
    }
    let cancelled = false;
    void api<{ task?: { status?: string } }>('tasks_get', { taskId: page.taskId })
      .then((res) => {
        if (cancelled) return;
        openPage({ kind: pageKindForStatus(res?.task?.status), taskId: page.taskId }, true);
      })
      .catch(() => {
        if (cancelled) return;
        openPage({ kind: 'running', taskId: page.taskId }, true);
      });
    return () => {
      cancelled = true;
    };
  }, [data, page, openPage]);
  const navigateLocalHref = useCallback(
    (href: string) => {
      if (href.startsWith('/?') || href.startsWith('?') || href === '/') {
        const qIndex = href.indexOf('?');
        const search = qIndex >= 0 ? href.slice(qIndex) : '';
        const params = new URLSearchParams(search);
        const targetProject = params.get('project');
        if (!targetProject || targetProject === project.id) {
          openPage(readConsolePage(search));
          return true;
        }
      }
      if (href.startsWith('/settings/')) {
        const qIndex = href.indexOf('?');
        const pathname = qIndex >= 0 ? href.slice(0, qIndex) : href;
        const search = qIndex >= 0 ? href.slice(qIndex) : '';
        const params = new URLSearchParams(search);
        if (pathname === '/settings/agents') {
          openPage({ kind: 'agents' });
          return true;
        }
        if (pathname === '/settings/git') {
          openPage({ kind: 'settings', section: 'git' });
          return true;
        }
        const match = /^\/settings\/projects\/([^/]+)\/(checks|git)$/.exec(pathname);
        if (match) {
          const targetProject = decodeURIComponent(match[1]);
          const section = match[2] as 'checks' | 'git';
          if (targetProject === project.id) {
            const proposalId = params.get('proposal');
            openPage({
              kind: 'settings',
              section,
              ...(proposalId ? { proposalId } : {}),
            });
            return true;
          }
        }
      }
      return false;
    },
    [openPage, project.id],
  );
  const openNeedItem = useCallback(
    (item: { projectId: string }, href: string) => {
      if (item.projectId === project.id && navigateLocalHref(href)) {
        setBell(null);
        return;
      }
      void openIn(item.projectId, href, project.id, {
        canSelect: identity.role === 'owner',
      });
    },
    [identity.role, navigateLocalHref, project.id],
  );
  const [result, setResult] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useRescueFocus(heading);
  useEffect(() => {
    if (page.kind === 'home' && page.focusNeeds) {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView?.({ block: 'start' });
    }
  }, [page]);
  const mergeNeeds =
    needs?.filter(
      (item) => item.taskId && new URLSearchParams(item.link.split('?')[1]).get('view') === 'merge',
    ) ?? [];
  const queuedTasks = new Set(data?.mergeQueue?.map((entry) => entry.taskId));
  const mergeCount =
    (data?.mergeQueue?.length ?? 0) +
    mergeNeeds.filter((item) => !queuedTasks.has(item.taskId!)).length;
  // A signed-out session surfaces as 401 on a later request: start over at the login form.
  const expired = today.error instanceof ApiError && today.error.status === 401;
  useEffect(() => {
    if (expired) location.reload();
  }, [expired]);
  return (
    <>
      <Header
        projects={projects}
        project={project}
        nav
        agentsActive={page.kind === 'agents'}
        settingsActive={page.kind === 'settings'}
        needs={items?.length}
        connection={live.connection}
        canSelect={identity.role === 'owner'}
        onToday={() => openPage({ kind: 'home' })}
        onBell={(button) => setBell(bell ? null : button)}
        onPanel={(kind) => {
          if (kind === 'agents') {
            openPage({ kind: 'agents' });
          } else if (kind === 'settings') {
            openPage({ kind: 'settings' });
          } else if (kind === 'add-project') {
            openPage({ kind: 'onboarding' });
          }
        }}
      >
        {bell && (
          <NoticePanel
            anchor={bell}
            currentProjectId={project.id}
            data={{
              items,
              allProjects: canReadAllProjects(identity),
              error: needsQuery.error,
            }}
            onOpen={openNeedItem}
            onClose={(restore) => {
              setBell(null);
              if (restore) bell.focus();
            }}
          />
        )}
      </Header>
      <ConnectionBanner banner={live.banner} onDismiss={live.dismiss} />
      <PolicyBanner
        mismatch={Boolean(policyStatus.data?.mismatch)}
        baseBranch={policyStatus.data?.baseBranch ?? project.targetBranch}
        trustedHash={policyStatus.data?.trustedHash}
        currentHash={policyStatus.data?.currentHash}
        onReview={() => setPolicyDrawerOpen(true)}
      />
      <main className={s.main}>
        {page.kind === 'task' ? (
          <p>{tr('正在打开任务…', 'Opening task…')}</p>
        ) : page.kind === 'draft' ? (
          <DraftView
            key={page.taskId}
            taskId={page.taskId}
            project={project}
            onBack={() => openPage({ kind: 'home' })}
            onStarted={(id) => {
              openPage({ kind: 'home' });
              setResult(tr('已启动任务「' + id + '」。', 'Started task "' + id + '".'));
              void refresh();
            }}
            onNavigate={(href) => {
              if (!navigateLocalHref(href)) {
                location.assign(href);
              }
            }}
          />
        ) : page.kind === 'running' ? (
          <RunningView
            key={page.taskId}
            taskId={page.taskId}
            project={project}
            onBack={() => openPage({ kind: 'home' })}
            onOpenReport={(id) => openPage({ kind: 'report', taskId: id })}
            onOpenAgents={() => {
              openPage({ kind: 'agents' });
            }}
          />
        ) : page.kind === 'waiver' ? (
          <CircuitBreakWaiverView
            taskId={page.taskId}
            projectId={project.id}
            onBack={() => openPage({ kind: 'running', taskId: page.taskId })}
            onResolved={() => {
              void refresh();
              openPage({ kind: 'running', taskId: page.taskId });
            }}
            onOpenRevise={() => openPage({ kind: 'running', taskId: page.taskId })}
          />
        ) : page.kind === 'report' ? (
          <ReportView
            taskId={page.taskId}
            project={project}
            onBack={() => openPage({ kind: 'home' })}
            onOpenMergeQueue={() => {
              openPage({ kind: 'merge' });
            }}
            onOpenTask={openTask}
          />
        ) : page.kind === 'agents' ? (
          <AgentFleet workflow={project.workflow} manage={identity.role === 'owner'} />
        ) : page.kind === 'settings' ? (
          <SettingsView
            project={project}
            identity={identity}
            initialSection={page.section}
            proposalId={page.proposalId}
            ecosystem={page.ecosystem}
            lockfileHash={page.lockfileHash}
            onBack={() => openPage({ kind: 'home' })}
            onChanged={() => void refresh()}
          />
        ) : page.kind === 'onboarding' ? (
          <OnboardingWizard
            initialProjectId={page.projectId ?? null}
            onClose={() => openPage({ kind: 'home' })}
            onSelectProject={(pid) => {
              if (pid === project.id) {
                openPage({ kind: 'home' });
                void refresh();
              } else {
                void openIn(pid, projectHref(pid), project.id, {
                  canSelect: identity.role === 'owner',
                });
              }
            }}
            onOpenAgents={() => {
              openPage({ kind: 'agents' });
            }}
            onOpenSettings={(pid) => {
              if (pid === project.id) {
                openPage({ kind: 'settings' });
              } else {
                void openIn(
                  pid,
                  '/?' + new URLSearchParams({ project: pid, view: 'settings' }),
                  project.id,
                  { canSelect: identity.role === 'owner' },
                );
              }
            }}
            onProjectsChanged={() => {
              void client.invalidateQueries({ queryKey: ['projects'] });
              void client.invalidateQueries({ queryKey: ['wizard-pending'] });
            }}
          />
        ) : page.kind === 'all-tasks' ? (
          <AllTasksView
            projectId={project.id}
            projectName={project.name}
            initialFilter={page.filter ?? 'all'}
            onBack={() => openPage({ kind: 'home' })}
            onOpenDraft={(id) => openPage({ kind: 'draft', taskId: id })}
            onOpenRunning={(id) => openPage({ kind: 'running', taskId: id })}
            onOpenReport={(id) => openPage({ kind: 'report', taskId: id })}
          />
        ) : (
          <>
            <nav className={s.regions} aria-label={tr('工作区域', 'Workspace regions')}>
              {(['home', 'merge'] as const).map((kind) => (
                <a
                  key={kind}
                  href={buildConsolePageUrl({ kind })}
                  aria-current={page.kind === kind ? 'page' : undefined}
                  onClick={(event) => {
                    if (
                      event.metaKey ||
                      event.ctrlKey ||
                      event.shiftKey ||
                      event.altKey ||
                      event.button !== 0
                    )
                      return;
                    event.preventDefault();
                    openPage({ kind });
                  }}
                >
                  {kind === 'home' ? tr('今天', 'Today') : tr('合并队列', 'Merge Queue')}
                  {kind === 'merge' &&
                    mergeCount > 0 &&
                    (mergeNeeds.length
                      ? tr(
                          ` (${mergeCount}，${mergeNeeds.length} 需处理)`,
                          ` (${mergeCount}, ${mergeNeeds.length} need attention)`,
                        )
                      : ` (${mergeCount})`)}
                </a>
              ))}
            </nav>
            {data?.summary && (
              <p className={s.summary}>
                {isEn ? (
                  <>
                    Delivered <b>{data.summary.delivered}</b> tasks today with{' '}
                    <b>{data.summary.interventions}</b> interventions
                  </>
                ) : (
                  <>
                    今天交付 <b>{data.summary.delivered}</b> 个任务，你介入了{' '}
                    <b>{data.summary.interventions}</b> 次
                  </>
                )}
              </p>
            )}
            <ErrorLine text={today.error?.message} />
            {page.kind === 'home' && (
              <div>
                <Hero
                  mood={data && needs ? mood(needs.length, data) : 'idle'}
                  greeting={hello}
                  canAsk={['owner', 'coordinator'].includes(identity.role)}
                  goal={goal}
                  onGoal={setGoal}
                  onAsk={() => void createDraft.run(goal.trim())}
                  busy={createDraft.state === 'pending'}
                  onManual={() => void createDraft.run(goal.trim(), true)}
                  onImport={() => setImportOpen(true)}
                />
                <ErrorLine text={createDraft.error} />
                <NeedsYou
                  needs={needs}
                  key={project.id}
                  headingRef={heading}
                  error={needsQuery.error}
                  onOpen={openNeedItem}
                />
                <RunningTasks
                  rows={rows}
                  projectId={project.id}
                  onOpenAllTasks={() => openPage({ kind: 'all-tasks' })}
                  onOpenTask={openTask}
                />
                <ResultLine text={result} />
              </div>
            )}
            {page.kind === 'merge' && (
              <MergeQueueView
                project={project}
                entryId={page.entry}
                onOpenTask={openTask}
                onOpenOlderMerges={() => openPage({ kind: 'all-tasks', filter: 'merged' })}
              />
            )}
          </>
        )}
      </main>
      <PolicyDiffDrawer
        open={policyDrawerOpen}
        baseBranch={policyStatus.data?.baseBranch ?? project.targetBranch}
        trustedHash={policyStatus.data?.trustedHash}
        currentHash={policyStatus.data?.currentHash}
        trustedPolicy={policyStatus.data?.trustedPolicy}
        currentPolicy={policyStatus.data?.currentPolicy}
        diff={policyStatus.data?.diff}
        onClose={() => setPolicyDrawerOpen(false)}
        onTrust={async () => {
          await api('policy_trust', {
            projectId: project.id,
            policyHash: policyStatus.data?.currentHash ?? '',
          });
          setPolicyDrawerOpen(false);
          await refresh();
        }}
      />
      <ImportDiscussionDialog
        open={importOpen}
        projectId={project.id}
        onClose={() => setImportOpen(false)}
        onImported={(taskId) => {
          setImportOpen(false);
          openDraft(taskId);
          void refresh();
        }}
      />
    </>
  );
}

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from './api';
import { AllTasksView } from './components/AllTasksView';
import { CircuitBreakWaiverView } from './components/CircuitBreakWaiverView';
import { ContractDialog } from './components/ContractDialog';
import { DraftView } from './components/DraftView';
import { Header } from './components/Header';
import { Hero } from './components/Hero';
import { ImportDiscussionDialog } from './components/ImportDiscussionDialog';
import { MergeQueueView } from './components/MergeQueueView';
import { ErrorLine, ResultLine } from './components/Message';
import { NeedsYou } from './components/NeedsYou';
import { OnboardingWizard } from './components/OnboardingWizard';
import { AgentFleet } from './components/AgentFleet';
import { PanelDialog } from './components/PanelDialog';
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
import { views, viewLabel, useView, type View } from './hooks/useView';
import { useI18n } from './i18n';
import { NeedsItems } from './components/NeedsItems';
import { deriveNeeds, deriveRows, greeting, localNeedItems, mood, taskUrl } from './model';
import type {
  IdentityView,
  MergeQueueData,
  PolicyStatusView,
  ProjectView,
  TodayView,
} from './types';
import s from './App.module.css';

interface Props {
  identity: IdentityView;
  projects: ProjectView[];
  project: ProjectView;
}
/** The signed-in "today" page for one project. */
export function Console({ identity, projects, project }: Props) {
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
  const [view, selectView] = useView();
  const mergeQueueDetail = useQuery({
    queryKey: ['merge-queue-detail', project.id],
    queryFn: async () => {
      try {
        return await api<MergeQueueData>('merge_queue_list', { projectId: project.id });
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) return null;
        throw e;
      }
    },
    enabled: view === 'merge',
  });
  const globalNeeds = useNeedsYou(identity);
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ['today', project.id] }),
      client.invalidateQueries({ queryKey: ['draft'], type: 'active' }),
      client.invalidateQueries({ queryKey: ['policy-status', project.id] }),
      client.invalidateQueries({ queryKey: ['merge-queue-detail', project.id] }),
      client.invalidateQueries({ queryKey: ['merge-queue', project.id] }),
      client.invalidateQueries({ queryKey: ['needs-you'] }),
      client.invalidateQueries({ queryKey: ['projects'] }),
    ]);
  const live = useTodayEvents(identity.id, project.id, refresh, async () => {
    await refresh();
    if (client.getQueryState(['today', project.id])?.status !== 'success')
      throw new Error('snapshot unavailable');
  });
  const [bell, setBell] = useState<HTMLButtonElement | null>(null);
  const data = live.stale ? null : (today.data ?? null);
  const needs = useMemo(() => (data ? deriveNeeds(data, locale) : null), [data, locale]);
  const rows = useMemo(() => (data ? deriveRows(data, locale) : null), [data, locale]);
  const items = canReadAllProjects(identity)
    ? globalNeeds.items
    : needs && [...localNeedItems(needs, project, locale), ...(project.notices ?? [])];
  const [hour] = useState(() => new Date().getHours());
  const hello = greeting(hour, locale);
  const [goal, setGoal] = useState('');
  const [contract, setContract] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [policyDrawerOpen, setPolicyDrawerOpen] = useState(false);
  const [page, setPage] = useState<ConsolePage>(() => readConsolePage());
  useEffect(() => {
    const onPop = () => setPage(readConsolePage());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const openPage = useCallback((next: ConsolePage) => {
    const url = buildConsolePageUrl(next);
    history.pushState(null, '', url);
    setPage(next);
  }, []);
  const openDraft = useCallback(
    (id: string | null) => {
      openPage(id ? { kind: 'draft', taskId: id } : { kind: 'home' });
    },
    [openPage],
  );
  const draftRequest = useRef<{ goal: string; inputId: string; taskId?: string } | null>(null);
  const createDraft = useAction(
    async (value: string) => {
      if (draftRequest.current?.goal !== value)
        draftRequest.current = { goal: value, inputId: crypto.randomUUID() };
      const request = draftRequest.current;
      const task = await api<{ id: string }>('tasks_submit', {
        projectId: project.id,
        goal: value,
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
      if (found?.status === 'DRAFT') {
        openPage({ kind: 'draft', taskId });
      } else if (
        found &&
        (found.status === 'DONE' || found.status === 'FAILED' || found.status === 'CANCELLED')
      ) {
        openPage({ kind: 'report', taskId });
      } else {
        openPage({ kind: 'running', taskId });
      }
    },
    [data, openPage],
  );
  const navigateLocalHref = useCallback(
    (href: string) => {
      if (href.startsWith('/?') || href.startsWith('?') || href === '/') {
        const qIndex = href.indexOf('?');
        const search = qIndex >= 0 ? href.slice(qIndex) : '';
        const params = new URLSearchParams(search);
        const targetProject = params.get('project');
        if (!targetProject || targetProject === project.id) {
          const nextPage = readConsolePage(search);
          if (nextPage.kind !== 'home') {
            openPage(nextPage);
            return true;
          }
          const targetView = params.get('view');
          if (targetView && views.some((v) => v.id === targetView)) {
            openPage({ kind: 'home' });
            selectView(targetView as View);
            return true;
          }
        }
      }
      return false;
    },
    [openPage, project.id, selectView],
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
  const [panel, setPanel] = useState<'settings' | null>(null);
  const [result, setResult] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useRescueFocus(heading);
  // A signed-out session surfaces as 401 on a later request: start over at the login form.
  const expired = today.error instanceof ApiError && today.error.status === 401;
  useEffect(() => {
    if (expired) location.reload();
  }, [expired]);
  const finishedTasks = useMemo(
    () =>
      (data?.tasks ?? []).filter(
        (t) => t.status === 'DONE' || t.status === 'FAILED' || t.status === 'CANCELLED',
      ),
    [data],
  );
  return (
    <>
      <Header
        projects={projects}
        project={project}
        nav
        agentsActive={page.kind === 'home' && view === 'agents'}
        needs={items?.length ?? 0}
        connection={live.connection}
        canSelect={identity.role === 'owner'}
        onBell={(button) => setBell(bell ? null : button)}
        onPanel={(kind) => {
          if (kind === 'agents') {
            setPage({ kind: 'home' });
            selectView('agents');
          } else if (kind === 'settings') {
            setPanel(null);
            openPage({ kind: 'settings' });
          } else if (kind === 'add-project') {
            setPanel(null);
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
              error: globalNeeds.error,
              more: globalNeeds.more,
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
        {page.kind === 'draft' ? (
          <DraftView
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
            taskId={page.taskId}
            project={project}
            onBack={() => openPage({ kind: 'home' })}
            onOpenReport={(id) => openPage({ kind: 'report', taskId: id })}
            onOpenAgents={() => {
              openPage({ kind: 'home' });
              selectView('agents');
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
              openPage({ kind: 'home' });
              selectView('merge');
            }}
            onOpenTask={openTask}
          />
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
              openPage({ kind: 'home' });
              selectView('agents');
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
              {views.map((v) => (
                <button
                  key={v.id}
                  aria-current={view === v.id ? 'page' : undefined}
                  onClick={() => selectView(v.id)}
                >
                  {viewLabel(v.id, locale)}
                </button>
              ))}
            </nav>
            {view !== 'agents' && data?.summary && (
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
            {view !== 'agents' && <ErrorLine text={today.error?.message} />}
            {view === 'tasks' && (
              <div>
                <Hero
                  mood={data && needs ? mood(needs, data) : 'idle'}
                  greeting={hello}
                  canAsk={['owner', 'coordinator'].includes(identity.role)}
                  goal={goal}
                  onGoal={setGoal}
                  onAsk={() => void createDraft.run(goal.trim())}
                  busy={createDraft.state === 'pending'}
                  onManual={() => setContract(true)}
                  onImport={() => setImportOpen(true)}
                />
                <ErrorLine text={createDraft.error} />
                <NeedsYou
                  needs={needs}
                  projectId={project.id}
                  headingRef={heading}
                  onOpenDraft={(id) => openDraft(id)}
                  onOpenTask={openTask}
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
            {view === 'needs' && (
              <section>
                <h2>{tr('需要你', 'Needs You')}</h2>
                {globalNeeds.error && <ErrorLine text={globalNeeds.error} />}
                {!items ? (
                  tr('正在读取…', 'Loading…')
                ) : items.length ? (
                  <NeedsItems items={items} currentProjectId={project.id} onOpen={openNeedItem} />
                ) : (
                  tr('没有需要你处理的事项。', 'Nothing needs your attention.')
                )}
              </section>
            )}
            {view === 'agents' && (
              <AgentFleet workflow={project.workflow} manage={identity.role === 'owner'} />
            )}
            {view === 'merge' &&
              (mergeQueueDetail.data ? (
                <MergeQueueView
                  project={project}
                  data={mergeQueueDetail.data}
                  onOpenTask={openTask}
                  onOpenOlderMerges={() => openPage({ kind: 'all-tasks', filter: 'merged' })}
                />
              ) : data?.mergeQueue?.length ? (
                <section>
                  <h2>{tr('合并队列', 'Merge Queue')}</h2>
                  <ol>
                    {data.mergeQueue.map((m, i) => (
                      <li key={i}>
                        <a
                          href={taskUrl(project.id, { id: m.taskId })}
                          onClick={(e) => {
                            e.preventDefault();
                            openTask(m.taskId);
                          }}
                        >
                          {m.taskId}
                        </a>{' '}
                        · {m.state}
                      </li>
                    ))}
                  </ol>
                </section>
              ) : (
                <MergeQueueView
                  project={project}
                  onOpenTask={openTask}
                  onOpenOlderMerges={() => openPage({ kind: 'all-tasks', filter: 'merged' })}
                />
              ))}
            {view === 'report' && (
              <section>
                <h2>{tr('汇报', 'Reports')}</h2>
                <p>
                  {tr(
                    '交付数只统计已通过最终门禁的任务。',
                    'Delivery count only includes tasks that passed the final gate.',
                  )}
                </p>
                {finishedTasks.length > 0 && (
                  <ul>
                    {finishedTasks.map((t) => (
                      <li key={t.id}>
                        <button
                          type="button"
                          onClick={() => openPage({ kind: 'report', taskId: t.id })}
                        >
                          {t.goal} ({t.status})
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <p>
                  <button type="button" onClick={() => openPage({ kind: 'all-tasks' })}>
                    {tr('查看全部任务 →', 'View all tasks →')}
                  </button>
                </p>
              </section>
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
      <ContractDialog
        open={contract}
        projectId={project.id}
        goal={goal}
        onBack={(value) => {
          setGoal(value);
          setContract(false);
        }}
        onClose={() => setContract(false)}
        onSubmitted={(submitted) => {
          setGoal('');
          setContract(false);
          setResult(tr('已提交任务「' + submitted + '」。', 'Submitted task "' + submitted + '".'));
          refresh();
        }}
      />
      <PanelDialog
        kind={panel}
        project={project}
        identity={identity}
        onClose={() => setPanel(null)}
      />
    </>
  );
}

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from './api';
import { AllTasksView } from './components/AllTasksView';
import { CircuitBreakWaiverView } from './components/CircuitBreakWaiverView';
import { DraftView } from './components/DraftView';
import { DraftFinder, DraftWorkspace } from './components/DraftLanding';
import { QuickDraft } from './components/QuickDraft';
import { AppShell } from './components/AppShell';
import { Hero } from './components/Hero';
import { ImportDiscussionDialog } from './components/ImportDiscussionDialog';
import { MergeQueueView } from './components/MergeQueueView';
import { ErrorLine } from './components/Message';
import { useToast } from './components/Toast';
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
import { useHomeReaction } from './hooks/useBatonReaction';
import { useTodayEvents } from './hooks/useTodayEvents';
import { ConnectionBanner } from './components/ConnectionBanner';
import { NoticePanel } from './components/NoticePanel';
import { useNeedsYou, canReadAllProjects } from './hooks/useNeedsYou';
import { openIn, projectHref, readConsolePage, type ConsolePage } from './navigate';
import { useI18n } from './i18n';
import b from './styles/button.module.css';
import { needEntryId } from './components/deliveryStatus';
import { validBlockNotice } from './components/mergeRecovery';
import { deriveRows, greeting, mood, needHref } from './model';
import type {
  DraftResolveRequest,
  IdentityView,
  NeedsYouItem,
  PolicyStatusView,
  ProjectView,
  TodayView,
} from './types';

interface Props {
  page: ConsolePage;
  sessionUnavailable?: boolean;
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

// The URL identifies a previous selection, never a grant to act on its replacement.
function matchesNeed(page: ConsolePage, item: NeedsYouItem) {
  const origin = page.need;
  if (
    !origin ||
    origin.projectId !== item.projectId ||
    origin.itemId !== item.itemId ||
    (origin.requestId && origin.requestId !== (item.requestId ?? item.retry?.requestId)) ||
    (origin.decisionId && origin.decisionId !== item.retry?.decisionId) ||
    (origin.kind && origin.kind !== item.kind) ||
    (origin.createdAt && origin.createdAt !== String(item.createdAt))
  )
    return false;
  if (item.kind === 'merge_blocked' || origin.generation !== undefined)
    return (
      page.kind === 'merge' &&
      validBlockNotice(item) &&
      page.entry === item.mergeBlock?.entryId &&
      origin.generation === String(item.mergeBlock?.generation) &&
      (!origin.needTask || origin.needTask === item.taskId)
    );
  if (page.kind === 'agents') return !!page.routingTask && item.taskId === page.routingTask;
  if (page.kind === 'merge') return !!page.entry && needEntryId(item) === page.entry;
  if (page.kind === 'task') return item.taskId === page.taskId;
  const target = readConsolePage(needHref(item).split('?')[1]);
  if ('taskId' in page) return item.taskId === page.taskId && page.kind === target.kind;
  return page.kind === target.kind;
}

/** The signed-in "today" page for one project. */
export function Console({
  identity,
  projects,
  project,
  page,
  openPage,
  sessionUnavailable,
}: Props) {
  const { locale, tr } = useI18n();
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
      client.invalidateQueries({ queryKey: ['delivery-history', project.id] }),
      client.invalidateQueries({ queryKey: ['needs-you'] }),
      client.invalidateQueries({ queryKey: ['projects'] }),
      ...(sessionUnavailable ? [client.invalidateQueries({ queryKey: ['identity'] })] : []),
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
  const awaitingSnapshot =
    live.stale || live.banner === 'reconnecting' || live.banner === 'resync-failed';
  const items = awaitingSnapshot ? null : needsQuery.items;
  const needs = useMemo(
    () => items?.filter((item) => item.projectId === project.id) ?? null,
    [items, project.id],
  );
  const originItem = page.need ? needs?.find((item) => matchesNeed(page, item)) : undefined;
  // Preserve an already opened editor while notices resync. A new link must pass its own check.
  const [openedNotice, setOpenedNotice] = useState<ConsolePage>();
  useEffect(() => {
    if (page.kind === 'draft' && originItem) setOpenedNotice(page);
  }, [page, originItem]);
  const missingNotice = !!page.need && !originItem;
  const previousTaskId =
    page.kind === 'agents' ? page.routingTask : 'taskId' in page ? page.taskId : undefined;
  const isOwner = identity.role === 'owner';
  const userConsole = identity.identity === 'user' && identity.via === 'command_center';
  const canDraft =
    userConsole &&
    (isOwner || identity.role === 'coordinator') &&
    (identity.projects.includes(project.id) || (isOwner && identity.projects.includes('*')));
  const [hour] = useState(() => new Date().getHours());
  const hello = greeting(hour, locale);
  const [goal, setGoal] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [policyDrawerOpen, setPolicyDrawerOpen] = useState(false);
  const watching = page.kind === 'home' && live.connection.connected && !live.stale;
  const { event, play } = useHomeReaction(
    project.id,
    watching && !needsQuery.error ? (needs?.length ?? null) : null,
    watching && !today.error ? (data?.summary?.delivered ?? null) : null,
  );
  const openDraft = useCallback(
    (id: string | null) => {
      openPage(id ? { kind: 'draft', taskId: id } : { kind: 'home' });
    },
    [openPage],
  );
  const openHandoff = (handoff: DraftResolveRequest) =>
    openPage(
      { kind: 'draft', taskId: handoff.taskId, handoff },
      page.kind === 'home' && !!page.prefill,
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
        if (draftRequest.current?.taskId) {
          play('hop', draftRequest.current.taskId);
          openDraft(draftRequest.current.taskId);
        }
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
    // A notification can open the generic task route. Resolve it against the
    // current item, preserving the request even if today's task row is stale.
    if (page.need) {
      if (originItem) openPage(readConsolePage(needHref(originItem).split('?')[1]), true);
      return;
    }
    const found = data?.tasks.find((t) => t.id === page.taskId);
    if (found) {
      openPage(
        { kind: pageKindForStatus(found.status), taskId: page.taskId, need: page.need },
        true,
      );
      return;
    }
    let cancelled = false;
    void api<{ task?: { status?: string } }>('tasks_get', { taskId: page.taskId })
      .then((res) => {
        if (cancelled) return;
        openPage(
          { kind: pageKindForStatus(res?.task?.status), taskId: page.taskId, need: page.need },
          true,
        );
      })
      .catch(() => {
        if (cancelled) return;
        openPage({ kind: 'running', taskId: page.taskId, need: page.need }, true);
      });
    return () => {
      cancelled = true;
    };
  }, [data, page, openPage, originItem]);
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
  const { notify, toast } = useToast();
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
  // A draft or quick input may contain the only copy of unsaved text.
  const expired =
    !!sessionUnavailable || (today.error instanceof ApiError && today.error.status === 401);
  const keepEditor = page.kind === 'draft' || (page.kind === 'home' && !!page.prefill);
  useEffect(() => {
    if (expired && !keepEditor) location.reload();
  }, [expired, keepEditor]);
  return (
    <>
      <AppShell
        projects={projects}
        project={project}
        page={page}
        onNavigate={openPage}
        mergeCount={mergeCount}
        mergeNeedsCount={mergeNeeds.length}
        summary={data?.summary}
        needs={items}
        connection={live.connection}
        canSelect={identity.role === 'owner'}
        onBell={(button) => setBell(bell ? null : button)}
        notices={
          bell && (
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
          )
        }
        banners={
          <>
            <ConnectionBanner banner={live.banner} onDismiss={live.dismiss} />
            <PolicyBanner
              mismatch={Boolean(policyStatus.data?.mismatch)}
              baseBranch={policyStatus.data?.baseBranch ?? project.targetBranch}
              trustedHash={policyStatus.data?.trustedHash}
              currentHash={policyStatus.data?.currentHash}
              onReview={() => setPolicyDrawerOpen(true)}
            />
          </>
        }
      >
        {expired && keepEditor && (
          <p role="alert">
            {tr(
              '当前无法核对会话，已保留输入并暂停提交。请从菜单栏重新连接。',
              'Session unavailable. Your input is preserved. Reconnect from the menu bar before submitting.',
            )}
          </p>
        )}
        {page.need && !originItem && (
          <section role="status">
            <p>
              {needsQuery.error
                ? tr(
                    '无法核对当前事项，请刷新。',
                    'Unable to verify this item. Refresh to try again.',
                  )
                : !needs
                  ? tr('正在核对待办…', 'Checking this item…')
                  : tr(
                      '原事项已处理、已变化或不在当前权限范围内。请查看最新待办。',
                      'This item was resolved, changed or is no longer available. Review current items.',
                    )}
            </p>
            {needsQuery.error && (
              <button type="button" className={b.secondary} onClick={() => void refresh()}>
                {tr('刷新', 'Refresh')}
              </button>
            )}
            {needs && previousTaskId && page.need.projectId === project.id && (
              <button
                type="button"
                className={b.secondary}
                onClick={() => openPage({ kind: 'task', taskId: previousTaskId }, true)}
              >
                {tr('查看任务现状', 'View current task')}
              </button>
            )}
            <button
              type="button"
              className={b.ghost}
              onClick={() => openPage({ kind: 'home', focusNeeds: true }, true)}
            >
              {tr('查看最新待办', 'View current items')}
            </button>
          </section>
        )}
        {page.kind === 'home' && page.prefill ? (
          <QuickDraft
            key={page.prefill.marker}
            request={page.prefill}
            project={project}
            offline={awaitingSnapshot || expired}
            onBack={() => openPage({ kind: 'home' }, true)}
            onCreated={(taskId) => {
              play('hop', taskId);
              openPage({ kind: 'draft', taskId }, true);
              void refresh();
            }}
            onLocated={openHandoff}
          />
        ) : missingNotice && openedNotice !== page ? null : page.kind === 'task' ? (
          <p>{tr('正在打开任务…', 'Opening task…')}</p>
        ) : page.kind === 'draft' ? (
          <div key={JSON.stringify([project.id, page.taskId])} hidden={missingNotice}>
            <DraftWorkspace
              project={project}
              identity={identity}
              handoff={page.handoff}
              onBack={() => openPage({ kind: 'home' }, true)}
              onRefresh={() => void refresh()}
            >
              {(repair) => (
                <DraftView
                  taskId={page.taskId}
                  canWrite={canDraft && !expired && !awaitingSnapshot && !missingNotice}
                  expectedRevision={page.handoff?.revision}
                  onRevisionAccepted={
                    page.handoff || page.need
                      ? () => openPage({ kind: 'draft', taskId: page.taskId }, true)
                      : undefined
                  }
                  onRepair={repair}
                  project={project}
                  onBack={() => openPage({ kind: 'home' })}
                  onStarted={(id) => {
                    play('celebrate', id);
                    openPage({ kind: 'home' });
                    const goal = rows?.find((row) => row.task.id === id)?.task.goal.trim();
                    const title = goal && Array.from(goal).length <= 32 ? goal : id.slice(0, 8);
                    notify(tr(`已启动任务「${title}」`, `Started task “${title}”`));
                    void refresh();
                  }}
                  onNavigate={navigateLocalHref}
                />
              )}
            </DraftWorkspace>
          </div>
        ) : page.kind === 'running' ? (
          <RunningView
            key={page.taskId}
            taskId={page.taskId}
            project={project}
            onBack={() => openPage({ kind: 'home' })}
            onOpenReport={(id) => openPage({ kind: 'report', taskId: id })}
            onOpenAgents={() =>
              openPage({ kind: 'agents', routingTask: page.taskId, need: page.need })
            }
            routingItem={
              page.need
                ? originItem
                : needs?.find(
                    (item) => item.taskId === page.taskId && item.retry?.action === 'retry_routing',
                  )
            }
            owner={isOwner}
            manage={isOwner || identity.role === 'coordinator'}
            userConsole={userConsole}
            onRoutingResolved={() => {
              if (page.need) openPage({ kind: 'running', taskId: page.taskId }, true);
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
            key={page.taskId}
            taskId={page.taskId}
            needs={needs}
            onSampleResolved={
              originItem?.kind === 'green_sample'
                ? () => openPage({ kind: 'report', taskId: page.taskId }, true)
                : undefined
            }
            allowApproval={isOwner && userConsole}
            canWrite={userConsole}
            project={project}
            onBack={() => openPage({ kind: 'home' })}
            onOpenMergeQueue={(entry) => {
              const notice =
                entry &&
                needs?.find(
                  (item) =>
                    item.kind === 'merge_blocked' &&
                    item.taskId === page.taskId &&
                    item.mergeBlock?.entryId === entry,
                );
              if (notice) openNeedItem(notice, needHref(notice));
              else openPage({ kind: 'merge', entry });
            }}
            onOpenTask={openTask}
          />
        ) : page.kind === 'agents' ? (
          <AgentFleet
            workflow={project.workflow}
            manage={isOwner && userConsole}
            routingTask={page.routingTask}
            onOpenTask={(id) =>
              page.need ? openPage({ kind: 'running', taskId: id, need: page.need }) : openTask(id)
            }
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
            onOpenDraft={(id) => openPage({ kind: 'draft', taskId: id })}
            onOpenRunning={(id) => openPage({ kind: 'running', taskId: id })}
            onOpenReport={(id) => openPage({ kind: 'report', taskId: id })}
          />
        ) : (
          <>
            <ErrorLine text={today.error?.message} />
            {page.kind === 'home' && (
              <div>
                <Hero
                  celebrating={event?.reaction === 'celebrate'}
                  startedGoal={
                    event?.reaction === 'celebrate' && event.taskId
                      ? rows?.find((row) => row.task.id === event.taskId)?.task.goal
                      : undefined
                  }
                  mood={data && needs ? mood(needs.length, data) : 'idle'}
                  greeting={hello}
                  canAsk={canDraft}
                  goal={goal}
                  onGoal={setGoal}
                  onAsk={() => void createDraft.run(goal.trim())}
                  busy={createDraft.state === 'pending'}
                  onManual={() => void createDraft.run(goal.trim(), true)}
                  onImport={() => setImportOpen(true)}
                />
                <ErrorLine text={createDraft.error} />
                {userConsole && <DraftFinder project={project} onOpen={openHandoff} />}
                <NeedsYou
                  needs={needs}
                  key={project.id}
                  headingRef={heading}
                  error={needsQuery.error}
                  onOpen={openNeedItem}
                />
                <RunningTasks
                  key={project.id}
                  rows={rows}
                  projectId={project.id}
                  onOpenAllTasks={() => openPage({ kind: 'all-tasks' })}
                  onOpenTask={openTask}
                />
                {toast}
              </div>
            )}
            {page.kind === 'merge' && (
              <MergeQueueView
                key={JSON.stringify([project.id, page.entry, page.need?.itemId])}
                project={project}
                entryId={page.entry}
                originTaskId={originItem?.taskId}
                originItem={originItem}
                needs={needs}
                canWrite={userConsole && !awaitingSnapshot && !needsQuery.error}
                onBack={() => openPage({ kind: 'home' })}
                onOpenTask={openTask}
                onOpenOlderMerges={() => openPage({ kind: 'all-tasks', filter: 'merged' })}
              />
            )}
          </>
        )}
      </AppShell>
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
      {canDraft && (
        <ImportDiscussionDialog
          open={importOpen}
          projectId={project.id}
          onClose={() => setImportOpen(false)}
          onImported={(taskId) => {
            setImportOpen(false);
            play('hop', taskId);
            openDraft(taskId);
            void refresh();
          }}
        />
      )}
    </>
  );
}

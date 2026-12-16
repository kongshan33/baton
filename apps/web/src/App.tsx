import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, connectSession } from './api';
import { Console } from './Console';
import { chooseProject } from './model';
import { AgentFleet } from './components/AgentFleet';
import { DraftEntryNotice } from './components/DraftLanding';
import { OnboardingWizard, type PendingWizardItem } from './components/OnboardingWizard';
import { localWizardOwner } from './components/wizardFirst';
import { useConsolePage } from './hooks/useConsolePage';
import { AppShell } from './components/AppShell';
import { ConfirmDialogHost } from './components/ConfirmDialog';
import { Header } from './components/Header';
import { ErrorLine } from './components/Message';
import { cx } from './cx';
import { openIn, projectHref } from './navigate';
import { useI18n } from './i18n';
import type { IdentityView, ProjectView } from './types';
import a from './styles/alert.module.css';
import b from './styles/button.module.css';
import s from './App.module.css';

/** Chooses the page state: signing in, no project, or the console for the selected project. */
export function App() {
  return (
    <>
      <AppContent />
      <ConfirmDialogHost />
    </>
  );
}

function AppContent() {
  const { locale, tr } = useI18n();
  const { page, openPage, previousPage } = useConsolePage();
  const entry =
    page.kind === 'draft' ? page.handoff : page.kind === 'home' ? page.prefill : undefined;
  const invalidEntry = page.kind === 'home' && page.invalidEntry;
  const invalidReport = page.kind === 'home' && page.invalidReport;
  const inspection =
    page.kind === 'inspect' || page.kind === 'inspection'
      ? page
      : page.kind === 'draft'
        ? page.repair
        : undefined;
  const result = page.kind === 'report' ? page.locator : inspection;
  const needsSession =
    !!entry || invalidEntry || page.kind === 'draft' || !!result || !!invalidReport;
  const [dismissedPendingId, setDismissedPendingId] = useState<string | null>(null);
  const client = useQueryClient();
  const prevLocale = useRef(locale);
  useEffect(() => {
    if (prevLocale.current !== locale) {
      prevLocale.current = locale;
      void client.invalidateQueries();
    }
  }, [locale, client]);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const autoConnectTried = useRef(false);
  const identity = useQuery({
    queryKey: ['identity'],
    queryFn: ({ signal }) => api<IdentityView>('identity', {}, signal),
  });
  const isWildcardOwner = Boolean(
    identity.data && identity.data.role === 'owner' && identity.data.projects.includes('*'),
  );
  const projects = useQuery({
    queryKey: ['projects'],
    queryFn: ({ signal }) => api<ProjectView[]>('projects_list', {}, signal),
    refetchInterval: 60_000,
    enabled: !!identity.data,
  });
  // A direct draft URL may omit project. Pin the first selection for this
  // visit so a background lastSelected change cannot replace a live editor.
  const visit = useRef<{ page: typeof page; projectId: string } | undefined>(undefined);
  const activeProjects =
    projects.data?.filter(
      (p) =>
        (!p.lifecycle || p.lifecycle === 'active') &&
        (isWildcardOwner || identity.data?.projects.includes(p.id)),
    ) ?? [];
  const wanted = new URLSearchParams(location.search).get('project');
  const boundProject =
    result?.projectId ??
    entry?.projectId ??
    (page.kind === 'draft'
      ? (wanted ?? (visit.current?.page === page ? visit.current.projectId : null))
      : null);
  const project = boundProject
    ? activeProjects.find((p) => p.id === boundProject)
    : chooseProject(activeProjects, wanted);
  useEffect(() => {
    visit.current = page.kind === 'draft' && project ? { page, projectId: project.id } : undefined;
  }, [page, project]);
  const pendingWizards = useQuery({
    queryKey: [
      'wizard-pending',
      identity.data?.id,
      identity.data?.channelClass,
      identity.data?.projects,
    ],
    queryFn: async () => {
      try {
        return await api<PendingWizardItem[]>('wizard_pending');
      } catch (e) {
        if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return [];
        throw e;
      }
    },
    enabled: isWildcardOwner && (!identity.data?.channelClass || localWizardOwner(identity.data)),
  });
  const unauthenticated = identity.error instanceof ApiError && identity.error.status === 401;
  const reconnect = useCallback(async () => {
    try {
      await connectSession();
      setSessionError(null);
      await client.invalidateQueries();
    } catch (e) {
      setSessionError(
        e instanceof Error
          ? e.message
          : tr('连接本地工作台失败', 'Failed to connect to local console'),
      );
    }
  }, [client, tr]);
  useEffect(() => {
    if (!needsSession && unauthenticated && !autoConnectTried.current) {
      autoConnectTried.current = true;
      void reconnect();
    } else if (identity.data) {
      autoConnectTried.current = false;
    }
  }, [unauthenticated, identity.data, reconnect, needsSession]);
  const scope = JSON.stringify([
    identity.data?.id,
    identity.data?.role,
    identity.data?.identity,
    identity.data?.via,
    identity.data?.channelClass,
    identity.data?.projects.slice().sort(),
  ]);
  const previousScope = useRef(scope);
  useEffect(() => {
    if (previousScope.current === scope) return;
    previousScope.current = scope;
    client.removeQueries({
      type: 'inactive',
      predicate: (query) =>
        [
          'today',
          'needs-you',
          'task-report',
          'task-detail',
          'merge-queue',
          'delivery-history',
        ].includes(String(query.queryKey[0])),
    });
  }, [client, scope]);
  if (
    invalidReport ||
    (result &&
      (identity.error ||
        projects.error ||
        (identity.data &&
          projects.data &&
          (!project ||
            identity.data.identity !== 'user' ||
            identity.data.via !== 'command_center' ||
            (inspection &&
              (identity.data.role !== 'owner' || identity.data.channelClass !== 'local'))))))
  ) {
    return (
      <main className={s.standalone}>
        <p className={cx(a.callout, a.warn)} role="alert">
          {tr(
            '结果链接已失效或当前无权访问。请从今天重新选择。',
            'This result link has expired or is inaccessible. Choose a result from Today.',
          )}
        </p>
        <a className={b.secondary} href="/">
          {tr('返回今天', 'Back to Today')}
        </a>
      </main>
    );
  }
  if (
    invalidEntry ||
    (needsSession && ((!identity.data && identity.error) || (!projects.data && projects.error)))
  )
    return (
      <main className={s.standalone}>
        <DraftEntryNotice />
      </main>
    );
  if (identity.data && projects.data) {
    const user = identity.data;
    if (
      (boundProject && (!project || (!isWildcardOwner && !user.projects.includes(boundProject)))) ||
      (entry &&
        (user.identity !== 'user' ||
          user.via !== 'command_center' ||
          ('marker' in entry && user.role !== 'owner')))
    )
      return (
        <main className={s.standalone}>
          <DraftEntryNotice
            prefill={!!entry && 'marker' in entry}
            onBack={() => location.replace('/')}
          />
        </main>
      );
    const pending =
      isWildcardOwner && pendingWizards.data?.length
        ? (pendingWizards.data.find((w) => w.projectId !== dismissedPendingId) ?? null)
        : null;
    const wizardId = page.kind === 'onboarding' ? page.projectId : pending?.projectId;
    const canConfigure = localWizardOwner(user, wizardId);
    const onboarding = page.kind === 'onboarding';
    if (
      (onboarding ||
        (!project && isWildcardOwner) ||
        (pending && !wanted && page.kind === 'home' && !needsSession)) &&
      ((!canConfigure && user.channelClass) || identity.error || projects.error)
    ) {
      return (
        <main className={s.standalone}>
          <DraftEntryNotice />
        </main>
      );
    }
    if (
      project &&
      !(canConfigure && onboarding) &&
      (!pending || needsSession || page.need || (canConfigure && (wanted || page.kind !== 'home')))
    )
      return (
        <Console
          key={JSON.stringify([scope, project.id])}
          scope={scope}
          sessionUnavailable={!!identity.error || !!projects.error}
          page={page}
          previousPage={previousPage}
          openPage={openPage}
          identity={identity.data}
          projects={projects.data.filter((p) => isWildcardOwner || user.projects.includes(p.id))}
          project={project}
        />
      );
    const setupPage = page.kind === 'agents' || onboarding ? page : { kind: 'onboarding' as const };
    return (
      <AppShell
        page={isWildcardOwner || canConfigure ? setupPage : page}
        project={
          canConfigure && onboarding
            ? wizardId
              ? activeProjects.find((p) => p.id === wizardId)
              : project
            : undefined
        }
        projects={canConfigure && onboarding ? activeProjects : undefined}
        onNavigate={(target) => openPage(target, { clearTrail: true })}
        canSelect={isWildcardOwner}
        connection={
          isWildcardOwner || canConfigure
            ? { text: '', connected: true }
            : { text: tr('没有可访问的项目', 'No accessible projects'), connected: false }
        }
      >
        {page.kind === 'agents' ? (
          <AgentFleet
            manage={
              identity.data.role === 'owner' &&
              identity.data.identity === 'user' &&
              identity.data.via === 'command_center'
            }
            returnTo={
              previousPage?.kind === 'onboarding'
                ? {
                    context: tr(
                      '来自添加项目向导 · 完成角色认证后可返回继续配置。',
                      'From project setup wizard · Return to continue setup after certifying roles.',
                    ),
                    label: tr('返回添加项目', 'Back to Add project'),
                    onReturn: () => openPage(previousPage),
                  }
                : undefined
            }
          />
        ) : (
          (isWildcardOwner || canConfigure) &&
          (pendingWizards.isPending && isWildcardOwner && !onboarding ? (
            <p>{tr('正在加载…', 'Loading…')}</p>
          ) : (
            <OnboardingWizard
              key={scope}
              initialProjectId={wizardId ?? null}
              manualChoices={canConfigure}
              savedGoal={
                canConfigure && onboarding && page.projectId
                  ? { identity: user, projects: projects.data, openPage }
                  : undefined
              }
              onClose={
                project && canConfigure
                  ? () => {
                      if (wizardId) setDismissedPendingId(wizardId);
                      openPage({ kind: 'home' });
                    }
                  : project && pending
                    ? () => setDismissedPendingId(pending.projectId)
                    : undefined
              }
              onSelectProject={(pid) => {
                setDismissedPendingId(pid);
                void client.invalidateQueries({ queryKey: ['projects'] });
                void client.invalidateQueries({ queryKey: ['wizard-pending'] });
                if (project && project.id !== pid) {
                  void openIn(pid, projectHref(pid), project.id, { canSelect: true });
                } else if (onboarding) openPage({ kind: 'home' });
              }}
              onOpenAgents={() =>
                openPage(
                  { kind: 'agents' },
                  { from: { kind: 'onboarding', ...(wizardId ? { projectId: wizardId } : {}) } },
                )
              }
              onOpenSettings={(pid) => {
                setDismissedPendingId(pid);
                location.assign('/?' + new URLSearchParams({ project: pid, view: 'settings' }));
              }}
              onProjectsChanged={() => {
                void client.invalidateQueries({ queryKey: ['projects'] });
                void client.invalidateQueries({ queryKey: ['wizard-pending'] });
              }}
            />
          ))
        )}
      </AppShell>
    );
  }
  const connection = unauthenticated
    ? { text: tr('正在连接工作台', 'Connecting to console'), connected: false }
    : { text: tr('等待连接', 'Connecting'), connected: false };
  const error =
    sessionError ?? (unauthenticated ? null : (identity.error ?? projects.error)?.message);
  return (
    <>
      <Header title="Baton" connection={connection} />
      <main className={s.standalone}>
        <ErrorLine text={error} />
        {unauthenticated && sessionError && (
          <button type="button" className={b.primary} onClick={() => void reconnect()}>
            {tr('重新连接', 'Reconnect')}
          </button>
        )}
      </main>
    </>
  );
}

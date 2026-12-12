import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, connectSession } from './api';
import { Console } from './Console';
import { chooseProject } from './model';
import { AgentFleet } from './components/AgentFleet';
import { OnboardingWizard, type PendingWizardItem } from './components/OnboardingWizard';
import { useConsolePage } from './hooks/useConsolePage';
import { Header } from './components/Header';
import { ErrorLine } from './components/Message';
import { openIn, projectHref } from './navigate';
import { useI18n } from './i18n';
import type { IdentityView, ProjectView } from './types';
import b from './styles/button.module.css';
import s from './App.module.css';
const none = () => {};
/** Chooses the page state: signing in, no project, or the console for the selected project. */
export function App() {
  const { locale, tr } = useI18n();
  const { page, openPage } = useConsolePage();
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
    queryFn: () => api<IdentityView>('identity'),
  });
  const isWildcardOwner = Boolean(
    identity.data && identity.data.role === 'owner' && identity.data.projects.includes('*'),
  );
  const projects = useQuery({
    queryKey: ['projects'],
    queryFn: () => api<ProjectView[]>('projects_list'),
    refetchInterval: 60_000,
    enabled: !!identity.data,
  });
  const pendingWizards = useQuery({
    queryKey: ['wizard-pending'],
    queryFn: async () => {
      try {
        return await api<PendingWizardItem[]>('wizard_pending');
      } catch (e) {
        if (e instanceof ApiError && (e.status === 404 || e.status === 403)) return [];
        throw e;
      }
    },
    enabled: isWildcardOwner,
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
    if (unauthenticated && !autoConnectTried.current) {
      autoConnectTried.current = true;
      void reconnect();
    } else if (identity.data) {
      autoConnectTried.current = false;
    }
  }, [unauthenticated, identity.data, reconnect]);
  if (identity.data && projects.data) {
    const activeProjects = projects.data.filter((p) => !p.lifecycle || p.lifecycle === 'active');
    const wanted = new URLSearchParams(location.search).get('project');
    const project = chooseProject(activeProjects, wanted);
    const pending =
      isWildcardOwner && pendingWizards.data?.length
        ? (pendingWizards.data.find((w) => w.projectId !== dismissedPendingId) ?? null)
        : null;
    if (project && !pending)
      return (
        <Console
          page={page}
          openPage={openPage}
          identity={identity.data}
          projects={projects.data}
          project={project}
        />
      );
    if (isWildcardOwner) {
      return (
        <>
          <Header
            projects={projects.data}
            project={null}
            nav
            needs={null}
            connection={{ text: tr('后台运行中', 'Running in background'), connected: true }}
            onBell={none}
            agentsActive={page.kind === 'agents'}
            onPanel={(kind) => {
              if (kind === 'agents') openPage({ kind: 'agents' });
            }}
          />
          <main className={s.main}>
            {page.kind === 'agents' ? (
              <AgentFleet manage />
            ) : pendingWizards.isPending ? (
              <p>{tr('正在加载…', 'Loading…')}</p>
            ) : (
              <OnboardingWizard
                initialProjectId={pending?.projectId ?? null}
                onClose={
                  project && pending ? () => setDismissedPendingId(pending.projectId) : undefined
                }
                onSelectProject={(pid) => {
                  setDismissedPendingId(pid);
                  void client.invalidateQueries({ queryKey: ['projects'] });
                  void client.invalidateQueries({ queryKey: ['wizard-pending'] });
                  if (project && project.id !== pid) {
                    void openIn(pid, projectHref(pid), project.id, { canSelect: true });
                  }
                }}
                onOpenAgents={() => openPage({ kind: 'agents' })}
                onOpenSettings={(pid) => {
                  setDismissedPendingId(pid);
                  location.assign('/?' + new URLSearchParams({ project: pid, view: 'settings' }));
                }}
                onProjectsChanged={() => {
                  void client.invalidateQueries({ queryKey: ['projects'] });
                  void client.invalidateQueries({ queryKey: ['wizard-pending'] });
                }}
              />
            )}
          </main>
        </>
      );
    }
    return (
      <>
        <Header
          projects={[]}
          project={null}
          nav
          needs={null}
          connection={{ text: tr('没有可访问的项目', 'No accessible projects'), connected: false }}
          onBell={none}
          agentsActive={page.kind === 'agents'}
          onPanel={(kind) => {
            if (kind === 'agents') openPage({ kind: 'agents' });
          }}
        />
        <main className={s.main}>
          {page.kind === 'agents' && <AgentFleet manage={identity.data.role === 'owner'} />}
        </main>
      </>
    );
  }
  const connection = unauthenticated
    ? { text: tr('正在连接工作台', 'Connecting to console'), connected: false }
    : { text: tr('等待连接', 'Connecting'), connected: false };
  const error =
    sessionError ?? (unauthenticated ? null : (identity.error ?? projects.error)?.message);
  return (
    <>
      <Header
        projects={[]}
        project={null}
        nav={false}
        needs={null}
        connection={connection}
        onBell={none}
        onPanel={none}
      />
      <main className={s.main}>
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

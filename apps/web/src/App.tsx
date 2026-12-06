import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, connectSession } from './api';
import { Console } from './Console';
import { chooseProject } from './model';
import { AgentFleet } from './components/AgentFleet';
import { OnboardingWizard, type PendingWizardItem } from './components/OnboardingWizard';
import { useView } from './hooks/useView';
import { Header } from './components/Header';
import { ErrorLine } from './components/Message';
import { openIn, projectHref } from './navigate';
import type { IdentityView, ProjectView } from './types';
import b from './styles/button.module.css';
import s from './App.module.css';
const idle = { text: '等待连接', connected: false };
const none = () => {};
/** Chooses the page state: signing in, no project, or the console for the selected project. */
export function App() {
  const [emptyView, selectEmptyView] = useView();
  const [dismissedPendingId, setDismissedPendingId] = useState<string | null>(null);
  const client = useQueryClient();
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
      setSessionError(e instanceof Error ? e.message : '连接本地工作台失败');
    }
  }, [client]);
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
      return <Console identity={identity.data} projects={projects.data} project={project} />;
    if (isWildcardOwner) {
      return (
        <>
          <Header
            projects={projects.data}
            project={null}
            nav
            needs={null}
            connection={{ text: '后台运行中', connected: true }}
            onBell={none}
            agentsActive={emptyView === 'agents'}
            onPanel={(kind) => {
              if (kind === 'agents') selectEmptyView('agents');
            }}
          />
          <main className={s.main}>
            {emptyView === 'agents' ? (
              <AgentFleet manage />
            ) : pendingWizards.isPending ? (
              <p>正在加载…</p>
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
                onOpenAgents={() => selectEmptyView('agents')}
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
          connection={{ text: '没有可访问的项目', connected: false }}
          onBell={none}
          agentsActive={emptyView === 'agents'}
          onPanel={(kind) => {
            if (kind === 'agents') selectEmptyView('agents');
          }}
        />
        <main className={s.main}>
          {emptyView === 'agents' && <AgentFleet manage={identity.data.role === 'owner'} />}
        </main>
      </>
    );
  }
  const connection = unauthenticated ? { text: '正在连接工作台', connected: false } : idle;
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
            重新连接
          </button>
        )}
      </main>
    </>
  );
}

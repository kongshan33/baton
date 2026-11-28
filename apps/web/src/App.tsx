import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError, login } from './api';
import { Console } from './Console';
import { chooseProject } from './model';
import { Header } from './components/Header';
import { Login } from './components/Login';
import { ErrorLine } from './components/Message';
import type { IdentityView, ProjectView } from './types';
import s from './App.module.css';
const idle = { text: '等待连接', connected: false };
const none = () => {};
/** Chooses the page state: signing in, no project, or the console for the selected project. */
export function App() {
  const client = useQueryClient();
  const [loginError, setLoginError] = useState<string | null>(null);
  const identity = useQuery({
    queryKey: ['identity'],
    queryFn: () => api<IdentityView>('identity'),
  });
  const projects = useQuery({
    queryKey: ['projects'],
    queryFn: () => api<ProjectView[]>('projects_list'),
    enabled: !!identity.data,
  });
  const unauthenticated = identity.error instanceof ApiError && identity.error.status === 401;
  if (identity.data && projects.data) {
    const wanted = new URLSearchParams(location.search).get('project');
    const project = chooseProject(
      projects.data.filter((p) => !p.lifecycle || p.lifecycle === 'active'),
      wanted,
    );
    if (project)
      return <Console identity={identity.data} projects={projects.data} project={project} />;
    return (
      <>
        <Header
          projects={[]}
          project={null}
          nav
          needs={null}
          connection={{ text: '没有可访问的项目', connected: false }}
          onBell={none}
          onPanel={none}
        />
        <main className={s.main}>
          <ErrorLine text={null} />
        </main>
      </>
    );
  }
  const connection = unauthenticated ? { text: '等待本地认证', connected: false } : idle;
  const error =
    loginError ?? (unauthenticated ? null : (identity.error ?? projects.error)?.message);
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
        {unauthenticated && (
          <Login
            onSubmit={async (token) => {
              try {
                await login(token);
                setLoginError(null);
                await client.invalidateQueries();
                return true;
              } catch (e) {
                setLoginError(e instanceof Error ? e.message : '登录失败');
                return false;
              }
            }}
          />
        )}
      </main>
    </>
  );
}

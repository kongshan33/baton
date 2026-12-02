import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from './api';
import { ContractDialog } from './components/ContractDialog';
import { DraftView } from './components/DraftView';
import { Header, type PanelKind } from './components/Header';
import { Hero } from './components/Hero';
import { ImportDiscussionDialog } from './components/ImportDiscussionDialog';
import { ErrorLine, ResultLine } from './components/Message';
import { NeedsYou } from './components/NeedsYou';
import { Agents, PanelDialog } from './components/PanelDialog';
import { PolicyBanner } from './components/PolicyBanner';
import { PolicyDiffDrawer } from './components/PolicyDiffDrawer';
import { RunningTasks } from './components/RunningTasks';
import { useRescueFocus } from './hooks/useRescueFocus';
import { useTodayEvents } from './hooks/useTodayEvents';
import { ConnectionBanner } from './components/ConnectionBanner';
import { NoticePanel } from './components/NoticePanel';
import { useNeedsYou, canReadAllProjects } from './hooks/useNeedsYou';
import { localNeedItems } from './model';
import { openIn } from './navigate';
import { views, useView } from './hooks/useView';
import { NeedsItems } from './components/NeedsItems';
import { workspaceUrl } from './model';
import { deriveNeeds, deriveRows, greeting, mood } from './model';
import type { IdentityView, PolicyStatusView, ProjectView, TodayView } from './types';
import s from './App.module.css';
function readDraftId(): string | null {
  return new URLSearchParams(location.search).get('draft');
}

interface Props {
  identity: IdentityView;
  projects: ProjectView[];
  project: ProjectView;
}
/** The signed-in "today" page for one project. */
export function Console({ identity, projects, project }: Props) {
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
  const globalNeeds = useNeedsYou(identity);
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: ['today', project.id] }),
      client.invalidateQueries({ queryKey: ['policy-status', project.id] }),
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
  const needs = useMemo(() => (data ? deriveNeeds(data) : null), [data]);
  const rows = useMemo(() => (data ? deriveRows(data) : null), [data]);
  const [view, selectView] = useView();
  const items = canReadAllProjects(identity)
    ? globalNeeds.items
    : needs && [...localNeedItems(needs, project), ...(project.notices ?? [])];
  const [hello] = useState(() => greeting(new Date().getHours()));
  const [goal, setGoal] = useState('');
  const [contract, setContract] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [policyDrawerOpen, setPolicyDrawerOpen] = useState(false);
  const [draftId, setDraftId] = useState<string | null>(readDraftId);
  useEffect(() => {
    const onPop = () => setDraftId(readDraftId());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  const openDraft = useCallback((id: string | null) => {
    const params = new URLSearchParams(location.search);
    if (id) params.set('draft', id);
    else params.delete('draft');
    const query = params.toString();
    history.pushState(null, '', (location.pathname || '/') + (query ? '?' + query : ''));
    setDraftId(id);
  }, []);
  const [panel, setPanel] = useState<PanelKind | null>(() => {
    const query = new URLSearchParams(location.search);
    return query.get('view') === 'settings' || query.get('panel') === 'checks' ? 'settings' : null;
  });
  const [result, setResult] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  useRescueFocus(heading);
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
        needs={items?.length ?? 0}
        connection={live.connection}
        canSelect={identity.role === 'owner'}
        onBell={(button) => setBell(bell ? null : button)}
        onPanel={setPanel}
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
            onOpen={(item, href) => {
              void openIn(item.projectId, href, project.id, {
                canSelect: identity.role === 'owner',
              });
            }}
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
        {draftId ? (
          <DraftView
            taskId={draftId}
            project={project}
            onBack={() => openDraft(null)}
            onStarted={(id) => {
              openDraft(null);
              setResult('已启动任务「' + id + '」。');
              void refresh();
            }}
          />
        ) : (
          <>
            <nav className={s.regions} aria-label="工作区域">
              {views.map((v) => (
                <button
                  key={v.id}
                  aria-current={view === v.id ? 'page' : undefined}
                  onClick={() => selectView(v.id)}
                >
                  {v.label}
                </button>
              ))}
            </nav>
            {data?.summary && (
              <p className={s.summary}>
                今天交付 <b>{data.summary.delivered}</b> 个任务，你介入了{' '}
                <b>{data.summary.interventions}</b> 次
              </p>
            )}
            <ErrorLine text={today.error?.message} />
            {view === 'tasks' && (
              <div>
                <Hero
                  mood={data && needs ? mood(needs, data) : 'idle'}
                  greeting={hello}
                  canAsk={['owner', 'coordinator'].includes(identity.role)}
                  goal={goal}
                  onGoal={setGoal}
                  onAsk={() => setContract(true)}
                  onImport={() => setImportOpen(true)}
                />
                <NeedsYou
                  needs={needs}
                  projectId={project.id}
                  headingRef={heading}
                  onOpenDraft={(id) => openDraft(id)}
                />
                <RunningTasks rows={rows} projectId={project.id} />
                <ResultLine text={result} />
              </div>
            )}
            {view === 'needs' && (
              <section>
                <h2>需要你</h2>
                {globalNeeds.error && <ErrorLine text={globalNeeds.error} />}
                {!items ? (
                  '正在读取…'
                ) : items.length ? (
                  <NeedsItems
                    items={items}
                    currentProjectId={project.id}
                    onOpen={(item, href) =>
                      void openIn(item.projectId, href, project.id, {
                        canSelect: identity.role === 'owner',
                      })
                    }
                  />
                ) : (
                  '没有需要你处理的事项。'
                )}
              </section>
            )}
            {view === 'agents' && (
              <section>
                <h2>Agent 舰队</h2>
                <Agents project={project} />
              </section>
            )}
            {view === 'merge' && (
              <section>
                <h2>合并队列</h2>
                {!data?.mergeQueue ? (
                  '暂无队列数据。'
                ) : !data.mergeQueue.length ? (
                  '目前没有待合并的任务。'
                ) : (
                  <ol>
                    {data.mergeQueue.map((m, i) => (
                      <li key={i}>
                        <a href={workspaceUrl(project.id, m.taskId)}>{m.taskId}</a> · {m.state}
                      </li>
                    ))}
                  </ol>
                )}
              </section>
            )}
            {view === 'report' && (
              <section>
                <h2>汇报</h2>
                <p>交付数只统计已通过最终门禁的任务。</p>
                <a href={workspaceUrl(project.id)}>查看项目工作台 →</a>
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
          setResult('已提交任务「' + submitted + '」。');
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

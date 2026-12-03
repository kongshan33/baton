import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { api, logout } from '../api';
import { cx } from '../cx';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import type { AgentView, IdentityView, ProjectView } from '../types';
import type { PanelKind } from './Header';
import d from './Dialog.module.css';
interface Props {
  kind: PanelKind | null;
  project: ProjectView | null;
  identity: IdentityView;
  onClose: () => void;
}
const titles: Record<PanelKind, string> = {
  agents: '项目 Agent',
  settings: '本地设置',
  'add-project': '添加项目',
};
export function PanelDialog({ kind, project, identity, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    if (kind && el && !el.open) el.showModal();
    if (!kind && el?.open) el.close();
  }, [kind]);
  return (
    <dialog
      ref={dialog}
      className={cx(f.surface, d.dialog)}
      aria-labelledby="panel-title"
      onClose={onClose}
    >
      <h2 id="panel-title" className={d.heading}>
        {kind ? titles[kind] : ''}
      </h2>
      <div className={d.body}>
        {kind === 'add-project' && (
          <p>项目导入向导尚未开放。当前版本支持在初始化本地服务时注册项目。</p>
        )}
        {kind === 'agents' && project && <Agents project={project} />}
        {kind === 'settings' && <Settings project={project} identity={identity} />}
      </div>
      <form method="dialog">
        <button className={b.ghost}>关闭</button>
      </form>
    </dialog>
  );
}
export function Agents({ project }: { project: ProjectView }) {
  const agents = useQuery({
    queryKey: ['agents'],
    queryFn: () => api<AgentView[]>('agents_list'),
    staleTime: 0,
  });
  if (agents.error) return <>{agents.error.message}</>;
  if (!agents.data) return <>正在读取…</>;
  const ids = [project.workflow.developer, ...project.workflow.reviewers];
  const assigned = agents.data.filter((a) => ids.includes(a.id));
  const others = agents.data.filter((a) => !ids.includes(a.id));
  if (!assigned.length && !others.length) return <>当前项目没有已注册 Agent。</>;
  const renderRow = (a: AgentView) => {
    const roles = [a.developer && '开发', a.reviewer && '独立审查'].filter(Boolean);
    return (
      <p key={a.id}>{a.id + ' · ' + a.version + ' · ' + (roles.join('、') || '尚无已验证角色')}</p>
    );
  };
  return (
    <>
      {assigned.map(renderRow)}
      {others.length > 0 && (
        <>
          <p>其他已注册 Agent（未配置到当前项目）</p>
          {others.map(renderRow)}
        </>
      )}
    </>
  );
}
function Settings({ project, identity }: { project: ProjectView | null; identity: IdentityView }) {
  const out = useMutation({
    mutationFn: logout,
    onSuccess: () => location.reload(),
  });
  return (
    <>
      <p>当前项目 · {project?.name ?? '无'}</p>
      <p>本地身份 · {identity.id}</p>
      <button className={b.ghost} onClick={() => out.mutate()}>
        退出工作台
      </button>
      {out.error && <p>{out.error.message}</p>}
    </>
  );
}

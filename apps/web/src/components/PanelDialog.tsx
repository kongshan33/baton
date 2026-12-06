import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { logout } from '../api';
import { cx } from '../cx';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import type { IdentityView, ProjectView } from '../types';
import d from './Dialog.module.css';
interface Props {
  kind: 'settings' | null;
  project: ProjectView | null;
  identity: IdentityView;
  onClose: () => void;
}
const titles: Record<'settings', string> = {
  settings: '本地设置',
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
        {kind === 'settings' && <Settings project={project} identity={identity} />}
      </div>
      <form method="dialog">
        <button className={b.ghost}>关闭</button>
      </form>
    </dialog>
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

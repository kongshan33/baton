import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { logout } from '../api';
import { cx } from '../cx';
import { useI18n } from '../i18n';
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
export function PanelDialog({ kind, project, identity, onClose }: Props) {
  const { tr } = useI18n();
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
        {kind === 'settings' ? tr('本地设置', 'Local Settings') : ''}
      </h2>
      <div className={d.body}>
        {kind === 'settings' && <Settings project={project} identity={identity} />}
      </div>
      <form method="dialog">
        <button className={b.ghost}>{tr('关闭', 'Close')}</button>
      </form>
    </dialog>
  );
}
function Settings({ project, identity }: { project: ProjectView | null; identity: IdentityView }) {
  const { tr } = useI18n();
  const out = useMutation({
    mutationFn: logout,
    onSuccess: () => location.reload(),
  });
  return (
    <>
      <p>
        {tr('当前项目', 'Current project')} · {project?.name ?? tr('无', 'None')}
      </p>
      <p>
        {tr('本地身份', 'Local identity')} · {identity.id}
      </p>
      <button className={b.ghost} onClick={() => out.mutate()}>
        {tr('退出工作台', 'Sign out')}
      </button>
      {out.error && <p>{out.error.message}</p>}
    </>
  );
}

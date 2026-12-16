import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useI18n } from '../i18n';
import {
  confirmDiscard,
  useConfirmLeave,
  useDetourBack,
  type OpenPage,
} from '../hooks/useConsolePage';
import type { IdentityView, ProjectView, WizardFirstInput, WizardRequirement } from '../types';
import { AgentFleet } from './AgentFleet';
import { ReturnBanner } from './ReturnBanner';
import { SettingsView, type SettingsSection } from './SettingsView';
import { SubpageTopline } from './TaskDetail';
import { useHeaderTitle } from './TaskHeaderSlot';
import { canReadChecks, FirstChecks } from './FirstChecks';
import { useFirstGoal } from './useFirstGoal';
import { destinationPage } from './wizardFirst';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import s from './FirstProject.module.css';

export interface FirstContext {
  identity: IdentityView;
  projects: ProjectView[];
  openPage: OpenPage;
}

function GoalFields({
  value,
  onChange,
  disabled,
}: {
  value: WizardFirstInput;
  onChange: (next: WizardFirstInput) => void;
  disabled?: boolean;
}) {
  const { tr } = useI18n();
  return (
    <fieldset className={s.fields} disabled={disabled}>
      <legend>{tr('想让 Baton 做什么？', 'How can Baton help?')}</legend>
      <div className={s.choices}>
        {(['complete', 'inspect', 'repair'] as const).map((intent, index) => (
          <label key={intent}>
            <input
              type="radio"
              name="first-intent"
              checked={value.intent === intent}
              onChange={() => onChange({ ...value, intent })}
            />
            {
              [tr('帮我完成', 'Complete'), tr('帮我检查', 'Inspect'), tr('帮我修好', 'Repair')][
                index
              ]
            }
          </label>
        ))}
      </div>
      <label className={f.field}>
        {tr('已保存的目标', 'Saved goal')}
        <textarea
          autoComplete="off"
          maxLength={8192}
          rows={4}
          value={value.goal}
          onChange={(e) => onChange({ ...value, goal: e.target.value })}
          placeholder={tr(
            '可以稍后补充。请勿输入密钥或凭据。',
            'You can fill this in later. Omit secrets and credentials.',
          )}
        />
      </label>
      <small>
        {tr(
          '保存目标不会执行命令、调用模型或启动任务。',
          'Saving runs no commands, models or tasks.',
        )}
      </small>
    </fieldset>
  );
}

function Requirements({ rows }: { rows: WizardRequirement[] }) {
  const { tr } = useI18n();
  const states = {
    empty: tr('未设置', 'Unset'),
    detected: tr('已检测', 'Detected'),
    preparing: tr('准备中', 'Preparing'),
    ready: tr('已就绪', 'Ready'),
    skipped: tr('已跳过', 'Skipped'),
    changed: tr('已变化', 'Changed'),
    failed: tr('失败', 'Failed'),
    unavailable: tr('不可用', 'Unavailable'),
  };
  const groups = [
    tr('已检测', 'Detected'),
    tr('需要你确认', 'Needs your attention'),
    tr('稍后设置', 'Optional'),
  ];
  return groups.map((label, index) => {
    const items = rows.filter(
      (row) => (row.state === 'ready' ? 0 : row.requiredFor.length ? 1 : 2) === index,
    );
    return items.length ? (
      <section className={s.card} key={label}>
        <h2>{label}</h2>
        {items.map((row, i) => (
          <div className={s.row} key={row.kind + i}>
            <span>
              {row.text || row.code}
              {row.requiredFor.length > 0 && (
                <small>
                  {' '}
                  ·{' '}
                  {row.requiredFor
                    .map((path) =>
                      path === 'inspect'
                        ? tr('检查所需', 'For inspection')
                        : tr('开工所需', 'For start'),
                    )
                    .join(' / ')}
                </small>
              )}
            </span>
            <strong>{states[row.state] ?? tr('未知', 'Unknown')}</strong>
          </div>
        ))}
      </section>
    ) : null;
  });
}

export function FirstProject({
  context,
  projectId,
  legacy,
  onClose,
}: {
  context: FirstContext;
  projectId: string;
  legacy: ReactNode;
  onClose?: () => void;
}) {
  const { tr } = useI18n();
  const client = useQueryClient();
  const session = useFirstGoal(projectId);
  const { snapshot, busy, ack, input, blocked, editing, error, refresh, conflict, reconcile } =
    session;
  const [old, setOld] = useState(false);
  const [section, setSection] = useState<SettingsSection | 'agents'>();
  const [checking, setChecking] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const { view, wizard, jobs } = snapshot ?? {};
  const project = context.projects.find((p) => p.id === projectId);
  const active = !!project && (!project.lifecycle || project.lifecycle === 'active');
  const cp = view?.saved.checkpoint;
  const preparation = view?.preparation;
  const destination = view && destinationPage(view);
  const unsupported = view?.saved.status === 'unsupported';
  const locked = busy || checking || !!session.retry;
  const leaveMessage = tr('目标还未保存，确认离开？', 'Leave without saving the goal?');
  const leave = useConfirmLeave(!old && !session.legacy && session.dirty.current, leaveMessage);
  const { openPage } = context;
  useEffect(() => {
    if (ack === 'activate') void client.invalidateQueries({ queryKey: ['projects'] });
  }, [ack, client]);
  useEffect(() => {
    if (ack === 'continue' && view && active) {
      const page = destinationPage(view);
      if (page) openPage(page);
    }
  }, [ack, view, active, openPage]);
  useEffect(() => {
    heading.current?.focus();
  }, [editing, section, unsupported, conflict]);
  const back = useCallback(() => {
    setSection(undefined);
    void refresh();
  }, [refresh]);
  useHeaderTitle(
    section && project
      ? section === 'agents'
        ? tr('Agent 舰队', 'Agent Fleet')
        : `${tr('设置', 'Settings')} · ${project.name}`
      : null,
  );
  useDetourBack(Boolean(section && project), back);
  if (session.legacy || old)
    return (
      <>
        {session.dirty.current && (
          <p role="status">
            {tr(
              '此版本只支持原四步向导。以下目标仅保留在当前页面，请先复制。',
              'This version supports four-step setup only. Copy this unsaved goal before leaving.',
            )}{' '}
            <bdi>{input.goal}</bdi>
          </p>
        )}
        {legacy}
      </>
    );
  if (section && project)
    return (
      <>
        <ReturnBanner
          context={tr(
            '来自项目准备 · 调整完成后返回并重新核对准备条件。',
            'From project setup · Return to recheck requirements after changes.',
          )}
          label={tr('返回准备并重新核对', 'Return to setup and recheck')}
          onReturn={back}
        />
        {section === 'agents' ? (
          <AgentFleet manage workflow={project.workflow} />
        ) : (
          <SettingsView
            project={project}
            identity={context.identity}
            initialSection={section}
            onBack={() =>
              onClose ? onClose() : context.openPage({ kind: 'home' }, { clearTrail: true })
            }
          />
        )}
      </>
    );
  const missingGoal = cp && cp.intent !== 'inspect' && !cp.goal.trim();
  const canEdit = !!view && session.writable && !conflict && !session.retry;
  const gaps = preparation?.requirements.some((r) => r.requiredFor.length && r.state !== 'ready');
  const closeWithGuard = async () => {
    if (!onClose || busy || checking) return;
    if (leave.current && !(await confirmDiscard(leaveMessage))) return;
    leave.current = false;
    onClose();
  };
  return (
    <div className={s.page}>
      {onClose && (
        <SubpageTopline
          sectionLabel={tr('项目准备', 'Project setup')}
          onBack={() => void closeWithGuard()}
        />
      )}
      <header className={s.row}>
        <div>
          <strong>{wizard?.name ?? project?.name ?? projectId}</strong>
          <small> {wizard?.root ?? project?.repoPath}</small>
        </div>
        <div className={s.actions}>
          {!session.forbidden && (
            <button
              type="button"
              className={b.ghost}
              disabled={busy || checking}
              onClick={() => {
                if (ack === 'activate' && !active)
                  void client.invalidateQueries({ queryKey: ['projects'] });
                void refresh();
              }}
            >
              {tr('刷新进度', 'Refresh progress')}
            </button>
          )}
        </div>
      </header>
      <h1 tabIndex={-1} ref={heading}>
        {editing || !cp
          ? tr('恢复已保存的目标', 'Resume saved goal')
          : tr('只准备这次需要的内容', 'Prepare only what you need')}
      </h1>
      {busy && <p role="status">{tr('正在核对项目与目标…', 'Checking project and goal…')}</p>}
      {error && <p role="alert">{error}</p>}
      {view?.saved.status === 'empty' && !view.canFill && (
        <p role="status">
          {tr(
            '当前不可保存目标，输入仅保留在本页。',
            'Saving is unavailable. Input stays on this page.',
          )}
        </p>
      )}
      {unsupported && (
        <p role="alert">
          {tr(
            '暂不支持此目标记录。原记录已保留，不能写入。',
            'Unsupported goal. The record is preserved and read-only.',
          )}
        </p>
      )}
      {session.retry && (
        <button type="button" className={b.secondary} disabled={busy} onClick={session.retry}>
          {tr('按原请求重试', 'Retry original request')}
        </button>
      )}
      {(editing || session.dirty.current) && (
        <section className={s.card}>
          <GoalFields value={input} disabled={!canEdit || locked} onChange={session.edit} />
          {canEdit && (
            <div className={s.actions}>
              <button
                type="button"
                className={b.primary}
                disabled={blocked}
                onClick={() => session.save('save')}
              >
                {tr('保存目标并继续', 'Save goal and continue')}
              </button>
              <button
                type="button"
                className={b.secondary}
                disabled={blocked}
                onClick={() => session.save('skip')}
              >
                {tr('跳过，保存草稿', 'Skip and save draft')}
              </button>
              {cp && (
                <button
                  type="button"
                  className={b.ghost}
                  disabled={busy}
                  onClick={() => reconcile(false)}
                >
                  {tr('放弃修改', 'Discard changes')}
                </button>
              )}
            </div>
          )}
        </section>
      )}
      {wizard &&
        (wizard.step === 'knowledge' ||
          wizard.step === 'agents' ||
          (view?.saved.status === 'empty' &&
            (wizard.step !== 'setup' || wizard.completed.length > 0))) && (
          <button
            type="button"
            className={b.secondary}
            disabled={locked || session.dirty.current}
            onClick={() => setOld(true)}
          >
            {tr('继续原四步向导', 'Resume four-step setup')}
          </button>
        )}
      {conflict && view && (
        <section className={s.card}>
          <h2>{tr('核对项目中的最新目标', 'Review the latest saved goal')}</h2>
          <bdi>{cp?.goal}</bdi>
          <div className={s.actions}>
            <button
              type="button"
              className={b.secondary}
              disabled={locked}
              onClick={() => reconcile(false)}
            >
              {tr('使用当前记录', 'Use current record')}
            </button>
            {session.writable && (
              <button
                type="button"
                className={b.secondary}
                disabled={locked}
                onClick={() => reconcile(true)}
              >
                {tr('保留我的输入', 'Keep my edits')}
              </button>
            )}
          </div>
        </section>
      )}
      {view && cp && !editing && !conflict && !session.retry && (
        <>
          <section className={s.card}>
            <div className={s.row}>
              <strong>
                {cp.intent === 'complete'
                  ? tr('帮我完成', 'Complete')
                  : cp.intent === 'repair'
                    ? tr('帮我修好', 'Repair')
                    : tr('帮我检查', 'Inspect')}
              </strong>
              {canEdit && (
                <button
                  type="button"
                  className={b.ghostCompact}
                  disabled={locked}
                  onClick={() => session.edit(input)}
                >
                  {tr('编辑目标', 'Edit goal')}
                </button>
              )}
            </div>
            <bdi className={s.goal}>{cp.goal || tr('还没填写目标', 'No goal yet')}</bdi>
            {cp.state === 'skipped' && (
              <p role="status">
                {tr(
                  '已跳过准备并保存目标，未启动任务。',
                  'Setup skipped. Goal saved. Nothing started.',
                )}
              </p>
            )}
            {missingGoal && <p>{tr('请先补充目标再继续。', 'Add a goal before continuing.')}</p>}
            <small>
              {tr('可填写', 'Can edit')} {view.canFill ? '✓' : '—'} · {tr('可选改动', 'Can select')}{' '}
              {view.canChooseChanges ? '✓' : '—'} · {tr('可检查', 'Can inspect')}{' '}
              {view.canInspect ? '✓' : '—'} · {tr('可开工', 'Can start')}{' '}
              {view.canStart ? '✓' : '—'}
            </small>
          </section>
          {!preparation && (
            <p role="alert">
              {tr(
                '准备依据不可用，请刷新后重新核对。',
                'Preparation unavailable. Refresh to recheck.',
              )}
            </p>
          )}
          {gaps && (
            <p role="status">
              {tr(
                '还缺少必要条件。可以返回同一目标，补齐后再确认。',
                'Some requirements are missing. Return to this goal to confirm when ready.',
              )}
            </p>
          )}
          {preparation && <Requirements rows={preparation.requirements} />}
          {!wizard && (
            <p role="status">
              {tr(
                '未能读取仓库设置，请刷新或前往项目设置。',
                'Repository setup unavailable. Refresh or open project settings.',
              )}
            </p>
          )}
          {!jobs && (
            <p>
              {tr(
                '没有读到项目作业，请刷新核对。',
                'Project jobs unavailable. Refresh to recheck.',
              )}
            </p>
          )}
          {jobs
            ?.filter((j) => j.state !== 'passed')
            .map((j) => (
              <p key={j.id} role="status">
                {
                  {
                    detect: tr('检测', 'Detection'),
                    trial: tr('试跑', 'Trial'),
                    deps_build: tr('依赖缓存', 'Dependencies'),
                    certify: tr('角色认证', 'Certification'),
                  }[j.kind]
                }{' '}
                ·{' '}
                {j.state === 'interrupted'
                  ? tr('已中断，未重试', 'Interrupted, no retry')
                  : j.state === 'failed'
                    ? tr('失败，未重试', 'Failed, no retry')
                    : tr('等待作业完成', 'Waiting for job')}
              </p>
            ))}
          {preparation &&
            canReadChecks(preparation) &&
            wizard?.setup &&
            !busy &&
            cp.destination?.kind !== 'draft' && (
              <FirstChecks
                key={preparation.digest}
                setup={wizard.setup}
                checkpoint={cp}
                onDenied={session.denyAccess}
                preparation={preparation}
                jobs={jobs}
                onRefresh={refresh}
                onBusy={setChecking}
              />
            )}
          <div className={s.actions}>
            {active &&
              (['agents', 'checks', 'git', 'policy', 'deps'] as const).map((key, i) => (
                <button
                  key={key}
                  type="button"
                  className={b.secondary}
                  disabled={locked}
                  onClick={() => setSection(key)}
                >
                  {
                    [
                      tr('角色认证', 'Roles'),
                      tr('检查设置', 'Checks'),
                      tr('Git 设置', 'Git settings'),
                      tr('策略信任', 'Policy trust'),
                      tr('依赖缓存', 'Dependencies'),
                    ][i]
                  }
                </button>
              ))}
          </div>
          <footer className={s.card}>
            {cp.destination ? (
              destination && active ? (
                <button
                  type="button"
                  className={b.primary}
                  disabled={locked}
                  onClick={() => openPage(destination)}
                >
                  {cp.destination.kind === 'draft'
                    ? tr('返回原草稿确认', 'Review original draft')
                    : cp.destination.kind === 'inspection'
                      ? tr('返回原检查', 'Return to inspection')
                      : tr('选择已有改动', 'Choose changes')}
                </button>
              ) : (
                <p role="status">
                  {tr(
                    '原交接已启动、条件变化或暂不可访问。请核对原项目，不会重复创建。',
                    'The original handoff started, changed or is unavailable. Check the project. No duplicate will be created.',
                  )}
                </p>
              )
            ) : !active ? (
              <>
                <p>
                  {tr(
                    '仅启用这个项目。设置、命令和角色认证都需要另行确认。',
                    'Enable only this project. Settings, commands and certification require separate consent.',
                  )}
                </p>
                <button
                  type="button"
                  className={b.primary}
                  disabled={blocked || locked || !preparation || ack === 'activate'}
                  onClick={() => session.advance('activate')}
                >
                  {tr('启用这个项目', 'Enable this project')}
                </button>
              </>
            ) : (
              <>
                <p>
                  {tr(
                    '下一步还需确认。这里不会启动任务或检查。',
                    'Confirmation is still required. No task or inspection starts here.',
                  )}
                </p>
                <button
                  type="button"
                  className={b.primary}
                  disabled={blocked || locked || !preparation || !!missingGoal}
                  onClick={() => session.advance('continue')}
                >
                  {cp.intent === 'complete'
                    ? tr('创建草稿并核对', 'Create draft for review')
                    : tr('选择已有改动', 'Choose changes')}
                </button>
              </>
            )}
          </footer>
        </>
      )}
    </div>
  );
}

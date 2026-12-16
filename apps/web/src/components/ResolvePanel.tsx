import { useId, useLayoutEffect, useRef, useState } from 'react';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import type {
  DependencyPreview,
  ResolveAction,
  ResolveCommand,
  ResolveReceipt,
  ResolveRole,
  ResolveTarget,
} from '../types';
import b from '../styles/button.module.css';
import { CloseIcon } from './CloseIcon';
import { closeOnBackdropClick } from './dialogUtils';
import s from './ResolvePanel.module.css';

type Choice<T> = T extends unknown
  ? Omit<T, keyof ResolveTarget | 'version' | 'idempotencyKey'>
  : never;
export type ResolveChoice = Choice<ResolveCommand>;

interface Props {
  detail: ResolveAction;
  question?: string;
  receipt: ResolveReceipt | null;
  busy: boolean;
  onRefresh: () => void;
  onSettings: () => void;
  onFleet?: () => void;
  onSubmit: (choice: ResolveChoice) => void;
  embedded?: boolean;
}

type Copy = [string, string];
const reasons: Record<ResolveRole['reason'], Copy> = {
  login: [
    '登录失效。请在原工具中重新登录，回来后重新核对。',
    'Sign in again in the original tool, then recheck here.',
  ],
  quota: [
    '服务商额度受限，恢复时间未知。复验无法恢复额度，请在原工具中检查用量。',
    'Provider quota is limited. Reset time is unknown. Check usage in the original tool. Retesting cannot restore quota.',
  ],
  offline: [
    '工具离线或找不到启动文件，请检查安装与连接。',
    'The tool is offline or missing. Check the installation and connection.',
  ],
  cleanup_unconfirmed: [
    '尚未确认停写，等待工具释放执行权。',
    'Waiting for a confirmed stop and release of the tool.',
  ],
  busy: [
    '工具正在执行或认证，请等当前操作结束后重新核对。',
    'The tool is working or being certified. Recheck when the operation finishes.',
  ],
  identity_changed: [
    '版本或启动文件已变化，原认证失效。',
    'The version or launcher changed. The previous certification expired.',
  ],
  ineligible: [
    '未满足角色要求，请在设置中核对资格。',
    'Role requirements are unmet. Check eligibility in settings.',
  ],
  certification: ['缺少有效的角色认证。', 'This role needs a valid certification.'],
  passed: [
    '角色已通过认证，派工时还会核对独立性和容量。',
    'Certified. Dispatch will also check independence and capacity.',
  ],
};

const blocked: Record<NonNullable<ResolveAction['blockedBy']>, Copy> = {
  owner_required: [
    '仅项目所有者可在指挥台处理，请联系所有者。',
    'Ask the project owner to handle this in the command center.',
  ],
  stop_pending: [
    '尚未确认停写。仍保留执行权，暂不能重新派工。',
    'Waiting for a confirmed stop. Execution is still reserved and cannot be reassigned.',
  ],
  service_draining: [
    '服务正在停止，重连后请重新核对。',
    'The service is stopping. Recheck after reconnecting.',
  ],
  preview_unavailable: [
    '无法核实依赖变化与构建范围，暂不能提交决定。请稍后重新核对。',
    'Dependency changes and build scope are unverified. Recheck before deciding.',
  ],
  certifying: [
    '正在核对原操作，请等本次复验和接续处理结束。',
    'Wait for the existing role check and continuation to settle.',
  ],
};

const certification: Record<ResolveReceipt['certification'], Copy> = {
  none: ['未确认复验结果', 'No confirmed result'],
  certifying: ['正在复验角色', 'Retesting the role'],
  ready: ['复验已通过', 'Role check passed'],
  certification_failed: ['复验失败，请核对角色要求', 'Retest failed. Check the role requirements'],
  certification_blocked: ['复验受阻，请检查工具状态', 'Retest blocked. Check the tool status'],
  unknown: ['本次复验状态未知，请查询原回执', 'Retest status unknown. Check the original receipt'],
};

const continuationCopy: Record<ResolveReceipt['continuation'], Copy> = {
  requeued: [
    '已重新排队，实际派工请查看任务进度。',
    'Requeued. Check task progress for actual dispatch.',
  ],
  invalidated: [
    '接续已失效。请返回待办核对当前请求。',
    'Continuation expired. Check the current request in your inbox.',
  ],
  pending: [
    '自动接续待核对，尚无重新排队回执。',
    'Automatic continuation is pending. No requeue receipt yet.',
  ],
  manual: [
    '未选择自动继续。请按原请求核对派工资格。',
    'Manual continuation selected. Recheck eligibility on the original request.',
  ],
  none: ['尚无重新排队回执。', 'No requeue receipt yet.'],
};

export function ResolveResult({ receipt }: { receipt: ResolveReceipt }) {
  const { tr } = useI18n();
  const { action, certification: status, continuation, dependency, buildJobId } = receipt;
  const routing = action === 'reverify' || action === 'retry_routing';
  const approved = action === 'approve_dependency' && dependency === 'approved';
  return (
    <div className={s.note} role="status">
      <div>
        {action === 'reverify' && (
          <strong>
            {tr(...certification[status])}
            {receipt.attemptId && (
              <>
                {' '}
                · <code>{receipt.attemptId}</code>
              </>
            )}
          </strong>
        )}
        {routing ? (
          <p>{tr(...continuationCopy[continuation])}</p>
        ) : approved ? (
          <>
            <strong>{tr('已批准本次缓存构建', 'This cache build was approved')}</strong>
            <p>
              {buildJobId ? (
                <>
                  {tr(
                    '已创建构建任务，结果待核对',
                    'Build job created. Check the result separately',
                  )}{' '}
                  · <code>{buildJobId}</code>
                </>
              ) : (
                tr('尚未确认创建构建任务。', 'Build job creation is unconfirmed.')
              )}
            </p>
          </>
        ) : (
          <strong>
            {dependency === 'rejected' && action === 'reject_dependency'
              ? tr(
                  '已拒绝，本次不会联网或构建。',
                  'Rejected. No network access or build for this request.',
                )
              : tr('依赖决定尚未确认，请查询回执。', 'Decision unconfirmed. Check the receipt.')}
          </strong>
        )}
        {receipt.duplicate && (
          <p>
            {tr('已读回原操作，没有重复提交。', 'Original receipt retrieved. No duplicate action.')}
          </p>
        )}
      </div>
    </div>
  );
}

function Preview({ preview }: { preview: DependencyPreview }) {
  const { tr } = useI18n();
  return (
    <>
      <ul className={s.list} aria-label={tr('依赖变化', 'Dependency changes')}>
        {preview.changes.map(({ name, from, to }, index) => (
          <li key={index}>
            <strong>{name}</strong> · {from ?? tr('新增', 'New')} → {to ?? tr('移除', 'Removed')}
          </li>
        ))}
        <li>
          <strong>
            {preview.files.map((path) => (
              <code key={path}>{path}</code>
            ))}
          </strong>
          <p>
            {tr('锁文件摘要', 'Lockfile hash')} ·{' '}
            {preview.previousLockfileHash ?? tr('无旧摘要', 'No previous hash')} →{' '}
            {preview.lockfileHash}
          </p>
        </li>
      </ul>
      <section>
        <h3>{tr('这次授权的影响', 'What approval allows')}</h3>
        <dl className={s.scope}>
          <div>
            <dt>{tr('范围', 'Scope')}</dt>
            <dd>
              {preview.ecosystem} ·{' '}
              {tr('仅按以上版本构建一次缓存', 'One cache build for these versions only')}
            </dd>
          </div>
          <div>
            <dt>{tr('联网', 'Network')}</dt>
            <dd>
              {preview.network
                ? tr('构建期间允许联网', 'Allowed during this build')
                : tr('禁止联网', 'No network access')}
            </dd>
          </div>
          <div>
            <dt>{tr('安装脚本', 'Install scripts')}</dt>
            <dd>
              {preview.scripts
                ? tr('仅本次允许执行，全局设置不变', 'Allowed once. Global settings stay unchanged')
                : tr('禁止执行', 'Disabled')}
            </dd>
          </div>
        </dl>
        <p className={s.note}>
          {tr(
            '拒绝后保留任务，本次不会联网或构建缓存。',
            'Rejecting keeps the task without network access or a cache build.',
          )}
        </p>
      </section>
    </>
  );
}

function RetryDialog({
  close,
  retry,
  waiting,
}: {
  close: () => void;
  retry: React.ReactNode;
  waiting: string;
}) {
  const { tr } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return (
    <dialog
      className={s.dialog}
      ref={dialog}
      aria-labelledby={heading}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => closeOnBackdropClick(e, close)}
    >
      <header>
        <h2 id={heading}>{tr('复验已通过', 'Role check passed')}</h2>
        <button type="button" className={b.icon} aria-label={tr('关闭', 'Close')} onClick={close}>
          <CloseIcon />
        </button>
      </header>
      <p className={s.note}>{waiting}</p>
      <div className={s.actions}>{retry}</div>
    </dialog>
  );
}

export function ResolvePanel({
  detail,
  question,
  receipt,
  busy,
  onRefresh,
  onSettings,
  onFleet,
  onSubmit,
  embedded = false,
}: Props) {
  const { tr } = useI18n();
  const group = useId();
  const [roleKey, setRoleKey] = useState<string>();
  const [continuingRole, setContinuingRole] = useState<string>();
  const [dismissed, dismiss] = useState<string>();
  const { blockedBy, candidateId, roles, canRetryRouting, queueOnly, canContinueAfterPass } =
    detail;
  const denied = blockedBy === 'owner_required';
  const routing = detail.kind === 'routing';
  const preview = !routing && !blockedBy ? detail.dependency : null;
  const shown =
    preview?.scope === 'one_cache_build' &&
    preview.digest &&
    preview.lockfileHash &&
    preview.files.length &&
    preview.changes.length &&
    typeof preview.network === 'boolean' &&
    typeof preview.scripts === 'boolean'
      ? preview
      : null;
  const reason = blockedBy ?? (!routing && !shown && !receipt ? 'preview_unavailable' : null);
  const settled =
    !receipt ||
    (receipt.action === 'reverify' &&
      receipt.continuation === 'manual' &&
      ['ready', 'certification_failed', 'certification_blocked'].includes(receipt.certification));
  const canAct = !reason && settled && !!detail.version;
  const options =
    routing && canAct && !canRetryRouting
      ? roles.filter(
          (r) =>
            r.canRetry &&
            r.roleKey &&
            (r.reason === 'certification' || r.reason === 'identity_changed'),
        )
      : [];
  const selected = options.find((role) => role.roleKey === roleKey) ?? options[0];
  const continueAfterPass = canContinueAfterPass && selected?.roleKey === continuingRole;
  const retry = routing && canAct && canRetryRouting;
  const manual = retry && receipt?.certification === 'ready' && receipt.ticket !== dismissed;
  const waiting = queueOnly
    ? tr(
        '合格角色的槽位已满。重新排队后等到空位再派工。',
        'Qualified roles are at capacity. Requeue to wait for a slot.',
      )
    : tr(
        '原请求仍在等待。重试后将重新排队，派工前会再次核对资格。',
        'The original request is waiting. Retry to requeue. Eligibility is checked again before dispatch.',
      );
  const retryButton = (
    <button
      type="button"
      className={b.primary}
      disabled={busy}
      onClick={() => onSubmit({ action: 'retry_routing' })}
    >
      {queueOnly ? tr('重新排队', 'Requeue') : tr('重试派工', 'Retry dispatch')}
    </button>
  );
  const roleNames = {
    developer: tr('开发', 'Developer'),
    reviewer: tr('独立审查', 'Independent reviewer'),
    qa_author: tr('QA 撰写者', 'QA author'),
  };
  const deciding = !!shown && canAct && !receipt;
  function title() {
    if (!routing)
      return receipt || reason
        ? tr('依赖构建决定', 'Cache build decision')
        : tr('允许为依赖变化构建缓存吗？', 'Allow a cache build for these dependency changes?');
    if (retry) return tr('可以重新排队', 'Ready to requeue');
    if (reason || !settled) return tr('派工状态', 'Dispatch status');
    if (selected)
      return tr(`${selected.integrationId} 需要复验`, `${selected.integrationId} needs a retest`);
    if (roles.some((role) => role.reason === 'quota'))
      return tr('服务商额度受限', 'Provider quota limited');
    if (roles.some((role) => role.reason === 'login'))
      return tr('需要重新登录', 'Sign-in required');
    return tr('核对派工资格', 'Check dispatch eligibility');
  }
  return (
    <section
      className={cx(s.panel, embedded && s.embedded)}
      aria-busy={busy}
      aria-labelledby={group}
    >
      <header className={s.heading}>
        <h2 id={group}>{title()}</h2>
        {routing && !denied && settled && onFleet && (
          <button type="button" className={b.ghostCompact} disabled={busy} onClick={onFleet}>
            {tr('前往 Agent 舰队', 'Open agent fleet')}
          </button>
        )}
      </header>
      {routing && !denied && !receipt && question && <p className={s.note}>{question}</p>}
      {reason && <p className={s.warning}>{tr(...blocked[reason])}</p>}
      {!denied && receipt && <ResolveResult receipt={receipt} />}
      {!denied && settled && (
        <p className={s.note}>
          {candidateId
            ? tr(
                `已保留候选 ${candidateId} 和仍有效的检查结果。恢复前会重新核对版本。`,
                `Candidate ${candidateId} and valid checks are retained. Versions will be rechecked before resuming.`,
              )
            : tr(
                '保留原任务。当前没有候选版本。',
                'The original task is retained. There is no current candidate.',
              )}
        </p>
      )}
      {routing && !denied && settled && !reason && !retry && (
        <>
          {roles.length ? (
            <fieldset className={s.roles} disabled={busy}>
              <legend>
                {options.length > 1
                  ? tr('选择一个角色复验', 'Choose a role to retest')
                  : tr('角色状态', 'Role status')}
              </legend>
              <ul className={s.list}>
                {roles.map((role) => (
                  <li key={role.roleKey}>
                    <label>
                      {options.length > 1 && options.includes(role) && (
                        <input
                          type="radio"
                          name={group}
                          checked={role === selected}
                          onChange={() => {
                            setRoleKey(role.roleKey);
                            setContinuingRole(undefined);
                          }}
                        />
                      )}
                      <strong>
                        {role.integrationId} · {role.version} / {roleNames[role.role]}
                      </strong>
                    </label>
                    <p>
                      {role.reason === 'certification' && role.status === 'failed'
                        ? tr(
                            '角色认证失败，请核对要求后再复验。',
                            'Certification failed. Review the requirements before retesting.',
                          )
                        : tr(...reasons[role.reason])}
                    </p>
                  </li>
                ))}
              </ul>
            </fieldset>
          ) : (
            <p>
              {tr(
                '没有可复验的角色，请前往设置核对工具和角色。',
                'No retestable roles. Check tools and roles in settings.',
              )}
            </p>
          )}
          {selected && (
            <div>
              <label>
                <input
                  type="checkbox"
                  disabled={busy || !canContinueAfterPass}
                  checked={continueAfterPass}
                  onChange={(event) =>
                    setContinuingRole(event.currentTarget.checked ? selected.roleKey : undefined)
                  }
                />
                {tr('复验通过后继续本次派工', 'Continue this dispatch after a successful retest')}
              </label>
              <p>
                {tr(
                  `仅复验 ${selected.integrationId} 的${roleNames[selected.role]}角色，预计 ${selected.expectedCertificationRuns} 次认证流程，可能消耗模型额度。`,
                  `Only ${selected.integrationId} · ${roleNames[selected.role]} will be retested. Expect ${selected.expectedCertificationRuns} certification run. It may use model quota.`,
                )}
              </p>
              <p>
                {canContinueAfterPass
                  ? tr(
                      '勾选后，仅当原请求和证据仍有效时重排一次。未勾选需手动重试。',
                      'Opt in to requeue once if the request and evidence still match. Otherwise retry manually.',
                    )
                  : tr(
                      '自动接续暂不可用。复验通过后需手动重试。',
                      'Automatic continuation is unavailable. Retry manually after the retest passes.',
                    )}
              </p>
            </div>
          )}
        </>
      )}
      {deciding && <Preview preview={shown} />}
      {retry && <p>{waiting}</p>}
      <div className={s.actions}>
        {busy && (
          <span role="status">{tr('正在处理原请求…', 'Checking the original request…')}</span>
        )}
        {routing && !denied && settled && (
          <button type="button" className={b.ghost} disabled={busy} onClick={onSettings}>
            {tr('前往设置', 'Open settings')}
          </button>
        )}
        {!deciding && (
          <button
            type="button"
            className={retry || selected ? b.ghost : b.primary}
            disabled={busy}
            onClick={onRefresh}
          >
            {receipt && !denied && receipt.continuation !== 'invalidated'
              ? tr('查询回执', 'Check receipt')
              : tr('重新核对', 'Recheck')}
          </button>
        )}
        {selected && (
          <button
            type="button"
            className={b.primary}
            disabled={busy}
            onClick={() =>
              onSubmit({ action: 'reverify', roleKey: selected.roleKey, continueAfterPass })
            }
          >
            {tr('复验角色', 'Retest role')}
          </button>
        )}
        {retry && !manual && retryButton}
        {deciding && (
          <>
            <button
              type="button"
              className={b.secondary}
              disabled={busy}
              onClick={() => onSubmit({ action: 'reject_dependency', previewDigest: shown.digest })}
            >
              {tr('拒绝本次构建', 'Reject build')}
            </button>
            <button
              type="button"
              className={b.primary}
              disabled={busy}
              onClick={() =>
                onSubmit({ action: 'approve_dependency', previewDigest: shown.digest })
              }
            >
              {tr('批准本次构建', 'Approve build')}
            </button>
          </>
        )}
      </div>
      {manual && (
        <RetryDialog waiting={waiting} retry={retryButton} close={() => dismiss(receipt.ticket)} />
      )}
    </section>
  );
}

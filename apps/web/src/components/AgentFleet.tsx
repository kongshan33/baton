import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useAction } from '../hooks/useAction';
import { useI18n } from '../i18n';
import { api, ApiError } from '../api';
import type { AgentView, LocalAgentView, ProjectView } from '../types';
import { cx } from '../cx';
import a from '../styles/alert.module.css';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import { CloseIcon } from './CloseIcon';
import d from './Dialog.module.css';
import { closeOnBackdropClick } from './dialogUtils';
import { Empty } from './Empty';
import { ErrorLine } from './Message';
import { useToast } from './Toast';
import s from './AgentFleet.module.css';
import { rejectionLabel, waitLabel } from './routingLabels';
import { AgentIcon, AgentOverview, Runtime, agentKey, agentName } from './AgentOverview';
import { PageHeader } from './PageHeader';
import { ReturnBanner } from './ReturnBanner';
import { Skeleton } from './Skeleton';

const roleNames = { developer: '开发', reviewer: '独立审查', qa_author: 'QA 撰写者' } as const;
const roleNamesEn = {
  developer: 'Developer',
  reviewer: 'Independent Reviewer',
  qa_author: 'QA Author',
} as const;
type Role = keyof typeof roleNames;
type FleetMethod =
  | 'identity_check'
  | 'integrations_retry'
  | 'integrations_remove'
  | 'integrations_certify';
const roles = ['developer', 'reviewer'] as const;
const setupRoles: Role[] = [...roles, 'qa_author'];
const stages = {
  checking: '正在检查连接',
  certifying: '正在认证角色',
  ready: '接入完成',
  connection_failed: '连接检查失败',
  certification_failed: '角色认证失败',
  certification_blocked: '角色认证受阻',
};
const stagesEn = {
  checking: 'Checking connection',
  certifying: 'Certifying roles',
  ready: 'Ready',
  connection_failed: 'Connection check failed',
  certification_failed: 'Role certification failed',
  certification_blocked: 'Role certification blocked',
};
const failures: Record<string, string> = {
  qa_scope_unsupported: '当前工具不支持 QA 写入范围探测',
  qa_boundary_failed: '范围外写入未被拒绝',
  qa_test_write_failed: '指定测试文件未按要求写入，或存在其他变更',
  qa_evidence_missing: '缺少 QA 写入范围的实测证据',
  already_verified: '该角色已通过认证',
  command_center_required: '仅限所有者在指挥台复验',
  role_undeclared: '接入时未声明此角色',
  service_draining: '服务正在停止',
  independent_developer_available: '独立开发者已就绪，可以重试',
  certification_busy: '已有认证正在运行',
  command_not_found: '命令未找到',
  handshake_timeout: '握手超时',
  contract_mismatch: '契约不符',
  result_mismatch: '认证结果不符',
  cleanup_unconfirmed: '尚未确认进程已停止',
  not_installed: '未安装',
  auth_failed: '登录失效，请重新授权',
  quota_limited: '额度受限',
  coordinator_readonly: '协调者只读边界未通过',
  coordinator_schema: '协调者输出契约未通过',
  coordinator_wall_timeout: '协调者超时控制未通过',
  quota: '额度耗尽',
  auth: '身份认证受阻，请核对登录和授权',
  provider_auth: 'Claude 供应商认证受阻，请检查代理或供应商配置后重试 QA 撰写者。',
  infra: '运行故障',
  independent_developer_required: '缺少合格的独立开发者，审查尚未运行',
  probe_error: '探测异常，原因未确认',
  unknown: '调用未完成，原因未确认',
  invalid_model: '模型不可用',
  timeout: '探测超时',
  cancelled: '认证已取消',
  contract_invalid: '调用协议错误',
  conflict: '运行冲突',
  report_missing: '未取得审查报告',
  review_contract_invalid: '返回的审查报告未通过契约校验',
  readonly_boundary_failed: '只读边界校验未通过',
  review_evidence_mismatch: '认证证据不完整或不匹配',
  session_unconfirmed: '未取得独立的新会话',
  author_check_failed: '独立开发者的候选未通过检查',
  integration_changed: '探测期间运行身份变化，需重新认证',
  identity_unconfirmed: '无法确认运行身份，需重新认证',
  version_unconfirmed: '未能读取当前版本，需重新认证',
};
const failuresEn: Record<string, string> = {
  qa_scope_unsupported: 'This tool does not support QA write scope probes',
  qa_boundary_failed: 'An out-of-scope write was allowed',
  qa_test_write_failed: 'The requested test file did not match or other changes were found',
  qa_evidence_missing: 'QA write scope evidence is missing',
  already_verified: 'Role already certified',
  command_center_required: 'Only the owner can retest in Command Center',
  role_undeclared: 'Role not requested during setup',
  service_draining: 'Service is draining',
  independent_developer_available: 'Independent developer available. Ready to retry.',
  certification_busy: 'Certification in progress',
  command_not_found: 'Command not found',
  handshake_timeout: 'Handshake timeout',
  contract_mismatch: 'Contract mismatch',
  result_mismatch: 'Certification result mismatch',
  cleanup_unconfirmed: 'Process stop unconfirmed',
  not_installed: 'Not installed',
  auth_failed: 'Sign in and grant access again',
  quota_limited: 'Quota limited',
  coordinator_readonly: 'Coordinator read-only boundary failed',
  coordinator_schema: 'Coordinator output contract failed',
  coordinator_wall_timeout: 'Coordinator timeout control failed',
  quota: 'Quota exhausted',
  auth: 'Authentication blocked. Check sign-in and permissions.',
  provider_auth:
    'Claude provider authentication failed. Check the proxy or provider configuration, then retry QA Author.',
  infra: 'Runtime failure',
  independent_developer_required: 'Independent developer required; review has not run',
  probe_error: 'Probe error, cause unconfirmed',
  unknown: 'Call did not complete, cause unconfirmed',
  invalid_model: 'Model unavailable',
  timeout: 'Probe timed out',
  cancelled: 'Certification cancelled',
  contract_invalid: 'Call protocol error',
  conflict: 'Run conflict',
  report_missing: 'No review report received',
  review_contract_invalid: 'Returned report failed contract validation',
  readonly_boundary_failed: 'Read-only boundary check failed',
  review_evidence_mismatch: 'Certification evidence incomplete or mismatched',
  session_unconfirmed: 'Distinct session unconfirmed',
  author_check_failed: 'Independent developer candidate failed checks',
  integration_changed: 'Identity changed during the probe. Retest required.',
  identity_unconfirmed: 'Identity could not be confirmed. Retest required.',
  version_unconfirmed: 'Current version unavailable. Retest required.',
};
const AGENT_PRIVILEGE_NOTICE = '该启动命令会在本机以你的用户权限运行';
const AGENT_PRIVILEGE_NOTICE_EN = 'This launch command runs locally with your user permissions';

const toolNames = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity' };

function LocalAgents({
  empty,
  onAcp,
  changed,
}: {
  empty: boolean;
  onAcp: (path: string) => void;
  changed: (message: string) => void;
}) {
  const { tr } = useI18n();
  const tools = useQuery({
    queryKey: ['local-agent-tools'],
    queryFn: ({ signal }) => api<LocalAgentView[]>('integrations_discover', {}, signal),
    retry: false,
    gcTime: 0,
  });
  const add = useAction(
    ({ kind, binding }: LocalAgentView) => api('integrations_register_builtin', { kind, binding }),
    {
      onSuccess: () =>
        changed(
          tr(
            '已添加。打开 Agent 卡片，选择要认证的角色。',
            'Added. Open the agent card to choose a role to certify.',
          ),
        ),
    },
  );
  const busy = tools.isFetching || add.state === 'pending';
  if (!empty && !tools.error && !tools.data?.length) return null;
  return (
    <section className={s.local} aria-label={tr('本机工具', 'Local tools')}>
      <div className={s.cardTop}>
        <h2>{tr('本机工具', 'Local tools')}</h2>
        <button
          type="button"
          className={b.ghostCompact}
          disabled={busy}
          onClick={() => {
            add.reset();
            void tools.refetch();
          }}
        >
          {tools.isFetching ? tr('正在检测…', 'Scanning…') : tr('重新检测', 'Scan again')}
        </button>
      </div>
      {tools.error ? (
        <p role="alert">
          {tr('本机工具检测失败，请重新检测。', 'Could not detect local tools. Scan again.')}
        </p>
      ) : tools.data?.length ? (
        <>
          <p className={s.hint}>
            {tr(
              '以下工具已安装，尚未加入全局舰队。派单前需认证角色，认证会消耗模型额度。',
              'These installed tools have not joined the global fleet. Role certification is required for dispatch and uses model quota.',
            )}
          </p>
          {tools.data.map((tool) => {
            const name = toolNames[tool.kind];
            return (
              <div key={tool.binding} className={s.localRow}>
                <AgentIcon agent={{ kind: tool.kind, id: tool.kind }} title={name} />
                <div className={s.name}>
                  <strong>{name}</strong>
                  <div className={s.hint}>{tool.path}</div>
                </div>
                <button
                  type="button"
                  className={cx(b.secondary, b.compact)}
                  disabled={busy}
                  onClick={() => (tool.kind === 'agy' ? onAcp(tool.path) : void add.run(tool))}
                >
                  {tool.kind === 'agy'
                    ? tr('配置 ACP', 'Configure ACP')
                    : tr('添加 ', 'Add ') + name}
                </button>
              </div>
            );
          })}
        </>
      ) : (
        !tools.isFetching && (
          <p className={s.hint}>
            {tr(
              '未找到可添加的命令行工具。安装 codex、claude 或 agy 后重新检测。',
              'No new CLI tools detected. Install codex, claude or agy and scan again.',
            )}
          </p>
        )
      )}
      <ErrorLine text={add.error} />
    </section>
  );
}

function AddAgent({
  onClose,
  onAdded,
  agyPath,
}: {
  onClose: () => void;
  onAdded: () => void;
  agyPath?: string;
}) {
  const { isEn, tr } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const commandErrorId = useId();
  const rolesErrorId = useId();
  const envErrorId = useId();
  const [command, setCommand] = useState(agyPath ? JSON.stringify(agyPath) + ' acp' : '');
  const [name, setName] = useState(agyPath ? toolNames.agy : '');
  const [env, setEnv] = useState('');
  const [selected, setSelected] = useState<Role[]>([]);
  const [touched, setTouched] = useState({ command: false, roles: false });
  const request = useRef<{ payload: string; key: string } | null>(null);
  const envNames = [
    ...new Set(
      env
        .trim()
        .split(/[\s,，]+/)
        .filter(Boolean),
    ),
  ];
  const envValid = envNames.every(
    (n) =>
      /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(n) &&
      !/^(PATH$|HOME$|TMPDIR$|NODE_OPTIONS$|PYTHONPATH$|DYLD_|LD_)/.test(n),
  );
  const commandError =
    touched.command && !command.trim()
      ? tr('请填写启动命令。', 'Please enter a launch command.')
      : '';
  const rolesError =
    touched.roles && !selected.length
      ? tr('请至少选择一个角色。', 'Please select at least one role.')
      : '';
  const envError = !envValid
    ? tr(
        '只填允许的环境变量名，多个名称用空格或逗号分隔。',
        'Enter only allowed environment variable names separated by spaces or commas.',
      )
    : '';
  const hasFieldError = Boolean(commandError || rolesError || envError);
  const problem = !envValid
    ? envError
    : !command.trim()
      ? tr('请填写启动命令。', 'Please enter a launch command.')
      : !selected.length
        ? tr('请至少选择一个角色。', 'Please select at least one role.')
        : '';
  const add = useAction(
    () => {
      const params = {
        command: command.trim(),
        roles: setupRoles.filter((r) => selected.includes(r)),
        ...(name.trim() && { name: name.trim() }),
        envNames,
      };
      const payload = JSON.stringify(params);
      if (request.current?.payload !== payload)
        request.current = { payload, key: crypto.randomUUID() };
      return api('integrations_add', { ...params, idempotencyKey: request.current.key });
    },
    {
      onSuccess: () => {
        onAdded();
        dialog.current?.close();
      },
    },
  );
  const adding = add.state === 'pending';
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={title}
      className={cx(f.surface, d.dialog, s.dialog)}
      onClose={onClose}
      onCancel={(e) => {
        if (adding) e.preventDefault();
      }}
      onClick={(e) => {
        if (!adding) closeOnBackdropClick(e, () => dialog.current?.close());
      }}
    >
      <h2 id={title} className={d.heading}>
        {tr('添加 ACP Agent', 'Add ACP Agent')}
      </h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (problem) {
            setTouched({ command: true, roles: true });
            return;
          }
          if (!adding) void add.run();
        }}
      >
        <fieldset className={d.fieldset} disabled={adding}>
          <label className={f.field}>
            {tr('启动命令', 'Launch command')}
            <input
              autoFocus
              required
              value={command}
              aria-invalid={Boolean(commandError) || undefined}
              aria-describedby={commandError ? commandErrorId : undefined}
              onBlur={() => setTouched((prev) => ({ ...prev, command: true }))}
              onChange={(e) => setCommand(e.target.value)}
              placeholder={tr('例如 agy acp', 'e.g. agy acp')}
              maxLength={8192}
            />
          </label>
          <p id={commandErrorId} className={a.fieldError} role="alert">
            {commandError}
          </p>
          <p className={s.notice}>
            {isEn
              ? `${AGENT_PRIVILEGE_NOTICE_EN}. After connecting, role certification will run for the selected roles and may consume model quota.`
              : `${AGENT_PRIVILEGE_NOTICE}。连接成功后会按所选角色运行认证，可能消耗模型额度。`}
          </p>
          <fieldset
            className={s.roles}
            aria-invalid={Boolean(rolesError) || undefined}
            aria-describedby={rolesError ? rolesErrorId : undefined}
          >
            <legend>{tr('声明角色', 'Declared roles')}</legend>
            {setupRoles.map((r) => (
              <label key={r}>
                <input
                  type="checkbox"
                  checked={selected.includes(r)}
                  onChange={(e) => {
                    setTouched((prev) => ({ ...prev, roles: true }));
                    setSelected(
                      e.target.checked ? [...selected, r] : selected.filter((x) => x !== r),
                    );
                  }}
                />
                {isEn ? roleNamesEn[r] : roleNames[r]}
              </label>
            ))}
          </fieldset>
          <p id={rolesErrorId} className={a.fieldError} role="alert">
            {rolesError}
          </p>
          <label className={f.field}>
            {tr('名称（可选）', 'Name (optional)')}
            <input
              value={name}
              maxLength={128}
              placeholder={tr('留空时使用握手返回的名称', 'Use the agent’s name')}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className={f.field}>
            {tr('环境变量名（可选）', 'Environment variable names (optional)')}
            <input
              value={env}
              autoComplete="off"
              spellCheck={false}
              aria-invalid={Boolean(envError) || undefined}
              aria-describedby={envError ? envErrorId : undefined}
              placeholder={tr('多个名称用空格或逗号分隔', 'Use spaces or commas')}
              onChange={(e) => setEnv(e.target.value)}
            />
          </label>
          <p id={envErrorId} className={a.fieldError} role="alert">
            {envError}
          </p>
        </fieldset>
        <p className={s.hint}>{hasFieldError ? '' : problem}</p>
        <ErrorLine text={add.error} />
        <div className={s.actions}>
          <button
            type="button"
            className={b.ghost}
            disabled={adding}
            onClick={() => dialog.current?.close()}
          >
            {tr('取消', 'Cancel')}
          </button>
          <button type="submit" className={b.primary} disabled={!!problem || adding}>
            {adding ? tr('正在添加…', 'Adding…') : tr('保存并检查连接', 'Save & Check Connection')}
          </button>
        </div>
      </form>
    </dialog>
  );
}

const roleStatus = {
  passed: ['已通过', ' passed'],
  pending: ['待认证', ' pending'],
  expired: ['旧认证已过期', ' certification expired'],
  prerequisite: ['待前置条件', ' awaiting prerequisite'],
  running: ['认证中', ' certifying'],
  failed: ['未通过', ' failed'],
  blocked: ['受阻', ' blocked'],
  undeclared: ['未声明', ' undeclared'],
} as const;
const capabilityNames: Record<string, [string, string]> = {
  execute: ['执行', 'Execution'],
  stop: ['停写确认', 'Process cleanup'],
  workspace_write: ['工作区写入', 'Workspace write'],
  check: ['候选检查', 'Candidate check'],
  readonly: ['只读边界', 'Read-only boundary'],
  review_contract: ['审查报告契约', 'Review report contract'],
  qa_write_scope: ['测试文件写入范围验证', 'test-file write scope verification'],
};
function AgentDrawer({
  agent: a,
  assigned,
  manage,
  changed,
  onClose,
}: {
  agent: AgentView;
  assigned: boolean;
  manage: boolean;
  changed: (message: string) => void;
  onClose: () => void;
}) {
  const { locale, isEn, tr } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const panel = dialog.current!;
    panel.showModal();
    return () => panel.close();
  }, []);
  const [confirm, setConfirm] = useState(false);
  const client = useQueryClient();
  const action = useAction<[method: FleetMethod, role?: Role]>(
    async (method, role) => {
      try {
        await api(method === 'identity_check' ? 'integrations_certify' : method, {
          ...(method === 'identity_check' ? { identityOnly: true } : {}),
          integrationId:
            method === 'integrations_certify' || method === 'identity_check' ? a.id : a.setupId,
          ...(role ? { roles: [role] } : {}),
        });
      } catch (error) {
        if (error instanceof ApiError && [403, 409].includes(error.status)) {
          await client.invalidateQueries({ queryKey: ['agents'] });
          if (error.status === 403) await client.invalidateQueries({ queryKey: ['identity'] });
          throw new Error(
            tr(
              '认证条件或权限已变化，请刷新后核对角色。',
              'Certification or access changed. Refresh to review roles.',
            ),
          );
        }
        throw new Error(
          error instanceof ApiError && Object.hasOwn(failures, error.message)
            ? reasonText(error.message)
            : tr(
                '操作未完成，请重新读取认证状态。',
                'Action not confirmed. Refresh certification status.',
              ),
        );
      }
    },
    {
      onSuccess: (method) => {
        setConfirm(false);
        if (method === 'integrations_remove') onClose();
        changed(
          method === 'identity_check'
            ? tr('已开始核对运行身份。', 'Checking runtime identity.')
            : method === 'integrations_retry'
              ? tr('已提交重试。', 'Retry submitted.')
              : method === 'integrations_certify'
                ? tr(
                    '已开始后台认证角色，完成后将自动刷新（会消耗少量模型额度）。',
                    'Role certification started in background; status will refresh automatically (may consume model quota).',
                  )
                : tr('已移除 Agent。', 'Agent removed.'),
        );
      },
    },
  );
  const pending = action.state === 'pending';
  const failed =
    a.status === 'connection_failed' ||
    a.status === 'certification_failed' ||
    a.status === 'certification_blocked';
  const plans = a.certifications;
  const visibleRoles = roles.filter((role) => plans?.[role].status !== 'undeclared');
  const qa = plans?.qa_author;
  const reasonText = (code: string) =>
    Object.hasOwn(failures, code)
      ? (isEn ? failuresEn : failures)[code]
      : tr('未提供可识别的认证原因', 'No recognized certification reason');
  const expiredRoles = setupRoles.filter(
    (role) => plans?.[role]?.expired && plans[role]?.status !== 'undeclared',
  );
  const missingText = (missing: string[]) =>
    missing
      .map((code) =>
        Object.hasOwn(capabilityNames, code)
          ? capabilityNames[code][isEn ? 1 : 0]
          : tr('未知能力', 'Unknown capability'),
      )
      .join(isEn ? ', ' : '、');
  const title = agentName(a, locale);
  return (
    <dialog
      ref={dialog}
      className={cx(d.drawer, s.drawer)}
      aria-label={title}
      aria-busy={pending}
      onCancel={(e) => {
        e.preventDefault();
        if (!pending) onClose();
      }}
      onClick={(e) => {
        if (!pending) closeOnBackdropClick(e, onClose);
      }}
    >
      <header className={s.drawerTop}>
        <AgentIcon agent={a} title={title} />
        <div className={s.name}>
          <h2>{title}</h2>
          <span className={s.hint}>
            {a.kind.toUpperCase()}
            {a.version &&
              ' · ' + (a.version === 'pending' ? tr('版本待核对', 'Version pending') : a.version)}
          </span>
        </div>
        <Runtime status={a.runtimeStatus} />
        <button
          type="button"
          aria-label={tr('关闭详情', 'Close details')}
          className={b.icon}
          disabled={pending}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>
      <div className={s.drawerBody}>
        {a.routing && (
          <p className={s.hint} role="status">
            {tr('当前任务', 'Current task')} · {a.routing.phase} ·{' '}
            {rejectionLabel(a.routing) ||
              (a.routing.selected
                ? tr('预选，尚未派工', 'Selected in preview only')
                : tr('未预选', 'Not selected in preview'))}
            {a.routing.quotaResetsAt != null && (
              <>
                {' '}
                · {tr('额度重置', 'Quota resets')}{' '}
                {new Date(a.routing.quotaResetsAt).toLocaleString(locale)}
              </>
            )}
            {a.routing.queueWait && <> · {waitLabel(a.routing.queueWait)}</>}
          </p>
        )}
        {a.maxConcurrency !== undefined && (
          <p className={s.hint}>
            {tr('跨项目槽位占用', 'Slots in use across projects')} · {a.activeRuns} /{' '}
            {a.maxConcurrency}
          </p>
        )}
        {assigned && (
          <p className={s.hint}>{tr('已配置到当前项目', 'Assigned to current project')}</p>
        )}
        {!plans && a.status && (
          <p className={failed ? s.failure : s.hint}>
            {(isEn ? stagesEn : stages)[a.status]}
            {a.failedStep && ' · ' + reasonText(a.failedStep)}
          </p>
        )}
        <h3>{tr('角色认证', 'Role certification')}</h3>
        {expiredRoles.length > 0 && (
          <p className={s.hint}>
            {tr(
              expiredRoles.length > 1
                ? '共用版本或指纹变化，以下角色的旧证据已失效'
                : '版本或指纹变化，以下角色的旧证据已失效',
              'Version or fingerprint changed. Expired evidence for',
            )}{' '}
            ·{' '}
            <strong>
              {expiredRoles
                .map((role) => (isEn ? roleNamesEn : roleNames)[role])
                .join(isEn ? ', ' : '、')}
            </strong>
          </p>
        )}
        {!manage && plans && (
          <p className={s.hint}>
            {tr('当前账号只可查看，请联系所有者复验。', 'View only. Ask the owner to retest.')}
          </p>
        )}
        {plans ? (
          <>
            {visibleRoles.length > 0 && (
              <p role="status" aria-atomic="true">
                {visibleRoles
                  .map(
                    (role) =>
                      (isEn ? roleNamesEn[role] : roleNames[role]) +
                      roleStatus[plans[role].status][isEn ? 1 : 0],
                  )
                  .join(isEn ? ' | ' : '｜')}
              </p>
            )}
            {visibleRoles.map((role) => {
              const plan = plans[role];
              if (plan.status === 'passed') return null;
              const name = isEn ? roleNamesEn[role] : roleNames[role];
              const reasons = [...new Set([plan.reason, plan.unavailableReason])].filter(
                (code): code is string => !!code && !(code === 'auth' && plan.developerLoginHome),
              );
              const retry =
                plan.status === 'blocked' ||
                plan.status === 'failed' ||
                plan.status === 'prerequisite';
              return (
                <div key={role} role="group" aria-label={name}>
                  {role === 'developer' && plan.developerLoginHome && (
                    <div className={s.hint}>
                      <strong>
                        {tr('开发角色需要登录授权', 'Developer role requires sign-in')}
                      </strong>
                      <p>
                        {tr(
                          '在终端运行以下命令。授权完成后，回到这张卡片点击「重试开发」。',
                          'Run this command in a terminal. After signing in, return to this card and select “Retry Developer”.',
                        )}
                      </p>
                      <code className={s.homePath}>
                        {"HOME='" +
                          plan.developerLoginHome.replaceAll("'", "'\\''") +
                          "' agy login"}
                      </code>
                    </div>
                  )}
                  {reasons.map((code) => (
                    <p key={code} className={s.hint}>
                      {name} ·{' '}
                      {plan.unavailableReason === code &&
                        !plan.canRetry &&
                        tr('暂不可复验 · ', 'Retest unavailable · ')}
                      {reasonText(code)}
                    </p>
                  ))}
                  {!plan.canRetry && !plan.unavailableReason && (
                    <p className={s.hint}>
                      {tr(
                        '当前不可复验，请刷新认证状态。',
                        'Retest unavailable. Refresh certification status.',
                      )}
                    </p>
                  )}
                  {plan.missing.length > 0 && (
                    <p className={s.hint}>
                      {name} ·{' '}
                      {plan.expired
                        ? tr('旧认证已过期，待重测', 'Previous certification expired. Retest')
                        : plan.status === 'pending'
                          ? tr(
                              '待验证，尚无有效实测证据',
                              'Pending verification. No current evidence',
                            )
                          : tr('缺少有效证据', 'Missing valid evidence')}{' '}
                      · {missingText(plan.missing)}
                    </p>
                  )}
                  {manage && (
                    <button
                      type="button"
                      className={cx(b.secondary, b.compact, s.certify)}
                      disabled={pending || !plan.canRetry}
                      onClick={() => void action.run('integrations_certify', role)}
                    >
                      {plan.expired
                        ? tr('重测', 'Retest ')
                        : retry
                          ? tr('重试', 'Retry ')
                          : tr('认证', 'Certify ')}
                      {name}
                    </button>
                  )}
                </div>
              );
            })}
          </>
        ) : (
          <dl className={s.details}>
            {roles.map((r) => (
              <div key={r}>
                <dt>{isEn ? roleNamesEn[r] : roleNames[r]}</dt>
                <dd className={a[r] ? s.verified : ''}>
                  {a[r]
                    ? tr('已验证', 'Verified')
                    : a.roles?.includes(r)
                      ? tr('声明支持 · 未验证 · 不派单', 'Declared · Unverified · Not dispatched')
                      : tr('未验证 · 不派单', 'Unverified · Not dispatched')}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {a.qaAuthor && (
          <div role="group" aria-label={tr('QA 撰写者', 'QA Author')}>
            <div role="status" aria-atomic="true">
              <p>
                {a.qaAuthor.status === 'available' && (!qa || qa.status === 'passed')
                  ? tr('QA 撰写者可派单', 'QA Author available')
                  : a.qaAuthor.status === 'quota_limited'
                    ? tr('QA 撰写者额度受限', 'QA Author quota limited')
                    : qa?.status === 'running'
                      ? tr('QA 撰写者认证中', 'QA Author certification in progress')
                      : qa?.status === 'blocked'
                        ? tr('QA 撰写者认证受阻', 'QA Author certification blocked')
                        : qa?.status === 'failed'
                          ? tr('QA 撰写者认证失败', 'QA Author certification failed')
                          : qa?.expired
                            ? tr(
                                'QA 撰写者旧认证已过期，待重测',
                                'QA Author certification expired. Retest',
                              )
                            : tr('QA 撰写者待认证', 'QA Author pending certification')}
                {(qa?.missing ?? a.qaAuthor.missing).length > 0 &&
                  tr(' · 缺少', ' · Missing ') + missingText(qa?.missing ?? a.qaAuthor.missing)}
              </p>
              {qa?.qaLoginHome && (
                <div className={s.hint}>
                  <strong>{tr('QA 撰写者需要登录授权', 'QA Author requires sign-in')}</strong>
                  <p>
                    {tr(
                      '使用以下 QA 角色 HOME 完成授权，然后点击「重试 QA 撰写者」。',
                      'Sign in with the following QA role HOME, then select “Retry QA Author”.',
                    )}
                  </p>
                  <code className={s.homePath}>
                    {qa.qaLoginTool === 'agy'
                      ? "HOME='" + qa.qaLoginHome.replaceAll("'", "'\\''") + "' agy login"
                      : qa.qaLoginHome}
                  </code>
                </div>
              )}
              {qa &&
                [...new Set([qa.reason, qa.unavailableReason])]
                  .filter(
                    (code): code is string =>
                      !!code &&
                      code !== 'already_verified' &&
                      !(code === 'auth' && !!qa.qaLoginHome),
                  )
                  .map((code) => (
                    <p className={s.hint} key={code}>
                      {qa.unavailableReason === code &&
                        !qa.canRetry &&
                        tr('暂不可复验 · ', 'Retest unavailable · ')}
                      {reasonText(code)}
                    </p>
                  ))}
            </div>
            {manage && qa && qa.status !== 'passed' && (
              <button
                type="button"
                className={cx(b.secondary, b.compact, s.certify)}
                disabled={pending || !qa.canRetry}
                onClick={() => void action.run('integrations_certify', 'qa_author')}
              >
                {qa.expired
                  ? tr('重测 QA 撰写者', 'Retest QA Author')
                  : qa.status === 'blocked' || qa.status === 'failed'
                    ? tr('重试 QA 撰写者', 'Retry QA Author')
                    : tr('认证 QA 撰写者', 'Certify QA Author')}
              </button>
            )}
          </div>
        )}
        <h3>{tr('运行环境', 'Runtime')}</h3>
        <dl className={s.details}>
          <div>
            <dt>{tr('模型族', 'Model family')}</dt>
            <dd>
              {!a.modelFamily || a.modelFamily === 'unknown'
                ? tr('未知', 'Unknown')
                : a.modelFamily}
            </dd>
          </div>
          <div>
            <dt>{tr('文件系统沙箱', 'Filesystem sandbox')}</dt>
            <dd>
              {a.filesystemSandboxCertified
                ? tr('已认证', 'Certified')
                : tr('未认证', 'Uncertified')}
            </dd>
          </div>
        </dl>
        {a.identity && (
          <details className={s.identity}>
            <summary>
              <svg
                width="18"
                height="18"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinejoin="round"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="m2.5 6 7.5-4 7.5 4-7.5 4zM2.5 10l7.5 4 7.5-4M2.5 14l7.5 4 7.5-4" />
              </svg>
              <span className={s.identityLabel}>
                {tr('版本与指纹', 'Version and fingerprint')}
                {a.identity.changedFrom && (
                  <span>
                    {a.identity.changedFrom.version !== a.identity.registered.version
                      ? a.identity.changedFrom.version + ' → ' + a.identity.registered.version
                      : tr('指纹已变化', 'Fingerprint changed')}
                  </span>
                )}
              </span>
              <svg
                className={s.chevron}
                width="18"
                height="18"
                viewBox="0 0 20 20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="m5 7.5 5 5 5-5" />
              </svg>
            </summary>
            <dl className={s.fingerprints}>
              {(
                [
                  [
                    tr('上次变更前', 'Before last change'),
                    a.identity.previous?.fingerprint === a.identity.registered.fingerprint
                      ? a.identity.changedFrom
                      : undefined,
                  ],
                  [tr('认证前登记', 'Previously registered'), a.identity.previous],
                  [tr('探测开始', 'At probe start'), a.identity.probed],
                  [tr('结束核对', 'At final check'), a.identity.observed],
                  [tr('当前登记', 'Registered now'), a.identity.registered],
                ] as const
              ).map(
                ([label, item]) =>
                  item && (
                    <div key={label}>
                      <dt>
                        {label} <span>{item.version}</span>
                      </dt>
                      <dd>
                        <code>{item.fingerprint}</code>
                      </dd>
                    </div>
                  ),
              )}
            </dl>
            {manage && (
              <button
                type="button"
                className={b.ghost}
                disabled={pending || !a.identity.canCheck}
                onClick={() => void action.run('identity_check')}
              >
                {tr('核对当前版本与指纹', 'Check current version and fingerprint')}
              </button>
            )}
          </details>
        )}
        {a.reviewCallStoppedReadOnly && (
          <p className={s.hint}>
            {tr(
              '本轮只读探针已拒绝写入，进程已回收；审查契约待测。',
              'This run denied the probe write and confirmed process cleanup. Review contract validation is pending.',
            )}
          </p>
        )}
        {(a.kind === 'claude' || a.kind === 'codex') &&
          a.coordinator &&
          a.coordinator.status !== 'ready' && (
            <p className={s.hint}>
              {a.coordinator.status === 'pending'
                ? tr(
                    '后台起草：随认证自动就绪',
                    'Auto-drafting: certified automatically with role verification',
                  )
                : a.coordinator.reason
                  ? tr(
                      `后台起草：暂不可用（${reasonText(a.coordinator.reason)}）`,
                      `Auto-drafting: unavailable (${reasonText(a.coordinator.reason)})`,
                    )
                  : tr(
                      '后台起草：暂不可用，可手工填写契约',
                      'Auto-drafting: unavailable; contracts can be filled manually',
                    )}
            </p>
          )}
        {manage && (a.setupId || plans) && (
          <>
            <ErrorLine text={action.error} />
            {confirm && a.setupId ? (
              <div>
                <p>{tr(`确认移除「${title}」？`, `Remove "${title}"?`)}</p>
                <div className={s.actions}>
                  <button
                    type="button"
                    className={b.ghost}
                    disabled={pending}
                    onClick={() => setConfirm(false)}
                  >
                    {tr('取消', 'Cancel')}
                  </button>
                  <button
                    type="button"
                    className={b.primary}
                    disabled={pending}
                    onClick={() => void action.run('integrations_remove')}
                  >
                    {pending ? tr('正在移除…', 'Removing…') : tr('确认移除', 'Confirm Remove')}
                  </button>
                </div>
              </div>
            ) : (
              <div className={s.actions}>
                {a.setupId && !plans && failed && (
                  <button
                    type="button"
                    className={b.primary}
                    disabled={pending || !a.canRetryConnection}
                    onClick={() => void action.run('integrations_retry')}
                  >
                    {pending ? tr('正在重试…', 'Retrying…') : tr('重试', 'Retry')}
                  </button>
                )}
                {a.setupId && (
                  <button
                    type="button"
                    className={b.ghost}
                    disabled={pending}
                    onClick={() => setConfirm(true)}
                  >
                    {tr('移除 Agent', 'Remove Agent')}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}

export function AgentFleet({
  manage,
  workflow,
  routingTask,
  onOpenTask,
  returnTo,
}: {
  routingTask?: string;
  onOpenTask?: (id: string) => void;
  returnTo?: { context: string; label: string; onReturn: () => void };
  manage: boolean;
  workflow?: ProjectView['workflow'];
}) {
  const { tr } = useI18n();
  const client = useQueryClient();
  const agents = useQuery({
    queryKey: routingTask ? ['agents', routingTask] : ['agents'],
    queryFn: () => api<AgentView[]>('agents_list', routingTask ? { taskId: routingTask } : {}),
    refetchInterval: 2000,
  });
  const [adding, setAdding] = useState<{ agyPath?: string }>();
  const [selected, setSelected] = useState<string | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const fleet = useRef<HTMLElement>(null);
  // Resolve against the entire latest snapshot. A status change can move the card
  // out of the selected filter while the user is reading its details.
  const current = !agents.error && agents.data?.find((a) => agentKey(a) === selected);
  useLayoutEffect(() => {
    if (current || !opener.current) return;
    const trigger = opener.current;
    opener.current = null;
    setSelected(null);
    const target = trigger.isConnected
      ? trigger
      : (fleet.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ??
        fleet.current);
    target?.focus({ preventScroll: true });
  }, [current]);
  const { notify, toast } = useToast();
  const changed = (message: string) => {
    notify(message, 'info');
    void client.invalidateQueries({ queryKey: ['agents'] });
    void client.invalidateQueries({ queryKey: ['local-agent-tools'] });
  };
  return (
    <section
      ref={fleet}
      tabIndex={-1}
      aria-label={tr('Agent 舰队', 'Agent Fleet')}
      className={s.fleet}
    >
      {routingTask && onOpenTask ? (
        <ReturnBanner
          context={tr(
            '来自任务派工 · 核对或完成角色认证后可返回原任务。',
            'From task dispatch · Return to the task after checking or certifying roles.',
          )}
          label={`${tr('返回任务', 'Return to task')} · ${routingTask.slice(0, 8)}`}
          onReturn={() => onOpenTask(routingTask)}
        />
      ) : (
        returnTo && (
          <ReturnBanner
            context={returnTo.context}
            label={returnTo.label}
            onReturn={returnTo.onReturn}
          />
        )
      )}
      <PageHeader
        inTopBar
        title={tr('Agent 舰队', 'Agent Fleet')}
        actions={
          manage && (
            <button type="button" className={b.primary} onClick={() => setAdding({})}>
              {tr('添加 ACP Agent', 'Add ACP Agent')}
            </button>
          )
        }
      />
      {agents.error && <ErrorLine text={agents.error.message} />}
      {!agents.error && !!agents.data?.length && (
        <AgentOverview
          agents={agents.data}
          workflow={workflow}
          onOpen={(key, trigger) => {
            opener.current = trigger;
            setSelected(key);
          }}
        />
      )}
      {toast}
      {!agents.data && !agents.error && (
        <Skeleton rows={2} label={tr('正在读取 Agent…', 'Loading agents…')} />
      )}
      {!manage && agents.data?.length === 0 && (
        <Empty className={s.emptyBlock} role="status">
          {tr('当前没有可见的 Agent。', 'No visible agents.')}
        </Empty>
      )}
      {manage && agents.data && !agents.error && (
        <LocalAgents
          empty={!agents.data.length}
          onAcp={(agyPath) => setAdding({ agyPath })}
          changed={changed}
        />
      )}
      {current && (
        <AgentDrawer
          key={agentKey(current)}
          agent={current}
          assigned={
            workflow?.developer === current.id || !!workflow?.reviewers.includes(current.id)
          }
          manage={manage}
          changed={changed}
          onClose={() => setSelected(null)}
        />
      )}
      {adding && manage && (
        <AddAgent
          agyPath={adding.agyPath}
          onClose={() => setAdding(undefined)}
          onAdded={() => changed(tr('已提交接入请求。', 'Connection request submitted.'))}
        />
      )}
    </section>
  );
}

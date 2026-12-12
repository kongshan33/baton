import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useAction } from '../hooks/useAction';
import { useI18n } from '../i18n';
import { api } from '../api';
import type { AgentView, ProjectView } from '../types';
import { cx } from '../cx';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import d from './Dialog.module.css';
import { ErrorLine, ResultLine } from './Message';
import s from './AgentFleet.module.css';

const roleNames = { developer: '开发', reviewer: '独立审查' } as const;
const roleNamesEn = { developer: 'Developer', reviewer: 'Independent Reviewer' } as const;
type Role = keyof typeof roleNames;
type FleetMethod =
  | 'identity_check'
  | 'integrations_retry'
  | 'integrations_remove'
  | 'integrations_certify';
const roles: Role[] = ['developer', 'reviewer'];
const runtime = {
  idle: '空闲',
  busy: '忙碌',
  blocked: '受阻',
  quota_limited: '额度受限',
  offline: '离线',
};
const runtimeEn = {
  idle: 'Idle',
  busy: 'Busy',
  blocked: 'Blocked',
  quota_limited: 'Quota limited',
  offline: 'Offline',
};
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
  role_undeclared: '接入时未声明此角色',
  service_draining: '服务正在停止',
  independent_developer_available: '独立开发者已就绪，可以重试',
  certification_busy: '已有认证正在运行',
  command_not_found: '命令未找到',
  handshake_timeout: '握手超时',
  contract_mismatch: '契约不符',
  result_mismatch: '认证结果不符',
  cleanup_unconfirmed: '尚未确认进程已停止',
  quota: '额度耗尽',
  auth: '身份认证受阻',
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
  role_undeclared: 'Role not requested during setup',
  service_draining: 'Service is draining',
  independent_developer_available: 'Independent developer available. Ready to retry.',
  certification_busy: 'Certification in progress',
  command_not_found: 'Command not found',
  handshake_timeout: 'Handshake timeout',
  contract_mismatch: 'Contract mismatch',
  result_mismatch: 'Certification result mismatch',
  cleanup_unconfirmed: 'Process stop unconfirmed',
  quota: 'Quota exhausted',
  auth: 'Authentication blocked',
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

function AddAgent({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
  const { isEn, tr } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [command, setCommand] = useState('');
  const [name, setName] = useState('');
  const [env, setEnv] = useState('');
  const [selected, setSelected] = useState<Role[]>([]);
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
  const problem = !envValid
    ? tr(
        '只填允许的环境变量名，多个名称用空格或逗号分隔。',
        'Enter only allowed environment variable names separated by spaces or commas.',
      )
    : !command.trim()
      ? tr('请填写启动命令。', 'Please enter a launch command.')
      : !selected.length
        ? tr('请至少选择一个角色。', 'Please select at least one role.')
        : '';
  const add = useAction(
    () => {
      const params = {
        command: command.trim(),
        roles: roles.filter((r) => selected.includes(r)),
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
    >
      <h1 id={title} className={d.heading}>
        {tr('添加 ACP Agent', 'Add ACP Agent')}
      </h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!problem && !adding) void add.run();
        }}
      >
        <fieldset className={d.fieldset} disabled={adding}>
          <label className={f.field}>
            {tr('启动命令', 'Launch command')}
            <input
              autoFocus
              required
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder={tr('例如 agy acp', 'e.g. agy acp')}
              maxLength={8192}
            />
          </label>
          <p className={s.notice}>
            {isEn
              ? `${AGENT_PRIVILEGE_NOTICE_EN}. After connecting, role certification will run for the selected roles and may consume model quota.`
              : `${AGENT_PRIVILEGE_NOTICE}。连接成功后会按所选角色运行认证，可能消耗模型额度。`}
          </p>
          <fieldset className={s.roles}>
            <legend>{tr('声明角色', 'Declared roles')}</legend>
            {roles.map((r) => (
              <label key={r}>
                <input
                  type="checkbox"
                  checked={selected.includes(r)}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked ? [...selected, r] : selected.filter((x) => x !== r),
                    )
                  }
                />
                {isEn ? roleNamesEn[r] : roleNames[r]}
              </label>
            ))}
          </fieldset>
          <label className={f.field}>
            {tr('名称（可选）', 'Name (optional)')}
            <input
              value={name}
              maxLength={128}
              placeholder={tr('留空时使用握手返回的名称', 'Leave blank to use name from handshake')}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className={f.field}>
            {tr('环境变量名（可选）', 'Environment variable names (optional)')}
            <input
              value={env}
              autoComplete="off"
              spellCheck={false}
              placeholder={tr(
                '多个名称用空格或逗号分隔',
                'Separate multiple names with spaces or commas',
              )}
              onChange={(e) => setEnv(e.target.value)}
            />
          </label>
        </fieldset>
        <p className={s.hint}>{problem}</p>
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
          <button className={b.primary} disabled={!!problem || adding}>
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
function AgentCard({
  agent: a,
  assigned,
  manage,
  changed,
}: {
  agent: AgentView;
  assigned: boolean;
  manage: boolean;
  changed: (message: string) => void;
}) {
  const { isEn, tr } = useI18n();
  const [confirm, setConfirm] = useState(false);
  const action = useAction<[method: FleetMethod, role?: Role | 'qa_author']>(
    (method, role) =>
      api(method === 'identity_check' ? 'integrations_certify' : method, {
        ...(method === 'identity_check' ? { identityOnly: true } : {}),
        integrationId:
          method === 'integrations_certify' || method === 'identity_check' ? a.id : a.setupId,
        ...(role ? { roles: [role] } : {}),
      }),
    {
      onSuccess: (method) => {
        setConfirm(false);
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
  const qa = plans?.qa_author;
  const reasonText = (code: string) => (isEn ? failuresEn : failures)[code] ?? code;
  const title =
    a.name || (a.setupId && !a.version ? tr('待接入的 ACP Agent', 'Pending ACP Agent') : a.id);
  return (
    <article aria-label={title} className={s.card}>
      <header className={s.cardTop}>
        <div>
          <h3>{title}</h3>
          <small>
            {a.kind.toUpperCase()}
            {a.version && ' · ' + a.version}
          </small>
        </div>
        <span className={s.state} data-state={a.runtimeStatus}>
          {(isEn ? runtimeEn : runtime)[a.runtimeStatus] ?? tr('状态未知', 'Unknown')}
        </span>
      </header>
      {assigned && (
        <p className={s.hint}>{tr('已配置到当前项目', 'Assigned to current project')}</p>
      )}
      {plans ? (
        <>
          <p role="status" aria-atomic="true">
            {roles
              .map(
                (role) =>
                  (isEn ? roleNamesEn[role] : roleNames[role]) +
                  roleStatus[plans[role].status][isEn ? 1 : 0],
              )
              .join(isEn ? ' | ' : '｜')}
          </p>
          {roles.map((role) => {
            const plan = plans[role];
            if (plan.status === 'passed' || plan.status === 'undeclared') return null;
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
                    <strong>{tr('开发角色需要登录授权', 'Developer role requires sign-in')}</strong>
                    <p>
                      {tr(
                        '在终端运行以下命令。授权完成后，回到这张卡片点击「重试开发」。',
                        'Run this command in a terminal. After signing in, return to this card and select “Retry Developer”.',
                      )}
                    </p>
                    <code className={s.homePath}>
                      {"HOME='" + plan.developerLoginHome.replaceAll("'", "'\\''") + "' agy login"}
                    </code>
                  </div>
                )}
                {reasons.map((code) => (
                  <p key={code} className={s.hint}>
                    {name} · {reasonText(code)}
                  </p>
                ))}
                {plan.expired && (
                  <p className={s.hint}>
                    {name} · {tr('旧认证已过期，待重测', 'Previous certification expired. Retest')}{' '}
                    ·{' '}
                    {plan.missing
                      .map((c) => capabilityNames[c]?.[isEn ? 1 : 0] ?? c)
                      .join(isEn ? ', ' : '、')}
                  </p>
                )}
                {manage && (
                  <button
                    className={b.primary}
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
              {a.qaAuthor.status === 'available'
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
              {a.qaAuthor.missing.length > 0 &&
                tr(' · 缺少', ' · Missing ') +
                  a.qaAuthor.missing
                    .map((c) => capabilityNames[c]?.[isEn ? 1 : 0] ?? c)
                    .join(isEn ? ', ' : '、')}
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
                    !!code && code !== 'already_verified' && !(code === 'auth' && !!qa.qaLoginHome),
                )
                .map((code) => (
                  <p className={s.hint} key={code}>
                    {reasonText(code)}
                  </p>
                ))}
          </div>
          {manage && qa && qa.status !== 'passed' && (
            <button
              className={b.primary}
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
      <dl className={s.details}>
        <div>
          <dt>{tr('模型族', 'Model family')}</dt>
          <dd>
            {!a.modelFamily || a.modelFamily === 'unknown' ? tr('未知', 'Unknown') : a.modelFamily}
          </dd>
        </div>
        <div>
          <dt>{tr('文件系统沙箱', 'Filesystem sandbox')}</dt>
          <dd>
            {a.filesystemSandboxCertified ? tr('已认证', 'Certified') : tr('未认证', 'Uncertified')}
          </dd>
        </div>
      </dl>
      {a.identity && (
        <details className={s.identity}>
          <summary>
            {tr('版本与指纹', 'Version and fingerprint')}
            {a.identity.changedFrom &&
              (a.identity.changedFrom.version !== a.identity.registered.version
                ? ' · ' + a.identity.changedFrom.version + ' → ' + a.identity.registered.version
                : tr(' · 指纹已变化', ' · Fingerprint changed'))}
          </summary>
          <dl className={s.details}>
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
                    <dt>{label}</dt>
                    <dd>
                      {item.version}
                      <br />
                      <code>{item.fingerprint}</code>
                    </dd>
                  </div>
                ),
            )}
          </dl>
          {manage && (
            <button
              className={b.ghost}
              disabled={pending || !a.identity.canCheck}
              onClick={() => void action.run('identity_check')}
            >
              {tr('核对当前版本与指纹', 'Check current version and fingerprint')}
            </button>
          )}
        </details>
      )}
      {!plans && a.status && (
        <p className={failed ? s.failure : s.hint}>
          {(isEn ? stagesEn : stages)[a.status]}
          {a.failedStep && ' · ' + ((isEn ? failuresEn : failures)[a.failedStep] ?? a.failedStep)}
        </p>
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
          <ErrorLine text={action.error && reasonText(action.error)} />
          {confirm && a.setupId ? (
            <div>
              <p>{tr(`确认移除「${title}」？`, `Remove "${title}"?`)}</p>
              <div className={s.actions}>
                <button className={b.ghost} disabled={pending} onClick={() => setConfirm(false)}>
                  {tr('取消', 'Cancel')}
                </button>
                <button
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
                  className={b.primary}
                  disabled={pending || !a.canRetryConnection}
                  onClick={() => void action.run('integrations_retry')}
                >
                  {pending ? tr('正在重试…', 'Retrying…') : tr('重试', 'Retry')}
                </button>
              )}
              {a.setupId && (
                <button className={b.ghost} disabled={pending} onClick={() => setConfirm(true)}>
                  {tr('移除 Agent', 'Remove Agent')}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </article>
  );
}

export function AgentFleet({
  manage,
  workflow,
}: {
  manage: boolean;
  workflow?: ProjectView['workflow'];
}) {
  const { tr } = useI18n();
  const client = useQueryClient();
  const agents = useQuery({
    queryKey: ['agents'],
    queryFn: () => api<AgentView[]>('agents_list'),
    refetchInterval: 2000,
  });
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState('');
  const changed = (message: string) => {
    setNotice(message);
    void client.invalidateQueries({ queryKey: ['agents'] });
  };
  return (
    <section aria-label={tr('Agent 舰队', 'Agent Fleet')} className={s.fleet}>
      <header className={s.top}>
        <h1>{tr('Agent 舰队', 'Agent Fleet')}</h1>
        {manage && (
          <button className={b.primary} onClick={() => setAdding(true)}>
            {tr('添加 ACP Agent', 'Add ACP Agent')}
          </button>
        )}
      </header>
      {agents.error && <ErrorLine text={agents.error.message} />}
      {!!agents.data?.length && (
        <p className={s.hint}>
          {tr(
            `共 ${agents.data.length} 个 Agent · ${agents.data.filter((a) => a.developer).length} 个已验证开发角色 · ${agents.data.filter((a) => a.reviewer).length} 个已验证独立审查角色`,
            `${agents.data.length} agents total · ${agents.data.filter((a) => a.developer).length} verified developers · ${agents.data.filter((a) => a.reviewer).length} verified independent reviewers`,
          )}
        </p>
      )}
      <ResultLine text={notice} />
      {!agents.data && !agents.error && <p>{tr('正在读取 Agent…', 'Loading agents…')}</p>}
      {agents.data?.length === 0 && <p>{tr('当前没有可见的 Agent。', 'No visible agents.')}</p>}
      <div className={s.grid}>
        {agents.data?.map((a) => (
          <AgentCard
            key={a.setupId ?? a.id}
            agent={a}
            assigned={workflow?.developer === a.id || !!workflow?.reviewers.includes(a.id)}
            manage={manage}
            changed={changed}
          />
        ))}
      </div>
      {adding && (
        <AddAgent
          onClose={() => setAdding(false)}
          onAdded={() => changed(tr('已提交接入请求。', 'Connection request submitted.'))}
        />
      )}
    </section>
  );
}

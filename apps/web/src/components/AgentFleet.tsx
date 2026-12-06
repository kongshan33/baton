import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { useAction } from '../hooks/useAction';
import { api } from '../api';
import type { AgentView, ProjectView } from '../types';
import { cx } from '../cx';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import d from './Dialog.module.css';
import { ErrorLine, ResultLine } from './Message';
import s from './AgentFleet.module.css';

const roleNames = { developer: '开发', reviewer: '独立审查' } as const;
type Role = keyof typeof roleNames;
const roles: Role[] = ['developer', 'reviewer'];
const runtime = {
  idle: '空闲',
  busy: '忙碌',
  blocked: '受阻',
  quota_limited: '额度受限',
  offline: '离线',
};
const stages = {
  checking: '正在检查连接',
  certifying: '正在认证角色',
  ready: '接入完成',
  connection_failed: '连接检查失败',
  certification_failed: '角色认证失败',
};
const failures: Record<string, string> = {
  command_not_found: '命令未找到',
  handshake_timeout: '握手超时',
  contract_mismatch: '契约不符',
  result_mismatch: '认证结果不符',
  cleanup_unconfirmed: '尚未确认进程已停止',
};
const AGENT_PRIVILEGE_NOTICE = '该启动命令会在本机以你的用户权限运行';

function AddAgent({ onClose, onAdded }: { onClose: () => void; onAdded: () => void }) {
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
    ? '只填允许的环境变量名，多个名称用空格或逗号分隔。'
    : !command.trim()
      ? '请填写启动命令。'
      : !selected.length
        ? '请至少选择一个角色。'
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
        添加 ACP Agent
      </h1>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!problem && !adding) void add.run();
        }}
      >
        <fieldset className={d.fieldset} disabled={adding}>
          <label className={f.field}>
            启动命令
            <input
              autoFocus
              required
              value={command}
              onChange={(e) => setCommand(e.target.value)}
              placeholder="例如 agy acp"
              maxLength={8192}
            />
          </label>
          <p className={s.notice}>
            {AGENT_PRIVILEGE_NOTICE}。连接成功后会按所选角色运行认证，可能消耗模型额度。
          </p>
          <fieldset className={s.roles}>
            <legend>声明角色</legend>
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
                {roleNames[r]}
              </label>
            ))}
          </fieldset>
          <label className={f.field}>
            名称（可选）
            <input
              value={name}
              maxLength={128}
              placeholder="留空时使用握手返回的名称"
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className={f.field}>
            环境变量名（可选）
            <input
              value={env}
              autoComplete="off"
              spellCheck={false}
              placeholder="多个名称用空格或逗号分隔"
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
            取消
          </button>
          <button className={b.primary} disabled={!!problem || adding}>
            {adding ? '正在添加…' : '保存并检查连接'}
          </button>
        </div>
      </form>
    </dialog>
  );
}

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
  const [confirm, setConfirm] = useState(false);
  const action = useAction(
    (method: 'integrations_retry' | 'integrations_remove') =>
      api(method, { integrationId: a.setupId }),
    {
      onSuccess: (method) => {
        setConfirm(false);
        changed(method === 'integrations_retry' ? '已提交重试。' : '已移除 Agent。');
      },
    },
  );
  const pending = action.state === 'pending';
  const failed = a.status === 'connection_failed' || a.status === 'certification_failed';
  const title = a.name || (a.setupId && !a.version ? '待接入的 ACP Agent' : a.id);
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
          {runtime[a.runtimeStatus] ?? '状态未知'}
        </span>
      </header>
      {assigned && <p className={s.hint}>已配置到当前项目</p>}
      <dl className={s.details}>
        {roles.map((r) => (
          <div key={r}>
            <dt>{roleNames[r]}</dt>
            <dd className={a[r] ? s.verified : ''}>
              {a[r]
                ? '已验证'
                : a.roles?.includes(r)
                  ? '声明支持 · 未验证 · 不派单'
                  : '未验证 · 不派单'}
            </dd>
          </div>
        ))}
      </dl>
      <dl className={s.details}>
        <div>
          <dt>模型族</dt>
          <dd>{!a.modelFamily || a.modelFamily === 'unknown' ? '未知' : a.modelFamily}</dd>
        </div>
        <div>
          <dt>QA 写入范围</dt>
          <dd>{a.qaWriteScopeCertified ? '已认证' : '未认证'}</dd>
        </div>
        <div>
          <dt>文件系统沙箱</dt>
          <dd>{a.filesystemSandboxCertified ? '已认证' : '未认证'}</dd>
        </div>
      </dl>
      {a.status && (
        <p className={failed ? s.failure : s.hint}>
          {stages[a.status]}
          {a.failedStep && ' · ' + (failures[a.failedStep] ?? a.failedStep)}
        </p>
      )}
      {manage && a.setupId && (
        <>
          <ErrorLine text={action.error} />
          {confirm ? (
            <div>
              <p>确认移除「{title}」？</p>
              <div className={s.actions}>
                <button className={b.ghost} disabled={pending} onClick={() => setConfirm(false)}>
                  取消
                </button>
                <button
                  className={b.primary}
                  disabled={pending}
                  onClick={() => void action.run('integrations_remove')}
                >
                  {pending ? '正在移除…' : '确认移除'}
                </button>
              </div>
            </div>
          ) : (
            <div className={s.actions}>
              {failed && (
                <button
                  className={b.primary}
                  disabled={pending}
                  onClick={() => void action.run('integrations_retry')}
                >
                  {pending ? '正在重试…' : '重试'}
                </button>
              )}
              <button className={b.ghost} disabled={pending} onClick={() => setConfirm(true)}>
                移除 Agent
              </button>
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
    <section aria-label="Agent 舰队" className={s.fleet}>
      <header className={s.top}>
        <h1>Agent 舰队</h1>
        {manage && (
          <button className={b.primary} onClick={() => setAdding(true)}>
            添加 ACP Agent
          </button>
        )}
      </header>
      {agents.error && <ErrorLine text={agents.error.message} />}
      {!!agents.data?.length && (
        <p className={s.hint}>
          共 {agents.data.length} 个 Agent · {agents.data.filter((a) => a.developer).length}{' '}
          个已验证开发角色 · {agents.data.filter((a) => a.reviewer).length} 个已验证独立审查角色
        </p>
      )}
      <ResultLine text={notice} />
      {!agents.data && !agents.error && <p>正在读取 Agent…</p>}
      {agents.data?.length === 0 && <p>当前没有可见的 Agent。</p>}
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
        <AddAgent onClose={() => setAdding(false)} onAdded={() => changed('已提交接入请求。')} />
      )}
    </section>
  );
}

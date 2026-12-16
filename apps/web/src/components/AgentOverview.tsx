import { useId, useState } from 'react';
import { tr, useI18n, type Locale } from '../i18n';
import type { AgentView, ProjectView } from '../types';
// Google Antigravity full-color icon from https://antigravity.google/press/
import antigravity from '../assets/agent-antigravity.svg';
import claude from '../assets/agent-claude.svg';
import codex from '../assets/agent-codex.svg';
import deepseek from '../assets/agent-deepseek.svg';
import tabs from '../styles/tabs.module.css';
import { Empty } from './Empty';
import { navigateTabs } from './navigateTabs';
import s from './AgentFleet.module.css';

export const agentKey = (a: AgentView) => a.setupId ?? a.id;
export function agentName(a: AgentView, locale: Locale) {
  return (
    a.name ||
    (a.setupId && !a.version ? tr('待接入的 ACP Agent', 'Pending ACP Agent', locale) : a.id)
  );
}

type AgentBrand = Pick<AgentView, 'kind' | 'id'>;
function agentLogo(agent: AgentBrand, title: string) {
  if (agent.kind === 'claude') return claude;
  if (agent.kind === 'codex') return codex;
  const isAntigravity = /^(?:google[ ._-]+)?(?:antigravity|agy)(?:$|[\s._-])/i;
  if ([agent.kind, title.trim(), agent.id].some((name) => isAntigravity.test(name)))
    return antigravity;
  if (/^(dsh|deepseek)$/i.test(title)) return deepseek;
}

export function AgentIcon({ agent, title }: { agent: AgentBrand; title: string }) {
  const logo = agentLogo(agent, title);
  return logo ? (
    <img className={s.logo} src={logo} width="32" height="32" alt="" />
  ) : (
    <span className={s.logo} aria-hidden="true">
      {Array.from(title.trim())[0]?.toUpperCase() || '?'}
    </span>
  );
}

const labels = {
  idle: ['空闲', 'Idle'],
  busy: ['工作中', 'Working'],
  blocked: ['受阻', 'Blocked'],
  quota_limited: ['额度受限', 'Quota limited'],
  offline: ['离线', 'Offline'],
};
export function Runtime({ status }: { status: AgentView['runtimeStatus'] }) {
  const { isEn } = useI18n();
  return (
    <span className={s.state} data-state={status}>
      {labels[status]?.[isEn ? 1 : 0] ?? (isEn ? 'Unknown' : '状态未知')}
    </span>
  );
}

const filters = ['all', 'idle', 'busy', 'attention'] as const;
type Filter = (typeof filters)[number];

// Runtime availability, role certification and project assignment are independent.
function summarize(a: AgentView, locale: Locale) {
  const t = (zh: string, en: string) => tr(zh, en, locale);
  const roles = [
    a.developer && t('开发', 'Developer'),
    a.reviewer && t('独立审查', 'Reviewer'),
    (a.certifications?.qa_author
      ? a.certifications.qa_author.status === 'passed'
      : a.qaAuthor?.status === 'available') && t('QA 撰写者', 'QA Author'),
  ].filter((name): name is string => !!name);
  const plans = a.certifications;
  const checks = [
    [t('开发', 'Developer'), plans?.developer],
    [t('独立审查', 'Reviewer'), plans?.reviewer],
    [t('QA 撰写者', 'QA Author'), plans?.qa_author],
  ] as const;
  const problem = () => {
    if (!labels[a.runtimeStatus]) return t('查看详情', 'View details');
    if (a.status === 'connection_failed') {
      if (a.failedStep === 'command_not_found')
        return t('未找到启动命令', 'Launch command not found');
      if (a.failedStep === 'handshake_timeout') return t('连接超时', 'Connection timed out');
      return t('连接检查失败', 'Connection check failed');
    }
    if (a.runtimeStatus === 'offline') return t('请检查本机连接', 'Check local connection');
    if (a.runtimeStatus === 'quota_limited') return t('等待额度恢复', 'Waiting for quota reset');
    const expired = checks
      .filter(([, plan]) => plan?.expired && plan.status !== 'undeclared')
      .map(([role]) => role);
    if (expired.length > 1)
      return t(expired.join('、') + '认证已过期', expired.join(', ') + ' certification expired');
    for (const [role, plan] of checks) {
      if (!plan || plan.status === 'undeclared') continue;
      if (plan.developerLoginHome || plan.qaLoginHome)
        return t(role + '需要登录', role + ' sign-in required');
      if (plan.expired) return t(role + '认证已过期', role + ' certification expired');
      if (plan.status === 'failed') return t(role + '认证未通过', role + ' certification failed');
      if (plan.status === 'blocked') return t(role + '认证受阻', role + ' certification blocked');
      if (plan.status === 'prerequisite')
        return t(role + '待前置条件', role + ' prerequisites missing');
    }
    const untested = checks.find(([, plan]) => plan?.status === 'pending');
    if (untested) return t(untested[0] + '待认证', untested[0] + ' pending certification');
    if (a.runtimeStatus === 'blocked') return t('查看阻塞原因', 'Check blocker');
    if (a.status === 'certification_failed' || a.status === 'certification_blocked')
      return t('角色认证待处理', 'Check role certification');
    if (!roles.length && a.runtimeStatus === 'idle')
      return t('查看角色认证', 'Check role certification');
  };
  const issue = a.status === 'checking' || a.status === 'certifying' ? undefined : problem();
  return { agent: a, roles, issue };
}

interface Props {
  agents: AgentView[];
  workflow?: ProjectView['workflow'];
  onOpen: (key: string, trigger: HTMLButtonElement) => void;
}

export function AgentOverview({ agents, workflow, onOpen }: Props) {
  const { locale, tr } = useI18n();
  const [filter, setFilter] = useState<Filter>('all');
  const id = useId();
  const rows = agents.map((a) => summarize(a, locale));
  // An idle agent may still need attention for one of its other roles.
  const groups = {
    all: rows,
    idle: rows.filter(({ agent }) => agent.runtimeStatus === 'idle'),
    busy: rows.filter(({ agent }) => agent.runtimeStatus === 'busy'),
    attention: rows.filter(({ issue }) => !!issue),
  };
  const visible = groups[filter];
  const names = {
    all: tr('全部', 'All'),
    idle: tr('空闲', 'Idle'),
    busy: tr('工作中', 'Busy'),
    attention: tr('需处理', 'Issues'),
  };
  return (
    <>
      <div
        role="tablist"
        className={tabs.underlineTabs}
        aria-label={tr('按状态筛选', 'Filter by status')}
        onKeyDown={navigateTabs}
      >
        {filters.map((key) => (
          <button
            key={key}
            id={id + key}
            type="button"
            role="tab"
            aria-controls={id}
            aria-selected={filter === key}
            tabIndex={filter === key ? 0 : -1}
            onClick={() => setFilter(key)}
          >
            {names[key]} <span className={s.count}>{groups[key].length}</span>
          </button>
        ))}
      </div>
      <div role="tabpanel" id={id} aria-labelledby={id + filter} className={s.grid}>
        {!visible.length && (
          <Empty className={s.empty} role="status">
            {tr('暂无符合条件的 Agent', 'No matching agents')}
          </Empty>
        )}
        {visible.map(({ agent: a, roles, issue }) => {
          const title = agentName(a, locale);
          const assigned = workflow?.developer === a.id || !!workflow?.reviewers.includes(a.id);
          const busy = a.runtimeStatus === 'busy';
          const caption =
            a.status === 'checking'
              ? tr('正在检查连接', 'Checking connection')
              : a.status === 'certifying'
                ? tr('正在认证角色', 'Certifying roles')
                : issue ||
                  (assigned
                    ? tr('已配置到当前项目', 'Assigned to this project')
                    : tr('查看详情', 'View details'));
          return (
            <article key={agentKey(a)} aria-label={title} className={s.card}>
              <header className={s.cardTop}>
                <AgentIcon agent={a} title={title} />
                <h2>
                  <button
                    type="button"
                    aria-label={tr('查看 ' + title + ' 详情', 'View ' + title + ' details')}
                    aria-haspopup="dialog"
                    onClick={(e) => onOpen(agentKey(a), e.currentTarget)}
                  >
                    {title}
                  </button>
                </h2>
                <Runtime status={a.runtimeStatus} />
              </header>
              {roles.length ? (
                <ul className={s.badges} aria-label={tr('已验证角色', 'Verified roles')}>
                  {roles.map((role) => (
                    <li key={role}>{role}</li>
                  ))}
                </ul>
              ) : (
                <span className={s.hint}>{tr('暂无已认证角色', 'No verified roles')}</span>
              )}
              <div className={s.footer}>
                <span
                  className={issue && (a.runtimeStatus === 'idle' || busy) ? s.issue : undefined}
                >
                  {caption}
                </span>
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="m6 4 4 4-4 4" />
                </svg>
              </div>
              {busy && (
                <div
                  role="progressbar"
                  aria-label={tr(title + ' 工作中', title + ' is working')}
                  className={s.activity}
                />
              )}
            </article>
          );
        })}
      </div>
    </>
  );
}

import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { api, ApiError } from '../api';
import { ACTION_TIMEOUT_MS, useAction } from '../hooks/useAction';
import { useDetourBack } from '../hooks/useConsolePage';
import { useI18n } from '../i18n';
import { stateLabel, taskUrl } from '../model';
import { readConsolePage, type ConsolePage } from '../navigate';
import type {
  DraftLookupReply,
  DraftProgress,
  DraftResolveRequest,
  IdentityView,
  ProjectView,
} from '../types';
import { AgentFleet } from './AgentFleet';
import { ErrorLine } from './Message';
import { ReturnBanner } from './ReturnBanner';
import { SettingsView } from './SettingsView';
import { TaskHeaderSlot, useHeaderTitle } from './TaskHeaderSlot';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import s from './DraftLanding.module.css';

/** A landing read belongs to this visit. Don't cache it, replay it on reconnect or take twice in StrictMode. */
export function useLandingRead<T>(
  method: 'draft_resolve' | 'draft_prefill_take',
  request?: object,
) {
  const pending = useRef<{ request: object; response: Promise<T> } | null>(null);
  const [result, setResult] = useState<{ request: object; data?: T; error?: unknown }>();
  useEffect(() => {
    if (!request) return;
    if (pending.current?.request !== request) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), ACTION_TIMEOUT_MS);
      pending.current = {
        request,
        response: api<T>(method, request, controller.signal).finally(() => clearTimeout(timer)),
      };
    }
    let active = true;
    void pending.current.response.then(
      (data) => active && setResult({ request, data }),
      (error) => active && setResult({ request, error }),
    );
    return () => {
      active = false;
    };
  }, [method, request]);
  return result?.request === request ? result : undefined;
}

export function DraftEntryNotice({
  onBack,
  error,
  prefill,
}: {
  onBack?: () => void;
  error?: unknown;
  prefill?: boolean;
}) {
  const { tr } = useI18n();
  const expired = prefill && error instanceof ApiError && error.status === 410;
  return (
    <section className={s.card} role="status">
      <h1>
        {expired
          ? tr('快速输入已过期或已取出', 'Quick input expired or already opened')
          : tr('这个入口已失效', 'This link is unavailable')}
      </h1>
      <p>
        {prefill
          ? tr(
              '本页未提交任务。请先从菜单栏查询原输入，确认没有创建任务后再重试。',
              'This page did not submit a task. Check the original input in the menu bar before trying again.',
            )
          : tr(
              '请从菜单栏打开指挥台，选择原项目，在「全部任务」按短号找回草稿。',
              'Open the console from the menu bar, choose the original project and find the draft by short ID in All tasks.',
            )}
      </p>
      {onBack && (
        <button type="button" className={b.primary} onClick={onBack}>
          {tr('返回今天', 'Back to Today')}
        </button>
      )}
    </section>
  );
}

type Settings = Extract<ConsolePage, { kind: 'settings' }>;
function settingsPage(projectId: string, href?: string): Settings {
  const fallback: Settings = { kind: 'settings' };
  if (!href) return fallback;
  const [path, search = ''] = href.split('?');
  const params = new URLSearchParams(search);
  if (params.has('project') && params.get('project') !== projectId) return fallback;
  if (path === '/' || !path) {
    const page = readConsolePage(search);
    if (page.kind === 'settings' && !page.need) return page;
  }
  if (path === '/settings/git') return { ...fallback, section: 'git' };
  const base = '/settings/projects/' + encodeURIComponent(projectId);
  if (path === base + '/git') return { ...fallback, section: 'git' };
  if (path === base + '/checks')
    return { ...fallback, section: 'checks', proposalId: params.get('proposal') };
  return fallback;
}

type Repair = (area: 'agents' | 'settings', href?: string) => void;

/** Keep the editor mounted through a settings detour and refresh the preview on return. */
export function DraftWorkspace({
  project,
  identity,
  handoff,
  onBack,
  onRefresh,
  children,
}: {
  project: ProjectView;
  identity: IdentityView;
  handoff?: DraftResolveRequest;
  onBack: () => void;
  onRefresh: () => void;
  children: (repair: Repair) => ReactNode;
}) {
  const { tr, locale } = useI18n();
  const [repair, setRepair] = useState<Settings | { kind: 'agents' }>();
  const headerSlot = useContext(TaskHeaderSlot);
  const back = useCallback(() => {
    setRepair(undefined);
    onRefresh();
  }, [onRefresh]);
  useHeaderTitle(
    repair?.kind === 'agents'
      ? tr('Agent 舰队', 'Agent Fleet')
      : repair?.kind === 'settings'
        ? `${tr('设置', 'Settings')} · ${project.name}`
        : null,
  );
  useDetourBack(!!repair, back);
  const result = useLandingRead<DraftProgress>('draft_resolve', handoff);
  if (handoff) {
    if (!result) return <p role="status">{tr('正在核对草稿版本…', 'Checking draft version…')}</p>;
    const verified = result.data?.handoff;
    if (
      !verified ||
      verified.projectId !== project.id ||
      verified.taskId !== handoff.taskId ||
      verified.revision !== handoff.revision
    ) {
      return <DraftEntryNotice onBack={onBack} />;
    }
    if (verified.state !== 'DRAFT') {
      return (
        <section role="status" className={s.card}>
          <h1>{tr('任务已离开草稿阶段', 'This task is no longer a draft')}</h1>
          <p>
            {project.name} · {stateLabel(verified.state, locale)}
          </p>
          <a
            className={b.primary}
            href={taskUrl(project.id, { id: verified.taskId, status: verified.state })}
          >
            {verified.state === 'WAITING_INPUT'
              ? tr('查看待办', 'View pending action')
              : tr('查看任务详情', 'View task details')}
          </a>
          <button type="button" className={b.secondary} onClick={onBack}>
            {tr('返回今天', 'Back to Today')}
          </button>
        </section>
      );
    }
  }
  return (
    <>
      <div hidden={!!repair}>
        <TaskHeaderSlot.Provider value={repair ? null : headerSlot}>
          {children((area, href) =>
            setRepair(area === 'agents' ? { kind: 'agents' } : settingsPage(project.id, href)),
          )}
        </TaskHeaderSlot.Provider>
      </div>
      {repair && (
        <ReturnBanner
          context={tr(
            '来自当前草稿 · 调整完成后返回并重新核对启动条件。',
            'From current draft · Return to recheck start readiness after changes.',
          )}
          label={tr('返回草稿并重新检查', 'Return to draft and recheck')}
          onReturn={back}
        />
      )}
      {repair?.kind === 'agents' && (
        <AgentFleet
          workflow={project.workflow}
          manage={
            identity.role === 'owner' &&
            identity.identity === 'user' &&
            identity.via === 'command_center'
          }
        />
      )}
      {repair?.kind === 'settings' && (
        <SettingsView
          project={project}
          identity={identity}
          initialSection={repair.section}
          proposalId={repair.proposalId}
          ecosystem={repair.ecosystem}
          lockfileHash={repair.lockfileHash}
          onBack={onBack}
          onChanged={onRefresh}
        />
      )}
    </>
  );
}

export function DraftFinder({
  project,
  onOpen,
}: {
  project: ProjectView;
  onOpen: (entry: DraftResolveRequest) => void;
}) {
  const { tr } = useI18n();
  const [value, setValue] = useState('');
  const [matches, setMatches] = useState<DraftProgress[]>();
  const shortId = value.trim().toUpperCase();
  const valid = /^[0-9A-F]{4}$/.test(shortId);
  const open = ({ handoff: { projectId, taskId, revision } }: DraftProgress) =>
    onOpen({ projectId, taskId, revision });
  const lookup = useAction<[{ matches?: DraftProgress[] }]>(
    async (request) => {
      const reply = await api<DraftLookupReply>('draft_lookup', { projectId: project.id, shortId });
      request.matches = reply.matches.filter(
        ({ handoff }) =>
          handoff.projectId === project.id &&
          handoff.state === 'DRAFT' &&
          handoff.shortId === shortId &&
          !!handoff.taskId &&
          /^[a-f0-9]{64}$/.test(handoff.revision),
      );
      if (reply.matches.length !== request.matches.length)
        throw new Error(
          tr('草稿信息不匹配，请重新查询。', 'Draft details do not match. Search again.'),
        );
    },
    {
      onSuccess: ({ matches }) => {
        if (matches?.length === 1) open(matches[0]);
        else setMatches(matches);
      },
    },
  );
  const busy = lookup.state === 'pending';
  return (
    <details className={s.finder}>
      <summary>{tr('按短号找回草稿', 'Find a draft by short ID')}</summary>
      <form
        autoComplete="off"
        className={f.composer}
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || !valid) return;
          setMatches(undefined);
          void lookup.run({});
        }}
      >
        <input
          aria-label={tr('草稿短号', 'Draft short ID')}
          placeholder={tr('输入四位短号', 'Enter a four-digit short ID')}
          value={value}
          disabled={busy}
          onChange={(event) => {
            setValue(event.target.value);
            setMatches(undefined);
            lookup.reset();
          }}
        />
        <button type="submit" className={b.secondary} disabled={busy || !valid}>
          {busy ? tr('查找中…', 'Searching…') : tr('查找草稿', 'Find draft')}
        </button>
      </form>
      <ErrorLine text={lookup.error} />
      {matches && (
        <p role="status">
          {!matches.length
            ? tr('本项目没有可访问的匹配草稿。', 'No accessible drafts match in this project.')
            : tr(
                '短号相同，请核对任务编号和内容范围。',
                'Multiple matches. Check the task ID and scope.',
              )}
        </p>
      )}
      {matches?.map((item) => {
        const { acceptanceCount, scopePathCount } = item.summary;
        return (
          <button
            type="button"
            className={s.match}
            key={item.handoff.taskId}
            onClick={() => open(item)}
          >
            <strong>{item.handoff.taskId}</strong>
            <span>
              {tr(`${acceptanceCount} 项验收`, `${acceptanceCount} acceptance criteria`)}
              {scopePathCount !== null &&
                tr(` · ${scopePathCount} 个路径`, ` · ${scopePathCount} paths`)}
            </span>
          </button>
        );
      })}
    </details>
  );
}

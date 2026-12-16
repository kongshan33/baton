import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { cx } from '../cx';
import { useI18n } from '../i18n';
import b from '../styles/button.module.css';
import { navigateTabs } from './navigateTabs';
import { TaskHeaderSlot } from './TaskHeaderSlot';
import s from './TaskDetail.module.css';

const paths = {
  lock: 'M5 11h14v10H5ZM8 11V7a4 4 0 1 1 8 0v4M12 15v2',
  play: 'M7 4l13 8L7 20Z',
  person: 'M12 3a4 4 0 1 0 0 8 4 4 0 1 0 0-8M4 21v-2a5 5 0 0 1 5-5h6a5 5 0 0 1 5 5v2',
  test: 'M8 3h8M10 3v7L4 19q-1 2 2 2h12q3 0 2-2l-6-9V3M8 14h8',
  terminal: 'm4 6 6 6-6 6M12 18h8',
  file: 'M5 3h9l5 5v13H5ZM14 3v5h5M8 12h8m-8 4h5',
  chat: 'M21 4H3v14h4v4l6-4h8ZM7 9h10M7 13h5',
  receipt: 'M5 22V2l3 2 4-2 4 2 3-2v20l-3-2-4 2-4-2ZM9 9h6m-6 4h4',
  box: 'm12 2 9 5v10l-9 5-9-5V7ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
  commit: 'M2 12h5m10 0h5M12 7a5 5 0 1 1 0 10 5 5 0 1 1 0-10',
  down: 'M6 9l6 6 6-6',
  next: 'M9 6l6 6-6 6',
  prev: 'M15 6l-6 6 6 6',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  more: 'M5 12h.1M12 12h.1M19 12h.1',
  mobile: 'M7 2h10q2 0 2 2v16q0 2-2 2H7q-2 0-2-2V4q0-2 2-2ZM11 18h2',
  branch: 'M6 3v12M6 15a3 3 0 1 1 0 6 3 3 0 1 1 0-6M18 3a3 3 0 1 1 0 6 3 3 0 1 1 0-6M18 9q0 9-9 9',
  doc: 'M5 3h10l4 4v14H5ZM14 3v5h5M9 12h6m-6 4h4',
  layers: 'm12 3 10 5-10 5L2 8ZM2 12l10 5 10-5M2 16l10 5 10-5',
  warn: 'M10.3 4.5a2 2 0 0 1 3.4 0l8 14A1.7 1.7 0 0 1 20 21H4a1.7 1.7 0 0 1-1.7-2.5ZM12 10v4m0 3h.01',
  wait: 'M12 3a9 9 0 1 1 0 18 9 9 0 1 1 0-18M12 7v5l3 2',
  bad: 'M12 3a9 9 0 1 1 0 18 9 9 0 1 1 0-18M9 9l6 6m0-6-6 6',
  ok: 'M12 3a9 9 0 1 1 0 18 9 9 0 1 1 0-18M8 12l3 3 5-6',
  run: 'M12 3a9 9 0 1 1-9 9',
  pause: 'M9 5v14M15 5v14',
  stop: 'M12 3a9 9 0 1 1 0 18 9 9 0 1 1 0-18M9.5 9.5h5v5h-5Z',
  info: 'M12 3a9 9 0 1 1 0 18 9 9 0 1 1 0-18M12 11v5M12 8h.1',
  shield: 'M12 2 3.5 5.7v5.1q0 7 8.5 11 8.5-4 8.5-11V5.7ZM12 8v4m0 3h.01',
  dot: 'M12 5a7 7 0 1 1 0 14 7 7 0 1 1 0-14',
  check: 'm5 12 4.5 4.5L19 6.5',
  edit: 'M4 20l1-5L17 3l4 4L9 19ZM14 6l4 4',
  eye: 'M2 12Q12-3 22 12 12 27 2 12ZM12 9a3 3 0 1 1 0 6 3 3 0 1 1 0-6',
  agent: 'M6 6h12q4 0 4 5v3q0 5-4 5H6q-4 0-4-5v-3q0-5 4-5ZM9 11v3m6-3v3',
  git: 'M6 3a3 3 0 1 1 0 6 3 3 0 1 1 0-6M6 9v12M6 9q1 7 9 7M18 13a3 3 0 1 1 0 6 3 3 0 1 1 0-6',
  retry: 'M3 4v6h6M3 10a9 9 0 1 1 1 7',
  search: 'M10 3a7 7 0 1 1 0 14 7 7 0 1 1 0-14M15 15l6 6',
  copy: 'M9 9h11v11H9ZM5 15H4q-1 0-1-1V4q0-1 1-1h10q1 0 1 1v1',
};

export type DetailIconName = keyof typeof paths;
export type DetailTone = 'ok' | 'warn' | 'bad' | 'info' | 'sub' | 'run';
export type DetailTab = 'overview' | 'journal' | 'evidence' | 'info';
export type DetailTabBadges = Partial<Record<DetailTab, { count?: number; tone?: 'warn' | 'bad' }>>;

export function DetailIcon({
  name,
  size = 16,
  tone,
}: {
  name: DetailIconName;
  size?: number;
  tone?: DetailTone;
}) {
  return (
    <svg
      aria-hidden="true"
      className={cx(s.icon, name === 'run' && s.spin, tone && s[tone])}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'more' ? 4 : name === 'pause' ? 3 : 1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function DetailCopy({
  value,
  label,
  text,
  className,
}: {
  value: string;
  label?: string;
  text?: string;
  className?: string;
}) {
  const { tr } = useI18n();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  async function copy() {
    try {
      if (!navigator.clipboard?.writeText) return;
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      // Only show copied confirmation when the clipboard write succeeds.
    }
  }
  const title = copied
    ? tr('已复制', 'Copied')
    : label
      ? tr(`复制${label}`, `Copy ${label}`)
      : tr('复制', 'Copy');
  return (
    <button
      type="button"
      className={cx(text ? b.secondaryCompact : s.copyBtn, copied && s.copied, className)}
      title={title}
      aria-label={text ? undefined : title}
      onClick={() => void copy()}
    >
      <DetailIcon name={copied ? 'check' : 'copy'} size={13} tone={copied ? 'ok' : undefined} />
      {text && <span>{copied ? tr('已复制', 'Copied') : text}</span>}
    </button>
  );
}

export function InlinePanel({
  onClose,
  disabled,
  returnFocus,
  className,
  children,
}: Content & {
  onClose?: () => void;
  disabled?: boolean;
  returnFocus?: RefObject<HTMLElement | null>;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const focusHost = useRef<HTMLElement | null>(null);
  useEffect(() => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    focusHost.current = ref.current?.closest('section') ?? null;
  }, []);
  function restore() {
    requestAnimationFrame(() => {
      const target =
        (returnFocus?.current?.isConnected && returnFocus.current) ||
        (opener.current?.isConnected && opener.current) ||
        focusHost.current?.querySelector<HTMLElement>('button:enabled');
      target?.focus({ preventScroll: true });
    });
  }
  return (
    <div
      ref={ref}
      className={cx(s.panel, className)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && onClose && !disabled) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
          restore();
        }
      }}
    >
      {children}
    </div>
  );
}
type Content = { children?: ReactNode };
type HeaderProps = {
  taskId: string;
  updatedAt?: number;
  onBack: () => void;
  /** Short visible breadcrumb label for the back target (defaults to "今天" / "Today"). */
  backText?: string;
  /** Accessible label & tooltip for the back button (defaults to "返回<backText>"). */
  backLabel?: string;
  /** Current page segment in the breadcrumb (defaults to "任务详情" or "检查报告"). */
  sectionLabel?: string;
  /** Extra inline actions rendered on the right side of the topbar. */
  extra?: ReactNode;
  menu?: ReactNode;
  onTab?: (tab: DetailTab) => void;
  inspection?: boolean;
};
function Topline({
  taskId,
  updatedAt,
  onBack,
  backText,
  backLabel,
  sectionLabel,
  extra,
  menu,
  onTab,
  inspection,
}: HeaderProps) {
  const { tr } = useI18n();
  const host = useContext(TaskHeaderSlot);
  const [expanded, setExpanded] = useState(false);
  const [idCopied, setIdCopied] = useState(false);
  const group = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!idCopied) return;
    const timer = window.setTimeout(() => setIdCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [idCopied]);
  useEffect(() => {
    if (!expanded) return;
    const close = (event: Event) => {
      if (event.target instanceof Node && !group.current?.contains(event.target))
        setExpanded(false);
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('focusin', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('focusin', close);
    };
  }, [expanded]);
  function onMenuKeyDown(event: KeyboardEvent) {
    if (!expanded) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      setExpanded(false);
      button.current?.focus();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(
      pop.current?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [],
    );
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : event.key === 'ArrowDown'
            ? (index + 1) % items.length
            : (index - 1 + items.length) % items.length;
    items[next]?.focus();
  }
  async function copyTaskId() {
    try {
      if (!navigator.clipboard?.writeText) return;
      await navigator.clipboard.writeText(taskId);
      setIdCopied(true);
    } catch {
      // Ignore clipboard failures without claiming success.
    }
  }
  const originText = backText ?? tr('今天', 'Today');
  const back = backLabel ?? tr(`返回${originText}`, `Back to ${originText}`);
  const currentSection =
    sectionLabel ??
    (inspection ? tr('检查报告', 'Inspection report') : tr('任务详情', 'Task details'));
  const bar = (
    <div className={cx(s.topline, !host && s.standalone)}>
      {host ? (
        <button type="button" className={s.back} title={back} aria-label={back} onClick={onBack}>
          <DetailIcon name="prev" size={15} />
          <span>{originText}</span>
        </button>
      ) : (
        <button type="button" className={s.brand} title={back} aria-label={back} onClick={onBack}>
          <svg aria-hidden="true" width="23" height="23" viewBox="0 0 24 24">
            <rect x="1" y="3" width="22" height="18" rx="7" fill="currentColor" />
            <path
              d="M8.5 10v4m7-4v4"
              stroke="var(--surface)"
              strokeWidth="2.7"
              strokeLinecap="round"
            />
          </svg>
          <span>Baton</span>
        </button>
      )}
      <span className={s.slash}>/</span>
      <span>{currentSection}</span>
      {taskId && (
        <>
          <span className={cx(s.crumb, s.slash)}>/</span>
          <small className={s.crumb} title={taskId}>
            {taskId.length > 14 ? taskId.slice(0, 8) : taskId}
          </small>
        </>
      )}
      <span className={s.push}>
        {updatedAt != null && (
          <time
            title={new Date(updatedAt).toLocaleString()}
            dateTime={new Date(updatedAt).toISOString()}
          >
            {new Date(updatedAt).toLocaleTimeString('en-GB', {
              hour: '2-digit',
              minute: '2-digit',
            })}{' '}
            {tr('更新', 'updated')}
          </time>
        )}
      </span>
      {extra}
      {taskId && onTab && (
        <div className={s.dots} ref={group} onKeyDown={onMenuKeyDown}>
          <button
            type="button"
            className={s.more}
            ref={button}
            aria-label={tr('更多操作', 'More actions')}
            aria-expanded={expanded}
            aria-controls={expanded ? menuId : undefined}
            onClick={() => setExpanded(!expanded)}
          >
            <DetailIcon name="more" size={17} />
          </button>
          {expanded && (
            <div
              ref={pop}
              id={menuId}
              className={s.pop}
              onClick={(e) => {
                if (e.target instanceof Element && e.target.closest('button:enabled')) {
                  setExpanded(false);
                  button.current?.focus();
                }
              }}
            >
              <button type="button" onClick={() => onTab('info')}>
                <DetailIcon name="doc" />
                {tr('任务信息', 'Task info')}
              </button>
              <button type="button" onClick={() => onTab('journal')}>
                <DetailIcon name="wait" />
                {tr('执行记录', 'Activity')}
              </button>
              <hr className={s.menuSep} />
              <button type="button" onClick={() => void copyTaskId()}>
                <DetailIcon name={idCopied ? 'check' : 'copy'} tone={idCopied ? 'ok' : undefined} />
                {idCopied
                  ? tr('已复制编号', 'ID copied')
                  : inspection
                    ? tr('复制检查编号', 'Copy inspection ID')
                    : tr('复制任务编号', 'Copy task ID')}
              </button>
              {menu}
            </div>
          )}
        </div>
      )}
    </div>
  );
  return host ? createPortal(bar, host) : bar;
}

/** Shared topbar breadcrumb portal for secondary / sub-flow views. */
export function SubpageTopline({
  taskId = '',
  sectionLabel,
  onBack,
  backText,
  backLabel,
  extra,
}: {
  taskId?: string;
  sectionLabel: string;
  onBack: () => void;
  backText?: string;
  backLabel?: string;
  extra?: ReactNode;
}) {
  return (
    <Topline
      taskId={taskId}
      sectionLabel={sectionLabel}
      onBack={onBack}
      backText={backText}
      backLabel={backLabel}
      extra={extra}
    />
  );
}

export function TaskReadState({
  mode,
  onBack,
  onRetry,
  title: customTitle,
  message,
  actions: customActions,
  backText,
  backLabel,
  hideBackAction,
  inspection,
  children,
}: Content & {
  mode: 'loading' | 'denied' | 'error' | 'offline' | 'done';
  onBack: () => void;
  onRetry?: () => void;
  title?: ReactNode;
  message?: ReactNode;
  actions?: ReactNode;
  backText?: string;
  backLabel?: string;
  /** Suppress the fallback back button when customActions already provides navigation. */
  hideBackAction?: boolean;
  inspection?: boolean;
}) {
  const { tr } = useI18n();
  const loading = mode === 'loading';
  const denied = mode === 'denied';
  const offline = mode === 'offline';
  const done = mode === 'done';
  const title =
    customTitle ??
    (loading
      ? tr('正在读取任务', 'Reading task')
      : denied
        ? tr('无法查看这项任务', 'Task unavailable')
        : offline
          ? tr('连接中断，当前进度未知', 'Disconnected. Progress unknown')
          : done
            ? tr('操作已提交', 'Action submitted')
            : tr('暂时无法读取任务', 'Could not read task'));
  const hint = loading
    ? tr('核对项目、任务和你的访问权限。', 'Checking the project, task and your access.')
    : denied
      ? tr(
          '请核对当前项目和访问权限。此处不展示任务内容或历史记录。',
          'Check your project and permissions. Task data and history are hidden.',
        )
      : offline
        ? tr(
            '恢复连接前无法操作，也无法判断是否有新待办。',
            'Actions are unavailable until you reconnect. New requests may be pending.',
          )
        : done
          ? undefined
          : tr('请重新读取任务，核对最新进度。', 'Refresh to check the latest progress.');
  return (
    <div className={s.root} data-task-detail="">
      <Topline
        taskId=""
        backText={backText}
        backLabel={backLabel}
        inspection={inspection}
        onTab={() => {}}
        onBack={onBack}
      />
      <div className={s.page}>
        <div role={loading || done ? 'status' : 'alert'}>
          <TaskFocus
            as="h1"
            icon={loading ? 'run' : denied ? 'shield' : done ? 'ok' : 'warn'}
            title={title}
            body={message ?? hint}
            actions={
              !loading && (
                <>
                  {customActions}
                  {onRetry && (
                    <button type="button" className={b.secondary} onClick={onRetry}>
                      {denied
                        ? tr('重新核对权限', 'Check access')
                        : offline
                          ? tr('重新连接', 'Reconnect')
                          : tr('重新读取', 'Reload')}
                    </button>
                  )}
                  {!done && !hideBackAction && !customActions && !onRetry && (
                    <button type="button" className={b.ghost} onClick={onBack}>
                      {backLabel ??
                        (backText
                          ? tr(`返回${backText}`, `Back to ${backText}`)
                          : tr('返回今天', 'Back to Today'))}
                    </button>
                  )}
                </>
              )
            }
          />
        </div>
        {loading && (
          <div className={s.skeleton} aria-hidden="true">
            <div className={s.skelMeta}>
              <span className={s.skelBar} style={{ width: '96px' }} />
              <span className={s.skelBar} style={{ width: '72px' }} />
              <span className={s.skelBar} style={{ width: '112px' }} />
            </div>
            <div className={s.skelTabs}>
              <span className={s.skelBar} style={{ width: '48px' }} />
              <span className={s.skelBar} style={{ width: '64px' }} />
              <span className={s.skelBar} style={{ width: '48px' }} />
              <span className={s.skelBar} style={{ width: '64px' }} />
            </div>
            <div className={s.split}>
              <div className={s.skelCol}>
                <span className={s.skelRow} />
                <span className={s.skelRow} />
                <span className={s.skelRow} />
              </div>
              <div className={s.skelCol}>
                <span className={s.skelRow} />
                <span className={s.skelRow} />
              </div>
            </div>
          </div>
        )}
        {offline && children && <div className={s.snapshot}>{children}</div>}
        {!offline && !loading && children && <div className={s.snapshot}>{children}</div>}
      </div>
    </div>
  );
}

export type TaskDetailTabMemory = {
  journalFilter: 'all' | 'issues' | 'decisions';
  journalOpen: Set<string>;
  journalGroups: Map<string, boolean>;
};

function createTabMemory(): TaskDetailTabMemory {
  return {
    journalFilter: 'all',
    journalOpen: new Set(),
    journalGroups: new Map(),
  };
}

const TaskDetailStateContext = createContext<TaskDetailTabMemory | null>(null);

export function useTaskDetailState() {
  return useContext(TaskDetailStateContext);
}

export function TaskDetail({
  title,
  meta,
  focus,
  tab,
  onTab,
  badges,
  overview,
  journal,
  evidence,
  info,
  children,
  ...header
}: Omit<HeaderProps, 'onTab'> &
  Content & {
    title: ReactNode;
    meta?: ReactNode;
    focus: ReactNode;
    tab: DetailTab;
    onTab: (tab: DetailTab) => void;
    badges?: DetailTabBadges;
    overview: ReactNode;
    journal: ReactNode;
    evidence: ReactNode;
    info: ReactNode;
  }) {
  const { tr } = useI18n();
  const id = useId();
  const memoryRef = useRef<{ taskId: string; memory: TaskDetailTabMemory }>({
    taskId: header.taskId,
    memory: createTabMemory(),
  });
  if (memoryRef.current.taskId !== header.taskId) {
    memoryRef.current = { taskId: header.taskId, memory: createTabMemory() };
  }
  const tabs: Record<DetailTab, string> = {
    overview: tr('概览', 'Overview'),
    journal: tr('执行记录', 'Activity'),
    evidence: tr('证据', 'Evidence'),
    info: tr('任务信息', 'Task info'),
  };
  const panel: Record<DetailTab, ReactNode> = { overview, journal, evidence, info };
  const tabKeys = Object.keys(tabs) as DetailTab[];
  return (
    <div className={s.root} data-task-detail="">
      <Topline {...header} onTab={onTab} />
      <div className={s.page}>
        <h1>{title}</h1>
        <div className={s.meta}>{meta}</div>
        {focus}
        {children}
        <div
          className={s.tabs}
          role="tablist"
          aria-label={tr('详情栏目', 'Task sections')}
          onKeyDown={navigateTabs}
        >
          {tabKeys.map((key) => {
            const badge = badges?.[key];
            return (
              <button
                key={key}
                type="button"
                role="tab"
                id={id + key}
                aria-selected={tab === key}
                aria-controls={id + 'panel-' + key}
                tabIndex={tab === key ? 0 : -1}
                onClick={() => onTab(key)}
              >
                <span>{tabs[key]}</span>
                {badge?.count != null && badge.count > 0 && (
                  <span className={s.tabCount} data-count={badge.count} aria-hidden="true" />
                )}
                {badge?.tone && (
                  <span className={s.tabDot} data-tone={badge.tone} aria-hidden="true" />
                )}
              </button>
            );
          })}
        </div>
        <TaskDetailStateContext.Provider value={memoryRef.current.memory}>
          <div
            key={`${header.taskId}:${tab}`}
            role="tabpanel"
            tabIndex={0}
            id={id + 'panel-' + tab}
            aria-labelledby={id + tab}
          >
            {panel[tab]}
          </div>
        </TaskDetailStateContext.Provider>
      </div>
    </div>
  );
}

export function DetailMeta({
  branch,
  specVersion,
  candidateId,
  onBranch,
  onContract,
  onCandidate,
  children,
}: Content & {
  branch?: string | null;
  specVersion?: number;
  candidateId?: string | null;
  onBranch?: () => void;
  onContract?: () => void;
  onCandidate?: () => void;
}) {
  const { tr } = useI18n();
  function item(name: DetailIconName, label: string, onClick?: () => void, title?: string) {
    const text =
      name === 'branch' ? (
        <DetailBranch name={branch} fallback={label} />
      ) : (
        <>
          <DetailIcon name={name} size={15} />
          {label}
        </>
      );
    return onClick ? (
      <button type="button" className={s.link} onClick={onClick} title={title}>
        {text}
      </button>
    ) : (
      <span className={s.inline} title={title}>
        {text}
      </span>
    );
  }
  return (
    <>
      {item(
        'branch',
        tr('未配置目标分支', 'No target branch'),
        onBranch,
        tr('目标分支', 'Target branch'),
      )}
      {specVersion != null && item('doc', tr('契约 v', 'Contract v') + specVersion, onContract)}
      {candidateId &&
        item(
          'layers',
          tr('候选 ', 'Candidate ') + candidateId.slice(0, 10),
          onCandidate,
          candidateId,
        )}
      {children}
    </>
  );
}

export function TaskFocus({
  icon,
  title,
  body,
  actions,
  as: Heading = 'h2',
  children,
}: Content & {
  icon: DetailIconName;
  title: ReactNode;
  body?: ReactNode;
  actions?: ReactNode;
  as?: 'h1' | 'h2';
}) {
  const tone =
    icon === 'shield' || icon === 'warn'
      ? 'warn'
      : icon === 'bad'
        ? 'bad'
        : icon === 'run' || icon === 'info' || icon === 'eye'
          ? 'info'
          : icon === 'ok'
            ? 'ok'
            : 'sub';
  const plain = ['wait', 'run', 'ok', 'pause', 'stop', 'doc'].includes(icon);
  return (
    <section className={cx(s.focus, plain && s.plain)} data-tone={tone}>
      <div className={s.focusHead}>
        <div className={s.heroIcon}>
          <DetailIcon name={icon} size={22} />
        </div>
        <div className={s.copy}>
          <Heading>{title}</Heading>
          {body && <div className={s.description}>{body}</div>}
        </div>
        {actions && <div className={s.actions}>{actions}</div>}
      </div>
      {children}
    </section>
  );
}

export function DetailSplit({ main, side }: { main: ReactNode; side: ReactNode }) {
  return (
    <div className={s.split}>
      <div>{main}</div>
      <div>{side}</div>
    </div>
  );
}
export function DetailSection({
  title,
  action,
  children,
}: Content & { title: ReactNode; action?: ReactNode }) {
  return (
    <section className={s.chunk}>
      <h3>
        {title}
        {action}
      </h3>
      {children}
    </section>
  );
}
export function DetailCode({ children }: Content) {
  return <span className={s.code}>{children}</span>;
}
export function DetailBranch({
  name,
  fallback,
  copyable = false,
}: {
  name?: string | null;
  fallback: string;
  copyable?: boolean;
}) {
  const { tr } = useI18n();
  return name ? (
    <span className={s.copyGroup}>
      <span className={s.branch}>
        <DetailIcon name="branch" size={15} />
        <bdi>{name}</bdi>
      </span>
      {copyable && <DetailCopy value={name} label={tr('分支名', 'branch name')} />}
    </span>
  ) : (
    <span className={s.muted}>{fallback}</span>
  );
}
const statusIcons: Record<DetailTone, DetailIconName> = {
  ok: 'ok',
  warn: 'wait',
  bad: 'bad',
  run: 'run',
  sub: 'dot',
  info: 'info',
};
export function DetailStatus({ tone, children }: Content & { tone: DetailTone }) {
  return (
    <span className={cx(s.status, (tone === 'warn' || tone === 'bad') && s.attention)}>
      <DetailIcon name={statusIcons[tone]} tone={tone} size={14} />
      {children}
    </span>
  );
}
export function DetailChevron() {
  return (
    <span className={s.chev}>
      <DetailIcon name="next" size={14} />
    </span>
  );
}

type RowProps = Content & {
  testId?: string;
  icon?: DetailIconName;
  mark?: ReactNode;
  gateLevel?: string;
  title: ReactNode;
  sub?: ReactNode;
  value?: ReactNode;
  open?: boolean;
};
export function DetailRow({
  icon,
  mark,
  gateLevel,
  title,
  sub,
  value,
  children,
  open,
  testId,
}: RowProps) {
  const label = (
    <>
      {mark}
      {icon && <DetailIcon name={icon} size={17} tone="sub" />}
      <span className={s.grow}>
        {title}
        {sub && <span className={s.small}>{sub}</span>}
      </span>
      {value != null && <span className={s.side}>{value}</span>}
    </>
  );
  return children != null && children !== false ? (
    <details data-testid={testId} data-gate-level={gateLevel} className={s.row} open={open}>
      <summary className={s.summary}>
        {label}
        <DetailChevron />
      </summary>
      <div className={s.fold}>{children}</div>
    </details>
  ) : (
    <div className={cx(s.row, s.summary)}>{label}</div>
  );
}
export function DetailFold({
  testId,
  icon,
  title,
  sub,
  open,
  children,
}: Content & {
  testId?: string;
  icon: DetailIconName;
  title: ReactNode;
  sub?: ReactNode;
  open?: boolean;
}) {
  return (
    <DetailRow testId={testId} icon={icon} title={title} value={sub} open={open}>
      {children}
    </DetailRow>
  );
}
export function DetailAC({
  id,
  text,
  kind,
  state,
  tone = 'sub',
  location,
  children,
  open,
}: Content & {
  id: string;
  text: string;
  kind?: string;
  state: string;
  tone?: DetailTone;
  location?: string;
  open?: boolean;
}) {
  const { tr } = useI18n();
  const methods: Record<string, [DetailIconName, string]> = {
    manual: ['person', tr('人工核对', 'Manual check')],
    review: ['eye', tr('独立审查', 'Independent review')],
    acceptance_test: ['test', tr('验收测试', 'Acceptance test')],
    command: ['terminal', tr('命令检查', 'Command')],
    execution: ['test', tr('执行验证', 'Execution')],
    unknown: ['info', tr('依据未知', 'Unknown basis')],
  };
  const [name, method] = methods[kind ?? 'unknown'] ?? methods.unknown;
  const clause = (
    <>
      <span className={s.clause}>
        {text}
        <span className={s.keyrow}>
          <DetailCode>{id}</DetailCode>
          <span className={s.inline}>
            <DetailIcon name={name} size={14} />
            {method}
          </span>
        </span>
        {location && (
          <span className={s.ref}>
            <DetailIcon name="file" size={14} />
            {location}
          </span>
        )}
      </span>
      <DetailStatus tone={tone}>{state}</DetailStatus>
    </>
  );
  return children ? (
    <details className={cx(s.row, s.ac)} open={open}>
      <summary className={s.summary}>
        {clause}
        <DetailChevron />
      </summary>
      <div className={s.fold}>{children}</div>
    </details>
  ) : (
    <div className={cx(s.row, s.ac, s.summary)}>{clause}</div>
  );
}

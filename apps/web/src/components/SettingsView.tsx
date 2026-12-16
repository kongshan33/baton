import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, logout } from '../api';
import { cx } from '../cx';
import { LOCALE_OPTIONS, tr as trStatic, useI18n, type Locale } from '../i18n';
import type { AgentView, IdentityView, PolicyStatusView, ProjectView } from '../types';
import { ErrorLine } from './Message';
import { useToast } from './Toast';
import b from '../styles/button.module.css';
import f from '../styles/form.module.css';
import s from './SettingsView.module.css';
import t from '../styles/tabs.module.css';
import { PageHeader } from './PageHeader';
import { ReturnBanner } from './ReturnBanner';
import { navigateTabs } from './navigateTabs';

export type SettingsSection = 'checks' | 'deps' | 'policy' | 'git' | 'global';

export interface SettingsViewProps {
  project: ProjectView;
  identity: IdentityView;
  initialSection?: SettingsSection;
  proposalId?: string | null;
  ecosystem?: string | null;
  lockfileHash?: string | null;
  onBack: () => void;
  onChanged?: () => void;
}

export const CHECK_PRIVILEGE_NOTICE = '这些命令来自仓库文件，会以你的用户权限运行';
export const NO_TEST_CHECK_WARNING = '门禁只能确认构建与静态检查';
export const DEPENDENCY_SCRIPTS_NOTICE = '依赖的安装脚本将在沙箱内运行，你需要自行审计该项目的依赖';
export const PRE_PUSH_NOTICE =
  '若仓库配置了 pre-push 钩子，推送时将在断网沙箱之外以你的用户权限与网络环境运行，并可使用你的 Git 凭据（MVP 边界）';

export type CheckUse = 'build' | 'typecheck' | 'lint' | 'test';
export type CheckSource = 'package_json' | 'pyproject' | 'stack_default' | 'user';

export interface CheckCandidateView {
  key: string;
  use: CheckUse;
  covers?: CheckUse[];
  source: CheckSource;
  command: string;
  resolvedCommand: string;
  reportFormat?: string;
  junitPath?: string;
}

export interface CheckSetItemView extends CheckCandidateView {
  timeoutMs: number;
  required: boolean;
  knownFailures: string[] | null;
  trialId: string | null;
  includedFromExcluded?: boolean;
}

export interface CheckTrialView {
  id: string;
  item_key: string;
  result: 'pass' | 'baseline_fail' | 'timeout' | 'infra' | 'interrupted' | string;
  cleanup_quiescent: number;
  extraction: string | null;
  failure_ids_json: string | null;
  suggestion?: string | null;
  infra_reason?: string | null;
  lockfile_hash?: string | null;
  duration_ms?: number | null;
  timeout_ms?: number;
  nextTimeoutMs?: number;
  actions?: string[];
  stale?: boolean;
}

export interface CheckDiffEntry {
  key: string;
  use: CheckUse;
  source: CheckSource;
  command: string;
  resolvedCommand: string;
  required: boolean;
  knownFailures?: string[] | null;
}

export interface OpenCheckProposalView {
  id: string;
  baseVersion: number;
  revision: string;
  manifestDigest: string;
  detection: {
    candidates: CheckCandidateView[];
    excluded?: { key: string; command: string; resolvedCommand: string; detail?: string }[];
    skipped?: { key: string; command: string; reason: string; coveredBy?: string }[];
    warnings?: string[];
    manifestDigest?: string;
  };
  diff: {
    added: CheckDiffEntry[];
    removed: CheckDiffEntry[];
    changed: { before: CheckDiffEntry; after: CheckDiffEntry }[];
  };
}

export interface ChecksGetResponse {
  currentVersion: number | null;
  items: CheckSetItemView[];
  targetBranch: string | null;
  proposalStale?: boolean;
  openProposal: OpenCheckProposalView | null;
  trials: CheckTrialView[];
  activeTrial?: {
    matchesTarget: boolean;
    items: { key: string; phase: 'queued' | 'running' | 'done' }[];
  } | null;
}

interface ChecksPreviewResponse {
  diff?: OpenCheckProposalView['diff'];
  relaxation?: boolean;
  previewDigest?: string;
}

export type DependencyCacheState = 'proposed' | 'building' | 'ready' | 'failed';
export type DependencyEcosystem = 'npm' | 'uv';

export interface DependencyCacheItemView {
  ecosystem: DependencyEcosystem;
  lockfileHash: string;
  state: DependencyCacheState;
  trigger: string;
  sourceRef: string;
  path?: string | null;
  builtAt: number | null;
  scriptsAllowed: boolean;
  logRef?: string | null;
  jobId?: string | null;
  failure: string | null;
  updatedAt: number;
}

export interface DepsGetResponse {
  projectId: string;
  allowDependencyScripts: boolean;
  targetRevision: string | null;
  lockfiles: {
    ecosystem: DependencyEcosystem;
    path: string;
    hash: string;
    state: DependencyCacheState | null;
  }[];
  caches: DependencyCacheItemView[];
  lastLogRef: string | null;
  error?: string;
}

export type NotificationCategory = 'needs_you' | 'completed' | 'failed' | 'info';
export type NotificationChannel = 'in_app' | 'desktop';
export type ChannelFlags = Record<NotificationChannel, boolean>;
export type NotificationRuleMatrix = Record<NotificationCategory, ChannelFlags>;

interface ReviewSettingsView {
  allowed: boolean;
  project?: {
    sameSourceAllowed: boolean;
    updatedBy: string;
    via: string;
    updatedAt: number;
  } | null;
}

type RetentionCategory = 'conversation' | 'log' | 'evidence' | 'knowledge' | 'backup';
type RetentionDaysMap = Record<RetentionCategory, number | null>;

interface RetentionResponse {
  days: RetentionDaysMap;
  lastRunAt?: number | null;
  consecutiveFailures?: number;
  needsAttention?: boolean;
}

interface WizardGitSetupView {
  setup?: {
    branch?: string | null;
    remotes?: string[];
    remote?: string | null;
    remoteUrl?: string | null;
    signing?: { required: boolean; format: string; hasSigningKey: boolean };
    prePush?: boolean;
  };
  decision?: {
    pushRemote?: string | null;
    pushAfterMerge?: boolean;
    requireSigning?: boolean;
    signRetrySeconds?: number;
  } | null;
}

interface ProjectRuleItem {
  path: string;
  kind: string;
  sha256: string;
}

interface ProjectRemovePreviewView {
  projectId: string;
  projectName: string;
  nonTerminalTasks: number;
  activeMergeEntries: number;
  purgeCounts: Record<string, number>;
  worktrees: { path: string; kept: true }[];
  branches: { name: string; kept: true }[];
  repoUntouchedNotice: string;
  retentionNotice: {
    backupDays: number | null;
    text?: string;
    expectedClearDate?: string | null;
  };
  previewDigest: string;
}

const SECTIONS: { id: SettingsSection; label: string; labelEn: string }[] = [
  { id: 'checks', label: '检查与提议', labelEn: 'Checks' },
  { id: 'deps', label: '依赖缓存', labelEn: 'Dependencies' },
  { id: 'policy', label: '策略与盲测', labelEn: 'Policy & Blind' },
  { id: 'git', label: '目标分支与 Git', labelEn: 'Branch & Git' },
  { id: 'global', label: '全局设置', labelEn: 'Global' },
];

const USE_LABEL: Record<string, string> = {
  build: '构建',
  typecheck: '类型检查',
  lint: '静态检查',
  test: '测试',
};

const USE_LABEL_EN: Record<string, string> = {
  build: 'Build',
  typecheck: 'Typecheck',
  lint: 'Lint',
  test: 'Test',
};

const SOURCE_LABEL: Record<string, string> = {
  package_json: '来自 package.json',
  pyproject: '来自 pyproject.toml',
  stack_default: '技术栈默认',
  user: '手动添加',
};

const SOURCE_LABEL_EN: Record<string, string> = {
  package_json: 'From package.json',
  pyproject: 'From pyproject.toml',
  stack_default: 'Stack default',
  user: 'Manually added',
};

const DEP_STATE_LABEL: Record<string, string> = {
  ready: '已就绪',
  proposed: '待构建',
  building: '构建中',
  failed: '构建失败',
};

const DEP_STATE_LABEL_EN: Record<string, string> = {
  ready: 'Ready',
  proposed: 'Pending build',
  building: 'Building',
  failed: 'Build failed',
};

const DEFAULT_NOTIFICATION_RULES: NotificationRuleMatrix = {
  needs_you: { in_app: true, desktop: true },
  completed: { in_app: true, desktop: false },
  failed: { in_app: true, desktop: true },
  info: { in_app: true, desktop: false },
};

const NOTIFICATION_CATEGORIES: {
  id: NotificationCategory;
  label: string;
  labelEn: string;
}[] = [
  {
    id: 'needs_you',
    label: '需要你',
    labelEn: 'Needs You',
  },
  {
    id: 'completed',
    label: '已完成',
    labelEn: 'Completed',
  },
  {
    id: 'failed',
    label: '失败',
    labelEn: 'Failed',
  },
  {
    id: 'info',
    label: '信息',
    labelEn: 'Info',
  },
];

const NOTIFICATION_CHANNELS: { id: NotificationChannel; label: string; labelEn: string }[] = [
  { id: 'in_app', label: '应用内', labelEn: 'In-app' },
  { id: 'desktop', label: '桌面通知', labelEn: 'Desktop' },
];

const AST_RULE_LABELS: { key: string; label: string; labelEn: string }[] = [
  {
    key: 'blockSuppressions',
    label: '拦截抑制注释（@ts-ignore / eslint-disable）',
    labelEn: 'Block suppression comments (@ts-ignore / eslint-disable)',
  },
  { key: 'blockEmptyCatch', label: '拦截空 catch 块', labelEn: 'Block empty catch blocks' },
  {
    key: 'blockSecurityDowngrade',
    label: '拦截安全降级（CORS * / 禁用 TLS）',
    labelEn: 'Block security downgrades (CORS * / disabled TLS)',
  },
  {
    key: 'warnMockInSrc',
    label: '生产目录硬编码 Mock / TODO 告警',
    labelEn: 'Warn on hardcoded Mock / TODO in production source',
  },
  {
    key: 'reportNewCapabilities',
    label: '报告新增敏感能力调用',
    labelEn: 'Report new sensitive capability calls',
  },
];

export function formatRetentionNotice(
  backupDays: number | null,
  deletedAt = Date.now(),
  locale?: Locale,
): string {
  if (backupDays === null) {
    return trStatic(
      '已删除内容会保存在现有备份中（当前备份保留期限为不自动清除）',
      'Deleted content remains in existing backups (backup retention is currently set to never auto-purge)',
      locale,
    );
  }
  const expectedClearDate = new Date(deletedAt + backupDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return trStatic(
    `已删除内容最长会在备份中保留 ${backupDays} 天，到期后随备份清除（预计清除日期 ${expectedClearDate}）`,
    `Deleted content may remain in backups for up to ${backupDays} days before being purged (estimated clear date: ${expectedClearDate})`,
    locale,
  );
}

function makeKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function errorText(err: unknown, locale?: Locale): string {
  return err instanceof Error ? err.message : trStatic('操作失败', 'Operation failed', locale);
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((v): v is string => typeof v === 'string');
}

function parseFailureIds(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

interface DraftSelection {
  required: boolean;
  knownFailure: boolean;
  note?: string;
  timeoutSeconds?: string;
}

function trialTimeout(trial: CheckTrialView | undefined, selection: DraftSelection | undefined) {
  if (trial?.stale) return undefined;
  if (trial?.result !== 'timeout' || selection?.timeoutSeconds === undefined)
    return trial?.nextTimeoutMs ?? trial?.timeout_ms;
  const seconds = Number(selection.timeoutSeconds);
  return Number.isInteger(seconds) && seconds >= 10 && seconds <= 1800 ? seconds * 1000 : null;
}

function missedCache(trial: CheckTrialView | undefined) {
  return trial?.result === 'infra' && trial.infra_reason === 'dependency_cache_missing';
}

/**
 * Settings View (Task 29.7) & Project Policy & Blind Checks subview (Task 37.2).
 */
export function SettingsView({
  project,
  identity,
  initialSection = 'checks',
  proposalId,
  ecosystem,
  lockfileHash,
  onBack,
  onChanged,
}: SettingsViewProps) {
  const { locale, isEn, setLocale, tr } = useI18n();
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [fromChecks, setFromChecks] = useState(false);

  useEffect(() => {
    setSection(initialSection);
    setFromChecks(false);
  }, [initialSection]);

  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const strip = tabs.current;
    const selected = strip?.querySelector('[aria-selected="true"]');
    if (!strip || !selected) return;
    // Keep just the tab strip in view without moving the document on resize.
    const reveal = () => {
      const track = strip.getBoundingClientRect();
      const tab = selected.getBoundingClientRect();
      if (tab.left < track.left) strip.scrollLeft += tab.left - track.left - 4;
      else if (tab.right > track.right) strip.scrollLeft += tab.right - track.right + 4;
    };
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(strip);
    return () => observer.disconnect();
  }, [section, locale]);

  // --- Checks state ---
  const checksRequest = useRef(0);
  const [checksData, setChecksData] = useState<ChecksGetResponse | null>(null);
  const [checksLoading, setChecksLoading] = useState(false);
  const [checksError, setChecksError] = useState<string | null>(null);
  const { notify, toast } = useToast();
  const [checksBusy, setChecksBusy] = useState(false);
  const [selections, setSelections] = useState<Record<string, DraftSelection>>({});
  const selectionSource = useRef<{ scope: string; trialIds: Map<string, string> } | null>(null);

  // --- Deps state ---
  const depsRequest = useRef(0);
  const [depsData, setDepsData] = useState<DepsGetResponse | null>(null);
  const [depsLoading, setDepsLoading] = useState(false);
  const [depsError, setDepsError] = useState<string | null>(null);
  const [depsBusy, setDepsBusy] = useState(false);
  const [scriptsConfirmOpen, setScriptsConfirmOpen] = useState(false);
  const [scriptsAudited, setScriptsAudited] = useState(false);

  // --- Policy & Blind Checks state ---
  const [policyData, setPolicyData] = useState<PolicyStatusView | null>(null);
  const [policyLoading, setPolicyLoading] = useState(false);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [agents, setAgents] = useState<AgentView[]>([]);

  // --- Target Branch & Git state ---
  const [branchInput, setBranchInput] = useState(project.targetBranch ?? '');
  const [gitError, setGitError] = useState<string | null>(null);
  const [gitBusy, setGitBusy] = useState(false);
  const [sameSource, setSameSource] = useState<ReviewSettingsView | null>(null);
  const [sameSourceConfirm, setSameSourceConfirm] = useState(false);
  const [gitSetup, setGitSetup] = useState<WizardGitSetupView['setup'] | null>(null);
  const [requireSigning, setRequireSigning] = useState(false);
  const [pushAfterMerge, setPushAfterMerge] = useState(false);
  const [projectRules, setProjectRules] = useState<ProjectRuleItem[]>([]);
  const [removePreview, setRemovePreview] = useState<ProjectRemovePreviewView | null>(null);

  // --- Global state ---
  const [rules, setRules] = useState<NotificationRuleMatrix>(DEFAULT_NOTIFICATION_RULES);
  const [globalError, setGlobalError] = useState<string | null>(null);
  const [globalBusy, setGlobalBusy] = useState(false);
  const [retentionDays, setRetentionDays] = useState<RetentionDaysMap | null>(null);
  const [retentionError, setRetentionError] = useState<string | null>(null);
  const [savingRetention, setSavingRetention] = useState(false);
  const [credResetConfirm, setCredResetConfirm] = useState(false);

  const loadChecks = useCallback(async () => {
    const request = ++checksRequest.current;
    setChecksLoading(true);
    setChecksError(null);
    try {
      const res = await api<ChecksGetResponse>('checks_get', { projectId: project.id });
      if (request !== checksRequest.current) return;
      setChecksData(res);
      if (res.targetBranch) setBranchInput(res.targetBranch);
      // A trip to Dependencies must keep edits for this proposal only. Never
      // reuse a user's known-failure decision for a different trial.
      const scope = JSON.stringify([
        project.id,
        res.targetBranch,
        res.currentVersion,
        res.openProposal?.id,
        res.openProposal?.revision,
        res.openProposal?.manifestDigest,
      ]);
      const previous = selectionSource.current;
      const trialIds = new Map(res.trials.map((trial) => [trial.item_key, trial.id]));
      selectionSource.current = { scope, trialIds };
      const byKey = new Map(res.items.map((i) => [i.key, i]));
      const list = res.openProposal?.detection.candidates ?? res.items;
      setSelections((prev) => {
        const next: Record<string, DraftSelection> = {};
        for (const { key } of list) {
          const existing = byKey.get(key);
          const saved = previous?.scope === scope ? prev[key] : undefined;
          next[key] =
            saved && previous?.trialIds.get(key) === trialIds.get(key)
              ? saved
              : {
                  required: saved?.required ?? existing?.required ?? true,
                  knownFailure: Boolean(
                    existing?.knownFailures?.length && existing.trialId === trialIds.get(key),
                  ),
                };
        }
        return next;
      });
    } catch (e) {
      if (request === checksRequest.current) setChecksError(errorText(e));
    } finally {
      if (request === checksRequest.current) setChecksLoading(false);
    }
  }, [project.id]);

  const loadDeps = useCallback(async () => {
    // A slow status read from Checks must not replace a newer build result.
    const request = ++depsRequest.current;
    setDepsLoading(true);
    setDepsError(null);
    try {
      const res = await api<DepsGetResponse>('deps_get', { projectId: project.id });
      if (request === depsRequest.current) setDepsData(res);
    } catch (e) {
      if (request !== depsRequest.current) return;
      setDepsData(null);
      setDepsError(errorText(e));
    } finally {
      if (request === depsRequest.current) setDepsLoading(false);
    }
  }, [project.id]);

  const loadPolicy = useCallback(async () => {
    setPolicyLoading(true);
    setPolicyError(null);
    try {
      const [status, agentList] = await Promise.all([
        api<PolicyStatusView>('policy_status', { projectId: project.id }),
        api<AgentView[]>('agents_list', {}).catch(() => [] as AgentView[]),
      ]);
      setPolicyData(status);
      setAgents(Array.isArray(agentList) ? agentList : []);
    } catch (e) {
      setPolicyError(errorText(e));
    } finally {
      setPolicyLoading(false);
    }
  }, [project.id]);

  const loadGit = useCallback(async () => {
    const request = ++checksRequest.current;
    setGitError(null);
    const [checksRes, reviewRes, wizardRes, knowledgeRes] = await Promise.allSettled([
      api<ChecksGetResponse>('checks_get', { projectId: project.id }),
      api<ReviewSettingsView>('review_settings_get', { projectId: project.id }),
      api<WizardGitSetupView>('wizard_get', { projectId: project.id }).catch(() => null),
      api<{ rules?: ProjectRuleItem[] }>('wizard_knowledge_options', {
        projectId: project.id,
      }).catch(() => null),
    ]);
    if (request !== checksRequest.current) return;
    if (checksRes.status === 'fulfilled') {
      setChecksData(checksRes.value);
      setBranchInput(checksRes.value.targetBranch ?? project.targetBranch ?? '');
    }
    if (reviewRes.status === 'fulfilled') {
      setSameSource(reviewRes.value);
    }
    if (wizardRes.status === 'fulfilled' && wizardRes.value?.setup) {
      setGitSetup(wizardRes.value.setup);
      setRequireSigning(
        wizardRes.value.decision?.requireSigning ??
          Boolean(wizardRes.value.setup.signing?.required),
      );
      setPushAfterMerge(
        wizardRes.value.decision?.pushAfterMerge ?? Boolean(wizardRes.value.setup.remote),
      );
    } else {
      setGitSetup(null);
    }
    if (knowledgeRes.status === 'fulfilled' && Array.isArray(knowledgeRes.value?.rules)) {
      setProjectRules(knowledgeRes.value.rules);
    } else {
      setProjectRules([]);
    }
  }, [project.id, project.targetBranch]);

  const loadGlobal = useCallback(async () => {
    setGlobalError(null);
    try {
      const matrix = await api<NotificationRuleMatrix>('notification_rules_get', {});
      if (matrix && matrix.needs_you) {
        setRules({
          ...matrix,
          needs_you: { ...matrix.needs_you, in_app: true },
        });
      }
    } catch (e) {
      setGlobalError(errorText(e));
    }
  }, []);

  useEffect(() => {
    if (section !== 'global') {
      setRetentionDays(null);
      return;
    }
    if (savingRetention) return;
    let current = true;
    setRetentionError(null);
    void api<RetentionResponse>('retention_get', {}).then(
      (result) => {
        if (current) setRetentionDays(result.days);
      },
      (error) => {
        if (current) setRetentionError(errorText(error));
      },
    );
    return () => {
      current = false;
    };
  }, [section, savingRetention]);

  useEffect(() => {
    if (section === 'checks') void loadChecks();
    else if (section === 'deps') void loadDeps();
    else if (section === 'policy') void loadPolicy();
    else if (section === 'git') void loadGit();
    else if (section === 'global') void loadGlobal();
    return () => {
      checksRequest.current++;
    };
  }, [section, loadChecks, loadDeps, loadPolicy, loadGit, loadGlobal]);

  // Only poll an active job. Schedule the next read after the previous one
  // settles, so a slow service cannot cause overlapping requests.
  const activeTrial = checksData?.activeTrial;
  useEffect(() => {
    if (section !== 'checks' || !activeTrial || checksBusy || checksLoading) return;
    const timer = window.setTimeout(() => void loadChecks(), 2000);
    return () => window.clearTimeout(timer);
  }, [section, activeTrial, checksBusy, checksLoading, loadChecks]);

  // --- Checks helpers & handlers ---
  const pending = useMemo(() => {
    const phases = new Map<string, 'queued' | 'running'>();
    if (activeTrial?.matchesTarget) {
      for (const item of activeTrial.items)
        if (item.phase !== 'done') phases.set(item.key, item.phase);
    }
    return phases;
  }, [activeTrial]);
  const completed = activeTrial?.items.filter((i) => i.phase === 'done').length ?? 0;
  const running = activeTrial?.items.find((i) => i.phase === 'running');

  const displayCandidates = useMemo(() => {
    if (!checksData) return [];
    if (checksData.openProposal?.detection.candidates?.length) {
      return checksData.openProposal.detection.candidates;
    }
    return checksData.items;
  }, [checksData]);

  const trialByKey = useMemo(() => {
    const map = new Map<string, CheckTrialView>();
    for (const t of checksData?.trials ?? []) {
      if (!pending.has(t.item_key) && !map.has(t.item_key)) map.set(t.item_key, t);
    }
    return map;
  }, [checksData, pending]);

  const cacheTrials = useMemo(
    () =>
      displayCandidates.flatMap(({ key }) => {
        const trial = trialByKey.get(key);
        return trial && !trial.stale && missedCache(trial) ? [trial] : [];
      }),
    [displayCandidates, trialByKey],
  );
  useEffect(() => {
    if (section === 'checks' && !activeTrial && cacheTrials.length) void loadDeps();
  }, [section, activeTrial, cacheTrials, loadDeps]);

  // Trial failures are historical. Only current lockfiles, not old cache rows,
  // can establish whether the user needs to build before retrying.
  const currentLocks =
    !depsLoading && !depsData?.error && depsData?.projectId === project.id
      ? depsData.lockfiles
      : [];
  const knownLocks =
    cacheTrials.length > 0 &&
    cacheTrials.every((trial) => currentLocks.some((lf) => lf.hash === trial.lockfile_hash));
  const cacheReady = knownLocks && currentLocks.every((lf) => lf.state === 'ready');
  const cacheBuilding = knownLocks && currentLocks.some((lf) => lf.state === 'building');
  const cacheBlocks = cacheTrials.some((trial) => selections[trial.item_key]?.required !== false);
  const remaining = displayCandidates.filter(({ key }) => {
    const trial = trialByKey.get(key);
    return (
      !trial ||
      trial.stale ||
      trial.cleanup_quiescent !== 1 ||
      !(
        trial.actions?.includes('enable') ||
        (selections[key]?.knownFailure && trial.actions?.includes('known_failure'))
      )
    );
  });
  const firstRun = !displayCandidates.some(({ key }) => trialByKey.has(key));
  const singleKey = remaining.length === 1 ? remaining[0].key : '';
  const shortCommand =
    singleKey === 'npm:test'
      ? 'npm test'
      : /^npm:[\w:.-]{1,30}$/.test(singleKey)
        ? 'npm run ' + singleKey.slice(4)
        : '';
  const runLabel = firstRun
    ? tr('试跑全部检查', 'Run All Checks')
    : shortCommand
      ? tr(`只试跑 ${shortCommand}`, `Run only ${shortCommand}`)
      : tr(`试跑剩余 ${remaining.length} 项`, `Run remaining checks (${remaining.length})`);
  const trialBlocked =
    !!activeTrial ||
    checksBusy ||
    checksLoading ||
    !displayCandidates.length ||
    displayCandidates.some(({ key }) => trialByKey.get(key)?.cleanup_quiescent === 0);
  const invalidTimeout = remaining.some(
    ({ key }) => trialTimeout(trialByKey.get(key), selections[key]) === null,
  );
  const confirmBlocked = cacheBlocks || trialBlocked;
  function goToSection(next: SettingsSection, options?: { fromChecks?: boolean }) {
    setFromChecks(Boolean(options?.fromChecks));
    setSection(next);
    tabs.current?.querySelector<HTMLButtonElement>(`[data-section="${next}"]`)?.focus();
  }

  const confirmIssues: string[] = [];
  if (checksData?.proposalStale) {
    confirmIssues.push(
      tr(
        '目标分支的清单文件已变更，请重新探测或试跑后再确认。',
        'Target branch manifests changed. Redetect or run a trial before confirming.',
      ),
    );
  }
  for (const item of displayCandidates) {
    if (pending.has(item.key)) continue;
    const trial = trialByKey.get(item.key);
    const selection = selections[item.key];
    if (!trial) {
      confirmIssues.push(
        tr(
          `${item.command} 尚无试跑结果，请先完成试跑。`,
          `${item.command} has no trial result yet; run a trial first.`,
        ),
      );
    } else if (trial.cleanup_quiescent !== 1) {
      confirmIssues.push(
        tr(
          `${item.key} 的清理尚未确认，请稍后刷新试跑结果。`,
          `Cleanup pending for ${item.key}. Refresh trial results shortly.`,
        ),
      );
    } else if (trial.stale) {
      confirmIssues.push(
        tr(
          `${item.command} 的试跑结果已过期，请先重新试跑。`,
          `${item.command} trial result is stale; re-run the trial first.`,
        ),
      );
    } else if (trial.result === 'timeout') {
      if (selection?.required !== false || trialTimeout(trial, selection) !== trial.timeout_ms)
        confirmIssues.push(
          tr(
            `${item.key} 试跑超时，请核对时限后重新试跑。`,
            `${item.key} timed out. Check its timeout and retry.`,
          ),
        );
    } else if (
      !missedCache(trial) &&
      selection?.required !== false &&
      !trial.actions?.includes('enable')
    ) {
      if (trial.actions?.includes('known_failure')) {
        if (!selection?.knownFailure)
          confirmIssues.push(
            tr(
              `${item.command} 存在基线失败，请选择如何处理。`,
              `${item.command} has baseline failures; choose how to handle them.`,
            ),
          );
      } else {
        confirmIssues.push(
          tr(
            `${item.command} 当前无法设为必需，请修复后重新试跑，或取消「设为必需」。`,
            `${item.command} cannot be marked required yet; fix and re-run trial, or uncheck "Required".`,
          ),
        );
      }
    }
  }
  if (
    displayCandidates.length &&
    displayCandidates.every((c) => selections[c.key]?.required === false)
  )
    confirmIssues.push(
      tr('请至少选择一项符合条件的必需检查。', 'Select at least one eligible required check.'),
    );

  const hasNoTestWarning = useMemo(() => {
    if (!checksData) return false;
    if (checksData.openProposal?.detection.warnings?.includes('no_test_check')) return true;
    const list = displayCandidates;
    return list.length > 0 && !list.some((c) => c.use === 'test');
  }, [checksData, displayCandidates]);

  async function handleDetectChecks() {
    setChecksBusy(true);
    setChecksError(null);
    notify(null);
    try {
      await api('checks_detect', { projectId: project.id });
      notify(tr('已完成重新探测', 'Redetection complete'));
      await loadChecks();
      onChanged?.();
    } catch (e) {
      setChecksError(errorText(e));
    } finally {
      setChecksBusy(false);
    }
  }

  async function handleTrialChecks(candidates: CheckCandidateView[]) {
    if (trialBlocked || !candidates.length) return;
    const items = candidates.map(({ key }) => ({
      key,
      timeoutMs: trialTimeout(trialByKey.get(key), selections[key]),
    }));
    if (items.some((item) => item.timeoutMs === null)) return;
    setChecksBusy(true);
    setChecksError(null);
    notify(null);
    try {
      await api('checks_trial', { projectId: project.id, items });
      notify(
        tr('已启动试跑，结果会自动更新。', 'Trial started. Results will update automatically.'),
        'info',
      );
      await loadChecks();
      onChanged?.();
    } catch (e) {
      setChecksError(errorText(e));
    } finally {
      setChecksBusy(false);
    }
  }

  async function handleConfirmChecks() {
    if (!checksData || confirmBlocked || confirmIssues.length) return;
    setChecksBusy(true);
    setChecksError(null);
    notify(null);
    try {
      const baseVersion = checksData.currentVersion ?? 0;
      const items = displayCandidates.map((c) => {
        const sel = selections[c.key] ?? { required: true, knownFailure: false };
        return {
          key: c.key,
          required: sel.required,
          timeoutMs: trialByKey.get(c.key)?.timeout_ms,
          ...(sel.knownFailure ? { knownFailure: true } : {}),
        };
      });
      const preview = await api<ChecksPreviewResponse>('checks_get', {
        projectId: project.id,
        baseVersion,
        items,
      });
      const previewDigest =
        preview?.previewDigest ?? checksData.openProposal?.manifestDigest ?? 'preview';
      await api('checks_confirm', {
        projectId: project.id,
        baseVersion,
        previewDigest,
        items,
        ...(checksData.openProposal ? { proposalId: checksData.openProposal.id } : {}),
        idempotencyKey: makeKey('checks-confirm'),
      });
      notify(tr('已确认检查集合', 'Check set confirmed'));
      await loadChecks();
      onChanged?.();
    } catch (e) {
      const code = errorText(e, locale);
      if (code === 'trial_not_eligible') {
        setChecksError(
          tr(
            '最新试跑结果不满足必需检查条件，请重新查看试跑结果并处理未通过的检查。',
            'Latest trial results do not meet required check criteria; review and handle failing checks.',
          ),
        );
      } else if (code === 'trial_stale') {
        setChecksError(
          tr(
            '试跑结果已过期（目标分支、清单或命令已变化），请重新试跑后再确认。',
            'Trial results are stale (target branch, manifests, or commands changed). Retry before confirming.',
          ),
        );
        void loadChecks();
      } else {
        setChecksError(code);
      }
    } finally {
      setChecksBusy(false);
    }
  }

  async function handleDismissProposal() {
    if (!checksData?.openProposal) return;
    setChecksBusy(true);
    setChecksError(null);
    notify(null);
    try {
      await api('checks_proposal_dismiss', {
        projectId: project.id,
        proposalId: checksData.openProposal.id,
      });
      notify(tr('已忽略检查更新提议', 'Check update proposal dismissed'), 'neutral');
      await loadChecks();
      onChanged?.();
    } catch (e) {
      setChecksError(errorText(e));
    } finally {
      setChecksBusy(false);
    }
  }

  // --- Deps handlers ---
  async function handleBuildDeps(eco: DependencyEcosystem, hash?: string) {
    setDepsBusy(true);
    setDepsError(null);
    notify(null);
    try {
      await api('deps_cache_build', {
        projectId: project.id,
        ecosystem: eco,
        ...(hash ? { lockfileHash: hash } : {}),
        idempotencyKey: makeKey('deps-build'),
      });
      notify(tr(`已启动 ${eco} 依赖缓存构建`, `Started ${eco} dependency cache build`));
      await loadDeps();
      onChanged?.();
    } catch (e) {
      setDepsError(errorText(e));
    } finally {
      setDepsBusy(false);
    }
  }

  async function handleSetScripts(allowed: boolean) {
    setDepsBusy(true);
    setDepsError(null);
    notify(null);
    try {
      await api('deps_scripts_set', { projectId: project.id, allowed });
      setScriptsConfirmOpen(false);
      setScriptsAudited(false);
      notify(
        allowed
          ? tr('已开启依赖安装脚本（高风险）', 'Dependency install scripts enabled (high risk)')
          : tr('已关闭依赖安装脚本', 'Dependency install scripts disabled'),
        allowed ? 'warning' : 'success',
      );
      await loadDeps();
      onChanged?.();
    } catch (e) {
      setDepsError(errorText(e));
    } finally {
      setDepsBusy(false);
    }
  }

  // --- Policy handlers ---
  async function handleTrustPolicy() {
    if (!policyData?.currentHash) return;
    setPolicyBusy(true);
    setPolicyError(null);
    notify(null);
    try {
      await api('policy_trust', {
        projectId: project.id,
        policyHash: policyData.currentHash,
      });
      notify(tr('已信任并应用当前策略', 'Current policy trusted and applied'));
      await loadPolicy();
      onChanged?.();
    } catch (e) {
      setPolicyError(errorText(e));
    } finally {
      setPolicyBusy(false);
    }
  }

  // --- Git handlers ---
  async function handleSetBranch() {
    const trimmed = branchInput.trim();
    if (!trimmed) {
      setGitError(tr('请输入目标分支名称', 'Please enter a target branch name'));
      return;
    }
    setGitBusy(true);
    setGitError(null);
    notify(null);
    try {
      await api('target_branch_set', { projectId: project.id, branch: trimmed });
      notify(tr(`目标分支已更新为 ${trimmed}`, `Target branch updated to ${trimmed}`));
      await loadGit();
      onChanged?.();
    } catch (e) {
      setGitError(errorText(e));
    } finally {
      setGitBusy(false);
    }
  }

  async function handleSetSameSource(allowed: boolean) {
    setGitBusy(true);
    setGitError(null);
    notify(null);
    try {
      await api('review_settings_set', {
        scope: 'project',
        scopeId: project.id,
        allowed,
      });
      setSameSourceConfirm(false);
      notify(
        allowed
          ? tr('已开启项目级同源审查', 'Project same-source review enabled')
          : tr('已关闭项目级同源审查', 'Project same-source review disabled'),
      );
      await loadGit();
      onChanged?.();
    } catch (e) {
      setGitError(errorText(e));
    } finally {
      setGitBusy(false);
    }
  }

  async function handleUpdateGitSettings(patch: {
    requireSigning?: boolean;
    pushAfterMerge?: boolean;
  }) {
    setGitBusy(true);
    setGitError(null);
    notify(null);
    try {
      const updated = await api<{ requireSigning?: boolean; pushAfterMerge?: boolean }>(
        'git_settings_set',
        { projectId: project.id, ...patch },
      );
      if (typeof updated?.requireSigning === 'boolean') setRequireSigning(updated.requireSigning);
      else if (patch.requireSigning !== undefined) setRequireSigning(patch.requireSigning);
      if (typeof updated?.pushAfterMerge === 'boolean') setPushAfterMerge(updated.pushAfterMerge);
      else if (patch.pushAfterMerge !== undefined) setPushAfterMerge(patch.pushAfterMerge);
      notify(tr('Git 交付设置已更新', 'Git delivery settings updated'));
      onChanged?.();
    } catch (e) {
      setGitError(errorText(e));
    } finally {
      setGitBusy(false);
    }
  }

  async function handlePreviewRemove() {
    setGitBusy(true);
    setGitError(null);
    notify(null);
    try {
      const preview = await api<ProjectRemovePreviewView>('project_remove_preview', {
        projectId: project.id,
      });
      setRemovePreview(preview);
    } catch (e) {
      setGitError(errorText(e));
    } finally {
      setGitBusy(false);
    }
  }

  async function handleConfirmRemove() {
    if (!removePreview) return;
    setGitBusy(true);
    setGitError(null);
    notify(null);
    try {
      await api('project_remove', {
        projectId: project.id,
        previewDigest: removePreview.previewDigest,
        idempotencyKey: makeKey('project-remove'),
      });
      setRemovePreview(null);
      notify(tr('已移除项目', 'Project removed'));
      onChanged?.();
      onBack();
    } catch (e) {
      setGitError(errorText(e));
    } finally {
      setGitBusy(false);
    }
  }

  // --- Global handlers ---
  async function handleToggleNotification(
    category: NotificationCategory,
    channel: NotificationChannel,
    next: boolean,
  ) {
    if (category === 'needs_you' && channel === 'in_app') return;
    setGlobalError(null);
    notify(null);
    const prev = rules;
    setRules({
      ...rules,
      [category]: { ...rules[category], [channel]: next },
    });
    try {
      const updated = await api<NotificationRuleMatrix>('notification_rules_set', {
        category,
        channels: { [channel]: next },
      });
      if (updated && updated.needs_you) {
        setRules({
          ...updated,
          needs_you: { ...updated.needs_you, in_app: true },
        });
      }
      notify(tr('通知规则已保存', 'Notification rules saved'));
    } catch (e) {
      setRules(prev);
      setGlobalError(errorText(e));
    }
  }

  async function handleRetentionChange(category: RetentionCategory, value: string) {
    if (!retentionDays || savingRetention) return;
    const days = value === 'never' ? null : Number(value);
    setSavingRetention(true);
    setGlobalError(null);
    notify(null);
    const prev = retentionDays;
    setRetentionDays({ ...retentionDays, [category]: days });
    try {
      await api('retention_set', { category, days });
      notify(tr('保留期限已更新', 'Retention period updated'));
    } catch (e) {
      setRetentionDays(prev);
      setGlobalError(errorText(e));
    } finally {
      setSavingRetention(false);
    }
  }

  async function handleLogout() {
    setGlobalBusy(true);
    setGlobalError(null);
    notify(null);
    try {
      await logout();
      notify(tr('已退出工作台', 'Signed out'));
      onChanged?.();
    } catch (e) {
      setGlobalError(errorText(e));
    } finally {
      setGlobalBusy(false);
    }
  }

  async function handleCredentialReset() {
    setGlobalBusy(true);
    setGlobalError(null);
    notify(null);
    try {
      const res = await api<{ id: string; generation: number; storage: string }>(
        'credential_reset',
        {},
      );
      setCredResetConfirm(false);
      notify(
        tr(
          `本地访问凭据已重置（第 ${res?.generation ?? 1} 代），旧会话与未兑换链接已失效`,
          `Local access credentials reset (generation ${res?.generation ?? 1}); previous sessions and unused login links are now invalid`,
        ),
      );
      onChanged?.();
    } catch (e) {
      setGlobalError(errorText(e));
    } finally {
      setGlobalBusy(false);
    }
  }

  // Derived policy fields
  const activePolicy = (policyData?.trustedPolicy ?? policyData?.currentPolicy ?? null) as Record<
    string,
    unknown
  > | null;
  const immutableEvalPaths = asStringList(activePolicy?.immutableEvalPaths);
  const protectedPaths = asStringList(activePolicy?.protectedPaths);
  const acceptanceTestPaths = asStringList(activePolicy?.acceptanceTestPaths);
  const astRules = (activePolicy?.astRules ?? null) as Record<string, unknown> | null;
  const requireApprovalOnNewDeps =
    typeof activePolicy?.requireApprovalOnNewDeps === 'boolean'
      ? activePolicy.requireApprovalOnNewDeps
      : true;
  const minReviewerIndependence =
    typeof activePolicy?.minReviewerIndependence === 'string'
      ? activePolicy.minReviewerIndependence
      : 'L2';
  const blindCheckRefs = Array.isArray(activePolicy?.blindCheckRefs)
    ? (activePolicy.blindCheckRefs as { id?: string; contentHash?: string }[])
    : [];

  const developerAgents = agents.filter((a) => a.developer);
  const sandboxCertified =
    developerAgents.length > 0 &&
    developerAgents.every((a) => a.filesystemSandboxCertified === true);

  function retentionOptions(current: number | null, presets: number[]) {
    const values = current !== null && !presets.includes(current) ? [...presets, current] : presets;
    return (
      <>
        {values.map((d) => (
          <option key={d} value={d}>
            {tr(`${d} 天`, `${d} days`)}
          </option>
        ))}
        {current === null && <option value="never">{tr('不过期', 'Never expires')}</option>}
      </>
    );
  }

  return (
    <div className={s.wrap} data-testid="settings-view">
      {toast}
      <PageHeader inTopBar title={`${tr('设置', 'Settings')} · ${project.name}`} />

      <div
        ref={tabs}
        className={t.segmentedTabs}
        role="tablist"
        onKeyDown={navigateTabs}
        aria-label={tr('设置分组', 'Settings sections')}
      >
        {SECTIONS.map((tab) => (
          <button
            key={tab.id}
            data-section={tab.id}
            type="button"
            role="tab"
            tabIndex={section === tab.id ? 0 : -1}
            aria-controls="settings-panel"
            aria-selected={section === tab.id}
            onClick={() => {
              setFromChecks(false);
              setSection(tab.id);
            }}
          >
            {isEn ? tab.labelEn : tab.label}
          </button>
        ))}
      </div>

      {/* Section 1: Checks & Proposals */}
      {section === 'checks' && (
        <section
          className={s.section}
          role="tabpanel"
          id="settings-panel"
          aria-label={tr('检查与提议', 'Checks & Proposals')}
        >
          <ErrorLine text={checksError} />

          <div className={cx(s.card, checksData?.currentVersion === null && s.cardWarn)}>
            <div className={s.cardHead}>
              <div>
                <h2 className={s.cardTitle}>
                  {tr('必需检查集合', 'Required Checks')}
                  {checksData && checksData.currentVersion !== null ? (
                    <span className={cx(s.tag, s.tagOk)}>v{checksData.currentVersion}</span>
                  ) : (
                    <span className={cx(s.tag, s.tagWarn)}>{tr('未确认', 'Unconfirmed')}</span>
                  )}
                </h2>
              </div>
              <div className={s.actions}>
                <button
                  type="button"
                  className={b.secondaryCompact}
                  disabled={!!activeTrial || checksBusy || checksLoading}
                  onClick={() => void handleDetectChecks()}
                >
                  {tr('重新探测', 'Redetect')}
                </button>
                {remaining.length > 0 && (
                  <button
                    type="button"
                    className={b.primaryCompact}
                    disabled={trialBlocked || invalidTimeout}
                    onClick={() => void handleTrialChecks(remaining)}
                  >
                    {runLabel}
                  </button>
                )}
                {remaining.length < displayCandidates.length && (
                  <button
                    type="button"
                    className={b.secondaryCompact}
                    disabled={trialBlocked || invalidTimeout}
                    onClick={() => void handleTrialChecks(displayCandidates)}
                  >
                    {tr('重新试跑全部', 'Rerun All Checks')}
                  </button>
                )}
                <button
                  type="button"
                  className={b.secondaryCompact}
                  disabled={checksBusy || checksLoading}
                  onClick={() => void loadChecks()}
                >
                  {tr('刷新试跑结果', 'Refresh Trial Results')}
                </button>
                <button
                  type="button"
                  className={b.primaryCompact}
                  disabled={confirmBlocked || confirmIssues.length > 0}
                  onClick={() => void handleConfirmChecks()}
                >
                  {tr('确认检查集合', 'Confirm Check Set')}
                </button>
              </div>
            </div>

            {activeTrial && (
              <p role="status" className={s.notice}>
                {tr(
                  `试跑中，已完成 ${completed}/${activeTrial.items.length} 项。`,
                  `Trial in progress. ${completed}/${activeTrial.items.length} complete. `,
                )}
                {!activeTrial.matchesTarget
                  ? tr(
                      '试跑目标已变化，待本轮结束后再核对当前检查。',
                      'The target changed. Review current checks when this trial finishes.',
                    )
                  : running
                    ? tr(`正在运行 ${running.key}。`, `Running ${running.key}. `)
                    : null}
                {tr(
                  '结果会自动更新，可离开此页。',
                  'Results update automatically. You can leave this page.',
                )}
              </p>
            )}

            {!activeTrial && cacheTrials.length > 0 && (
              <div className={s.confirmBox}>
                <div role="status">
                  {cacheReady
                    ? tr(
                        `缓存已就绪。请点击「${runLabel}」重新试跑。`,
                        `Cache ready. Select “${runLabel}” to retry.`,
                      )
                    : cacheBuilding
                      ? tr(
                          '依赖缓存正在构建。请等缓存就绪后重新试跑。',
                          'The cache is building. Run the trial again when it is ready.',
                        )
                      : knownLocks
                        ? tr(
                            '依赖缓存缺失，离线试跑无法执行。请先构建缓存，再返回这里试跑。',
                            'Offline trials need the missing dependency cache. Build it first, then return here to run the trial.',
                          )
                        : tr(
                            '上次试跑缺少依赖。请核对当前依赖缓存状态，再重新试跑。',
                            'The last trial lacked dependencies. Check the current cache status before retrying.',
                          )}
                </div>
                <div className={s.actions}>
                  <button
                    type="button"
                    className={b.secondaryCompact}
                    onClick={() => goToSection('deps', { fromChecks: true })}
                  >
                    {knownLocks && !cacheReady && !cacheBuilding
                      ? tr('前往构建依赖缓存', 'Go to cache build')
                      : tr('查看依赖缓存', 'View dependency cache')}
                  </button>
                </div>
              </div>
            )}

            {!activeTrial &&
              confirmIssues.map((issue, index) => (
                <p key={index} className={cx(s.notice, s.noticeWarn)}>
                  {issue}
                </p>
              ))}

            {checksData?.currentVersion === null && (
              <p className={cx(s.notice, s.noticeWarn)}>
                {tr(
                  '当前尚未确认必需检查集合：确认检查集合前无法启动新任务。',
                  'Required check set is not confirmed yet: new tasks cannot start until confirmed.',
                )}
              </p>
            )}

            <p className={cx(s.notice, s.noticeWarn)}>
              <span>
                {tr(
                  CHECK_PRIVILEGE_NOTICE,
                  'These commands come from repository files and run with your user permissions',
                )}
              </span>
              {displayCandidates.length > 0 && (
                <span>
                  {tr(
                    '试跑包括非必需检查。默认跳过已通过或已接受为已知失败的有效结果。',
                    'Trials include optional checks. By default, valid passes and accepted known failures are skipped.',
                  )}
                </span>
              )}
            </p>

            {hasNoTestWarning && (
              <p className={cx(s.notice, s.noticeWarn)}>
                {tr(
                  NO_TEST_CHECK_WARNING,
                  'Gates can only verify build and static checks without a test check',
                )}
              </p>
            )}

            {checksData?.openProposal && (
              <div
                className={cx(
                  s.confirmBox,
                  proposalId && proposalId === checksData.openProposal.id && s.highlight,
                )}
                data-testid="checks-proposal"
              >
                <div>
                  <strong>{tr('存在待处理的检查更新提议', 'Pending check update proposal')}</strong>
                  {isEn ? (
                    <>
                      {' '}
                      (based on v{checksData.openProposal.baseVersion}, commit{' '}
                      <code className={s.code}>{checksData.openProposal.revision.slice(0, 7)}</code>
                      )
                    </>
                  ) : (
                    <>
                      （基于 v{checksData.openProposal.baseVersion}，提交{' '}
                      <code className={s.code}>{checksData.openProposal.revision.slice(0, 7)}</code>
                      ）
                    </>
                  )}
                </div>
                <ul className={s.diffList}>
                  {checksData.openProposal.diff.added.map((a) => (
                    <li key={`add-${a.key}`}>
                      + {tr('新增', 'Add')} <code className={s.code}>{a.command}</code> (
                      {(isEn ? USE_LABEL_EN : USE_LABEL)[a.use] ?? a.use})
                    </li>
                  ))}
                  {checksData.openProposal.diff.removed.map((r) => (
                    <li key={`rm-${r.key}`}>
                      - {tr('移除', 'Remove')} <code className={s.code}>{r.command}</code> (
                      {(isEn ? USE_LABEL_EN : USE_LABEL)[r.use] ?? r.use})
                    </li>
                  ))}
                  {checksData.openProposal.diff.changed.map((ch) => (
                    <li key={`ch-${ch.after.key}`}>
                      ~ {tr('变更', 'Change')} <code className={s.code}>{ch.before.command}</code> →{' '}
                      <code className={s.code}>{ch.after.resolvedCommand}</code>
                    </li>
                  ))}
                  {checksData.openProposal.diff.added.length === 0 &&
                    checksData.openProposal.diff.removed.length === 0 &&
                    checksData.openProposal.diff.changed.length === 0 && (
                      <li>
                        {tr(
                          '清单摘要已更新，候选命令与当前一致。',
                          'Manifest digest updated; candidate commands match the current set.',
                        )}
                      </li>
                    )}
                </ul>
                <div className={s.actions}>
                  <button
                    type="button"
                    className={b.secondaryCompact}
                    disabled={!!activeTrial || checksBusy}
                    onClick={() => void handleDismissProposal()}
                  >
                    {tr('忽略提议', 'Dismiss Proposal')}
                  </button>
                </div>
              </div>
            )}

            {checksLoading && !checksData ? (
              <p className={s.statusText}>{tr('正在读取检查配置…', 'Loading check settings…')}</p>
            ) : displayCandidates.length === 0 ? (
              <p className={s.statusText}>
                {tr('未找到检查项，可重新探测。', 'No checks found. Try detecting again.')}
              </p>
            ) : (
              displayCandidates.map((item) => {
                const trial = trialByKey.get(item.key);
                const phase = pending.get(item.key);
                const sel = selections[item.key] ?? { required: true, knownFailure: false };
                const failureIds = trial ? parseFailureIds(trial.failure_ids_json) : [];
                const canKnownFailure = Boolean(trial?.actions?.includes('known_failure'));
                return (
                  <div key={item.key} className={s.checkRow} data-testid={`check-item-${item.key}`}>
                    <div className={s.checkRowHead}>
                      <div className={s.itemInfo}>
                        <div className={s.itemTitle}>
                          <span className={s.tag}>
                            {(isEn ? USE_LABEL_EN : USE_LABEL)[item.use] ?? item.use}
                          </span>
                          <code className={s.code}>{item.command}</code>
                        </div>
                        {item.resolvedCommand && item.resolvedCommand !== item.command && (
                          <span className={s.resolvedCmd}>→ {item.resolvedCommand}</span>
                        )}
                        <div className={s.badges}>
                          <span className={s.tag}>
                            {(isEn ? SOURCE_LABEL_EN : SOURCE_LABEL)[item.source] ?? item.source}
                          </span>
                          {sel.required ? (
                            <span className={cx(s.tag, s.tagOk)}>{tr('必需', 'Required')}</span>
                          ) : (
                            <span className={s.tag}>{tr('非必需', 'Optional')}</span>
                          )}
                          {phase && (
                            <span className={s.tag}>
                              {phase === 'running'
                                ? tr('正在试跑', 'Running')
                                : tr('等待试跑', 'Queued')}
                            </span>
                          )}
                          {!phase && sel.knownFailure && (
                            <span className={cx(s.tag, s.tagWarn)}>
                              {tr('记为已知失败', 'Known failure')}
                            </span>
                          )}
                          {trial && (
                            <span
                              className={cx(
                                s.tag,
                                trial.stale
                                  ? s.tagWarn
                                  : trial.result === 'pass'
                                    ? s.tagOk
                                    : trial.result === 'baseline_fail'
                                      ? s.tagWarn
                                      : s.tagDanger,
                              )}
                            >
                              {trial.stale
                                ? tr('试跑已过期', 'Trial stale')
                                : trial.result === 'pass'
                                  ? tr('试跑通过', 'Trial passed')
                                  : trial.result === 'baseline_fail'
                                    ? tr(
                                        `基线已有失败${failureIds.length ? `（${failureIds.length} 项）` : ''}`,
                                        `Baseline failures${failureIds.length ? ` (${failureIds.length})` : ''}`,
                                      )
                                    : trial.result === 'timeout'
                                      ? tr('试跑超时', 'Trial timed out')
                                      : missedCache(trial)
                                        ? tr('上次试跑缺少依赖', 'Last trial lacked dependencies')
                                        : trial.result === 'infra'
                                          ? tr(
                                              `环境故障${trial.infra_reason ? `：${trial.infra_reason}` : ''}`,
                                              `Infra error${trial.infra_reason ? `: ${trial.infra_reason}` : ''}`,
                                            )
                                          : tr('试跑中断', 'Trial interrupted')}
                            </span>
                          )}
                        </div>
                      </div>
                      <label className={s.checkboxLabel}>
                        <input
                          type="checkbox"
                          checked={sel.required}
                          onChange={(e) =>
                            setSelections((prev) => ({
                              ...prev,
                              [item.key]: { ...sel, required: e.target.checked },
                            }))
                          }
                        />
                        {tr('设为必需', 'Required')}
                      </label>
                    </div>

                    {trial?.result === 'timeout' && !trial.stale && (
                      <div className={s.baselineBox}>
                        <div>
                          {trial.timeout_ms &&
                            tr(
                              `上次时限 ${trial.timeout_ms / 1000} 秒。`,
                              `Previous timeout: ${trial.timeout_ms / 1000} seconds. `,
                            )}
                          {tr(
                            '请检查命令是否持续监听。重试会执行完整命令。',
                            'Check whether the command stays in watch mode. Retrying runs the full command.',
                          )}
                        </div>
                        <div className={s.actions}>
                          <label className={s.checkboxLabel}>
                            {tr('时限（秒）', 'Timeout (seconds)')}
                            <input
                              type="number"
                              className={s.input}
                              min={10}
                              max={1800}
                              step={1}
                              disabled={trialBlocked}
                              aria-invalid={trialTimeout(trial, sel) === null}
                              value={
                                sel.timeoutSeconds ??
                                (trial.nextTimeoutMs
                                  ? trial.nextTimeoutMs / 1000
                                  : trial.timeout_ms
                                    ? trial.timeout_ms / 1000
                                    : '')
                              }
                              onChange={(e) => {
                                const timeoutSeconds = e.currentTarget.value;
                                setSelections((prev) => ({
                                  ...prev,
                                  [item.key]: { ...sel, timeoutSeconds },
                                }));
                              }}
                            />
                          </label>
                          <button
                            type="button"
                            className={b.secondaryCompact}
                            disabled={trialBlocked || trialTimeout(trial, sel) === null}
                            onClick={() => void handleTrialChecks([item])}
                          >
                            {tr('仅重试本项', 'Retry only this check')}
                          </button>
                          <span>
                            {tr(
                              '请输入 10 到 1800 之间的整数秒，重试后生效。',
                              'Enter 10–1800 whole seconds. Applies on retry.',
                            )}
                          </span>
                        </div>
                      </div>
                    )}
                    {trial?.result === 'baseline_fail' && (
                      <div className={s.baselineBox} data-testid={`baseline-options-${item.key}`}>
                        <div>
                          {tr(
                            `目标分支基线存在失败${failureIds.length > 0 ? `（例如 ${failureIds[0]}）` : ''}，请选择处理方式：`,
                            `Target branch baseline has failures${failureIds.length > 0 ? ` (e.g. ${failureIds[0]})` : ''}. Choose how to handle:`,
                          )}
                        </div>
                        <div className={s.actions}>
                          <button
                            type="button"
                            className={b.primaryCompact}
                            disabled={!canKnownFailure}
                            onClick={() =>
                              setSelections((prev) => ({
                                ...prev,
                                [item.key]: {
                                  required: true,
                                  knownFailure: true,
                                  note: tr(
                                    '已选择记为已知失败并加入，仅拦截新增失败',
                                    'Marked as known failure and included; only new failures will block',
                                  ),
                                },
                              }))
                            }
                          >
                            {tr('记为已知失败并加入', 'Record as Known Failure & Include')}
                          </button>
                          <button
                            type="button"
                            className={b.secondaryCompact}
                            onClick={() =>
                              setSelections((prev) => ({
                                ...prev,
                                [item.key]: {
                                  required: false,
                                  knownFailure: false,
                                  note: tr(
                                    '已选择先修好，暂不加入必需门禁',
                                    'Deferred to fix first; excluded from required gate for now',
                                  ),
                                },
                              }))
                            }
                          >
                            {tr('先修好，暂不加入', 'Fix First, Skip for Now')}
                          </button>
                          <button
                            type="button"
                            className={b.secondaryCompact}
                            onClick={() =>
                              setSelections((prev) => ({
                                ...prev,
                                [item.key]: {
                                  required: false,
                                  knownFailure: false,
                                  note: tr('已设为非必需检查', 'Set as optional check'),
                                },
                              }))
                            }
                          >
                            {tr('暂不设为必需', 'Keep Optional')}
                          </button>
                        </div>
                        {sel.note && <span>{sel.note}</span>}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </section>
      )}

      {/* Section 2: Dependency Cache */}
      {section === 'deps' && (
        <section
          className={s.section}
          role="tabpanel"
          id="settings-panel"
          aria-label={tr('依赖缓存', 'Dependency Cache')}
        >
          <ErrorLine text={depsError} />

          <div className={s.card}>
            <div className={s.cardHead}>
              <div>
                <h2 className={s.cardTitle}>
                  {tr('依赖缓存', 'Dependency Cache')}{' '}
                  <span className={s.highRisk}>{tr('高风险', 'High Risk')}</span>
                </h2>
                <p className={s.cardDesc}>
                  {tr(
                    '仅构建缓存时联网。检查与试跑离线读取缓存。',
                    'Only cache builds go online. Checks and trials use the cache read-only and offline.',
                  )}
                </p>
              </div>
              <button
                type="button"
                className={b.secondaryCompact}
                disabled={depsBusy || depsLoading}
                onClick={() => void loadDeps()}
              >
                {tr('刷新状态', 'Refresh Status')}
              </button>
            </div>

            {fromChecks && cacheTrials.length > 0 && (
              <ReturnBanner
                context={
                  cacheReady
                    ? tr(
                        '缓存已就绪。请返回检查与提议，重新试跑。',
                        'Cache ready. Return to checks to retry.',
                      )
                    : tr(
                        '构建后请刷新状态，等缓存就绪再返回试跑。',
                        'Refresh the status after building. Return to run a trial once the cache is ready.',
                      )
                }
                label={tr('返回检查与提议', 'Return to checks')}
                onReturn={() => goToSection('checks')}
              />
            )}

            {depsLoading && !depsData ? (
              <p className={s.statusText}>
                {tr('正在读取依赖缓存状态…', 'Loading dependency cache status…')}
              </p>
            ) : depsData ? (
              <>
                {depsData.error && (
                  <p className={cx(s.notice, s.noticeWarn)}>
                    {tr('读取提示：', 'Note: ')}
                    {depsData.error}
                  </p>
                )}

                {depsData.lockfiles.length === 0 && depsData.caches.length === 0 ? (
                  <p className={s.statusText}>
                    {tr(
                      '目标分支未检测到 npm 或 uv lockfile。',
                      'No npm or uv lockfile detected on the target branch.',
                    )}
                  </p>
                ) : (
                  depsData.lockfiles.map((lf) => {
                    const cache = depsData.caches.find(
                      (c) => c.ecosystem === lf.ecosystem && c.lockfileHash === lf.hash,
                    );
                    const state = lf.state ?? cache?.state ?? null;
                    const isHighlighted =
                      cacheTrials.some((trial) => trial.lockfile_hash === lf.hash) ||
                      (ecosystem && ecosystem === lf.ecosystem) ||
                      (lockfileHash && lockfileHash === lf.hash);
                    return (
                      <div
                        key={`${lf.ecosystem}-${lf.hash}`}
                        className={cx(s.item, isHighlighted && s.highlight)}
                        data-testid={`dep-lockfile-${lf.ecosystem}`}
                      >
                        <div className={s.itemInfo}>
                          <div className={s.itemTitle}>
                            <span>{lf.ecosystem}</span>
                            <code className={s.code}>{lf.path}</code>
                            <span
                              className={cx(
                                s.tag,
                                state === 'ready'
                                  ? s.tagOk
                                  : state === 'failed'
                                    ? s.tagDanger
                                    : s.tagWarn,
                              )}
                            >
                              {state
                                ? ((isEn ? DEP_STATE_LABEL_EN : DEP_STATE_LABEL)[state] ?? state)
                                : tr('未构建', 'Not built')}
                            </span>
                          </div>
                          <div className={s.itemMeta}>
                            {tr('lockfile 哈希：', 'Lockfile hash: ')}
                            <code className={s.code}>{lf.hash.slice(0, 12)}</code>
                            {cache?.failure
                              ? tr(` · 失败原因：${cache.failure}`, ` · Failure: ${cache.failure}`)
                              : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          className={b.primaryCompact}
                          disabled={depsBusy || depsLoading || state === 'building'}
                          onClick={() => void handleBuildDeps(lf.ecosystem, lf.hash)}
                        >
                          {state === 'building'
                            ? tr('构建中…', 'Building…')
                            : tr('构建依赖缓存', 'Build Cache')}
                        </button>
                      </div>
                    );
                  })
                )}

                {depsData.caches
                  .filter(
                    (c) =>
                      !depsData.lockfiles.some(
                        (lf) => lf.ecosystem === c.ecosystem && lf.hash === c.lockfileHash,
                      ),
                  )
                  .map((c) => (
                    <div key={`${c.ecosystem}-${c.lockfileHash}`} className={s.item}>
                      <div className={s.itemInfo}>
                        <div className={s.itemTitle}>
                          <span>{c.ecosystem}</span>
                          <code className={s.code}>{c.lockfileHash.slice(0, 12)}</code>
                          <span
                            className={cx(
                              s.tag,
                              c.state === 'ready'
                                ? s.tagOk
                                : c.state === 'failed'
                                  ? s.tagDanger
                                  : s.tagWarn,
                            )}
                          >
                            {(isEn ? DEP_STATE_LABEL_EN : DEP_STATE_LABEL)[c.state] ?? c.state}
                          </span>
                        </div>
                        <div className={s.itemMeta}>
                          {tr(`触发来源：${c.trigger}`, `Trigger: ${c.trigger}`)}
                          {c.failure
                            ? tr(` · 失败原因：${c.failure}`, ` · Failure: ${c.failure}`)
                            : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        className={b.secondaryCompact}
                        disabled={depsBusy || depsLoading || c.state === 'building'}
                        onClick={() => void handleBuildDeps(c.ecosystem, c.lockfileHash)}
                      >
                        {tr('构建依赖缓存', 'Build Cache')}
                      </button>
                    </div>
                  ))}
              </>
            ) : null}
          </div>

          <div className={s.card}>
            <div className={cx(s.item, s.itemFirst)}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>
                  {tr('允许依赖安装脚本', 'Allow Dependency Install Scripts')}{' '}
                  <span className={s.highRisk}>{tr('高风险', 'High Risk')}</span>
                </div>
                <div className={s.itemMeta}>
                  {isEn ? (
                    <>
                      Disabled by default (npm uses <code className={s.code}>--ignore-scripts</code>
                      , uv uses <code className={s.code}>--no-build</code>).
                    </>
                  ) : (
                    <>
                      默认关闭（npm 使用 <code className={s.code}>--ignore-scripts</code>，uv 使用{' '}
                      <code className={s.code}>--no-build</code>）。
                    </>
                  )}
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(depsData?.allowDependencyScripts)}
                aria-label={tr('允许依赖安装脚本', 'Allow dependency install scripts')}
                className={b.secondaryCompact}
                disabled={depsBusy || !depsData}
                onClick={() => {
                  if (depsData?.allowDependencyScripts) {
                    void handleSetScripts(false);
                  } else {
                    setScriptsConfirmOpen(true);
                    setScriptsAudited(false);
                  }
                }}
              >
                {depsData?.allowDependencyScripts
                  ? tr('已开启 · 点击关闭', 'Enabled · Click to disable')
                  : tr('已关闭 · 点击开启', 'Disabled · Click to enable')}
              </button>
            </div>

            <p className={cx(s.notice, s.noticeWarn)}>
              {tr(
                DEPENDENCY_SCRIPTS_NOTICE,
                'Dependency install scripts will run inside the sandbox; you are responsible for auditing this project’s dependencies',
              )}
            </p>

            {scriptsConfirmOpen && (
              <div className={s.confirmBox} data-testid="deps-scripts-confirm">
                <div>
                  <strong>
                    {tr('确认开启依赖安装脚本？', 'Confirm enabling dependency install scripts?')}
                  </strong>
                </div>
                <div>
                  {tr(
                    DEPENDENCY_SCRIPTS_NOTICE,
                    'Dependency install scripts will run inside the sandbox; you are responsible for auditing this project’s dependencies',
                  )}
                </div>
                <label className={s.checkboxLabel}>
                  <input
                    type="checkbox"
                    checked={scriptsAudited}
                    onChange={(e) => setScriptsAudited(e.target.checked)}
                  />
                  {tr(
                    '我已人工审计这个项目的依赖',
                    'I have manually audited this project’s dependencies',
                  )}
                </label>
                <div className={s.actions}>
                  <button
                    type="button"
                    className={b.dangerCompact}
                    disabled={!scriptsAudited || depsBusy}
                    onClick={() => void handleSetScripts(true)}
                  >
                    {tr('确认开启（高风险）', 'Confirm Enable (High Risk)')}
                  </button>
                  <button
                    type="button"
                    className={b.secondaryCompact}
                    disabled={depsBusy}
                    onClick={() => {
                      setScriptsConfirmOpen(false);
                      setScriptsAudited(false);
                    }}
                  >
                    {tr('取消', 'Cancel')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Section 3: Project Policy & Blind Checks (Task 37.2) */}
      {section === 'policy' && (
        <section
          className={s.section}
          role="tabpanel"
          id="settings-panel"
          aria-label={tr('策略与盲测', 'Policy & Blind Checks')}
        >
          <ErrorLine text={policyError} />

          <div className={s.card}>
            <div className={s.cardHead}>
              <div>
                <h2 className={s.cardTitle}>
                  {tr(
                    '项目策略（.baton/policy.json · 只读）',
                    'Project Policy (.baton/policy.json · Read-only)',
                  )}
                  {policyData?.mismatch && (
                    <span className={cx(s.tag, s.tagWarn)}>
                      {tr('base 策略有变更', 'Base policy changed')}
                    </span>
                  )}
                </h2>
                <p className={s.cardDesc}>
                  {isEn ? (
                    <>
                      Always read from target branch{' '}
                      <code className={s.code}>
                        {policyData?.baseBranch ?? project.targetBranch ?? 'main'}
                      </code>
                      ; never from candidate branches or uncommitted changes.
                    </>
                  ) : (
                    <>
                      始终从合并目标分支{' '}
                      <code className={s.code}>
                        {policyData?.baseBranch ?? project.targetBranch ?? 'main'}
                      </code>{' '}
                      读取，绝不采用候选分支或未提交改动。
                    </>
                  )}
                </p>
              </div>
              {policyData?.mismatch && policyData.currentHash && (
                <button
                  type="button"
                  className={b.primaryCompact}
                  disabled={policyBusy}
                  onClick={() => void handleTrustPolicy()}
                >
                  {tr('信任并应用', 'Trust & Apply')}
                </button>
              )}
            </div>

            {policyLoading && !policyData ? (
              <p className={s.statusText}>{tr('正在读取项目策略…', 'Loading project policy…')}</p>
            ) : policyData ? (
              <div className={s.policyGrid}>
                {policyData.error && (
                  <p className={cx(s.notice, s.noticeDanger)}>
                    {tr('策略解析异常：', 'Policy parse error: ')}
                    {policyData.error}
                  </p>
                )}

                <div className={s.policyRow}>
                  <span className={s.policyLabel}>
                    {tr('当前生效策略哈希', 'Active policy hash')}
                  </span>
                  <div>
                    <code className={s.code} data-testid="policy-active-hash">
                      {policyData.trustedHash ??
                        policyData.currentHash ??
                        tr('未配置', 'Not configured')}
                    </code>
                    {policyData.baseCommit && (
                      <span className={s.itemMeta}>
                        {' '}
                        · {tr('base 提交', 'base commit')}{' '}
                        <code className={s.code}>{policyData.baseCommit.slice(0, 7)}</code>
                      </span>
                    )}
                  </div>
                </div>

                <div className={s.policyRow}>
                  <span className={s.policyLabel}>
                    {tr(
                      '不可变评测路径（immutableEvalPaths）',
                      'Immutable eval paths (immutableEvalPaths)',
                    )}
                  </span>
                  <div className={s.pillList}>
                    {immutableEvalPaths.length > 0 ? (
                      immutableEvalPaths.map((p) => (
                        <code key={p} className={s.code}>
                          {p}
                        </code>
                      ))
                    ) : (
                      <span className={s.statusText}>{tr('未配置', 'Not configured')}</span>
                    )}
                  </div>
                </div>

                <div className={s.policyRow}>
                  <span className={s.policyLabel}>
                    {tr('受保护路径（protectedPaths）', 'Protected paths (protectedPaths)')}
                  </span>
                  <div className={s.pillList}>
                    {protectedPaths.length > 0 ? (
                      protectedPaths.map((p) => (
                        <code key={p} className={s.code}>
                          {p}
                        </code>
                      ))
                    ) : (
                      <span className={s.statusText}>{tr('未配置', 'Not configured')}</span>
                    )}
                  </div>
                </div>

                <div className={s.policyRow}>
                  <span className={s.policyLabel}>
                    {tr(
                      '先红验收测试路径（acceptanceTestPaths）',
                      'Red-first acceptance test paths (acceptanceTestPaths)',
                    )}
                  </span>
                  <div className={s.pillList}>
                    {(acceptanceTestPaths.length > 0
                      ? acceptanceTestPaths
                      : ['tests/acceptance/**']
                    ).map((p) => (
                      <code key={p} className={s.code}>
                        {p}
                      </code>
                    ))}
                  </div>
                </div>

                <div className={s.policyRow}>
                  <span className={s.policyLabel}>
                    {tr('防作弊 AST 规则开关', 'Anti-tamper AST rules')}
                  </span>
                  <div className={s.pillList}>
                    {AST_RULE_LABELS.map(({ key, label, labelEn }) => {
                      const on = astRules ? astRules[key] !== false : true;
                      return (
                        <span key={key} className={cx(s.tag, on ? s.tagOk : s.tagWarn)}>
                          {isEn
                            ? `${labelEn}: ${on ? 'On' : 'Off'}`
                            : `${label}：${on ? '开启' : '关闭'}`}
                        </span>
                      );
                    })}
                  </div>
                </div>

                <div className={s.policyRow}>
                  <span className={s.policyLabel}>
                    {tr('新增依赖审批策略', 'New dependency approval policy')}
                  </span>
                  <div>
                    <span className={cx(s.tag, requireApprovalOnNewDeps ? s.tagOk : s.tagWarn)}>
                      {requireApprovalOnNewDeps
                        ? tr('需人工审批（ESCALATE）', 'Human approval required (ESCALATE)')
                        : tr('未启用审批', 'Approval disabled')}
                    </span>
                  </div>
                </div>

                <div className={s.policyRow}>
                  <span className={s.policyLabel}>
                    {tr('审查独立性下限', 'Minimum reviewer independence')}
                  </span>
                  <div>
                    <span className={cx(s.tag, s.tagOk)} data-testid="policy-independence">
                      {minReviewerIndependence}
                    </span>
                    <span className={s.itemMeta}>
                      {tr(
                        '（L1 同源新会话 / L2 异工具 / L3 异工具且异模型族）',
                        ' (L1 same-source fresh session / L2 different tool / L3 different tool & model family)',
                      )}
                    </span>
                  </div>
                </div>
              </div>
            ) : null}
          </div>

          <div className={s.card} data-testid="blind-checks-card">
            <div className={s.cardHead}>
              <div>
                <h2 className={s.cardTitle}>
                  {tr('宿主盲测集（BlindCheckRef）', 'Host Blind Checks (BlindCheckRef)')}
                  <span className={cx(s.tag, sandboxCertified ? s.tagOk : s.tagWarn)}>
                    {sandboxCertified
                      ? tr('沙箱已认证', 'Sandbox certified')
                      : tr('前置沙箱未认证', 'Sandbox not certified')}
                  </span>
                </h2>
                <p className={s.cardDesc}>
                  {tr(
                    '盲测脚本与输入保存在仓库外的宿主受控目录，仓库内仅记录 id 与 contentHash。',
                    'Blind check scripts and inputs live in a host-controlled directory outside the repo; the repo only stores id and contentHash.',
                  )}
                </p>
              </div>
              <span className={s.statusText}>
                {tr('生产环境未启用宿主盲测', 'Host blind checks are disabled in production')}
              </span>
            </div>

            {!sandboxCertified && (
              <p className={cx(s.notice, s.noticeWarn)} data-testid="blind-checks-prereq">
                {tr(
                  '前置项未满足：项目中存在尚未通过文件系统沙箱认证的开发者 harness（需在 work/p0 隔离仓库实测验证拒绝读取状态目录与宿主盲测目录），当前禁止开启宿主盲测。',
                  'Prerequisite unmet: one or more developer harnesses are not yet certified for filesystem sandboxing (must pass live work/p0 isolation checks denying reads of state and blind-check directories). Host blind checks remain disabled.',
                )}
              </p>
            )}

            {blindCheckRefs.length > 0 ? (
              <ul className={s.diffList}>
                {blindCheckRefs.map((ref, idx) => (
                  <li key={ref.id ?? idx}>
                    <code className={s.code}>{ref.id ?? 'unknown'}</code> ·{' '}
                    <code className={s.code}>{(ref.contentHash ?? '').slice(0, 12) || '—'}</code>
                  </li>
                ))}
              </ul>
            ) : (
              <p className={s.statusText}>
                {tr(
                  '当前策略未引用宿主盲测集。',
                  'No host blind checks referenced by current policy.',
                )}
              </p>
            )}
          </div>
        </section>
      )}

      {/* Section 4: Target Branch & Git */}
      {section === 'git' && (
        <section
          className={s.section}
          role="tabpanel"
          id="settings-panel"
          aria-label={tr('目标分支与 Git', 'Target Branch & Git')}
        >
          <ErrorLine text={gitError} />

          <div className={s.card}>
            <div className={cx(s.item, s.itemFirst)}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>
                  {tr('合并目标分支', 'Merge Target Branch')}{' '}
                  <span className={s.highRisk}>{tr('高风险', 'High Risk')}</span>
                </div>
                <div className={s.itemMeta}>
                  {isEn ? (
                    <>
                      Current target branch:{' '}
                      <code className={s.code}>
                        {checksData?.targetBranch ?? project.targetBranch ?? 'Not set'}
                      </code>
                      . Cannot be changed while merge queue entries are in progress.
                    </>
                  ) : (
                    <>
                      当前目标分支：
                      <code className={s.code}>
                        {checksData?.targetBranch ?? project.targetBranch ?? '未设置'}
                      </code>
                      。合并队列存在进行中条目时不可修改。
                    </>
                  )}
                </div>
              </div>
              <div className={s.actions}>
                <input
                  type="text"
                  className={s.input}
                  aria-label={tr('合并目标分支', 'Merge target branch')}
                  value={branchInput}
                  onChange={(e) => setBranchInput(e.target.value)}
                  placeholder="main"
                />
                <button
                  type="button"
                  className={b.primaryCompact}
                  disabled={gitBusy}
                  onClick={() => void handleSetBranch()}
                >
                  {tr('更新目标分支', 'Update Target Branch')}
                </button>
              </div>
            </div>

            <div className={s.item}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>
                  {tr('允许同源审查', 'Allow Same-Source Review')}{' '}
                  <span className={s.highRisk}>{tr('高风险', 'High Risk')}</span>
                </div>
                <div className={s.itemMeta}>
                  {tr(
                    '关闭时，缺少独立审查者会暂停任务。开启后，同源审查记为偏差，不计入独立审查。',
                    'When off, tasks pause if no independent reviewer is available. Same-source reviews count as deviations and are excluded from independence metrics.',
                  )}
                </div>
              </div>
              <button
                type="button"
                className={b.secondaryCompact}
                disabled={gitBusy}
                onClick={() => {
                  if (sameSource?.allowed) {
                    void handleSetSameSource(false);
                  } else {
                    setSameSourceConfirm(true);
                  }
                }}
              >
                {sameSource?.allowed
                  ? tr('已开启 · 点击关闭', 'Enabled · Click to disable')
                  : tr('已关闭 · 点击开启', 'Disabled · Click to enable')}
              </button>
            </div>

            {sameSourceConfirm && (
              <div className={s.confirmBox}>
                <div>
                  {tr(
                    '开启项目级同源审查后，同工具新会话的审查会在汇报卡标注「同源审查」并计为偏差。',
                    'Once enabled, fresh-session reviews using the same tool will be labeled "Same-source review" on the report card and recorded as a deviation.',
                  )}
                </div>
                <div className={s.actions}>
                  <button
                    type="button"
                    className={b.dangerCompact}
                    disabled={gitBusy}
                    onClick={() => void handleSetSameSource(true)}
                  >
                    {tr('确认开启同源审查', 'Confirm Enable Same-Source Review')}
                  </button>
                  <button
                    type="button"
                    className={b.secondaryCompact}
                    onClick={() => setSameSourceConfirm(false)}
                  >
                    {tr('取消', 'Cancel')}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className={s.card}>
            <div className={cx(s.item, s.itemFirst)}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>{tr('提交签名状态', 'Commit Signing Status')}</div>
                <div className={s.itemMeta}>
                  {tr(
                    '使用你本机的 Git 签名配置（gpg-agent / ssh-agent）静默签名，Baton 不读取私钥或口令。',
                    'Signs silently using your local Git signing setup (gpg-agent / ssh-agent); Baton never reads private keys or passphrases.',
                  )}
                </div>
              </div>
              <div className={s.actions}>
                {gitSetup?.signing?.hasSigningKey ? (
                  <span className={cx(s.tag, s.tagOk)}>
                    {tr(
                      `已配置签名密钥（${gitSetup.signing.format}）`,
                      `Signing key configured (${gitSetup.signing.format})`,
                    )}
                  </span>
                ) : (
                  <span className={cx(s.tag, s.tagWarn)}>
                    {tr('未配置签名密钥', 'No signing key configured')}
                  </span>
                )}
                {gitSetup && (
                  <button
                    type="button"
                    className={b.secondaryCompact}
                    disabled={gitBusy}
                    onClick={() =>
                      void handleUpdateGitSettings({ requireSigning: !requireSigning })
                    }
                  >
                    {requireSigning
                      ? tr('要求签名：已开启', 'Require signing: On')
                      : tr('要求签名：已关闭', 'Require signing: Off')}
                  </button>
                )}
              </div>
            </div>

            <div className={s.item}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>
                  {tr('合并后推送与 pre-push 钩子', 'Post-Merge Push & pre-push Hooks')}
                  {gitSetup?.prePush && (
                    <span className={cx(s.tag, s.tagWarn)}>
                      {tr('已检测到 pre-push 钩子', 'pre-push hook detected')}
                    </span>
                  )}
                </div>
                <div className={s.itemMeta}>
                  {tr(
                    '仅快进推送、绝不强制推送，使用你的本机 Git 凭据。',
                    'Fast-forward push only, never force-push, using your local Git credentials.',
                  )}
                  {gitSetup?.remote
                    ? tr(` 默认远端：${gitSetup.remote}`, ` Default remote: ${gitSetup.remote}`)
                    : ''}
                </div>
              </div>
              {gitSetup && (
                <button
                  type="button"
                  className={b.secondaryCompact}
                  disabled={gitBusy}
                  onClick={() => void handleUpdateGitSettings({ pushAfterMerge: !pushAfterMerge })}
                >
                  {pushAfterMerge
                    ? tr('合并后自动推送：已开启', 'Auto-push after merge: On')
                    : tr('合并后自动推送：已关闭', 'Auto-push after merge: Off')}
                </button>
              )}
            </div>
            <p className={cx(s.notice, s.noticeWarn)}>
              {tr(
                PRE_PUSH_NOTICE,
                'If the repository configures a pre-push hook, pushing runs outside the offline sandbox with your user permissions, network, and Git credentials (MVP boundary)',
              )}
            </p>

            <div className={s.item}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>{tr('提交规则文件', 'Commit Rule Files')}</div>
                <div className={s.itemMeta}>
                  {isEn ? (
                    <>
                      Squash commit messages follow repository{' '}
                      <code className={s.code}>AGENTS.md</code>,{' '}
                      <code className={s.code}>CONTRIBUTING.md</code>, and{' '}
                      <code className={s.code}>commitlint</code> configs when present.
                    </>
                  ) : (
                    <>
                      生成压缩提交说明时优先遵循仓库内的 <code className={s.code}>AGENTS.md</code>、
                      <code className={s.code}>CONTRIBUTING.md</code> 与{' '}
                      <code className={s.code}>commitlint</code> 配置。
                    </>
                  )}
                </div>
                {projectRules.length > 0 && (
                  <div className={s.pillList} data-testid="project-rules-list">
                    {projectRules.map((rule) => (
                      <code key={rule.path} className={s.code}>
                        {rule.path}
                      </code>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className={s.card}>
            <div className={cx(s.item, s.itemFirst)}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>
                  {tr('移除项目', 'Remove Project')}{' '}
                  <span className={s.highRisk}>{tr('高风险', 'High Risk')}</span>
                </div>
                <div className={s.itemMeta}>
                  {tr(
                    '从 Baton 中移除该项目及其本地控制面数据；原 Git 仓库文件、分支与提交不会被删除。',
                    'Removes this project and its local control-plane data from Baton; original Git repository files, branches, and commits are untouched.',
                  )}
                </div>
              </div>
              <button
                type="button"
                className={cx(b.dangerText, b.compact)}
                disabled={gitBusy}
                onClick={() => void handlePreviewRemove()}
              >
                {tr('移除项目', 'Remove Project')}
              </button>
            </div>

            {removePreview && (
              <div className={s.confirmBox} data-testid="project-remove-confirm">
                <div>
                  <strong>
                    {tr(
                      `确认移除项目「${removePreview.projectName}」？`,
                      `Confirm removing project "${removePreview.projectName}"?`,
                    )}
                  </strong>
                </div>
                {(removePreview.nonTerminalTasks > 0 || removePreview.activeMergeEntries > 0) && (
                  <p className={cx(s.notice, s.noticeDanger)}>
                    {tr(
                      `项目当前存在 ${removePreview.nonTerminalTasks} 个未结束任务、${removePreview.activeMergeEntries} 个活动合并队列条目，请先处理后再移除。`,
                      `This project has ${removePreview.nonTerminalTasks} unfinished tasks and ${removePreview.activeMergeEntries} active merge queue entries; resolve them before removing.`,
                    )}
                  </p>
                )}
                <div>{removePreview.repoUntouchedNotice}</div>
                <div>
                  {removePreview.retentionNotice.text ??
                    formatRetentionNotice(
                      removePreview.retentionNotice.backupDays,
                      undefined,
                      locale,
                    )}
                </div>
                {(removePreview.worktrees.length > 0 || removePreview.branches.length > 0) && (
                  <div className={s.itemMeta}>
                    {tr(
                      `将保留已有 worktree ${removePreview.worktrees.length} 个、分支 ${removePreview.branches.length} 个。`,
                      `Will preserve ${removePreview.worktrees.length} existing worktree(s) and ${removePreview.branches.length} branch(es).`,
                    )}
                  </div>
                )}
                <div className={s.actions}>
                  <button
                    type="button"
                    className={b.dangerCompact}
                    disabled={
                      gitBusy ||
                      removePreview.nonTerminalTasks > 0 ||
                      removePreview.activeMergeEntries > 0
                    }
                    onClick={() => void handleConfirmRemove()}
                  >
                    {tr('确认移除项目', 'Confirm Remove Project')}
                  </button>
                  <button
                    type="button"
                    className={b.secondaryCompact}
                    disabled={gitBusy}
                    onClick={() => setRemovePreview(null)}
                  >
                    {tr('取消', 'Cancel')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Section 5: Global Settings */}
      {section === 'global' && (
        <section
          className={s.section}
          role="tabpanel"
          id="settings-panel"
          aria-label={tr('全局设置', 'Global Settings')}
        >
          <ErrorLine text={globalError} />

          <div className={s.card} data-testid="language-settings-card">
            <div className={cx(s.item, s.itemFirst)}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>
                  {tr('界面语言 / Language', 'Language / 界面语言')}
                </div>
              </div>
              <div
                className={s.actions}
                role="group"
                aria-label={tr('界面语言', 'Display language')}
              >
                {LOCALE_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    aria-pressed={locale === opt.value}
                    className={locale === opt.value ? b.primaryCompact : b.secondaryCompact}
                    onClick={() => {
                      setLocale(opt.value);
                      notify(
                        opt.value === 'en' ? 'Language switched to English' : '已切换为简体中文',
                      );
                    }}
                  >
                    {opt.nativeLabel}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className={s.card}>
            <div className={s.cardHead}>
              <div>
                <h2 className={s.cardTitle}>{tr('通知矩阵', 'Notification Matrix')}</h2>
              </div>
            </div>

            <table
              className={s.matrix}
              aria-label={tr('通知规则矩阵', 'Notification rules matrix')}
            >
              <thead>
                <tr>
                  <th>{tr('事件类别', 'Event Category')}</th>
                  {NOTIFICATION_CHANNELS.map((ch) => (
                    <th key={ch.id}>{isEn ? ch.labelEn : ch.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {NOTIFICATION_CATEGORIES.map((cat) => (
                  <tr key={cat.id}>
                    <td>
                      <div className={s.itemTitle}>{isEn ? cat.labelEn : cat.label}</div>
                    </td>
                    {NOTIFICATION_CHANNELS.map((ch) => {
                      const locked = cat.id === 'needs_you' && ch.id === 'in_app';
                      const checked = locked ? true : Boolean(rules[cat.id]?.[ch.id]);
                      return (
                        <td key={ch.id}>
                          <input
                            type="checkbox"
                            aria-label={`${isEn ? cat.labelEn : cat.label} · ${isEn ? ch.labelEn : ch.label}`}
                            checked={checked}
                            disabled={locked}
                            aria-description={locked ? tr('始终开启', 'Always on') : undefined}
                            onChange={(e) =>
                              void handleToggleNotification(cat.id, ch.id, e.target.checked)
                            }
                          />
                          {locked && (
                            <span className={s.locked}>{tr('始终开启', 'Always on')}</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className={s.card}>
            <div className={s.cardHead}>
              <div>
                <h2 className={s.cardTitle}>
                  {tr('保留期限与删除边界', 'Retention & Deletion Boundaries')}
                </h2>
                <p className={s.cardDesc}>
                  {tr(
                    '自动清理不涉及仓库文件、Agent 会话和外部备份。',
                    'Auto-cleanup leaves repository files, agent histories and external backups intact.',
                  )}
                </p>
              </div>
            </div>

            {retentionError ? (
              <ErrorLine text={retentionError} />
            ) : !retentionDays ? (
              <p role="status">{tr('正在读取保留期限…', 'Loading retention periods…')}</p>
            ) : (
              <>
                <div className={cx(s.item, s.itemFirst)}>
                  <div className={s.itemInfo}>
                    <div className={s.itemTitle}>{tr('对话记录', 'Conversations')}</div>
                  </div>
                  <select
                    className={f.control}
                    aria-label={tr('对话记录保留天数', 'Conversation retention days')}
                    disabled={savingRetention}
                    value={retentionDays.conversation ?? 'never'}
                    onChange={(e) => void handleRetentionChange('conversation', e.target.value)}
                  >
                    {retentionOptions(retentionDays.conversation, [30, 90, 180, 365])}
                  </select>
                </div>

                <div className={s.item}>
                  <div className={s.itemInfo}>
                    <div className={s.itemTitle}>{tr('运行日志', 'Run Logs')}</div>
                  </div>
                  <select
                    className={f.control}
                    aria-label={tr('运行日志保留天数', 'Run log retention days')}
                    disabled={savingRetention}
                    value={retentionDays.log ?? 'never'}
                    onChange={(e) => void handleRetentionChange('log', e.target.value)}
                  >
                    {retentionOptions(retentionDays.log, [7, 30, 90])}
                  </select>
                </div>

                <div className={s.item}>
                  <div className={s.itemInfo}>
                    <div className={s.itemTitle}>{tr('任务证据', 'Task Evidence')}</div>
                    <div className={s.itemMeta}>
                      {tr(
                        '过期清除的证据不能用于新门禁',
                        'Purged evidence cannot be used for new gate checks.',
                      )}
                    </div>
                  </div>
                  <select
                    className={f.control}
                    aria-label={tr('任务证据保留天数', 'Task evidence retention days')}
                    disabled={savingRetention}
                    value={retentionDays.evidence ?? 'never'}
                    onChange={(e) => void handleRetentionChange('evidence', e.target.value)}
                  >
                    {retentionOptions(retentionDays.evidence, [90, 180, 365])}
                  </select>
                </div>

                <div className={s.item}>
                  <div className={s.itemInfo}>
                    <div className={s.itemTitle}>{tr('知识条目', 'Knowledge Entries')}</div>
                    <div className={s.itemMeta}>
                      {tr(
                        '依赖或有效期变化可使条目失效',
                        'Entries can expire when dependencies or validity change.',
                      )}
                    </div>
                  </div>
                  <span className={s.tag}>
                    {retentionDays.knowledge === null
                      ? tr('不过期', 'Never expires')
                      : tr(`${retentionDays.knowledge} 天`, `${retentionDays.knowledge} days`)}
                  </span>
                </div>

                <div className={s.item}>
                  <div className={s.itemInfo}>
                    <div className={s.itemTitle}>{tr('数据库备份', 'Database Backups')}</div>
                  </div>
                  <select
                    className={f.control}
                    aria-label={tr('数据库备份保留天数', 'Database backup retention days')}
                    disabled={savingRetention}
                    value={retentionDays.backup ?? 'never'}
                    onChange={(e) => void handleRetentionChange('backup', e.target.value)}
                  >
                    {retentionOptions(retentionDays.backup, [7, 30, 90])}
                  </select>
                </div>

                <p className={s.notice} data-testid="retention-notice">
                  {formatRetentionNotice(retentionDays.backup, undefined, locale)}
                </p>
              </>
            )}
          </div>

          <div className={s.card}>
            <div className={cx(s.item, s.itemFirst)}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>
                  {tr('本机身份与会话', 'Local Identity & Session')}{' '}
                  <span className={s.highRisk}>{tr('高风险', 'High Risk')}</span>
                </div>
                <div className={s.itemMeta}>
                  {isEn ? (
                    <>
                      Current identity: <code className={s.code}>{identity.id}</code> (role:{' '}
                      {identity.role} · channel: {identity.via})
                    </>
                  ) : (
                    <>
                      当前身份：<code className={s.code}>{identity.id}</code>（角色：{identity.role}{' '}
                      · 渠道：{identity.via}）
                    </>
                  )}
                </div>
              </div>
              <div className={s.actions}>
                <button
                  type="button"
                  className={b.secondaryCompact}
                  disabled={globalBusy}
                  onClick={() => setCredResetConfirm(true)}
                >
                  {tr('重置本地凭据', 'Reset Local Credentials')}
                </button>
                <button
                  type="button"
                  className={cx(b.dangerText, b.compact)}
                  disabled={globalBusy}
                  onClick={() => void handleLogout()}
                >
                  {tr('退出工作台', 'Sign Out')}
                </button>
              </div>
            </div>

            {credResetConfirm && (
              <div className={s.confirmBox} data-testid="credential-reset-confirm">
                <div>
                  <strong>
                    {tr('确认重置本地访问凭据？', 'Confirm resetting local access credentials?')}
                  </strong>
                </div>
                <div>
                  {tr(
                    '重置后将生成新的 256-bit 访问令牌，当前所有浏览器会话与未兑换的一次性登录链接会立即失效。',
                    'A new 256-bit access token will be generated; all current browser sessions and unused one-time login links will be invalidated immediately.',
                  )}
                </div>
                <div className={s.actions}>
                  <button
                    type="button"
                    className={b.dangerCompact}
                    disabled={globalBusy}
                    onClick={() => void handleCredentialReset()}
                  >
                    {tr('确认重置凭据', 'Confirm Reset')}
                  </button>
                  <button
                    type="button"
                    className={b.secondaryCompact}
                    disabled={globalBusy}
                    onClick={() => setCredResetConfirm(false)}
                  >
                    {tr('取消', 'Cancel')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      )}
    </div>
  );
}

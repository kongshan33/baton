import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, logout } from '../api';
import { cx } from '../cx';
import type { AgentView, IdentityView, PolicyStatusView, ProjectView } from '../types';
import { ErrorLine, ResultLine } from './Message';
import s from './SettingsView.module.css';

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
  duration_ms?: number | null;
  actions?: string[];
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
  openProposal: OpenCheckProposalView | null;
  trials: CheckTrialView[];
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
export type NotificationChannel = 'in_app' | 'desktop' | 'telegram';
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
  days?: Partial<RetentionDaysMap>;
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

const SECTIONS: { id: SettingsSection; label: string }[] = [
  { id: 'checks', label: '检查与提议' },
  { id: 'deps', label: '依赖缓存' },
  { id: 'policy', label: '策略与盲测' },
  { id: 'git', label: '目标分支与 Git' },
  { id: 'global', label: '全局设置' },
];

const USE_LABEL: Record<string, string> = {
  build: '构建',
  typecheck: '类型检查',
  lint: '静态检查',
  test: '测试',
};

const SOURCE_LABEL: Record<string, string> = {
  package_json: '来自 package.json',
  pyproject: '来自 pyproject.toml',
  stack_default: '技术栈默认',
  user: '手动添加',
};

const DEP_STATE_LABEL: Record<string, string> = {
  ready: '已就绪',
  proposed: '待构建',
  building: '构建中',
  failed: '构建失败',
};

const DEFAULT_NOTIFICATION_RULES: NotificationRuleMatrix = {
  needs_you: { in_app: true, desktop: true, telegram: true },
  completed: { in_app: true, desktop: false, telegram: false },
  failed: { in_app: true, desktop: true, telegram: true },
  info: { in_app: true, desktop: false, telegram: false },
};

const NOTIFICATION_CATEGORIES: { id: NotificationCategory; label: string; desc: string }[] = [
  { id: 'needs_you', label: '需要你', desc: '等待人工裁决、答复或签收' },
  { id: 'completed', label: '已完成', desc: '任务完成或合并成功' },
  { id: 'failed', label: '失败', desc: '任务、合并或推送失败' },
  { id: 'info', label: '信息', desc: '常规状态与提示' },
];

const NOTIFICATION_CHANNELS: { id: NotificationChannel; label: string }[] = [
  { id: 'in_app', label: '应用内' },
  { id: 'desktop', label: '桌面通知' },
  { id: 'telegram', label: 'Telegram' },
];

const DEFAULT_RETENTION: RetentionDaysMap = {
  conversation: 90,
  log: 30,
  evidence: 180,
  knowledge: null,
  backup: 30,
};

const AST_RULE_LABELS: { key: string; label: string }[] = [
  { key: 'blockSuppressions', label: '拦截抑制注释（@ts-ignore / eslint-disable）' },
  { key: 'blockEmptyCatch', label: '拦截空 catch 块' },
  { key: 'blockSecurityDowngrade', label: '拦截安全降级（CORS * / 禁用 TLS）' },
  { key: 'warnMockInSrc', label: '生产目录硬编码 Mock / TODO 告警' },
  { key: 'reportNewCapabilities', label: '报告新增敏感能力调用' },
];

export function formatRetentionNotice(backupDays: number | null, deletedAt = Date.now()): string {
  if (backupDays === null) {
    return '已删除内容会保存在现有备份中（当前备份保留期限为不自动清除）';
  }
  const expectedClearDate = new Date(deletedAt + backupDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
  return `已删除内容最长会在备份中保留 ${backupDays} 天，到期后随备份清除（预计清除日期 ${expectedClearDate}）`;
}

function makeKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : '操作失败';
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
  const [section, setSection] = useState<SettingsSection>(initialSection);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  // --- Checks state ---
  const [checksData, setChecksData] = useState<ChecksGetResponse | null>(null);
  const [checksLoading, setChecksLoading] = useState(false);
  const [checksError, setChecksError] = useState<string | null>(null);
  const [checksNotice, setChecksNotice] = useState<string | null>(null);
  const [checksBusy, setChecksBusy] = useState(false);
  const [selections, setSelections] = useState<Record<string, DraftSelection>>({});

  // --- Deps state ---
  const [depsData, setDepsData] = useState<DepsGetResponse | null>(null);
  const [depsLoading, setDepsLoading] = useState(false);
  const [depsError, setDepsError] = useState<string | null>(null);
  const [depsNotice, setDepsNotice] = useState<string | null>(null);
  const [depsBusy, setDepsBusy] = useState(false);
  const [scriptsConfirmOpen, setScriptsConfirmOpen] = useState(false);
  const [scriptsAudited, setScriptsAudited] = useState(false);

  // --- Policy & Blind Checks state ---
  const [policyData, setPolicyData] = useState<PolicyStatusView | null>(null);
  const [policyLoading, setPolicyLoading] = useState(false);
  const [policyError, setPolicyError] = useState<string | null>(null);
  const [policyNotice, setPolicyNotice] = useState<string | null>(null);
  const [policyBusy, setPolicyBusy] = useState(false);
  const [agents, setAgents] = useState<AgentView[]>([]);

  // --- Target Branch & Git state ---
  const [branchInput, setBranchInput] = useState(project.targetBranch ?? '');
  const [gitError, setGitError] = useState<string | null>(null);
  const [gitNotice, setGitNotice] = useState<string | null>(null);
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
  const [globalNotice, setGlobalNotice] = useState<string | null>(null);
  const [globalBusy, setGlobalBusy] = useState(false);
  const [retentionDays, setRetentionDays] = useState<RetentionDaysMap>(DEFAULT_RETENTION);
  const [credResetConfirm, setCredResetConfirm] = useState(false);

  const loadChecks = useCallback(async () => {
    setChecksLoading(true);
    setChecksError(null);
    try {
      const res = await api<ChecksGetResponse>('checks_get', { projectId: project.id });
      setChecksData(res);
      if (res.targetBranch) setBranchInput(res.targetBranch);
      const nextSel: Record<string, DraftSelection> = {};
      const byKey = new Map(res.items.map((i) => [i.key, i]));
      const list = res.openProposal?.detection.candidates ?? res.items;
      for (const item of list) {
        const existing = byKey.get(item.key);
        nextSel[item.key] = {
          required: existing ? existing.required : true,
          knownFailure: Boolean(existing?.knownFailures?.length),
        };
      }
      setSelections(nextSel);
    } catch (e) {
      setChecksError(errorText(e));
    } finally {
      setChecksLoading(false);
    }
  }, [project.id]);

  const loadDeps = useCallback(async () => {
    setDepsLoading(true);
    setDepsError(null);
    try {
      const res = await api<DepsGetResponse>('deps_get', { projectId: project.id });
      setDepsData(res);
    } catch (e) {
      setDepsError(errorText(e));
    } finally {
      setDepsLoading(false);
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
    setGitError(null);
    const [checksRes, reviewRes, wizardRes, knowledgeRes] = await Promise.allSettled([
      api<ChecksGetResponse>('checks_get', { projectId: project.id }),
      api<ReviewSettingsView>('review_settings_get', { projectId: project.id }),
      api<WizardGitSetupView>('wizard_get', { projectId: project.id }).catch(() => null),
      api<{ rules?: ProjectRuleItem[] }>('wizard_knowledge_options', {
        projectId: project.id,
      }).catch(() => null),
    ]);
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
    try {
      const ret = await api<RetentionResponse>('retention_get', {});
      if (ret?.days) {
        setRetentionDays((prev) => ({ ...prev, ...ret.days }));
      }
    } catch {
      // Optional RPC: fall back to defaults gracefully when unavailable.
    }
  }, []);

  useEffect(() => {
    if (section === 'checks') void loadChecks();
    else if (section === 'deps') void loadDeps();
    else if (section === 'policy') void loadPolicy();
    else if (section === 'git') void loadGit();
    else if (section === 'global') void loadGlobal();
  }, [section, loadChecks, loadDeps, loadPolicy, loadGit, loadGlobal]);

  // --- Checks helpers & handlers ---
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
      if (!map.has(t.item_key)) map.set(t.item_key, t);
    }
    return map;
  }, [checksData]);

  const confirmIssues: string[] = [];
  for (const item of displayCandidates) {
    const trial = trialByKey.get(item.key);
    const selection = selections[item.key];
    if (!trial) {
      confirmIssues.push(`${item.command} 尚无试跑结果，请先完成试跑。`);
    } else if (selection?.required !== false && !trial.actions?.includes('enable')) {
      if (trial.actions?.includes('known_failure')) {
        if (!selection?.knownFailure)
          confirmIssues.push(`${item.command} 存在基线失败，请选择如何处理。`);
      } else {
        confirmIssues.push(
          `${item.command} 当前无法设为必需，请修复后重新试跑，或取消「设为必需」。`,
        );
      }
    }
  }
  if (
    displayCandidates.length &&
    displayCandidates.every((c) => selections[c.key]?.required === false)
  )
    confirmIssues.push('请至少选择一项符合条件的必需检查。');

  const hasNoTestWarning = useMemo(() => {
    if (!checksData) return false;
    if (checksData.openProposal?.detection.warnings?.includes('no_test_check')) return true;
    const list = displayCandidates;
    return list.length > 0 && !list.some((c) => c.use === 'test');
  }, [checksData, displayCandidates]);

  async function handleDetectChecks() {
    setChecksBusy(true);
    setChecksError(null);
    setChecksNotice(null);
    try {
      await api('checks_detect', { projectId: project.id });
      setChecksNotice('已完成重新探测');
      await loadChecks();
      onChanged?.();
    } catch (e) {
      setChecksError(errorText(e));
    } finally {
      setChecksBusy(false);
    }
  }

  async function handleTrialChecks() {
    if (!displayCandidates.length) return;
    setChecksBusy(true);
    setChecksError(null);
    setChecksNotice(null);
    try {
      const items = displayCandidates.map((c) => ({ key: c.key }));
      await api('checks_trial', { projectId: project.id, items });
      setChecksNotice('已启动试跑检查，完成后可刷新试跑结果。');
      await loadChecks();
      onChanged?.();
    } catch (e) {
      setChecksError(errorText(e));
    } finally {
      setChecksBusy(false);
    }
  }

  async function handleConfirmChecks() {
    if (!checksData || confirmIssues.length) return;
    setChecksBusy(true);
    setChecksError(null);
    setChecksNotice(null);
    try {
      const baseVersion = checksData.currentVersion ?? 0;
      const items = displayCandidates.map((c) => {
        const sel = selections[c.key] ?? { required: true, knownFailure: false };
        return {
          key: c.key,
          required: sel.required,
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
      setChecksNotice('已确认检查集合');
      await loadChecks();
      onChanged?.();
    } catch (e) {
      setChecksError(
        errorText(e) === 'trial_not_eligible'
          ? '最新试跑结果不满足必需检查条件，请重新查看试跑结果并处理未通过的检查。'
          : errorText(e),
      );
    } finally {
      setChecksBusy(false);
    }
  }

  async function handleDismissProposal() {
    if (!checksData?.openProposal) return;
    setChecksBusy(true);
    setChecksError(null);
    setChecksNotice(null);
    try {
      await api('checks_proposal_dismiss', {
        projectId: project.id,
        proposalId: checksData.openProposal.id,
      });
      setChecksNotice('已忽略检查更新提议');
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
    setDepsNotice(null);
    try {
      await api('deps_cache_build', {
        projectId: project.id,
        ecosystem: eco,
        ...(hash ? { lockfileHash: hash } : {}),
        idempotencyKey: makeKey('deps-build'),
      });
      setDepsNotice(`已启动 ${eco} 依赖缓存构建`);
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
    setDepsNotice(null);
    try {
      await api('deps_scripts_set', { projectId: project.id, allowed });
      setScriptsConfirmOpen(false);
      setScriptsAudited(false);
      setDepsNotice(allowed ? '已开启依赖安装脚本（高风险）' : '已关闭依赖安装脚本');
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
    setPolicyNotice(null);
    try {
      await api('policy_trust', {
        projectId: project.id,
        policyHash: policyData.currentHash,
      });
      setPolicyNotice('已信任并应用当前策略');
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
      setGitError('请输入目标分支名称');
      return;
    }
    setGitBusy(true);
    setGitError(null);
    setGitNotice(null);
    try {
      await api('target_branch_set', { projectId: project.id, branch: trimmed });
      setGitNotice(`目标分支已更新为 ${trimmed}`);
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
    setGitNotice(null);
    try {
      await api('review_settings_set', {
        scope: 'project',
        scopeId: project.id,
        allowed,
      });
      setSameSourceConfirm(false);
      setGitNotice(allowed ? '已开启项目级同源审查' : '已关闭项目级同源审查');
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
    setGitNotice(null);
    try {
      const updated = await api<{ requireSigning?: boolean; pushAfterMerge?: boolean }>(
        'git_settings_set',
        { projectId: project.id, ...patch },
      );
      if (typeof updated?.requireSigning === 'boolean') setRequireSigning(updated.requireSigning);
      else if (patch.requireSigning !== undefined) setRequireSigning(patch.requireSigning);
      if (typeof updated?.pushAfterMerge === 'boolean') setPushAfterMerge(updated.pushAfterMerge);
      else if (patch.pushAfterMerge !== undefined) setPushAfterMerge(patch.pushAfterMerge);
      setGitNotice('Git 交付设置已更新');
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
    setGitNotice(null);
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
    setGitNotice(null);
    try {
      await api('project_remove', {
        projectId: project.id,
        previewDigest: removePreview.previewDigest,
        idempotencyKey: makeKey('project-remove'),
      });
      setRemovePreview(null);
      setGitNotice('已移除项目');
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
    setGlobalNotice(null);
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
      setGlobalNotice('通知规则已保存');
    } catch (e) {
      setRules(prev);
      setGlobalError(errorText(e));
    }
  }

  async function handleRetentionChange(category: RetentionCategory, value: string) {
    const days = value === 'never' ? null : Number(value);
    setGlobalError(null);
    setGlobalNotice(null);
    const prev = retentionDays;
    setRetentionDays({ ...retentionDays, [category]: days });
    try {
      await api('retention_set', { category, days });
      setGlobalNotice('保留期限已更新');
    } catch (e) {
      setRetentionDays(prev);
      setGlobalError(errorText(e));
    }
  }

  async function handleLogout() {
    setGlobalBusy(true);
    setGlobalError(null);
    setGlobalNotice(null);
    try {
      await logout();
      setGlobalNotice('已退出工作台');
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
    setGlobalNotice(null);
    try {
      const res = await api<{ id: string; generation: number; storage: string }>(
        'credential_reset',
        {},
      );
      setCredResetConfirm(false);
      setGlobalNotice(
        `本地访问凭据已重置（第 ${res?.generation ?? 1} 代），旧会话与未兑换链接已失效`,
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

  return (
    <div className={s.wrap} data-testid="settings-view">
      <div className={s.topBar}>
        <button type="button" className={s.back} onClick={onBack}>
          ← 返回
        </button>
      </div>

      <div className={s.header}>
        <h1 className={s.title}>设置 · {project.name}</h1>
        <p className={s.subtitle}>
          标 <span className={s.highRisk}>高风险</span> 的设置仅限指挥台或本机 CLI 修改
        </p>
      </div>

      <div className={s.tabs} role="tablist" aria-label="设置分组">
        {SECTIONS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={section === tab.id}
            className={cx(s.tab, section === tab.id && s.tabActive)}
            onClick={() => setSection(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Section 1: Checks & Proposals */}
      {section === 'checks' && (
        <section className={s.section} role="tabpanel" aria-label="检查与提议">
          <ErrorLine text={checksError} />
          {checksNotice && <ResultLine text={checksNotice} />}

          <div className={cx(s.card, checksData?.currentVersion === null && s.cardWarn)}>
            <div className={s.cardHead}>
              <div>
                <h2 className={s.cardTitle}>
                  必需检查集合
                  {checksData && checksData.currentVersion !== null ? (
                    <span className={cx(s.tag, s.tagOk)}>v{checksData.currentVersion}</span>
                  ) : (
                    <span className={cx(s.tag, s.tagWarn)}>未确认</span>
                  )}
                </h2>
                <p className={s.cardDesc}>
                  门禁检查以项目脚本为主、技术栈默认为辅，每条检查须经你确认后生效。
                </p>
              </div>
              <div className={s.actions}>
                <button
                  type="button"
                  className={cx(s.btn, s.btnLine)}
                  disabled={checksBusy || checksLoading}
                  onClick={() => void handleDetectChecks()}
                >
                  重新探测
                </button>
                <button
                  type="button"
                  className={cx(s.btn, s.btnLine)}
                  disabled={checksBusy || checksLoading || displayCandidates.length === 0}
                  onClick={() => void handleTrialChecks()}
                >
                  试跑检查
                </button>
                <button
                  type="button"
                  className={cx(s.btn, s.btnLine)}
                  disabled={checksBusy || checksLoading}
                  onClick={() => void loadChecks()}
                >
                  刷新试跑结果
                </button>
                <button
                  type="button"
                  className={s.btn}
                  disabled={
                    checksBusy ||
                    checksLoading ||
                    !displayCandidates.length ||
                    confirmIssues.length > 0
                  }
                  onClick={() => void handleConfirmChecks()}
                >
                  确认检查集合
                </button>
              </div>
            </div>

            {confirmIssues.map((issue, index) => (
              <p key={index} className={cx(s.notice, s.noticeWarn)}>
                {issue}
              </p>
            ))}

            {checksData?.currentVersion === null && (
              <p className={cx(s.notice, s.noticeWarn)}>
                当前尚未确认必需检查集合：确认检查集合前无法启动新任务。
              </p>
            )}

            <p className={cx(s.notice, s.noticeWarn)}>{CHECK_PRIVILEGE_NOTICE}</p>

            {hasNoTestWarning && (
              <p className={cx(s.notice, s.noticeWarn)}>{NO_TEST_CHECK_WARNING}</p>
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
                  <strong>存在待处理的检查更新提议</strong>（基于 v
                  {checksData.openProposal.baseVersion}，提交{' '}
                  <code className={s.code}>{checksData.openProposal.revision.slice(0, 7)}</code>）
                </div>
                <ul className={s.diffList}>
                  {checksData.openProposal.diff.added.map((a) => (
                    <li key={`add-${a.key}`}>
                      + 新增 <code className={s.code}>{a.command}</code>（
                      {USE_LABEL[a.use] ?? a.use}）
                    </li>
                  ))}
                  {checksData.openProposal.diff.removed.map((r) => (
                    <li key={`rm-${r.key}`}>
                      - 移除 <code className={s.code}>{r.command}</code>（
                      {USE_LABEL[r.use] ?? r.use}）
                    </li>
                  ))}
                  {checksData.openProposal.diff.changed.map((ch) => (
                    <li key={`ch-${ch.after.key}`}>
                      ~ 变更 <code className={s.code}>{ch.before.command}</code> →{' '}
                      <code className={s.code}>{ch.after.resolvedCommand}</code>
                    </li>
                  ))}
                  {checksData.openProposal.diff.added.length === 0 &&
                    checksData.openProposal.diff.removed.length === 0 &&
                    checksData.openProposal.diff.changed.length === 0 && (
                      <li>清单摘要已更新，候选命令与当前一致。</li>
                    )}
                </ul>
                <div className={s.actions}>
                  <button
                    type="button"
                    className={cx(s.btn, s.btnLine)}
                    disabled={checksBusy}
                    onClick={() => void handleDismissProposal()}
                  >
                    忽略提议
                  </button>
                </div>
              </div>
            )}

            {checksLoading && !checksData ? (
              <p className={s.statusText}>正在读取检查配置…</p>
            ) : displayCandidates.length === 0 ? (
              <p className={s.statusText}>暂未探测到候选检查项，点击「重新探测」扫描仓库清单。</p>
            ) : (
              displayCandidates.map((item) => {
                const trial = trialByKey.get(item.key);
                const sel = selections[item.key] ?? { required: true, knownFailure: false };
                const failureIds = trial ? parseFailureIds(trial.failure_ids_json) : [];
                const canKnownFailure = Boolean(trial?.actions?.includes('known_failure'));
                return (
                  <div key={item.key} className={s.checkRow} data-testid={`check-item-${item.key}`}>
                    <div className={s.checkRowHead}>
                      <div className={s.itemInfo}>
                        <div className={s.itemTitle}>
                          <span className={s.tag}>{USE_LABEL[item.use] ?? item.use}</span>
                          <code className={s.code}>{item.command}</code>
                        </div>
                        <span className={s.resolvedCmd}>→ {item.resolvedCommand}</span>
                        <div className={s.badges}>
                          <span className={s.tag}>{SOURCE_LABEL[item.source] ?? item.source}</span>
                          {sel.required ? (
                            <span className={cx(s.tag, s.tagOk)}>必需</span>
                          ) : (
                            <span className={s.tag}>非必需</span>
                          )}
                          {sel.knownFailure && (
                            <span className={cx(s.tag, s.tagWarn)}>记为已知失败</span>
                          )}
                          {trial && (
                            <span
                              className={cx(
                                s.tag,
                                trial.result === 'pass'
                                  ? s.tagOk
                                  : trial.result === 'baseline_fail'
                                    ? s.tagWarn
                                    : s.tagDanger,
                              )}
                            >
                              {trial.result === 'pass'
                                ? '试跑通过'
                                : trial.result === 'baseline_fail'
                                  ? `基线已有失败${failureIds.length ? `（${failureIds.length} 项）` : ''}`
                                  : trial.result === 'timeout'
                                    ? '试跑超时'
                                    : trial.result === 'infra'
                                      ? `环境故障${trial.infra_reason ? `：${trial.infra_reason}` : ''}`
                                      : '试跑中断'}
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
                        设为必需
                      </label>
                    </div>

                    {trial?.result === 'baseline_fail' && (
                      <div className={s.baselineBox} data-testid={`baseline-options-${item.key}`}>
                        <div>
                          目标分支基线存在失败
                          {failureIds.length > 0 ? `（例如 ${failureIds[0]}）` : ''}
                          ，请选择处理方式：
                        </div>
                        <div className={s.actions}>
                          <button
                            type="button"
                            className={s.btn}
                            disabled={!canKnownFailure}
                            onClick={() =>
                              setSelections((prev) => ({
                                ...prev,
                                [item.key]: {
                                  required: true,
                                  knownFailure: true,
                                  note: '已选择记为已知失败并加入，仅拦截新增失败',
                                },
                              }))
                            }
                          >
                            记为已知失败并加入
                          </button>
                          <button
                            type="button"
                            className={cx(s.btn, s.btnLine)}
                            onClick={() =>
                              setSelections((prev) => ({
                                ...prev,
                                [item.key]: {
                                  required: false,
                                  knownFailure: false,
                                  note: '已选择先修好，暂不加入必需门禁',
                                },
                              }))
                            }
                          >
                            先修好，暂不加入
                          </button>
                          <button
                            type="button"
                            className={cx(s.btn, s.btnLine)}
                            onClick={() =>
                              setSelections((prev) => ({
                                ...prev,
                                [item.key]: {
                                  required: false,
                                  knownFailure: false,
                                  note: '已设为非必需检查',
                                },
                              }))
                            }
                          >
                            暂不设为必需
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
        <section className={s.section} role="tabpanel" aria-label="依赖缓存">
          <ErrorLine text={depsError} />
          {depsNotice && <ResultLine text={depsNotice} />}

          <div className={s.card}>
            <div className={s.cardHead}>
              <div>
                <h2 className={s.cardTitle}>
                  依赖缓存 <span className={s.highRisk}>高风险</span>
                </h2>
                <p className={s.cardDesc}>
                  依赖缓存构建是唯一联网步骤；检查与试跑在断网沙箱内只读挂载该缓存。
                </p>
              </div>
              <button
                type="button"
                className={cx(s.btn, s.btnLine)}
                disabled={depsBusy || depsLoading}
                onClick={() => void loadDeps()}
              >
                刷新状态
              </button>
            </div>

            {depsLoading && !depsData ? (
              <p className={s.statusText}>正在读取依赖缓存状态…</p>
            ) : depsData ? (
              <>
                {depsData.error && (
                  <p className={cx(s.notice, s.noticeWarn)}>读取提示：{depsData.error}</p>
                )}

                {depsData.lockfiles.length === 0 && depsData.caches.length === 0 ? (
                  <p className={s.statusText}>目标分支未检测到 npm 或 uv lockfile。</p>
                ) : (
                  depsData.lockfiles.map((lf) => {
                    const cache = depsData.caches.find(
                      (c) => c.ecosystem === lf.ecosystem && c.lockfileHash === lf.hash,
                    );
                    const state = lf.state ?? cache?.state ?? null;
                    const isHighlighted =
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
                              {state ? (DEP_STATE_LABEL[state] ?? state) : '未构建'}
                            </span>
                          </div>
                          <div className={s.itemMeta}>
                            lockfile 哈希：<code className={s.code}>{lf.hash.slice(0, 12)}</code>
                            {cache?.failure ? ` · 失败原因：${cache.failure}` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          className={s.btn}
                          disabled={depsBusy || state === 'building'}
                          onClick={() => void handleBuildDeps(lf.ecosystem, lf.hash)}
                        >
                          {state === 'building' ? '构建中…' : '构建依赖缓存'}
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
                            {DEP_STATE_LABEL[c.state] ?? c.state}
                          </span>
                        </div>
                        <div className={s.itemMeta}>
                          触发来源：{c.trigger}
                          {c.failure ? ` · 失败原因：${c.failure}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        className={cx(s.btn, s.btnLine)}
                        disabled={depsBusy || c.state === 'building'}
                        onClick={() => void handleBuildDeps(c.ecosystem, c.lockfileHash)}
                      >
                        构建依赖缓存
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
                  允许依赖安装脚本 <span className={s.highRisk}>高风险</span>
                </div>
                <div className={s.itemMeta}>
                  默认关闭（npm 使用 <code className={s.code}>--ignore-scripts</code>，uv 使用{' '}
                  <code className={s.code}>--no-build</code>）。
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={Boolean(depsData?.allowDependencyScripts)}
                aria-label="允许依赖安装脚本"
                className={cx(s.btn, depsData?.allowDependencyScripts ? s.btnDanger : s.btnLine)}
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
                {depsData?.allowDependencyScripts ? '已开启 · 点击关闭' : '已关闭 · 点击开启'}
              </button>
            </div>

            <p className={cx(s.notice, s.noticeWarn)}>{DEPENDENCY_SCRIPTS_NOTICE}</p>

            {scriptsConfirmOpen && (
              <div className={s.confirmBox} data-testid="deps-scripts-confirm">
                <div>
                  <strong>确认开启依赖安装脚本？</strong>
                </div>
                <div>{DEPENDENCY_SCRIPTS_NOTICE}</div>
                <label className={s.checkboxLabel}>
                  <input
                    type="checkbox"
                    checked={scriptsAudited}
                    onChange={(e) => setScriptsAudited(e.target.checked)}
                  />
                  我已人工审计这个项目的依赖
                </label>
                <div className={s.actions}>
                  <button
                    type="button"
                    className={cx(s.btn, s.btnDanger)}
                    disabled={!scriptsAudited || depsBusy}
                    onClick={() => void handleSetScripts(true)}
                  >
                    确认开启（高风险）
                  </button>
                  <button
                    type="button"
                    className={cx(s.btn, s.btnLine)}
                    disabled={depsBusy}
                    onClick={() => {
                      setScriptsConfirmOpen(false);
                      setScriptsAudited(false);
                    }}
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Section 3: Project Policy & Blind Checks (Task 37.2) */}
      {section === 'policy' && (
        <section className={s.section} role="tabpanel" aria-label="策略与盲测">
          <ErrorLine text={policyError} />
          {policyNotice && <ResultLine text={policyNotice} />}

          <div className={s.card}>
            <div className={s.cardHead}>
              <div>
                <h2 className={s.cardTitle}>
                  项目策略（.baton/policy.json · 只读）
                  {policyData?.mismatch && (
                    <span className={cx(s.tag, s.tagWarn)}>base 策略有变更</span>
                  )}
                </h2>
                <p className={s.cardDesc}>
                  始终从合并目标分支{' '}
                  <code className={s.code}>
                    {policyData?.baseBranch ?? project.targetBranch ?? 'main'}
                  </code>{' '}
                  读取，绝不采用候选分支或未提交改动。
                </p>
              </div>
              {policyData?.mismatch && policyData.currentHash && (
                <button
                  type="button"
                  className={s.btn}
                  disabled={policyBusy}
                  onClick={() => void handleTrustPolicy()}
                >
                  信任并应用
                </button>
              )}
            </div>

            {policyLoading && !policyData ? (
              <p className={s.statusText}>正在读取项目策略…</p>
            ) : policyData ? (
              <div className={s.policyGrid}>
                {policyData.error && (
                  <p className={cx(s.notice, s.noticeDanger)}>策略解析异常：{policyData.error}</p>
                )}

                <div className={s.policyRow}>
                  <span className={s.policyLabel}>当前生效策略哈希</span>
                  <div>
                    <code className={s.code} data-testid="policy-active-hash">
                      {policyData.trustedHash ?? policyData.currentHash ?? '未配置'}
                    </code>
                    {policyData.baseCommit && (
                      <span className={s.itemMeta}>
                        {' '}
                        · base 提交{' '}
                        <code className={s.code}>{policyData.baseCommit.slice(0, 7)}</code>
                      </span>
                    )}
                  </div>
                </div>

                <div className={s.policyRow}>
                  <span className={s.policyLabel}>不可变评测路径（immutableEvalPaths）</span>
                  <div className={s.pillList}>
                    {immutableEvalPaths.length > 0 ? (
                      immutableEvalPaths.map((p) => (
                        <code key={p} className={s.code}>
                          {p}
                        </code>
                      ))
                    ) : (
                      <span className={s.statusText}>未配置</span>
                    )}
                  </div>
                </div>

                <div className={s.policyRow}>
                  <span className={s.policyLabel}>受保护路径（protectedPaths）</span>
                  <div className={s.pillList}>
                    {protectedPaths.length > 0 ? (
                      protectedPaths.map((p) => (
                        <code key={p} className={s.code}>
                          {p}
                        </code>
                      ))
                    ) : (
                      <span className={s.statusText}>未配置</span>
                    )}
                  </div>
                </div>

                <div className={s.policyRow}>
                  <span className={s.policyLabel}>先红验收测试路径（acceptanceTestPaths）</span>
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
                  <span className={s.policyLabel}>防作弊 AST 规则开关</span>
                  <div className={s.pillList}>
                    {AST_RULE_LABELS.map(({ key, label }) => {
                      const on = astRules ? astRules[key] !== false : true;
                      return (
                        <span key={key} className={cx(s.tag, on ? s.tagOk : s.tagWarn)}>
                          {label}：{on ? '开启' : '关闭'}
                        </span>
                      );
                    })}
                  </div>
                </div>

                <div className={s.policyRow}>
                  <span className={s.policyLabel}>新增依赖审批策略</span>
                  <div>
                    <span className={cx(s.tag, requireApprovalOnNewDeps ? s.tagOk : s.tagWarn)}>
                      {requireApprovalOnNewDeps ? '需人工审批（ESCALATE）' : '未启用审批'}
                    </span>
                  </div>
                </div>

                <div className={s.policyRow}>
                  <span className={s.policyLabel}>审查独立性下限</span>
                  <div>
                    <span className={cx(s.tag, s.tagOk)} data-testid="policy-independence">
                      {minReviewerIndependence}
                    </span>
                    <span className={s.itemMeta}>
                      （L1 同源新会话 / L2 异工具 / L3 异工具且异模型族）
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
                  宿主盲测集（BlindCheckRef）
                  <span className={cx(s.tag, sandboxCertified ? s.tagOk : s.tagWarn)}>
                    {sandboxCertified ? '沙箱已认证' : '前置沙箱未认证'}
                  </span>
                </h2>
                <p className={s.cardDesc}>
                  盲测脚本与输入保存在仓库外的宿主受控目录，仓库内仅记录 id 与 contentHash。
                </p>
              </div>
              <button
                type="button"
                className={s.btn}
                disabled={!sandboxCertified}
                aria-disabled={!sandboxCertified}
              >
                {sandboxCertified ? '管理宿主盲测集' : '开启宿主盲测（已禁用）'}
              </button>
            </div>

            {!sandboxCertified && (
              <p className={cx(s.notice, s.noticeWarn)} data-testid="blind-checks-prereq">
                前置项未满足：项目中存在尚未通过文件系统沙箱认证的开发者 harness（需在 work/p0
                隔离仓库实测验证拒绝读取状态目录与宿主盲测目录），当前禁止开启宿主盲测。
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
              <p className={s.statusText}>当前策略未引用宿主盲测集。</p>
            )}
          </div>
        </section>
      )}

      {/* Section 4: Target Branch & Git */}
      {section === 'git' && (
        <section className={s.section} role="tabpanel" aria-label="目标分支与 Git">
          <ErrorLine text={gitError} />
          {gitNotice && <ResultLine text={gitNotice} />}

          <div className={s.card}>
            <div className={cx(s.item, s.itemFirst)}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>
                  合并目标分支 <span className={s.highRisk}>高风险</span>
                </div>
                <div className={s.itemMeta}>
                  当前目标分支：
                  <code className={s.code}>
                    {checksData?.targetBranch ?? project.targetBranch ?? '未设置'}
                  </code>
                  。合并队列存在进行中条目时不可修改。
                </div>
              </div>
              <div className={s.actions}>
                <input
                  type="text"
                  className={s.input}
                  aria-label="合并目标分支"
                  value={branchInput}
                  onChange={(e) => setBranchInput(e.target.value)}
                  placeholder="main"
                />
                <button
                  type="button"
                  className={s.btn}
                  disabled={gitBusy}
                  onClick={() => void handleSetBranch()}
                >
                  更新目标分支
                </button>
              </div>
            </div>

            <div className={s.item}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>
                  允许同源审查 <span className={s.highRisk}>高风险</span>
                </div>
                <div className={s.itemMeta}>
                  默认关闭：缺少独立异构审查者时任务暂停等你决定；开启后同源审查会记为偏差，不计入独立审查指标。
                </div>
              </div>
              <button
                type="button"
                className={cx(s.btn, sameSource?.allowed ? s.btnDanger : s.btnLine)}
                disabled={gitBusy}
                onClick={() => {
                  if (sameSource?.allowed) {
                    void handleSetSameSource(false);
                  } else {
                    setSameSourceConfirm(true);
                  }
                }}
              >
                {sameSource?.allowed ? '已开启 · 点击关闭' : '已关闭 · 点击开启'}
              </button>
            </div>

            {sameSourceConfirm && (
              <div className={s.confirmBox}>
                <div>
                  开启项目级同源审查后，同工具新会话的审查会在汇报卡标注「同源审查」并计为偏差。
                </div>
                <div className={s.actions}>
                  <button
                    type="button"
                    className={cx(s.btn, s.btnDanger)}
                    disabled={gitBusy}
                    onClick={() => void handleSetSameSource(true)}
                  >
                    确认开启同源审查
                  </button>
                  <button
                    type="button"
                    className={cx(s.btn, s.btnLine)}
                    onClick={() => setSameSourceConfirm(false)}
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className={s.card}>
            <div className={cx(s.item, s.itemFirst)}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>提交签名状态</div>
                <div className={s.itemMeta}>
                  使用你本机的 Git 签名配置（gpg-agent / ssh-agent）静默签名，Baton
                  不读取私钥或口令。
                </div>
              </div>
              <div className={s.actions}>
                {gitSetup?.signing?.hasSigningKey ? (
                  <span className={cx(s.tag, s.tagOk)}>
                    已配置签名密钥（{gitSetup.signing.format}）
                  </span>
                ) : (
                  <span className={cx(s.tag, s.tagWarn)}>未配置签名密钥</span>
                )}
                {gitSetup && (
                  <button
                    type="button"
                    className={cx(s.btn, s.btnLine)}
                    disabled={gitBusy}
                    onClick={() =>
                      void handleUpdateGitSettings({ requireSigning: !requireSigning })
                    }
                  >
                    {requireSigning ? '要求签名：已开启' : '要求签名：已关闭'}
                  </button>
                )}
              </div>
            </div>

            <div className={s.item}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>
                  合并后推送与 pre-push 钩子
                  {gitSetup?.prePush && (
                    <span className={cx(s.tag, s.tagWarn)}>已检测到 pre-push 钩子</span>
                  )}
                </div>
                <div className={s.itemMeta}>
                  仅快进推送、绝不强制推送，使用你的本机 Git 凭据。
                  {gitSetup?.remote ? ` 默认远端：${gitSetup.remote}` : ''}
                </div>
              </div>
              {gitSetup && (
                <button
                  type="button"
                  className={cx(s.btn, s.btnLine)}
                  disabled={gitBusy}
                  onClick={() => void handleUpdateGitSettings({ pushAfterMerge: !pushAfterMerge })}
                >
                  {pushAfterMerge ? '合并后自动推送：已开启' : '合并后自动推送：已关闭'}
                </button>
              )}
            </div>
            <p className={cx(s.notice, s.noticeWarn)}>{PRE_PUSH_NOTICE}</p>

            <div className={s.item}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>提交规则文件</div>
                <div className={s.itemMeta}>
                  生成压缩提交说明时优先遵循仓库内的 <code className={s.code}>AGENTS.md</code>、
                  <code className={s.code}>CONTRIBUTING.md</code> 与{' '}
                  <code className={s.code}>commitlint</code> 配置。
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
                  移除项目 <span className={s.highRisk}>高风险</span>
                </div>
                <div className={s.itemMeta}>
                  从 Baton 中移除该项目及其本地控制面数据；原 Git 仓库文件、分支与提交不会被删除。
                </div>
              </div>
              <button
                type="button"
                className={cx(s.btn, s.btnDangerLine)}
                disabled={gitBusy}
                onClick={() => void handlePreviewRemove()}
              >
                移除项目
              </button>
            </div>

            {removePreview && (
              <div className={s.confirmBox} data-testid="project-remove-confirm">
                <div>
                  <strong>确认移除项目「{removePreview.projectName}」？</strong>
                </div>
                {(removePreview.nonTerminalTasks > 0 || removePreview.activeMergeEntries > 0) && (
                  <p className={cx(s.notice, s.noticeDanger)}>
                    项目当前存在 {removePreview.nonTerminalTasks} 个未结束任务、
                    {removePreview.activeMergeEntries} 个活动合并队列条目，请先处理后再移除。
                  </p>
                )}
                <div>{removePreview.repoUntouchedNotice}</div>
                <div>
                  {removePreview.retentionNotice.text ??
                    formatRetentionNotice(removePreview.retentionNotice.backupDays)}
                </div>
                {(removePreview.worktrees.length > 0 || removePreview.branches.length > 0) && (
                  <div className={s.itemMeta}>
                    将保留已有 worktree {removePreview.worktrees.length} 个、分支{' '}
                    {removePreview.branches.length} 个。
                  </div>
                )}
                <div className={s.actions}>
                  <button
                    type="button"
                    className={cx(s.btn, s.btnDanger)}
                    disabled={
                      gitBusy ||
                      removePreview.nonTerminalTasks > 0 ||
                      removePreview.activeMergeEntries > 0
                    }
                    onClick={() => void handleConfirmRemove()}
                  >
                    确认移除项目
                  </button>
                  <button
                    type="button"
                    className={cx(s.btn, s.btnLine)}
                    disabled={gitBusy}
                    onClick={() => setRemovePreview(null)}
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Section 5: Global Settings */}
      {section === 'global' && (
        <section className={s.section} role="tabpanel" aria-label="全局设置">
          <a href={'/?' + new URLSearchParams({ project: project.id, view: 'agents' })}>
            管理 Agent 舰队
          </a>
          <ErrorLine text={globalError} />
          {globalNotice && <ResultLine text={globalNotice} />}

          <div className={s.card}>
            <div className={s.cardHead}>
              <div>
                <h2 className={s.cardTitle}>通知矩阵</h2>
                <p className={s.cardDesc}>
                  “需要你”类通知的应用内渠道始终保持开启，确保关键人工裁决不会被静默忽略。
                </p>
              </div>
            </div>

            <table className={s.matrix} aria-label="通知规则矩阵">
              <thead>
                <tr>
                  <th>事件类别</th>
                  {NOTIFICATION_CHANNELS.map((ch) => (
                    <th key={ch.id}>{ch.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {NOTIFICATION_CATEGORIES.map((cat) => (
                  <tr key={cat.id}>
                    <td>
                      <div className={s.itemTitle}>{cat.label}</div>
                      <div className={s.itemMeta}>{cat.desc}</div>
                    </td>
                    {NOTIFICATION_CHANNELS.map((ch) => {
                      const locked = cat.id === 'needs_you' && ch.id === 'in_app';
                      const checked = locked ? true : Boolean(rules[cat.id]?.[ch.id]);
                      return (
                        <td key={ch.id}>
                          <input
                            type="checkbox"
                            aria-label={`${cat.label} · ${ch.label}`}
                            checked={checked}
                            disabled={locked}
                            onChange={(e) =>
                              void handleToggleNotification(cat.id, ch.id, e.target.checked)
                            }
                          />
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
                <h2 className={s.cardTitle}>保留期限与删除边界</h2>
                <p className={s.cardDesc}>
                  按数据类别配置保留天数；原仓库文件、Agent 自身会话历史与外部备份不受自动清理影响。
                </p>
              </div>
            </div>

            <div className={cx(s.item, s.itemFirst)}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>对话记录</div>
                <div className={s.itemMeta}>默认 90 天</div>
              </div>
              <select
                className={s.select}
                aria-label="对话记录保留天数"
                value={retentionDays.conversation ?? 'never'}
                onChange={(e) => void handleRetentionChange('conversation', e.target.value)}
              >
                {[30, 90, 180, 365].map((d) => (
                  <option key={d} value={d}>
                    {d} 天
                  </option>
                ))}
              </select>
            </div>

            <div className={s.item}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>运行日志</div>
                <div className={s.itemMeta}>默认 30 天</div>
              </div>
              <select
                className={s.select}
                aria-label="运行日志保留天数"
                value={retentionDays.log ?? 'never'}
                onChange={(e) => void handleRetentionChange('log', e.target.value)}
              >
                {[7, 30, 90].map((d) => (
                  <option key={d} value={d}>
                    {d} 天
                  </option>
                ))}
              </select>
            </div>

            <div className={s.item}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>任务证据</div>
                <div className={s.itemMeta}>默认 180 天，过期清除后不用于新门禁判定</div>
              </div>
              <select
                className={s.select}
                aria-label="任务证据保留天数"
                value={retentionDays.evidence ?? 'never'}
                onChange={(e) => void handleRetentionChange('evidence', e.target.value)}
              >
                {[90, 180, 365].map((d) => (
                  <option key={d} value={d}>
                    {d} 天
                  </option>
                ))}
              </select>
            </div>

            <div className={s.item}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>知识条目</div>
                <div className={s.itemMeta}>默认不过期，按有效期与依赖失效管理</div>
              </div>
              <span className={s.tag}>不过期</span>
            </div>

            <div className={s.item}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>数据库备份</div>
                <div className={s.itemMeta}>决定已删除内容在备份中的最长保留期限</div>
              </div>
              <select
                className={s.select}
                aria-label="数据库备份保留天数"
                value={retentionDays.backup ?? 'never'}
                onChange={(e) => void handleRetentionChange('backup', e.target.value)}
              >
                {[7, 30, 90].map((d) => (
                  <option key={d} value={d}>
                    {d} 天
                  </option>
                ))}
              </select>
            </div>

            <p className={s.notice} data-testid="retention-notice">
              {formatRetentionNotice(retentionDays.backup)}
            </p>
          </div>

          <div className={s.card}>
            <div className={cx(s.item, s.itemFirst)}>
              <div className={s.itemInfo}>
                <div className={s.itemTitle}>
                  本机身份与会话 <span className={s.highRisk}>高风险</span>
                </div>
                <div className={s.itemMeta}>
                  当前身份：<code className={s.code}>{identity.id}</code>（角色：{identity.role} ·
                  渠道：{identity.via}）
                </div>
              </div>
              <div className={s.actions}>
                <button
                  type="button"
                  className={cx(s.btn, s.btnLine)}
                  disabled={globalBusy}
                  onClick={() => setCredResetConfirm(true)}
                >
                  重置本地凭据
                </button>
                <button
                  type="button"
                  className={cx(s.btn, s.btnDangerLine)}
                  disabled={globalBusy}
                  onClick={() => void handleLogout()}
                >
                  退出工作台
                </button>
              </div>
            </div>

            {credResetConfirm && (
              <div className={s.confirmBox} data-testid="credential-reset-confirm">
                <div>
                  <strong>确认重置本地访问凭据？</strong>
                </div>
                <div>
                  重置后将生成新的 256-bit
                  访问令牌，当前所有浏览器会话与未兑换的一次性登录链接会立即失效。
                </div>
                <div className={s.actions}>
                  <button
                    type="button"
                    className={cx(s.btn, s.btnDanger)}
                    disabled={globalBusy}
                    onClick={() => void handleCredentialReset()}
                  >
                    确认重置凭据
                  </button>
                  <button
                    type="button"
                    className={cx(s.btn, s.btnLine)}
                    disabled={globalBusy}
                    onClick={() => setCredResetConfirm(false)}
                  >
                    取消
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

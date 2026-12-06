import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import { cx } from '../cx';
import { useAction } from '../hooks/useAction';
import b from '../styles/button.module.css';
import type { AgentView } from '../types';
import { ActionButton } from './ActionButton';
import {
  CHECK_PRIVILEGE_NOTICE,
  NO_TEST_CHECK_WARNING,
  PRE_PUSH_NOTICE,
  type CheckSource,
  type CheckUse,
} from './SettingsView';
import s from './OnboardingWizard.module.css';

export const MAIN_WORKTREE_NOTICE =
  'Agent 只在 Baton 为任务创建的独立 worktree 中工作，不在主工作目录中运行 Agent，也不改动主工作目录中的未提交改动、未跟踪文件、被忽略文件与进行中的 Git 操作；目标分支在主工作目录中检出时，合并只在该工作目录无阻塞条件时更新它。';
export const TCC_SCAN_NOTICE = '扫描 ~/Documents 或 ~/Desktop 时可能触发 macOS 的访问权限提示。';
export const SCAN_READONLY_NOTICE = '只读 git 元数据，不读文件内容，结果不保存、不交给 Agent。';
export const CERTIFY_QUOTA_NOTICE = '认证会调用真实模型并消耗额度';
export const AGENT_GATE_NOTICE =
  '至少一个 Agent 的开发角色通过认证，才能启动任务；无已验证开发角色时启动按钮不可用';

export type WizardPersistedStep = 'setup' | 'agents' | 'knowledge' | 'done';

export interface PendingWizardItem {
  projectId: string;
  name: string;
  repoPath: string | null;
  lifecycle: string;
  step: WizardPersistedStep;
  completed: string[];
  updatedAt: number;
}

type HeadRef = { branch: string } | { detached: string } | { unknown: true };

interface RecentRepoItem {
  root: string;
  name: string;
  gitCommonDir: string;
  head: HeadRef;
  activity: number;
  imported: boolean;
  projectId: string | null;
}

interface RecentScanResult {
  items: RecentRepoItem[];
  listed: number;
  unreadable: number;
  skippedRoots: { root: string; reason: 'tcc_denied' }[];
  limitHit: 'dirs' | 'time' | null;
}

interface WizardSessionOpenResult {
  wizardSessionId: string;
  pickerAvailable: boolean;
  macOS: boolean;
}

type PickFolderResult =
  | { status: 'picked'; selected: string; root: string; relocated: boolean }
  | { status: 'not_git_repo' }
  | { status: 'cancelled' }
  | { status: 'timeout' }
  | { status: 'failed'; reason?: string };

interface RepoSetupInfo {
  branch: string | null;
  ambiguous: boolean;
  branches: string[];
  remotes: string[];
  remote: string | null;
  upstream: string | null;
  remoteUrl: string | null;
  identity: { name: string | null; email: string | null };
  signing: { required: boolean; format: string; hasSigningKey: boolean };
  prePush: boolean;
}

interface ProjectsAddResult {
  projectId: string;
  root: string;
  step: 'setup';
  setup: RepoSetupInfo;
}

interface WizardDecision {
  by: string;
  via: string;
  branch: string;
  revision: string;
  proposalId: string;
  keys: string[];
  lockfiles: string[];
  settings: {
    pushRemote: string | null;
    pushAfterMerge: boolean;
    requireSigning: boolean;
    signRetrySeconds: number;
  };
}

interface WizardGetResult {
  projectId: string;
  name: string;
  root: string | null;
  step: WizardPersistedStep;
  completed: string[];
  decision: WizardDecision | null;
  kinds: string[] | null;
  setup: RepoSetupInfo;
}

interface CandidateCheck {
  key: string;
  use: CheckUse;
  covers?: CheckUse[];
  source: CheckSource;
  command: string;
}

interface DetectLockfile {
  ecosystem: string;
  file: string;
  hash: string;
  installCommand?: string;
}

interface WizardDetectResult {
  branch: string;
  proposal: {
    id: string;
    targetRevision: string;
    manifestDigest: string;
    detection: {
      candidates: CandidateCheck[];
      warnings?: string[];
    };
  };
  lockfiles: DetectLockfile[];
  setup: RepoSetupInfo;
}

interface DiscoveredAgentItem {
  kind: 'claude' | 'codex' | 'dsh';
  path: string;
  fingerprint: string;
  reportedVersion: string | null;
  developer: boolean;
  reviewer: boolean;
}

interface WizardAgentsDiscoverResult {
  notice: string;
  agents: DiscoveredAgentItem[];
}

interface WizardKnowledgeOptionsResult {
  revision: string;
  documents: string[];
  rules: { path: string; kind: string; sha256: string }[];
}

export interface ProjectJobItem {
  id: string;
  projectId: string;
  kind: 'detect' | 'deps_build' | 'trial' | 'certify';
  refId: string | null;
  state: 'queued' | 'running' | 'passed' | 'failed' | 'interrupted';
  progress: Record<string, unknown>;
  error: string | null;
  retry:
    | 'wizard_detect'
    | 'deps_cache_build'
    | 'wizard_trial_retry'
    | 'wizard_certify_retry'
    | null;
  createdAt: number;
  updatedAt: number;
}

export interface OnboardingWizardProps {
  /** Resume an existing incomplete wizard for this projectId. */
  initialProjectId?: string | null;
  /** Optional back/close callback when user already has active projects. */
  onClose?: () => void;
  /** Called when finishing ("交代第一个任务") or switching to an already-added project. */
  onSelectProject: (projectId: string) => void;
  /** Optional link to open the Agent fleet view. */
  onOpenAgents?: () => void;
  /** Optional link to open Settings for the imported project. */
  onOpenSettings?: (projectId: string) => void;
  /** Called when projects change (added, activated, cancelled) so parent can refresh queries. */
  onProjectsChanged?: () => void;
}

const STEP_NAMES = ['选仓库', '项目设置', 'Agent', '知识'] as const;

const HARNESS_LABELS: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  dsh: 'DSH',
};

const SOURCE_LABELS: Record<CheckSource, string> = {
  package_json: 'package.json',
  pyproject: 'pyproject.toml',
  stack_default: '技术栈默认',
  user: '自定义',
};

const USE_LABELS: Record<CheckUse, string> = {
  build: '构建',
  typecheck: '类型检查',
  lint: '代码规范',
  test: '测试',
};

const JOB_KIND_LABELS: Record<ProjectJobItem['kind'], string> = {
  detect: '识别必需检查与提交规则',
  deps_build: '构建依赖缓存',
  trial: '试跑必需检查',
  certify: 'Agent 能力认证',
};

const JOB_STATE_LABELS: Record<ProjectJobItem['state'], string> = {
  queued: '排队中',
  running: '运行中',
  passed: '已通过',
  failed: '失败',
  interrupted: '已中断',
};

function stepToIndex(step: 'repo' | WizardPersistedStep): number {
  if (step === 'repo') return 0;
  if (step === 'setup') return 1;
  if (step === 'agents') return 2;
  if (step === 'knowledge') return 3;
  return 4;
}

function repoBaseName(root: string): string {
  const clean = root.replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) || clean : clean || 'project';
}

function formatHead(head: HeadRef): string {
  if ('branch' in head) return head.branch;
  if ('detached' in head) return `detached@${head.detached.slice(0, 7)}`;
  return '未知分支';
}

export function formatRelativeTime(activityMs: number, nowMs = Date.now()): string {
  const diff = Math.max(0, nowMs - activityMs);
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 2 * 86_400_000) return '昨天';
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return `${Math.floor(diff / (7 * 86_400_000))} 周前`;
}

function makeUuid(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `wiz-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function describeAddError(err: unknown): { message: string; existingProjectId: string | null } {
  if (err instanceof ApiError) {
    if (err.message === 'path_not_found') {
      return { message: '路径不存在，请检查路径后重试。', existingProjectId: null };
    }
    if (err.message === 'not_git_repo') {
      return { message: '该文件夹不是 Git 仓库。', existingProjectId: null };
    }
    if (err.message === 'bare_repo') {
      return {
        message: '该路径是 bare 仓库，请选择带工作目录的 Git 仓库。',
        existingProjectId: null,
      };
    }
    if (err.message === 'no_commits') {
      return { message: '该仓库还没有任何提交，请先创建至少一个提交。', existingProjectId: null };
    }
    if (err.message === 'already_added') {
      const pid = typeof err.details.projectId === 'string' ? err.details.projectId : null;
      return { message: '该仓库已作为项目添加。', existingProjectId: pid };
    }
    return { message: err.message || '校验仓库失败', existingProjectId: null };
  }
  return {
    message: err instanceof Error ? err.message : '校验仓库失败',
    existingProjectId: null,
  };
}

function formatJobProgress(job: ProjectJobItem): string | null {
  const done = job.progress.done;
  const total = job.progress.total;
  if (typeof done === 'number' && typeof total === 'number' && total > 0) {
    return `${done}/${total}`;
  }
  if (typeof job.progress.branch === 'string' && job.kind === 'detect') {
    return job.progress.branch;
  }
  if (job.refId && job.kind === 'certify') {
    return job.refId;
  }
  return null;
}

export function OnboardingWizard({
  initialProjectId = null,
  onClose,
  onSelectProject,
  onOpenAgents,
  onOpenSettings,
  onProjectsChanged,
}: OnboardingWizardProps) {
  const [persistedStep, setPersistedStep] = useState<'repo' | WizardPersistedStep>(
    initialProjectId ? 'setup' : 'repo',
  );
  const [activeStep, setActiveStep] = useState<number>(initialProjectId ? 1 : 0);
  const [resumedBanner, setResumedBanner] = useState<string | null>(null);
  const [resumeLoading, setResumeLoading] = useState<boolean>(!!initialProjectId);
  const [resumeError, setResumeError] = useState<string | null>(null);

  // Project state
  const loadedProjectIdRef = useRef<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(initialProjectId);
  const [projectName, setProjectName] = useState<string>('');
  const [projectRoot, setProjectRoot] = useState<string>('');
  const [completedSteps, setCompletedSteps] = useState<string[]>([]);
  const [decision, setDecision] = useState<WizardDecision | null>(null);
  const [confirmedKinds, setConfirmedKinds] = useState<string[] | null>(null);

  // Step 1: session, recent scan, picker, paste path
  const sessionIdRef = useRef<string | null>(null);
  const pathInputRef = useRef<HTMLInputElement | null>(null);
  const [pickerAvailable, setPickerAvailable] = useState<boolean>(true);
  const [isMacOS, setIsMacOS] = useState<boolean>(true);
  const [scanning, setScanning] = useState<boolean>(false);
  const [scanResult, setScanResult] = useState<RecentScanResult | null>(null);
  const [scanError, setScanError] = useState<string | null>(null);
  const [pathInput, setPathInput] = useState<string>('');
  const [relocatedNotice, setRelocatedNotice] = useState<string | null>(null);
  const [pickerBusy, setPickerBusy] = useState<boolean>(false);
  const [step1Error, setStep1Error] = useState<string | null>(null);
  const [existingProjectId, setExistingProjectId] = useState<string | null>(null);

  // Step 2: setup & detection
  const [setupInfo, setSetupInfo] = useState<RepoSetupInfo | null>(null);
  const [selectedBranch, setSelectedBranch] = useState<string>('');
  const [pushAfterMerge, setPushAfterMerge] = useState<boolean>(true);
  const [requireSigning, setRequireSigning] = useState<boolean>(false);
  const [detectLoading, setDetectLoading] = useState<boolean>(false);
  const [detectResult, setDetectResult] = useState<WizardDetectResult | null>(null);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [selectedChecks, setSelectedChecks] = useState<string[]>([]);
  const [selectedEcosystems, setSelectedEcosystems] = useState<string[]>([]);

  // Step 3: agents
  const [agentsLoading, setAgentsLoading] = useState<boolean>(false);
  const [agentsError, setAgentsError] = useState<string | null>(null);
  const [discoveredAgents, setDiscoveredAgents] = useState<DiscoveredAgentItem[]>([]);
  const [quotaNotice, setQuotaNotice] = useState<string>(CERTIFY_QUOTA_NOTICE);
  const [selectedAgentKinds, setSelectedAgentKinds] = useState<string[]>([]);
  const [registeredAgents, setRegisteredAgents] = useState<AgentView[]>([]);

  // Step 4: knowledge
  const [knowledgeLoading, setKnowledgeLoading] = useState<boolean>(false);
  const [knowledgeError, setKnowledgeError] = useState<string | null>(null);
  const [knowledgeData, setKnowledgeData] = useState<WizardKnowledgeOptionsResult | null>(null);
  const [selectedDocs, setSelectedDocs] = useState<string[]>([]);

  // Background jobs
  const [jobs, setJobs] = useState<ProjectJobItem[]>([]);
  const [retryingJobId, setRetryingJobId] = useState<string | null>(null);
  const [jobRetryError, setJobRetryError] = useState<string | null>(null);

  // Stable idempotency keys per payload
  const setupKeyRef = useRef<{ sig: string; key: string } | null>(null);
  const agentsKeyRef = useRef<{ sig: string; key: string } | null>(null);
  const advanceKeyRef = useRef<{ sig: string; key: string } | null>(null);

  const stableKey = (
    ref: { current: { sig: string; key: string } | null },
    sig: string,
  ): string => {
    if (!ref.current || ref.current.sig !== sig) {
      ref.current = { sig, key: makeUuid() };
    }
    return ref.current.key;
  };

  const applySetupDefaults = useCallback((setup: RepoSetupInfo) => {
    setSetupInfo(setup);
    setSelectedBranch(setup.branch ?? '');
    setPushAfterMerge(Boolean(setup.remote));
    setRequireSigning(Boolean(setup.signing.required || setup.signing.hasSigningKey));
  }, []);

  const refreshJobs = useCallback(async (pid: string) => {
    try {
      const list = await api<ProjectJobItem[]>('project_jobs_list', { projectId: pid });
      setJobs(list);
    } catch {
      // Keep previous jobs snapshot on transient errors.
    }
  }, []);

  // Close wizard session helper
  const closeSession = useCallback(() => {
    const sid = sessionIdRef.current;
    if (!sid) return;
    sessionIdRef.current = null;
    void api('wizard_session_close', { wizardSessionId: sid }).catch(() => {});
  }, []);

  // Resume existing wizard when initialProjectId is provided
  useEffect(() => {
    if (!initialProjectId || loadedProjectIdRef.current === initialProjectId) return;
    loadedProjectIdRef.current = initialProjectId;
    let cancelled = false;
    setResumeLoading(true);
    setResumeError(null);
    void (async () => {
      try {
        const state = await api<WizardGetResult>('wizard_get', { projectId: initialProjectId });
        if (cancelled) return;
        setProjectId(state.projectId);
        setProjectName(state.name);
        setProjectRoot(state.root ?? '');
        setCompletedSteps(state.completed);
        setDecision(state.decision);
        setConfirmedKinds(state.kinds);
        applySetupDefaults(state.setup);
        setPersistedStep(state.step);
        const idx = stepToIndex(state.step);
        setActiveStep(idx);
        if (idx >= 1 && idx <= 3) {
          setResumedBanner(`接着上次的进度：第 ${idx + 1} 步「${STEP_NAMES[idx]}」`);
        }
        await refreshJobs(state.projectId);
      } catch (e) {
        if (!cancelled) {
          setResumeError(e instanceof Error ? e.message : '恢复向导状态失败');
        }
      } finally {
        if (!cancelled) setResumeLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [initialProjectId, applySetupDefaults, refreshJobs]);

  // Step 1: immediately open session and scan recent repos on mount (no consent prompt!)
  useEffect(() => {
    if (persistedStep !== 'repo' || activeStep !== 0) return;
    let cancelled = false;
    setScanning(true);
    setScanError(null);
    void (async () => {
      try {
        const opened = await api<WizardSessionOpenResult>('wizard_session_open', {});
        if (cancelled) {
          void api('wizard_session_close', { wizardSessionId: opened.wizardSessionId }).catch(
            () => {},
          );
          return;
        }
        sessionIdRef.current = opened.wizardSessionId;
        setPickerAvailable(opened.pickerAvailable);
        setIsMacOS(opened.macOS);
        const result = await api<RecentScanResult>('repo_scan_recent', {
          wizardSessionId: opened.wizardSessionId,
        });
        if (!cancelled) {
          setScanResult(result);
        }
      } catch (e) {
        if (!cancelled) {
          setScanError(e instanceof Error ? e.message : '扫描最近仓库失败');
        }
      } finally {
        if (!cancelled) setScanning(false);
      }
    })();
    return () => {
      cancelled = true;
      closeSession();
    };
  }, [persistedStep, activeStep, closeSession]);

  // Auto-focus paste path input when picker is unavailable on Step 1
  useEffect(() => {
    if (persistedStep === 'repo' && activeStep === 0 && !pickerAvailable) {
      pathInputRef.current?.focus();
    }
  }, [persistedStep, activeStep, pickerAvailable]);

  // Step 2: run wizard_detect when we have projectId and branch on setup step
  const runDetect = useCallback(
    async (pid: string, branch: string) => {
      setDetectLoading(true);
      setDetectError(null);
      try {
        const res = await api<WizardDetectResult>('wizard_detect', {
          projectId: pid,
          branch,
        });
        setDetectResult(res);
        setSetupInfo(res.setup);
        setSelectedBranch(res.branch);
        setSelectedChecks(res.proposal.detection.candidates.map((c) => c.key));
        setSelectedEcosystems(res.lockfiles.map((l) => l.ecosystem));
        await refreshJobs(pid);
      } catch (e) {
        setDetectError(e instanceof Error ? e.message : '检测项目配置失败');
      } finally {
        setDetectLoading(false);
      }
    },
    [refreshJobs],
  );

  useEffect(() => {
    if (persistedStep !== 'setup' || activeStep !== 1 || !projectId || !selectedBranch) return;
    if (detectResult && detectResult.branch === selectedBranch) return;
    void runDetect(projectId, selectedBranch);
  }, [persistedStep, activeStep, projectId, selectedBranch, detectResult, runDetect]);

  // Step 3: discover agents when entering agents step
  useEffect(() => {
    if (persistedStep !== 'agents' || activeStep !== 2 || !projectId) return;
    let cancelled = false;
    setAgentsLoading(true);
    setAgentsError(null);
    void (async () => {
      try {
        const [disc, reg] = await Promise.all([
          api<WizardAgentsDiscoverResult>('wizard_agents_discover', { projectId }),
          api<AgentView[]>('agents_list', {}).catch(() => [] as AgentView[]),
        ]);
        if (cancelled) return;
        setQuotaNotice(disc.notice || CERTIFY_QUOTA_NOTICE);
        setDiscoveredAgents(disc.agents);
        setSelectedAgentKinds(disc.agents.map((a) => a.kind));
        setRegisteredAgents(reg);
      } catch (e) {
        if (!cancelled) {
          setAgentsError(e instanceof Error ? e.message : '发现 Agent 失败');
        }
      } finally {
        if (!cancelled) setAgentsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [persistedStep, activeStep, projectId]);

  // Step 4: load knowledge options when entering knowledge step
  useEffect(() => {
    if (persistedStep !== 'knowledge' || activeStep !== 3 || !projectId) return;
    let cancelled = false;
    setKnowledgeLoading(true);
    setKnowledgeError(null);
    void (async () => {
      try {
        const res = await api<WizardKnowledgeOptionsResult>('wizard_knowledge_options', {
          projectId,
        });
        if (cancelled) return;
        setKnowledgeData(res);
        setSelectedDocs(res.documents.filter((d) => /^(?:README(?:\.md)?|AGENTS\.md)$/i.test(d)));
      } catch (e) {
        if (!cancelled) {
          setKnowledgeError(e instanceof Error ? e.message : '读取项目文档失败');
        }
      } finally {
        if (!cancelled) setKnowledgeLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [persistedStep, activeStep, projectId]);

  // Subscribe to SSE and poll project_jobs_list while projectId exists
  const hasActiveJobs = useMemo(
    () => jobs.some((j) => j.state === 'queued' || j.state === 'running'),
    [jobs],
  );

  useEffect(() => {
    if (!projectId) return;
    void refreshJobs(projectId);
    let stream: EventSource | null = null;
    if (typeof EventSource !== 'undefined') {
      try {
        stream = new EventSource(`/events?projectId=${encodeURIComponent(projectId)}&after=0`);
        stream.onmessage = () => {
          void refreshJobs(projectId);
        };
      } catch {
        // Fallback to polling if EventSource cannot be constructed.
      }
    }
    return () => {
      stream?.close();
    };
  }, [projectId, refreshJobs]);

  useEffect(() => {
    if (!projectId || !hasActiveJobs) return;
    const timer = setInterval(() => {
      void refreshJobs(projectId);
    }, 3000);
    return () => clearInterval(timer);
  }, [projectId, hasActiveJobs, refreshJobs]);

  // Step 1 actions
  const addRepoAction = useAction(async (targetPath: string) => {
    const trimmed = targetPath.trim();
    if (!trimmed) {
      setStep1Error('请输入 Git 仓库路径。');
      setExistingProjectId(null);
      throw new Error('请输入 Git 仓库路径。');
    }
    setStep1Error(null);
    setExistingProjectId(null);
    const sid = sessionIdRef.current ?? undefined;
    try {
      const res = await api<ProjectsAddResult>('projects_add', {
        path: trimmed,
        ...(sid ? { wizardSessionId: sid } : {}),
      });
      // Backend closes wizardSessionId when projects_add succeeds.
      sessionIdRef.current = null;
      loadedProjectIdRef.current = res.projectId;
      setProjectId(res.projectId);
      setProjectRoot(res.root);
      setProjectName(repoBaseName(res.root));
      applySetupDefaults(res.setup);
      setDetectResult(null);
      setCompletedSteps([]);
      setPersistedStep('setup');
      setActiveStep(1);
      onProjectsChanged?.();
      await refreshJobs(res.projectId);
    } catch (e) {
      const { message, existingProjectId: existing } = describeAddError(e);
      setStep1Error(message);
      setExistingProjectId(existing);
      throw new Error(message);
    }
  });

  const handleRescan = async () => {
    const sid = sessionIdRef.current;
    if (!sid || scanning) return;
    setScanning(true);
    setScanError(null);
    try {
      const result = await api<RecentScanResult>('repo_scan_recent', {
        wizardSessionId: sid,
        rescan: true,
      });
      setScanResult(result);
    } catch (e) {
      setScanError(e instanceof Error ? e.message : '重新扫描失败');
    } finally {
      setScanning(false);
    }
  };

  const handlePickFolder = async () => {
    if (pickerBusy) return;
    setPickerBusy(true);
    setStep1Error(null);
    setExistingProjectId(null);
    setRelocatedNotice(null);
    try {
      const res = await api<PickFolderResult>('repo_pick_folder', {});
      if (res.status === 'picked') {
        if (res.relocated) {
          setRelocatedNotice(`已定位到仓库根目录 ${res.root}`);
        }
        setPathInput(res.root);
        await addRepoAction.run(res.root);
      } else if (res.status === 'not_git_repo') {
        setStep1Error('该文件夹不是 Git 仓库。');
      } else if (res.status === 'failed') {
        setStep1Error(res.reason || '打开系统文件夹选择框失败。');
      }
      // cancelled / timeout: silently stay on Step 1
    } catch (e) {
      setStep1Error(e instanceof Error ? e.message : '打开系统文件夹选择框失败。');
    } finally {
      setPickerBusy(false);
    }
  };

  // Step 2 actions
  const confirmSetupAction = useAction(async () => {
    if (!projectId) throw new Error('缺少项目 ID');
    const payload = {
      projectId,
      branch: selectedBranch || undefined,
      items: detectResult ? selectedChecks : undefined,
      ecosystems: detectResult ? selectedEcosystems : undefined,
      proposalId: detectResult?.proposal.id,
      pushRemote: setupInfo?.remote ?? null,
      pushAfterMerge: setupInfo?.remote ? pushAfterMerge : false,
      requireSigning,
    };
    const key = stableKey(setupKeyRef, JSON.stringify(payload));
    await api('import_setup_confirm', { ...payload, idempotencyKey: key });
    setCompletedSteps((prev) => [...prev, 'setup:confirm']);
    setDecision({
      by: 'user',
      via: 'command_center',
      branch: selectedBranch,
      revision: detectResult?.proposal.targetRevision ?? '',
      proposalId: detectResult?.proposal.id ?? '',
      keys: selectedChecks,
      lockfiles: selectedEcosystems,
      settings: {
        pushRemote: setupInfo?.remote ?? null,
        pushAfterMerge: setupInfo?.remote ? pushAfterMerge : false,
        requireSigning,
        signRetrySeconds: 60,
      },
    });
    setPersistedStep('agents');
    setActiveStep(2);
    onProjectsChanged?.();
    await refreshJobs(projectId);
  });

  const skipSetupAction = useAction(async () => {
    if (!projectId) throw new Error('缺少项目 ID');
    const key = stableKey(advanceKeyRef, `setup:skip:${projectId}`);
    await api('wizard_advance', {
      projectId,
      from: 'setup',
      action: 'skip',
      idempotencyKey: key,
    });
    setCompletedSteps((prev) => [...prev, 'setup:skip']);
    setPersistedStep('agents');
    setActiveStep(2);
    onProjectsChanged?.();
    await refreshJobs(projectId);
  });

  const cancelWizardAction = useAction(async () => {
    if (!projectId) return;
    await api('wizard_cancel', { projectId });
    onProjectsChanged?.();
    if (onClose) {
      onClose();
      return;
    }
    setProjectId(null);
    setProjectName('');
    setProjectRoot('');
    setSetupInfo(null);
    setDetectResult(null);
    setJobs([]);
    setCompletedSteps([]);
    setPersistedStep('repo');
    setActiveStep(0);
  });

  // Step 3 actions
  const confirmAgentsAction = useAction(async () => {
    if (!projectId) throw new Error('缺少项目 ID');
    const key = stableKey(agentsKeyRef, JSON.stringify({ projectId, kinds: selectedAgentKinds }));
    await api('wizard_agents_confirm', {
      projectId,
      kinds: selectedAgentKinds,
      idempotencyKey: key,
    });
    setConfirmedKinds(selectedAgentKinds);
    setCompletedSteps((prev) => [...prev, 'agents:confirm']);
    setPersistedStep('knowledge');
    setActiveStep(3);
    await refreshJobs(projectId);
  });

  const skipAgentsAction = useAction(async () => {
    if (!projectId) throw new Error('缺少项目 ID');
    const key = stableKey(advanceKeyRef, `agents:skip:${projectId}`);
    await api('wizard_advance', {
      projectId,
      from: 'agents',
      action: 'skip',
      idempotencyKey: key,
    });
    setCompletedSteps((prev) => [...prev, 'agents:skip']);
    setPersistedStep('knowledge');
    setActiveStep(3);
  });

  // Step 4 actions
  const finishKnowledgeAction = useAction(async (skip: boolean) => {
    if (!projectId) throw new Error('缺少项目 ID');
    const action = skip ? 'skip' : 'advance';
    const paths = skip ? [] : selectedDocs;
    const key = stableKey(advanceKeyRef, `knowledge:${action}:${projectId}:${paths.join(',')}`);
    await api('wizard_advance', {
      projectId,
      from: 'knowledge',
      action,
      idempotencyKey: key,
      ...(paths.length ? { paths } : {}),
    });
    setCompletedSteps((prev) => [...prev, `knowledge:${action}`]);
    setPersistedStep('done');
    setActiveStep(4);
  });

  // Background job retry
  const handleRetryJob = async (job: ProjectJobItem) => {
    if (!projectId || retryingJobId) return;
    setRetryingJobId(job.id);
    setJobRetryError(null);
    try {
      if (job.kind === 'trial') {
        await api('wizard_trial_retry', { projectId, jobId: job.id });
      } else if (job.kind === 'certify') {
        await api('wizard_certify_retry', { projectId, jobId: job.id });
      } else if (job.kind === 'detect') {
        await api('wizard_detect', {
          projectId,
          ...(selectedBranch ? { branch: selectedBranch } : {}),
        });
      } else if (job.kind === 'deps_build') {
        const [ecosystem, lockfileHash] = (job.refId ?? '').split(':');
        await api('deps_cache_build', {
          projectId,
          ecosystem: ecosystem || 'node',
          ...(lockfileHash ? { lockfileHash } : {}),
          idempotencyKey: makeUuid(),
        });
      }
      await refreshJobs(projectId);
    } catch (e) {
      setJobRetryError(e instanceof Error ? e.message : '重试失败');
    } finally {
      setRetryingJobId(null);
    }
  };

  const currentPersistedIndex = stepToIndex(persistedStep);
  const isLookBack = activeStep < currentPersistedIndex;
  const skippedSetup = completedSteps.includes('setup:skip');
  const hasVerifiedDev =
    discoveredAgents.some((a) => a.developer) || registeredAgents.some((a) => a.developer);
  const hasTestCheck =
    detectResult?.proposal.detection.candidates.some(
      (c) => c.use === 'test' || c.covers?.includes('test'),
    ) ?? false;

  const bubbleText = (() => {
    if (activeStep === 0) return '先告诉我要在哪个 Git 仓库里干活。';
    if (activeStep === 1) return `${projectName || '项目'}的配置都按仓库读好了，你确认一次就行。`;
    if (activeStep === 2) return '检查本机可用的 Agent 工具；版本没变会沿用已有认证。';
    if (activeStep === 3) return '最后一步可选：导入项目文档（先标为待验证）。';
    return '准备好了，现在可以交代第一个任务。';
  })();

  if (resumeLoading) {
    return (
      <section className={s.wizard} aria-label="导入项目向导">
        <div className={s.card}>
          <p className={s.lead}>正在恢复导入向导进度…</p>
        </div>
      </section>
    );
  }

  return (
    <section className={s.wizard} aria-label="导入项目向导" data-testid="onboarding-wizard">
      <div className={s.topBar}>
        <div className={s.intro}>
          <div className={s.mascot} aria-hidden="true">
            B
          </div>
          <div className={s.bubble} aria-live="polite">
            {bubbleText}
          </div>
        </div>
        {onClose && (
          <button type="button" className={b.ghost} onClick={onClose}>
            返回
          </button>
        )}
      </div>

      {resumeError && (
        <p className={cx(s.note, s.noteDanger)} role="alert">
          {resumeError}
        </p>
      )}
      {resumedBanner && <p className={s.note}>{resumedBanner}</p>}

      {activeStep <= 3 && (
        <nav className={s.stepper} aria-label="导入步骤">
          {STEP_NAMES.flatMap((label, idx) => {
            const done = idx < currentPersistedIndex;
            const current = idx === activeStep;
            const clickable = done || (idx === currentPersistedIndex && activeStep !== idx);
            const items = [];
            if (idx > 0) {
              items.push(
                <span
                  key={`line-${idx}`}
                  className={cx(s.stepLine, idx <= currentPersistedIndex && s.stepLineDone)}
                  aria-hidden="true"
                />,
              );
            }
            if (clickable) {
              items.push(
                <button
                  key={label}
                  type="button"
                  className={cx(s.stepBtn, done && s.stepDone, current && s.stepOn)}
                  aria-current={current ? 'step' : undefined}
                  onClick={() => setActiveStep(idx)}
                >
                  <span className={s.stepDot}>{done ? '✓' : idx + 1}</span>
                  <span>{label}</span>
                </button>,
              );
            } else {
              items.push(
                <span
                  key={label}
                  className={cx(s.stepItem, done && s.stepDone, current && s.stepOn)}
                  aria-current={current ? 'step' : undefined}
                >
                  <span className={s.stepDot}>{done ? '✓' : idx + 1}</span>
                  <span>{label}</span>
                </span>,
              );
            }
            return items;
          })}
        </nav>
      )}

      {/* STEP 1: 选仓库 */}
      {activeStep === 0 && (
        <section className={s.card} aria-label="第 1 步：选仓库">
          <h2>选一个 Git 仓库</h2>
          <p className={s.lead}>Baton 不会改你的主工作目录，每个任务都在独立的工作区里做。</p>

          {isLookBack ? (
            <>
              <dl className={s.kv}>
                <dt>已选仓库</dt>
                <dd>
                  <strong>{projectName}</strong>
                  <code>{projectRoot}</code>
                </dd>
              </dl>
              <p className={s.note}>{MAIN_WORKTREE_NOTICE}</p>
              <div className={s.acts}>
                <button
                  type="button"
                  className={b.primary}
                  onClick={() => setActiveStep(currentPersistedIndex)}
                >
                  返回当前步骤
                </button>
              </div>
            </>
          ) : (
            <>
              {!pickerAvailable && (
                <div>
                  <div className={s.sectionHeader}>
                    <span className={s.sectionTitle}>粘贴仓库路径</span>
                  </div>
                  <div className={s.inputRow}>
                    <input
                      ref={pathInputRef}
                      className={s.pathInput}
                      aria-label="仓库路径"
                      placeholder="/path/to/your-repo"
                      value={pathInput}
                      onChange={(e) => setPathInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void addRepoAction.run(pathInput);
                      }}
                    />
                    <ActionButton
                      type="button"
                      state={addRepoAction.state}
                      pendingLabel="检查中"
                      onClick={() => void addRepoAction.run(pathInput)}
                    >
                      检查
                    </ActionButton>
                  </div>
                </div>
              )}

              <div>
                <div className={s.sectionHeader}>
                  <span className={s.sectionTitle}>本机的 Git 仓库</span>
                  <span className={s.hint}>
                    {scanning ? (
                      <>
                        <span className={s.spin} aria-hidden="true" />
                        正在找…
                      </>
                    ) : scanResult ? (
                      <>
                        <span>按最近活动排序 · 找到 {Math.min(scanResult.items.length, 8)} 个</span>
                        <button
                          type="button"
                          className={s.compactBtn}
                          onClick={() => void handleRescan()}
                        >
                          重新扫描
                        </button>
                      </>
                    ) : null}
                  </span>
                </div>

                {scanError && (
                  <p className={cx(s.note, s.noteWarn)} role="alert">
                    {scanError}
                  </p>
                )}

                {scanResult && scanResult.items.length > 0 && (
                  <ul className={s.recentList}>
                    {scanResult.items.slice(0, 8).map((item) => (
                      <li key={item.root}>
                        <button
                          type="button"
                          className={s.repoBtn}
                          disabled={item.imported || addRepoAction.state === 'pending'}
                          onClick={() => {
                            setRelocatedNotice(null);
                            setPathInput(item.root);
                            void addRepoAction.run(item.root);
                          }}
                        >
                          <span className={s.repoAvatar} aria-hidden="true">
                            {(item.name[0] || 'R').toUpperCase()}
                          </span>
                          <span className={s.repoInfo}>
                            <span className={s.repoName}>{item.name}</span>
                            <span className={s.repoMeta}>
                              {item.root} · {formatHead(item.head)}
                            </span>
                          </span>
                          <span className={cx(s.repoTime, item.imported && s.repoImported)}>
                            {item.imported ? '已导入' : formatRelativeTime(item.activity)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {scanResult && scanResult.items.length === 0 && !scanning && (
                  <p className={s.finePrint}>未在常见目录中找到 Git 仓库。</p>
                )}

                {scanResult?.limitHit && (
                  <p className={cx(s.note, s.noteWarn)}>
                    扫描达到上限，结果不完整（已访问 {scanResult.listed} 个目录）。
                  </p>
                )}

                {scanResult && scanResult.skippedRoots.length > 0 && (
                  <p className={cx(s.note, s.noteWarn)}>
                    以下目录已跳过（未获得 macOS 访问权限）：
                    {scanResult.skippedRoots.map((r) => r.root).join('、')}
                  </p>
                )}

                <p className={s.finePrint}>
                  {SCAN_READONLY_NOTICE}
                  {isMacOS ? ` ${TCC_SCAN_NOTICE}` : ''}
                </p>
              </div>

              {pickerAvailable && (
                <>
                  <div className={s.pickerRow}>
                    <button
                      type="button"
                      className={s.outlineBtn}
                      disabled={pickerBusy || addRepoAction.state === 'pending'}
                      onClick={() => void handlePickFolder()}
                    >
                      {pickerBusy ? '等待选择文件夹…' : '选择文件夹…'}
                    </button>
                  </div>

                  <div>
                    <div className={s.sectionHeader}>
                      <span className={s.sectionTitle}>或者粘贴仓库路径</span>
                    </div>
                    <div className={s.inputRow}>
                      <input
                        ref={pathInputRef}
                        className={s.pathInput}
                        aria-label="仓库路径"
                        placeholder="/path/to/your-repo"
                        value={pathInput}
                        onChange={(e) => setPathInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void addRepoAction.run(pathInput);
                        }}
                      />
                      <ActionButton
                        type="button"
                        state={addRepoAction.state}
                        pendingLabel="检查中"
                        onClick={() => void addRepoAction.run(pathInput)}
                      >
                        检查
                      </ActionButton>
                    </div>
                  </div>
                </>
              )}

              {relocatedNotice && <p className={s.note}>{relocatedNotice}</p>}

              {step1Error && (
                <div className={s.errorRow} role="alert">
                  <span>{step1Error}</span>
                  {existingProjectId && (
                    <button
                      type="button"
                      className={s.compactBtn}
                      onClick={() => onSelectProject(existingProjectId)}
                    >
                      切换到已有项目
                    </button>
                  )}
                </div>
              )}

              <p className={s.note}>{MAIN_WORKTREE_NOTICE}</p>
            </>
          )}
        </section>
      )}

      {/* STEP 2: 项目设置 */}
      {activeStep === 1 && (
        <section className={s.card} aria-label="第 2 步：项目设置">
          <h2>项目设置</h2>
          <p className={s.lead}>都按仓库的现有配置填好了。没问题就确认一次，剩下的在后台准备。</p>

          {isLookBack ? (
            <>
              <p className={s.note}>
                {skippedSetup
                  ? '已跳过项目设置，可稍后在项目设置页中完成检查与依赖缓存配置。'
                  : `已确认项目设置（目标分支：${decision?.branch ?? selectedBranch}，已选检查：${decision?.keys.length ?? selectedChecks.length} 项）。已提交的确认不可在此撤销。`}
              </p>
              <div className={s.acts}>
                <button
                  type="button"
                  className={b.primary}
                  onClick={() => setActiveStep(currentPersistedIndex)}
                >
                  返回当前步骤
                </button>
              </div>
            </>
          ) : (
            <>
              {relocatedNotice && <p className={s.note}>{relocatedNotice}</p>}
              <p className={s.note}>{MAIN_WORKTREE_NOTICE}</p>

              <dl className={s.kv}>
                <dt>合并目标分支</dt>
                <dd>
                  {setupInfo && (setupInfo.ambiguous || setupInfo.branches.length > 1) ? (
                    <>
                      <select
                        aria-label="合并目标分支"
                        className={s.select}
                        value={selectedBranch}
                        onChange={(e) => {
                          const next = e.target.value;
                          setSelectedBranch(next);
                          setDetectResult(null);
                        }}
                      >
                        {!selectedBranch && <option value="">请选择合并目标分支…</option>}
                        {setupInfo.branches.map((br) => (
                          <option key={br} value={br}>
                            {br}
                          </option>
                        ))}
                      </select>
                      {setupInfo.ambiguous && !selectedBranch && (
                        <span className={cx(s.note, s.noteWarn)}>
                          无法自动确定默认分支，请先选择合并目标分支。
                        </span>
                      )}
                    </>
                  ) : (
                    <code>{selectedBranch || '未知'}</code>
                  )}
                </dd>

                <dt>推送远程</dt>
                <dd>
                  {setupInfo?.remote ? (
                    <>
                      <span>
                        <code>{setupInfo.remote}</code>
                        {setupInfo.remoteUrl ? ` (${setupInfo.remoteUrl})` : ''}
                      </span>
                      <label className={s.checkRow}>
                        <input
                          type="checkbox"
                          checked={pushAfterMerge}
                          onChange={(e) => setPushAfterMerge(e.target.checked)}
                        />
                        <span>合并后自动推送（仅快进、不强制推送）</span>
                      </label>
                    </>
                  ) : (
                    <span>无远程，合并后不推送</span>
                  )}
                </dd>

                <dt>Git 身份与签名</dt>
                <dd>
                  {setupInfo?.identity.name && setupInfo?.identity.email ? (
                    <span>
                      {setupInfo.identity.name} &lt;{setupInfo.identity.email}&gt;
                    </span>
                  ) : (
                    <span className={cx(s.note, s.noteWarn)}>
                      缺少 Git 提交身份配置：
                      {[
                        !setupInfo?.identity.name && 'user.name',
                        !setupInfo?.identity.email && 'user.email',
                      ]
                        .filter(Boolean)
                        .join('、')}
                    </span>
                  )}
                  <label className={s.checkRow}>
                    <input
                      type="checkbox"
                      checked={requireSigning}
                      onChange={(e) => setRequireSigning(e.target.checked)}
                    />
                    <span>要求签名提交（格式：{setupInfo?.signing.format ?? 'openpgp'}）</span>
                  </label>
                  {requireSigning && !setupInfo?.signing.hasSigningKey && (
                    <span className={cx(s.note, s.noteWarn)}>未配置签名密钥</span>
                  )}
                </dd>
              </dl>

              {setupInfo?.prePush && <p className={cx(s.note, s.noteWarn)}>{PRE_PUSH_NOTICE}</p>}

              {detectLoading && (
                <p className={s.hint}>
                  <span className={s.spin} aria-hidden="true" />
                  正在识别依赖缓存与候选必需检查…
                </p>
              )}

              {detectError && (
                <p className={cx(s.note, s.noteDanger)} role="alert">
                  {detectError}
                </p>
              )}

              {detectResult && (
                <>
                  <div>
                    <div className={s.sectionHeader}>
                      <span className={s.sectionTitle}>依赖缓存计划</span>
                    </div>
                    {detectResult.lockfiles.length > 0 ? (
                      detectResult.lockfiles.map((lf) => (
                        <label key={`${lf.ecosystem}:${lf.hash}`} className={s.checkRow}>
                          <input
                            type="checkbox"
                            checked={selectedEcosystems.includes(lf.ecosystem)}
                            onChange={(e) =>
                              setSelectedEcosystems((prev) =>
                                e.target.checked
                                  ? [...prev, lf.ecosystem]
                                  : prev.filter((x) => x !== lf.ecosystem),
                              )
                            }
                          />
                          <span className={s.checkMeta}>
                            <span className={s.checkTop}>
                              <strong>{lf.ecosystem}</strong>
                              <code className={s.codeInline}>{lf.file}</code>
                            </span>
                            {lf.installCommand && (
                              <code className={s.codeInline}>{lf.installCommand}</code>
                            )}
                          </span>
                        </label>
                      ))
                    ) : (
                      <p className={s.finePrint}>未检测到需要构建的 lockfile。</p>
                    )}
                  </div>

                  <div>
                    <div className={s.sectionHeader}>
                      <span className={s.sectionTitle}>候选必需检查</span>
                    </div>
                    <p className={cx(s.note, s.noteWarn)}>{CHECK_PRIVILEGE_NOTICE}</p>
                    {!hasTestCheck && (
                      <p className={cx(s.note, s.noteWarn)}>{NO_TEST_CHECK_WARNING}</p>
                    )}
                    {detectResult.proposal.detection.candidates.length > 0 ? (
                      detectResult.proposal.detection.candidates.map((cand) => (
                        <label key={cand.key} className={s.checkRow}>
                          <input
                            type="checkbox"
                            checked={selectedChecks.includes(cand.key)}
                            onChange={(e) =>
                              setSelectedChecks((prev) =>
                                e.target.checked
                                  ? [...prev, cand.key]
                                  : prev.filter((x) => x !== cand.key),
                              )
                            }
                          />
                          <span className={s.checkMeta}>
                            <span className={s.checkTop}>
                              <span className={s.tag}>{SOURCE_LABELS[cand.source]}</span>
                              <span className={s.tag}>{USE_LABELS[cand.use]}</span>
                              <strong>{cand.key}</strong>
                            </span>
                            <code className={s.codeInline}>{cand.command}</code>
                          </span>
                        </label>
                      ))
                    ) : (
                      <p className={s.finePrint}>未识别到候选必需检查。</p>
                    )}
                  </div>
                </>
              )}

              <div className={s.acts}>
                <ActionButton
                  type="button"
                  state={confirmSetupAction.state}
                  error={confirmSetupAction.error}
                  timedOut={confirmSetupAction.timedOut}
                  pendingLabel="确认中"
                  unavailable={
                    !selectedBranch
                      ? '请先选择合并目标分支'
                      : detectLoading
                        ? '正在识别候选检查'
                        : null
                  }
                  onClick={() => void confirmSetupAction.run()}
                >
                  确认，开始准备
                </ActionButton>
                <ActionButton
                  type="button"
                  variant="ghost"
                  state={skipSetupAction.state}
                  error={skipSetupAction.error}
                  timedOut={skipSetupAction.timedOut}
                  pendingLabel="跳过中"
                  onClick={() => void skipSetupAction.run()}
                >
                  跳过，稍后在设置里做
                </ActionButton>
                <ActionButton
                  type="button"
                  variant="ghost"
                  state={cancelWizardAction.state}
                  error={cancelWizardAction.error}
                  pendingLabel="取消中"
                  onClick={() => void cancelWizardAction.run()}
                >
                  取消导入
                </ActionButton>
              </div>
            </>
          )}
        </section>
      )}

      {/* STEP 3: Agent */}
      {activeStep === 2 && (
        <section className={s.card} aria-label="第 3 步：Agent">
          <h2>Agent</h2>
          <p className={s.lead}>检查本机已安装的编码 Agent。登录由工具自己管理，Baton 不碰凭据。</p>

          {isLookBack ? (
            <>
              <p className={s.note}>
                {completedSteps.includes('agents:skip')
                  ? '已跳过 Agent 配置，稍后可在 Agent 页管理。'
                  : `已确认使用 Agent：${(confirmedKinds ?? []).join('、') || '无'}。已提交的确认不可在此撤销。`}
              </p>
              <div className={s.acts}>
                <button
                  type="button"
                  className={b.primary}
                  onClick={() => setActiveStep(currentPersistedIndex)}
                >
                  返回当前步骤
                </button>
              </div>
            </>
          ) : (
            <>
              {agentsLoading && (
                <p className={s.hint}>
                  <span className={s.spin} aria-hidden="true" />
                  正在发现本机 Agent…
                </p>
              )}

              {agentsError && (
                <p className={cx(s.note, s.noteDanger)} role="alert">
                  {agentsError}
                </p>
              )}

              {!agentsLoading && discoveredAgents.length === 0 && !agentsError && (
                <p className={s.note}>
                  本机未发现预置 Agent 工具，你可以先跳过，稍后在 Agent 页添加或配置。
                </p>
              )}

              {discoveredAgents.length > 0 && (
                <div>
                  {discoveredAgents.map((agent) => (
                    <label key={agent.kind} className={s.agentRow}>
                      <input
                        type="checkbox"
                        checked={selectedAgentKinds.includes(agent.kind)}
                        onChange={(e) =>
                          setSelectedAgentKinds((prev) =>
                            e.target.checked
                              ? [...prev, agent.kind]
                              : prev.filter((x) => x !== agent.kind),
                          )
                        }
                      />
                      <span className={s.agentMain}>
                        <span className={s.agentTitle}>
                          <strong>{HARNESS_LABELS[agent.kind] ?? agent.kind}</strong>
                          <code className={s.codeInline}>
                            {agent.reportedVersion ?? '未知版本'}
                          </code>
                        </span>
                        <span className={s.agentSub}>{agent.path}</span>
                      </span>
                      <span className={s.badges}>
                        <span className={cx(s.tag, agent.developer ? s.tagOk : s.tagWarn)}>
                          {agent.developer ? '✓ 开发 · 已验证（沿用）' : '开发 · 待认证'}
                        </span>
                        <span className={cx(s.tag, agent.reviewer ? s.tagOk : undefined)}>
                          {agent.reviewer ? '✓ 审查 · 已验证（沿用）' : '审查 · 待认证'}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              )}

              <p className={cx(s.note, hasVerifiedDev ? undefined : s.noteWarn)}>
                {hasVerifiedDev
                  ? '至少一个 Agent 的开发角色通过认证，才能启动任务。✓ 已满足。'
                  : AGENT_GATE_NOTICE}
                {!hasVerifiedDev && onOpenAgents && (
                  <>
                    {' '}
                    <button type="button" className={s.compactBtn} onClick={onOpenAgents}>
                      前往 Agent 页
                    </button>
                  </>
                )}
              </p>

              <p className={cx(s.note, s.noteWarn)}>{quotaNotice}</p>

              <div className={s.acts}>
                <ActionButton
                  type="button"
                  state={confirmAgentsAction.state}
                  error={confirmAgentsAction.error}
                  timedOut={confirmAgentsAction.timedOut}
                  pendingLabel="提交中"
                  unavailable={agentsLoading ? '正在发现 Agent' : null}
                  onClick={() => void confirmAgentsAction.run()}
                >
                  确认并继续
                </ActionButton>
                <ActionButton
                  type="button"
                  variant="ghost"
                  state={skipAgentsAction.state}
                  error={skipAgentsAction.error}
                  timedOut={skipAgentsAction.timedOut}
                  pendingLabel="跳过中"
                  onClick={() => void skipAgentsAction.run()}
                >
                  跳过
                </ActionButton>
              </div>
            </>
          )}
        </section>
      )}

      {/* STEP 4: 知识 */}
      {activeStep === 3 && (
        <section className={s.card} aria-label="第 4 步：知识">
          <h2>项目知识（可选）</h2>
          <p className={s.lead}>
            导入的文档导入后先标为待验证 / proposed，在你验证之前不会进入 Agent 的上下文。
          </p>

          {isLookBack ? (
            <>
              <p className={s.note}>知识导入步骤已完成。</p>
              <div className={s.acts}>
                <button
                  type="button"
                  className={b.primary}
                  onClick={() => setActiveStep(currentPersistedIndex)}
                >
                  返回当前步骤
                </button>
              </div>
            </>
          ) : (
            <>
              {knowledgeLoading && (
                <p className={s.hint}>
                  <span className={s.spin} aria-hidden="true" />
                  正在读取候选文档与提交规则…
                </p>
              )}

              {knowledgeError && (
                <p className={cx(s.note, s.noteDanger)} role="alert">
                  {knowledgeError}
                </p>
              )}

              {knowledgeData && (
                <>
                  {knowledgeData.documents.length > 0 ? (
                    <div>
                      {knowledgeData.documents.map((docPath) => (
                        <label key={docPath} className={s.checkRow}>
                          <input
                            type="checkbox"
                            checked={selectedDocs.includes(docPath)}
                            onChange={(e) =>
                              setSelectedDocs((prev) =>
                                e.target.checked
                                  ? [...prev, docPath]
                                  : prev.filter((x) => x !== docPath),
                              )
                            }
                          />
                          <span className={s.checkMeta}>
                            <span className={s.checkTop}>
                              <code className={s.codeInline}>{docPath}</code>
                              <span className={s.tag}>导入后先标为待验证 / proposed</span>
                            </span>
                          </span>
                        </label>
                      ))}
                    </div>
                  ) : (
                    <p className={s.finePrint}>未检测到可导入的候选文档。</p>
                  )}

                  {knowledgeData.rules.length > 0 ? (
                    <p className={s.note}>
                      已识别提交规则来源：
                      {knowledgeData.rules.map((r) => `${r.path} (${r.kind})`).join('、')}
                      。项目规则与知识分开记录，提交说明将按规则生成。
                    </p>
                  ) : (
                    <p className={s.note}>
                      未检测到提交规则文件，提交说明将默认使用英文 Conventional Commits。
                    </p>
                  )}
                </>
              )}

              <div className={s.acts}>
                <ActionButton
                  type="button"
                  state={finishKnowledgeAction.state}
                  error={finishKnowledgeAction.error}
                  timedOut={finishKnowledgeAction.timedOut}
                  pendingLabel="完成中"
                  onClick={() => void finishKnowledgeAction.run(false)}
                >
                  完成
                </ActionButton>
                <ActionButton
                  type="button"
                  variant="ghost"
                  state={finishKnowledgeAction.state}
                  pendingLabel="跳过中"
                  onClick={() => void finishKnowledgeAction.run(true)}
                >
                  跳过
                </ActionButton>
              </div>
            </>
          )}
        </section>
      )}

      {/* COMPLETION READY VIEW */}
      {activeStep === 4 && (
        <section className={cx(s.card, s.ready)} aria-label="导入完成">
          <div className={s.readyMark} aria-hidden="true">
            ✓
          </div>
          <h2>{projectName || '项目'} 准备好了</h2>
          <p className={s.lead}>
            接下来只要一句话交代目标。合并、签名、推送都由 Baton 来，需要你决定时再叫你。
          </p>
          {skippedSetup ? (
            <p className={cx(s.note, s.noteWarn)}>
              必需检查还没确认，任务会停在草稿。可随时前往项目设置完成配置。
              {projectId && onOpenSettings && (
                <>
                  {' '}
                  <button
                    type="button"
                    className={s.compactBtn}
                    onClick={() => onOpenSettings(projectId)}
                  >
                    前往设置
                  </button>
                </>
              )}
            </p>
          ) : hasActiveJobs ? (
            <p className={s.note}>
              后台仍在准备中，现在就可以交代任务，准备好之前任务会先停在草稿。
            </p>
          ) : (
            <p className={s.note}>基础配置已就绪，可以开始交代第一个任务。</p>
          )}
          <div className={s.acts}>
            <button
              type="button"
              className={b.primary}
              onClick={() => {
                if (projectId) onSelectProject(projectId);
              }}
            >
              交代第一个任务
            </button>
          </div>
        </section>
      )}

      {/* BACKGROUND JOBS PANEL */}
      {projectId && jobs.length > 0 && (
        <aside className={s.jobsPanel} aria-label="后台准备中" aria-live="polite">
          <div className={s.sectionHeader}>
            <span className={s.sectionTitle}>
              {jobs.every((j) => j.state === 'passed')
                ? '后台准备完成'
                : `后台准备中 ${jobs.filter((j) => j.state === 'passed').length}/${jobs.length}`}
            </span>
          </div>
          {jobRetryError && (
            <p className={cx(s.note, s.noteDanger)} role="alert">
              {jobRetryError}
            </p>
          )}
          <ul className={s.jobsList}>
            {jobs.map((job) => {
              const progressText = formatJobProgress(job);
              const canRetry = job.state === 'failed' || job.state === 'interrupted';
              return (
                <li key={job.id} className={s.jobItem}>
                  <div className={s.jobInfo}>
                    <div className={s.jobTitle}>
                      {(job.state === 'running' || job.state === 'queued') && (
                        <span className={s.spin} aria-hidden="true" />
                      )}
                      <span>{JOB_KIND_LABELS[job.kind]}</span>
                      <span
                        className={cx(
                          s.tag,
                          job.state === 'passed' && s.tagOk,
                          job.state === 'interrupted' && s.tagWarn,
                          job.state === 'failed' && s.tagDanger,
                        )}
                      >
                        {JOB_STATE_LABELS[job.state]}
                      </span>
                      {progressText && <code className={s.codeInline}>{progressText}</code>}
                    </div>
                    {job.error && <span className={s.jobError}>{job.error}</span>}
                  </div>
                  {canRetry && (
                    <button
                      type="button"
                      className={s.compactBtn}
                      disabled={retryingJobId === job.id}
                      onClick={() => void handleRetryJob(job)}
                    >
                      {retryingJobId === job.id ? '重试中…' : '重试'}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </aside>
      )}
    </section>
  );
}

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { api, ApiError } from '../api';
import { cx } from '../cx';
import { ACTION_TIMEOUT_MS, useAction } from '../hooks/useAction';
import { tr as trLocale, useI18n, type Locale } from '../i18n';
import a from '../styles/alert.module.css';
import b from '../styles/button.module.css';
import type { AgentView } from '../types';
import { FirstProject, type FirstContext } from './FirstProject';
import { request } from './resolveRequest';
import { ActionButton } from './ActionButton';
import {
  CHECK_PRIVILEGE_NOTICE,
  NO_TEST_CHECK_WARNING,
  PRE_PUSH_NOTICE,
  type CheckSource,
  type CheckUse,
} from './SettingsView';
import { Mascot } from './Mascot';
import { SubpageTopline } from './TaskDetail';
import s from './OnboardingWizard.module.css';
import p from '../styles/page.module.css';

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

export interface RepoSetupInfo {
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

export interface WizardGetResult {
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

export interface WizardDetectResult {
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
  kind: 'claude' | 'codex';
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
  /** Only for old wizardProject links that may still own a saved goal. */
  savedGoal?: FirstContext;
  manualChoices?: boolean;
  /** Resume an existing incomplete wizard for this projectId. */
  initialProjectId?: string | null;
  /** Optional back/close callback when user already has active projects. */
  onClose?: () => void;
  /** Called when finishing setup or switching to an already-added project. */
  onSelectProject: (projectId: string) => void;
  /** Optional link to open the Agent fleet view. */
  onOpenAgents?: () => void;
  /** Optional link to open Settings for the imported project. */
  onOpenSettings?: (projectId: string) => void;
  /** Called when projects change (added, activated, cancelled) so parent can refresh queries. */
  onProjectsChanged?: () => void;
}

const STEP_NAMES = ['选仓库', '项目设置', 'Agent', '知识'] as const;
const STEP_NAMES_EN = ['Repository', 'Project Setup', 'Agents', 'Knowledge'] as const;

const HARNESS_LABELS: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
};

const SOURCE_LABELS: Record<CheckSource, [string, string]> = {
  package_json: ['package.json', 'package.json'],
  pyproject: ['pyproject.toml', 'pyproject.toml'],
  stack_default: ['技术栈默认', 'Stack default'],
  user: ['自定义', 'Custom'],
};

const USE_LABELS: Record<CheckUse, [string, string]> = {
  build: ['构建', 'Build'],
  typecheck: ['类型检查', 'Typecheck'],
  lint: ['代码规范', 'Lint'],
  test: ['测试', 'Test'],
};

const JOB_KIND_LABELS: Record<ProjectJobItem['kind'], [string, string]> = {
  detect: ['识别必需检查与提交规则', 'Detect required checks & commit rules'],
  deps_build: ['构建依赖缓存', 'Build dependency cache'],
  trial: ['试跑必需检查', 'Trial required checks'],
  certify: ['Agent 能力认证', 'Certify Agent capabilities'],
};

const JOB_STATE_LABELS: Record<ProjectJobItem['state'], [string, string]> = {
  queued: ['排队中', 'Queued'],
  running: ['运行中', 'Running'],
  passed: ['已通过', 'Passed'],
  failed: ['失败', 'Failed'],
  interrupted: ['已中断', 'Interrupted'],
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

function formatHead(head: HeadRef, locale?: Locale): string {
  if ('branch' in head) return head.branch;
  if ('detached' in head) return `detached@${head.detached.slice(0, 7)}`;
  return trLocale('未知分支', 'Unknown branch', locale);
}

export function formatRelativeTime(
  activityMs: number,
  nowMs = Date.now(),
  locale?: Locale,
): string {
  const diff = Math.max(0, nowMs - activityMs);
  if (diff < 60_000) return trLocale('刚刚', 'Just now', locale);
  if (diff < 3_600_000) {
    const mins = Math.floor(diff / 60_000);
    return trLocale(`${mins} 分钟前`, `${mins}m ago`, locale);
  }
  if (diff < 86_400_000) {
    const hours = Math.floor(diff / 3_600_000);
    return trLocale(`${hours} 小时前`, `${hours}h ago`, locale);
  }
  if (diff < 2 * 86_400_000) return trLocale('昨天', 'Yesterday', locale);
  if (diff < 7 * 86_400_000) {
    const days = Math.floor(diff / 86_400_000);
    return trLocale(`${days} 天前`, `${days}d ago`, locale);
  }
  const weeks = Math.floor(diff / (7 * 86_400_000));
  return trLocale(`${weeks} 周前`, `${weeks}w ago`, locale);
}

function makeUuid(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `wiz-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function describeAddError(
  err: unknown,
  locale?: Locale,
): { message: string; existingProjectId: string | null } {
  if (err instanceof ApiError) {
    if (
      ['tcc_denied', 'EACCES', 'EPERM', 'permission_denied'].includes(err.message) ||
      err.status === 403
    ) {
      return {
        message: trLocale(
          '无法访问此目录。请重选有权限的文件夹或手填仓库路径。',
          'Access denied. Choose an accessible folder or enter a repository path.',
          locale,
        ),
        existingProjectId: null,
      };
    }
    if (err.message === 'path_not_found') {
      return {
        message: trLocale(
          '路径不存在，请检查路径后重试。',
          'Path not found. Check the path and try again.',
          locale,
        ),
        existingProjectId: null,
      };
    }
    if (err.message === 'not_git_repo') {
      return {
        message: trLocale(
          '该文件夹不是 Git 仓库。',
          'This folder is not a Git repository.',
          locale,
        ),
        existingProjectId: null,
      };
    }
    if (err.message === 'bare_repo') {
      return {
        message: trLocale(
          '该路径是 bare 仓库，请选择带工作目录的 Git 仓库。',
          'This is a bare repository. Please choose a Git repository with a working tree.',
          locale,
        ),
        existingProjectId: null,
      };
    }
    if (err.message === 'no_commits') {
      return {
        message: trLocale(
          '该仓库还没有任何提交，请先创建至少一个提交。',
          'This repository has no commits yet. Create at least one commit first.',
          locale,
        ),
        existingProjectId: null,
      };
    }
    if (err.message === 'already_added') {
      const pid = typeof err.details.projectId === 'string' ? err.details.projectId : null;
      return {
        message: trLocale(
          '该仓库已作为项目添加。',
          'This repository has already been added as a project.',
          locale,
        ),
        existingProjectId: pid,
      };
    }
    return {
      message: err.message || trLocale('校验仓库失败', 'Failed to validate repository', locale),
      existingProjectId: null,
    };
  }
  return {
    message:
      err instanceof Error
        ? err.message
        : trLocale('校验仓库失败', 'Failed to validate repository', locale),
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

export function OnboardingWizard(props: OnboardingWizardProps) {
  const { savedGoal, initialProjectId } = props;
  if (savedGoal && initialProjectId)
    return (
      <FirstProject
        key={initialProjectId}
        projectId={initialProjectId}
        context={savedGoal}
        onClose={props.onClose}
        legacy={<FourSteps {...props} />}
      />
    );
  return <FourSteps key={initialProjectId ?? ''} {...props} />;
}

function FourSteps({
  manualChoices,
  initialProjectId = null,
  onClose,
  onSelectProject,
  onOpenAgents,
  onOpenSettings,
  onProjectsChanged,
}: OnboardingWizardProps) {
  const { locale, tr } = useI18n();
  const step1ErrorId = useId();
  const branchErrorId = useId();
  const visit = useRef<AbortController | null>(null);
  useEffect(() => {
    visit.current = new AbortController();
    return () => {
      visit.current?.abort();
      visit.current = null;
    };
  }, []);
  const [persistedStep, setPersistedStep] = useState<'repo' | WizardPersistedStep>(
    initialProjectId ? 'setup' : 'repo',
  );
  const [activeStep, setActiveStep] = useState<number>(initialProjectId ? 1 : 0);
  const [resumedStepIdx, setResumedStepIdx] = useState<number | null>(null);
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
  const [relocatedRoot, setRelocatedRoot] = useState<string | null>(null);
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
  const addOnlyKeyRef = useRef<{ sig: string; key: string } | null>(null);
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

  const applySetupDefaults = useCallback(
    (setup: RepoSetupInfo) => {
      setSetupInfo(setup);
      setSelectedBranch(setup.branch ?? '');
      setPushAfterMerge(!manualChoices && Boolean(setup.remote));
      setRequireSigning(Boolean(setup.signing.required || setup.signing.hasSigningKey));
    },
    [manualChoices],
  );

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
        if (state.projectId !== initialProjectId)
          throw new Error(trLocale('项目已变化', 'Project changed'));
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
          setResumedStepIdx(idx);
        }
        await refreshJobs(state.projectId);
      } catch (e) {
        if (!cancelled) {
          setResumeError(
            e instanceof Error
              ? e.message
              : trLocale('恢复向导状态失败', 'Failed to restore wizard state'),
          );
        }
      } finally {
        if (!cancelled) setResumeLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      loadedProjectIdRef.current = null;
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
          setScanError(
            e instanceof Error
              ? e.message
              : trLocale('扫描最近仓库失败', 'Failed to scan recent repositories'),
          );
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
        setSelectedChecks(manualChoices ? [] : res.proposal.detection.candidates.map((c) => c.key));
        setSelectedEcosystems(manualChoices ? [] : res.lockfiles.map((l) => l.ecosystem));
        await refreshJobs(pid);
      } catch (e) {
        setDetectError(
          e instanceof Error
            ? e.message
            : trLocale('检测项目配置失败', 'Failed to detect project configuration'),
        );
      } finally {
        setDetectLoading(false);
      }
    },
    [refreshJobs, manualChoices],
  );

  useEffect(() => {
    if (
      resumeLoading ||
      resumeError ||
      persistedStep !== 'setup' ||
      activeStep !== 1 ||
      !projectId ||
      !selectedBranch
    )
      return;
    if (detectResult && detectResult.branch === selectedBranch) return;
    void runDetect(projectId, selectedBranch);
  }, [
    resumeLoading,
    resumeError,
    persistedStep,
    activeStep,
    projectId,
    selectedBranch,
    detectResult,
    runDetect,
  ]);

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
        setSelectedAgentKinds(manualChoices ? [] : disc.agents.map((a) => a.kind));
        setRegisteredAgents(reg);
      } catch (e) {
        if (!cancelled) {
          setAgentsError(
            e instanceof Error
              ? e.message
              : trLocale('发现 Agent 失败', 'Failed to discover Agents'),
          );
        }
      } finally {
        if (!cancelled) setAgentsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [persistedStep, activeStep, projectId, manualChoices]);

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
        setSelectedDocs(
          manualChoices
            ? []
            : res.documents.filter((d) => /^(?:README(?:\.md)?|AGENTS\.md)$/i.test(d)),
        );
      } catch (e) {
        if (!cancelled) {
          setKnowledgeError(
            e instanceof Error
              ? e.message
              : trLocale('读取项目文档失败', 'Failed to read project documents'),
          );
        }
      } finally {
        if (!cancelled) setKnowledgeLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [persistedStep, activeStep, projectId, manualChoices]);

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
    if (!visit.current) return;
    const trimmed = targetPath.trim();
    if (!trimmed) {
      const msg = tr('请输入 Git 仓库路径。', 'Please enter a Git repository path.');
      setStep1Error(msg);
      setExistingProjectId(null);
      throw new Error(msg);
    }
    setStep1Error(null);
    setExistingProjectId(null);
    const sid = sessionIdRef.current ?? undefined;
    try {
      const res = await request<ProjectsAddResult>(
        'projects_add',
        {
          path: trimmed,
          ...(sid ? { wizardSessionId: sid } : {}),
        },
        visit.current.signal,
      );
      if (!visit.current) return;
      if (!res?.projectId || !res.root)
        throw new Error(tr('没有收到有效的项目回执。', 'No valid project receipt.'));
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
      const { message, existingProjectId: existing } = describeAddError(e, locale);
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
      setScanError(e instanceof Error ? e.message : tr('重新扫描失败', 'Rescan failed'));
    } finally {
      setScanning(false);
    }
  };

  const handlePickFolder = async () => {
    if (pickerBusy || !visit.current) return;
    setPickerBusy(true);
    setStep1Error(null);
    setExistingProjectId(null);
    setRelocatedRoot(null);
    try {
      const res = await api<PickFolderResult>('repo_pick_folder', {}, visit.current.signal);
      if (!visit.current) return;
      if (res.status === 'picked') {
        if (res.relocated) {
          setRelocatedRoot(res.root);
        }
        setPathInput(res.root);
        await addRepoAction.run(res.root);
      } else if (res.status === 'not_git_repo') {
        setStep1Error(tr('该文件夹不是 Git 仓库。', 'This folder is not a Git repository.'));
      } else if (res.status === 'cancelled' && !manualChoices) {
        setStep1Error(null);
      } else if (res.status === 'cancelled' || res.status === 'timeout') {
        setStep1Error(
          tr(
            '选择已取消或超时。可以重选或手填路径。',
            'Selection cancelled or timed out. Choose again or enter a path.',
          ),
        );
      } else if (res.status === 'failed') {
        setStep1Error(
          tr(
            '无法打开或访问文件夹。请重选或手填路径。',
            'Cannot open or access the folder. Choose again or enter a path.',
          ),
        );
      }
    } catch (e) {
      setStep1Error(
        e instanceof Error
          ? e.message
          : tr('打开系统文件夹选择框失败。', 'Failed to open folder picker.'),
      );
    } finally {
      setPickerBusy(false);
    }
  };

  // Step 2 actions
  const confirmSetupAction = useAction(async () => {
    if (!projectId) throw new Error(tr('缺少项目 ID', 'Missing project ID'));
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
    if (!projectId) throw new Error(tr('缺少项目 ID', 'Missing project ID'));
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

  // One explicit choice to defer all configuration. Each skipped step has its own
  // replayable receipt so a lost response cannot duplicate setup or run a job.
  const addOnly = useAction(
    async (id: string) => {
      const visitSignal = visit.current?.signal;
      if (!visitSignal || id !== projectId || persistedStep !== 'setup')
        throw new Error(tr('请刷新项目状态。', 'Refresh the project status.'));
      const key = stableKey(addOnlyKeyRef, id);
      for (const [from, to] of [
        ['setup', 'agents'],
        ['agents', 'knowledge'],
        ['knowledge', 'done'],
      ] as const) {
        visitSignal.throwIfAborted();
        const receipt = await request<{
          projectId: string;
          from: string;
          to: string;
          action: string;
        }>(
          'wizard_advance',
          { projectId: id, from, action: 'skip', idempotencyKey: key + '-' + from },
          visitSignal,
        );
        if (
          receipt?.projectId !== id ||
          receipt.from !== from ||
          receipt.to !== to ||
          receipt.action !== 'skip'
        )
          throw new Error(
            tr(
              '项目进度已变化，请刷新后核对。',
              'Setup progress changed. Refresh and check the project.',
            ),
          );
      }
    },
    { timeoutMs: 3 * ACTION_TIMEOUT_MS, onSuccess: onSelectProject },
  );
  const addingOnly = addOnly.state === 'pending' || addOnly.state === 'ok';

  // Step 3 actions
  const confirmAgentsAction = useAction(async () => {
    if (!projectId) throw new Error(tr('缺少项目 ID', 'Missing project ID'));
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
    if (!projectId) throw new Error(tr('缺少项目 ID', 'Missing project ID'));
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
    if (!projectId) throw new Error(tr('缺少项目 ID', 'Missing project ID'));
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
      setJobRetryError(e instanceof Error ? e.message : tr('重试失败', 'Retry failed'));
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

  const mainWorktreeNotice = tr(
    MAIN_WORKTREE_NOTICE,
    'Agents only work in isolated worktrees created by Baton for each task. They never run in your main working directory and never touch uncommitted changes, untracked files, ignored files, or in-progress Git operations. When the target branch is checked out in the main working directory, merging only updates it when there are no blocking conditions.',
  );
  const tccScanNotice = tr(
    TCC_SCAN_NOTICE,
    'Scanning ~/Documents or ~/Desktop may trigger a macOS permission prompt.',
  );
  const scanReadonlyNotice = tr(
    SCAN_READONLY_NOTICE,
    'Reads Git metadata only—file contents are never read, saved, or shared with Agents.',
  );
  const agentGateNotice = tr(
    AGENT_GATE_NOTICE,
    'At least one Agent must pass developer role certification before starting tasks; the start button is unavailable until then.',
  );
  const checkPrivilegeNotice = tr(
    CHECK_PRIVILEGE_NOTICE,
    'These commands come from repository files and run with your user permissions.',
  );
  const noTestCheckWarning = tr(
    NO_TEST_CHECK_WARNING,
    'The gate can only verify builds and static checks.',
  );
  const prePushNotice = tr(
    PRE_PUSH_NOTICE,
    'If the repository has a pre-push hook, it runs outside the offline sandbox with your user permissions, network access, and Git credentials when pushing (MVP boundary).',
  );
  const relocatedNotice = relocatedRoot
    ? tr(`已定位到仓库根目录 ${relocatedRoot}`, `Located repository root ${relocatedRoot}`)
    : null;
  const resumedBanner =
    resumedStepIdx !== null
      ? tr(
          `接着上次的进度：第 ${resumedStepIdx + 1} 步「${STEP_NAMES[resumedStepIdx]}」`,
          `Resuming from Step ${resumedStepIdx + 1}: ${STEP_NAMES_EN[resumedStepIdx]}`,
        )
      : null;

  const bubbleText = (() => {
    if (activeStep === 0) {
      return tr('选择要添加的本地仓库。', 'Choose a local repository to add.');
    }
    if (activeStep === 1) {
      return tr(`项目：${projectName}`, `Project: ${projectName}`);
    }
    if (activeStep === 2) {
      return tr(
        '检查本机可用的 Agent 工具；版本没变会沿用已有认证。',
        'Checking local Agent tools; existing certifications are reused if versions have not changed.',
      );
    }
    if (activeStep === 3) {
      return tr(
        '最后一步可选：导入项目文档（先标为待验证）。',
        'Optional final step: import project docs (marked as proposed first).',
      );
    }
    return tr('项目已添加。', 'Project added.');
  })();

  if (resumeLoading) {
    return (
      <section className={s.wizard} aria-label={tr('导入项目向导', 'Project import wizard')}>
        <div className={s.card}>
          <p className={s.lead}>
            {tr('正在恢复导入向导进度…', 'Restoring import wizard progress…')}
          </p>
        </div>
      </section>
    );
  }

  return (
    <section
      className={s.wizard}
      aria-label={tr('导入项目向导', 'Project import wizard')}
      data-testid="onboarding-wizard"
    >
      {onClose && <SubpageTopline sectionLabel={tr('添加项目', 'Add project')} onBack={onClose} />}
      <div className={s.topBar}>
        <div className={p.intro}>
          <Mascot mood="idle" />
          <div className={p.bubble} aria-live="polite">
            {bubbleText}
          </div>
        </div>
      </div>

      {resumeError && (
        <p className={cx(s.note, s.noteDanger)} role="alert">
          {resumeError}
        </p>
      )}
      {resumedBanner && <p className={s.note}>{resumedBanner}</p>}

      {activeStep <= 3 && (
        <nav className={s.stepper} aria-label={tr('导入步骤', 'Import steps')}>
          {STEP_NAMES.flatMap((label, idx) => {
            const done = idx < currentPersistedIndex;
            const current = idx === activeStep;
            const clickable = done || (idx === currentPersistedIndex && activeStep !== idx);
            const displayLabel = tr(label, STEP_NAMES_EN[idx]);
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
                  <span>{displayLabel}</span>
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
                  <span>{displayLabel}</span>
                </span>,
              );
            }
            return items;
          })}
        </nav>
      )}

      {/* STEP 1: 选仓库 */}
      {activeStep === 0 && (
        <section className={s.card} aria-label={tr('第 1 步：选仓库', 'Step 1: Select Repository')}>
          <h1>{tr('选一个 Git 仓库', 'Select a Git repository')}</h1>
          <p className={s.lead}>
            {tr(
              'Baton 不会改你的主工作目录，每个任务都在独立的工作区里做。',
              'Baton never modifies your main working directory; each task runs in an isolated workspace.',
            )}
          </p>

          {isLookBack ? (
            <>
              <dl className={s.kv}>
                <dt>{tr('已选仓库', 'Selected repository')}</dt>
                <dd>
                  <strong>{projectName}</strong>
                  <code>{projectRoot}</code>
                </dd>
              </dl>
              <p className={s.note}>{mainWorktreeNotice}</p>
              <div className={s.acts}>
                <button
                  type="button"
                  className={b.primary}
                  onClick={() => setActiveStep(currentPersistedIndex)}
                >
                  {tr('返回当前步骤', 'Back to current step')}
                </button>
              </div>
            </>
          ) : (
            <>
              {!pickerAvailable && (
                <div>
                  <div className={s.sectionHeader}>
                    <span className={s.sectionTitle}>
                      {tr('粘贴仓库路径', 'Paste repository path')}
                    </span>
                  </div>
                  <div className={s.inputRow}>
                    <input
                      ref={pathInputRef}
                      className={s.pathInput}
                      aria-label={tr('仓库路径', 'Repository path')}
                      aria-invalid={Boolean(step1Error)}
                      aria-describedby={step1Error ? step1ErrorId : undefined}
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
                      pendingLabel={tr('检查中', 'Checking')}
                      onClick={() => void addRepoAction.run(pathInput)}
                    >
                      {tr('下一步', 'Next')}
                    </ActionButton>
                  </div>
                </div>
              )}

              <div>
                <div className={s.sectionHeader}>
                  <span className={s.sectionTitle}>
                    {tr('本机的 Git 仓库', 'Local Git repositories')}
                  </span>
                  <span className={s.hint}>
                    {scanning ? (
                      <>
                        <span className={s.spin} aria-hidden="true" />
                        {tr('正在找…', 'Scanning…')}
                      </>
                    ) : scanResult ? (
                      <>
                        <span>
                          {tr(
                            `按最近活动排序 · 找到 ${Math.min(scanResult.items.length, 8)} 个`,
                            `Sorted by recent activity · ${Math.min(scanResult.items.length, 8)} found`,
                          )}
                        </span>
                        <button
                          type="button"
                          className={b.secondaryCompact}
                          onClick={() => void handleRescan()}
                        >
                          {tr('重新扫描', 'Rescan')}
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
                          disabled={
                            (item.imported && !(manualChoices && item.projectId)) ||
                            pickerBusy ||
                            addRepoAction.state === 'pending'
                          }
                          onClick={() => {
                            if (item.imported && item.projectId)
                              return onSelectProject(item.projectId);
                            setRelocatedRoot(null);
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
                              {item.root} · {formatHead(item.head, locale)}
                            </span>
                          </span>
                          <span className={cx(s.repoTime, item.imported && s.repoImported)}>
                            {item.imported
                              ? tr('已导入', 'Imported')
                              : formatRelativeTime(item.activity, undefined, locale)}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {scanResult && scanResult.items.length === 0 && !scanning && (
                  <p className={s.finePrint}>
                    {tr(
                      '未在常见目录中找到 Git 仓库。',
                      'No Git repositories found in common directories.',
                    )}
                  </p>
                )}

                {scanResult?.limitHit && (
                  <p className={cx(s.note, s.noteWarn)}>
                    {tr(
                      `扫描达到上限，结果不完整（已访问 ${scanResult.listed} 个目录）。`,
                      `Scan limit reached; results may be incomplete (${scanResult.listed} directories visited).`,
                    )}
                  </p>
                )}

                {scanResult && scanResult.skippedRoots.length > 0 && (
                  <p className={cx(s.note, s.noteWarn)}>
                    {tr(
                      '以下目录已跳过（未获得 macOS 访问权限）：',
                      'Skipped directories (no macOS access permission): ',
                    )}
                    {scanResult.skippedRoots.map((r) => r.root).join(tr('、', ', '))}
                  </p>
                )}

                <p className={s.finePrint}>
                  {scanReadonlyNotice}
                  {isMacOS ? ` ${tccScanNotice}` : ''}
                </p>
              </div>

              {pickerAvailable && (
                <>
                  <div className={s.pickerRow}>
                    <button
                      type="button"
                      className={b.secondary}
                      disabled={pickerBusy || addRepoAction.state === 'pending'}
                      onClick={() => void handlePickFolder()}
                    >
                      {pickerBusy
                        ? tr('等待选择文件夹…', 'Waiting for folder…')
                        : tr('选择文件夹…', 'Choose folder…')}
                    </button>
                  </div>

                  <div>
                    <div className={s.sectionHeader}>
                      <span className={s.sectionTitle}>
                        {tr('或者粘贴仓库路径', 'Or paste repository path')}
                      </span>
                    </div>
                    <div className={s.inputRow}>
                      <input
                        ref={pathInputRef}
                        disabled={pickerBusy || addRepoAction.state === 'pending'}
                        className={s.pathInput}
                        aria-label={tr('仓库路径', 'Repository path')}
                        aria-invalid={Boolean(step1Error)}
                        aria-describedby={step1Error ? step1ErrorId : undefined}
                        placeholder="/path/to/your-repo"
                        value={pathInput}
                        onChange={(e) => setPathInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') void addRepoAction.run(pathInput);
                        }}
                      />
                      <ActionButton
                        type="button"
                        disabled={pickerBusy}
                        state={addRepoAction.state}
                        pendingLabel={tr('检查中', 'Checking')}
                        onClick={() => void addRepoAction.run(pathInput)}
                      >
                        {tr('下一步', 'Next')}
                      </ActionButton>
                    </div>
                  </div>
                </>
              )}

              {relocatedNotice && <p className={s.note}>{relocatedNotice}</p>}

              {step1Error && (
                <div id={step1ErrorId} className={cx(a.fieldError, s.errorRow)} role="alert">
                  <span>{step1Error}</span>
                  {existingProjectId && (
                    <button
                      type="button"
                      className={b.secondaryCompact}
                      onClick={() => onSelectProject(existingProjectId)}
                    >
                      {tr('切换到已有项目', 'Switch to existing project')}
                    </button>
                  )}
                </div>
              )}

              <p className={s.note}>{mainWorktreeNotice}</p>
            </>
          )}
        </section>
      )}

      {/* STEP 2: 项目设置 */}
      {activeStep === 1 && (
        <section className={s.card} aria-label={tr('第 2 步：项目设置', 'Step 2: Project Setup')}>
          <div className={s.sectionHeader}>
            <h1>{tr('项目设置', 'Project setup')}</h1>
            {manualChoices && projectId && !isLookBack && !resumeError && (
              <ActionButton
                type="button"
                state={addOnly.state}
                error={addOnly.error}
                timedOut={addOnly.timedOut}
                pendingLabel={tr('添加中', 'Adding')}
                disabled={
                  addingOnly ||
                  [confirmSetupAction, skipSetupAction, cancelWizardAction].some(
                    (action) => action.state === 'pending',
                  )
                }
                onClick={() => void addOnly.run(projectId)}
              >
                {tr('仅添加项目', 'Add project only')}
              </ActionButton>
            )}
          </div>
          {!isLookBack && (
            <p className={s.lead}>
              {tr(
                '可以稍后配置分支、检查、Agent 和项目知识。',
                'You can configure the branch, checks, agents and project knowledge later.',
              )}
            </p>
          )}

          {isLookBack ? (
            <>
              <p className={s.note}>
                {skippedSetup
                  ? tr(
                      '已跳过项目设置，可稍后在项目设置页中完成检查与依赖缓存配置。',
                      'Project setup skipped. You can configure checks and dependency cache later in Project Settings.',
                    )
                  : tr(
                      `已确认项目设置（目标分支：${decision?.branch ?? selectedBranch}，已选检查：${decision?.keys.length ?? selectedChecks.length} 项）。已提交的确认不可在此撤销。`,
                      `Project setup confirmed (target branch: ${decision?.branch ?? selectedBranch}, selected checks: ${decision?.keys.length ?? selectedChecks.length}). Confirmed settings cannot be undone here.`,
                    )}
              </p>
              <div className={s.acts}>
                <button
                  type="button"
                  className={b.primary}
                  onClick={() => setActiveStep(currentPersistedIndex)}
                >
                  {tr('返回当前步骤', 'Back to current step')}
                </button>
              </div>
            </>
          ) : (
            <>
              {relocatedNotice && <p className={s.note}>{relocatedNotice}</p>}
              <p className={s.note}>{mainWorktreeNotice}</p>

              <dl className={s.kv}>
                <dt>{tr('合并目标分支', 'Merge target branch')}</dt>
                <dd>
                  {setupInfo && (setupInfo.ambiguous || setupInfo.branches.length > 1) ? (
                    <>
                      <select
                        aria-label={tr('合并目标分支', 'Merge target branch')}
                        className={s.select}
                        value={selectedBranch}
                        aria-invalid={Boolean(setupInfo.ambiguous && !selectedBranch)}
                        aria-describedby={
                          setupInfo.ambiguous && !selectedBranch ? branchErrorId : undefined
                        }
                        onChange={(e) => {
                          const next = e.target.value;
                          setSelectedBranch(next);
                          setDetectResult(null);
                        }}
                      >
                        {!selectedBranch && (
                          <option value="">
                            {tr('请选择合并目标分支…', 'Select merge target branch…')}
                          </option>
                        )}
                        {setupInfo.branches.map((br) => (
                          <option key={br} value={br}>
                            {br}
                          </option>
                        ))}
                      </select>
                      {setupInfo.ambiguous && !selectedBranch && (
                        <span id={branchErrorId} className={a.fieldError}>
                          {tr(
                            '无法自动确定默认分支，请先选择合并目标分支。',
                            'Could not determine the default branch automatically. Please select a merge target branch.',
                          )}
                        </span>
                      )}
                    </>
                  ) : (
                    <code>{selectedBranch || tr('未知', 'Unknown')}</code>
                  )}
                </dd>

                <dt>{tr('推送远程', 'Push remote')}</dt>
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
                        <span>
                          {tr(
                            '合并后自动推送（仅快进、不强制推送）',
                            'Auto-push after merge (fast-forward only, never force-push)',
                          )}
                        </span>
                      </label>
                    </>
                  ) : (
                    <span>
                      {tr(
                        '无远程，合并后不推送',
                        'No remote configured; will not push after merge',
                      )}
                    </span>
                  )}
                </dd>

                <dt>{tr('Git 身份与签名', 'Git identity & signing')}</dt>
                <dd>
                  {setupInfo?.identity.name && setupInfo?.identity.email ? (
                    <span>
                      {setupInfo.identity.name} &lt;{setupInfo.identity.email}&gt;
                    </span>
                  ) : (
                    <span className={cx(s.note, s.noteWarn)}>
                      {tr('缺少 Git 提交身份配置：', 'Missing Git commit identity: ')}
                      {[
                        !setupInfo?.identity.name && 'user.name',
                        !setupInfo?.identity.email && 'user.email',
                      ]
                        .filter(Boolean)
                        .join(tr('、', ', '))}
                    </span>
                  )}
                  <label className={s.checkRow}>
                    <input
                      type="checkbox"
                      checked={requireSigning}
                      onChange={(e) => setRequireSigning(e.target.checked)}
                    />
                    <span>
                      {tr(
                        `要求签名提交（格式：${setupInfo?.signing.format ?? 'openpgp'}）`,
                        `Require signed commits (format: ${setupInfo?.signing.format ?? 'openpgp'})`,
                      )}
                    </span>
                  </label>
                  {requireSigning && !setupInfo?.signing.hasSigningKey && (
                    <span className={cx(s.note, s.noteWarn)}>
                      {tr('未配置签名密钥', 'No signing key configured')}
                    </span>
                  )}
                </dd>
              </dl>

              {setupInfo?.prePush && <p className={cx(s.note, s.noteWarn)}>{prePushNotice}</p>}

              {detectLoading && (
                <p className={s.hint}>
                  <span className={s.spin} aria-hidden="true" />
                  {tr(
                    '正在识别依赖缓存与候选必需检查…',
                    'Detecting dependency cache and candidate required checks…',
                  )}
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
                      <span className={s.sectionTitle}>
                        {tr('依赖缓存计划', 'Dependency cache plan')}
                      </span>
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
                      <p className={s.finePrint}>
                        {tr('未检测到需要构建的 lockfile。', 'No lockfiles detected for caching.')}
                      </p>
                    )}
                  </div>

                  <div>
                    <div className={s.sectionHeader}>
                      <span className={s.sectionTitle}>
                        {tr('候选必需检查', 'Candidate required checks')}
                      </span>
                    </div>
                    <p className={cx(s.note, s.noteWarn)}>{checkPrivilegeNotice}</p>
                    {!hasTestCheck && (
                      <p className={cx(s.note, s.noteWarn)}>{noTestCheckWarning}</p>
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
                              <span className={s.tag}>{tr(...SOURCE_LABELS[cand.source])}</span>
                              <span className={s.tag}>{tr(...USE_LABELS[cand.use])}</span>
                              <strong>{cand.key}</strong>
                            </span>
                            <code className={s.codeInline}>{cand.command}</code>
                          </span>
                        </label>
                      ))
                    ) : (
                      <p className={s.finePrint}>
                        {tr('未识别到候选必需检查。', 'No candidate required checks detected.')}
                      </p>
                    )}
                  </div>
                </>
              )}

              <div className={s.acts}>
                <ActionButton
                  type="button"
                  disabled={addingOnly || addOnly.state === 'failed'}
                  state={confirmSetupAction.state}
                  error={confirmSetupAction.error}
                  timedOut={confirmSetupAction.timedOut}
                  pendingLabel={tr('确认中', 'Confirming')}
                  unavailable={
                    !selectedBranch
                      ? tr('请先选择合并目标分支', 'Select a merge target branch first')
                      : detectLoading
                        ? tr('正在识别候选检查', 'Detecting candidate checks')
                        : null
                  }
                  onClick={() => void confirmSetupAction.run()}
                >
                  {tr('确认，开始准备', 'Confirm & prepare')}
                </ActionButton>
                <ActionButton
                  type="button"
                  variant="ghost"
                  disabled={addingOnly || addOnly.state === 'failed'}
                  state={skipSetupAction.state}
                  error={skipSetupAction.error}
                  timedOut={skipSetupAction.timedOut}
                  pendingLabel={tr('跳过中', 'Skipping')}
                  onClick={() => void skipSetupAction.run()}
                >
                  {tr('跳过，继续配置 Agent', 'Skip to Agents')}
                </ActionButton>
                <ActionButton
                  type="button"
                  variant="ghost"
                  disabled={addingOnly || addOnly.state === 'failed'}
                  state={cancelWizardAction.state}
                  error={cancelWizardAction.error}
                  pendingLabel={tr('取消中', 'Cancelling')}
                  onClick={() => void cancelWizardAction.run()}
                >
                  {tr('取消导入', 'Cancel import')}
                </ActionButton>
              </div>
            </>
          )}
        </section>
      )}

      {/* STEP 3: Agent */}
      {activeStep === 2 && (
        <section className={s.card} aria-label={tr('第 3 步：Agent', 'Step 3: Agents')}>
          <h1>{tr('Agent', 'Agents')}</h1>
          <p className={s.lead}>
            {tr(
              '检查本机已安装的编码 Agent。登录由工具自己管理，Baton 不碰凭据。',
              'Checking locally installed coding Agents. Each tool manages its own login—Baton never touches credentials.',
            )}
          </p>

          {isLookBack ? (
            <>
              <p className={s.note}>
                {completedSteps.includes('agents:skip')
                  ? tr(
                      '已跳过 Agent 配置，稍后可在 Agent 页管理。',
                      'Agent setup skipped. You can manage Agents later on the Agents page.',
                    )
                  : tr(
                      `已确认使用 Agent：${(confirmedKinds ?? []).join('、') || '无'}。已提交的确认不可在此撤销。`,
                      `Confirmed Agents: ${(confirmedKinds ?? []).join(', ') || 'None'}. Confirmed selections cannot be undone here.`,
                    )}
              </p>
              <div className={s.acts}>
                <button
                  type="button"
                  className={b.primary}
                  onClick={() => setActiveStep(currentPersistedIndex)}
                >
                  {tr('返回当前步骤', 'Back to current step')}
                </button>
              </div>
            </>
          ) : (
            <>
              {agentsLoading && (
                <p className={s.hint}>
                  <span className={s.spin} aria-hidden="true" />
                  {tr('正在发现本机 Agent…', 'Discovering local Agents…')}
                </p>
              )}

              {agentsError && (
                <p className={cx(s.note, s.noteDanger)} role="alert">
                  {agentsError}
                </p>
              )}

              {!agentsLoading && discoveredAgents.length === 0 && !agentsError && (
                <p className={s.note}>
                  {tr(
                    '本机未发现预置 Agent 工具，你可以先跳过，稍后在 Agent 页添加或配置。',
                    'No supported Agent tools found locally. You can skip for now and add or configure them later on the Agents page.',
                  )}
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
                            {agent.reportedVersion ?? tr('未知版本', 'Unknown version')}
                          </code>
                        </span>
                        <span className={s.agentSub}>{agent.path}</span>
                      </span>
                      <span className={s.badges}>
                        <span className={cx(s.tag, agent.developer ? s.tagOk : s.tagWarn)}>
                          {agent.developer
                            ? tr('开发 · 已验证（沿用）', 'Dev · Verified (reused)')
                            : tr('开发 · 待认证', 'Dev · Uncertified')}
                        </span>
                        <span className={cx(s.tag, agent.reviewer ? s.tagOk : undefined)}>
                          {agent.reviewer
                            ? tr('审查 · 已验证（沿用）', 'Review · Verified (reused)')
                            : tr('审查 · 待认证', 'Review · Uncertified')}
                        </span>
                      </span>
                    </label>
                  ))}
                </div>
              )}

              <p className={cx(s.note, hasVerifiedDev ? undefined : s.noteWarn)}>
                {hasVerifiedDev
                  ? tr(
                      '至少一个 Agent 的开发角色通过认证，才能启动任务。✓ 已满足。',
                      'At least one Agent must pass developer certification before starting tasks. ✓ Met.',
                    )
                  : agentGateNotice}
                {!hasVerifiedDev && onOpenAgents && (
                  <>
                    {' '}
                    <button type="button" className={b.secondaryCompact} onClick={onOpenAgents}>
                      {tr('前往 Agent 页', 'Open Agents page')}
                    </button>
                  </>
                )}
              </p>

              <p className={cx(s.note, s.noteWarn)}>
                {quotaNotice === CERTIFY_QUOTA_NOTICE
                  ? tr(CERTIFY_QUOTA_NOTICE, 'Certification calls a real model and consumes quota')
                  : quotaNotice}
              </p>

              <div className={s.acts}>
                <ActionButton
                  type="button"
                  state={confirmAgentsAction.state}
                  error={confirmAgentsAction.error}
                  timedOut={confirmAgentsAction.timedOut}
                  pendingLabel={tr('提交中', 'Submitting')}
                  unavailable={agentsLoading ? tr('正在发现 Agent', 'Discovering Agents') : null}
                  onClick={() => void confirmAgentsAction.run()}
                >
                  {tr('确认并继续', 'Confirm & continue')}
                </ActionButton>
                <ActionButton
                  type="button"
                  variant="ghost"
                  state={skipAgentsAction.state}
                  error={skipAgentsAction.error}
                  timedOut={skipAgentsAction.timedOut}
                  pendingLabel={tr('跳过中', 'Skipping')}
                  onClick={() => void skipAgentsAction.run()}
                >
                  {tr('跳过', 'Skip')}
                </ActionButton>
              </div>
            </>
          )}
        </section>
      )}

      {/* STEP 4: 知识 */}
      {activeStep === 3 && (
        <section className={s.card} aria-label={tr('第 4 步：知识', 'Step 4: Knowledge')}>
          <h1>{tr('项目知识（可选）', 'Project knowledge (optional)')}</h1>
          <p className={s.lead}>
            {tr(
              '导入的文档导入后先标为待验证 / proposed，在你验证之前不会进入 Agent 的上下文。',
              'Imported documents are marked as proposed first and will not enter Agent context until you verify them.',
            )}
          </p>

          {isLookBack ? (
            <>
              <p className={s.note}>
                {tr('知识导入步骤已完成。', 'Knowledge import step completed.')}
              </p>
              <div className={s.acts}>
                <button
                  type="button"
                  className={b.primary}
                  onClick={() => setActiveStep(currentPersistedIndex)}
                >
                  {tr('返回当前步骤', 'Back to current step')}
                </button>
              </div>
            </>
          ) : (
            <>
              {knowledgeLoading && (
                <p className={s.hint}>
                  <span className={s.spin} aria-hidden="true" />
                  {tr(
                    '正在读取候选文档与提交规则…',
                    'Reading candidate documents and commit rules…',
                  )}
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
                              <span className={s.tag}>
                                {tr(
                                  '导入后先标为待验证 / proposed',
                                  'Marked as proposed on import',
                                )}
                              </span>
                            </span>
                          </span>
                        </label>
                      ))}
                    </div>
                  ) : (
                    <p className={s.finePrint}>
                      {tr(
                        '未检测到可导入的候选文档。',
                        'No candidate documents detected for import.',
                      )}
                    </p>
                  )}

                  {knowledgeData.rules.length > 0 ? (
                    <p className={s.note}>
                      {tr(
                        `已识别提交规则来源：${knowledgeData.rules.map((r) => `${r.path} (${r.kind})`).join('、')}。项目规则与知识分开记录，提交说明将按规则生成。`,
                        `Detected commit rule sources: ${knowledgeData.rules.map((r) => `${r.path} (${r.kind})`).join(', ')}. Project rules are stored separately from knowledge and used to generate commit messages.`,
                      )}
                    </p>
                  ) : (
                    <p className={s.note}>
                      {tr(
                        '未检测到提交规则文件，提交说明将默认使用英文 Conventional Commits。',
                        'No commit rule files detected. Commit messages will default to English Conventional Commits.',
                      )}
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
                  pendingLabel={tr('完成中', 'Finishing')}
                  onClick={() => void finishKnowledgeAction.run(false)}
                >
                  {tr('完成', 'Finish')}
                </ActionButton>
                <ActionButton
                  type="button"
                  variant="ghost"
                  state={finishKnowledgeAction.state}
                  pendingLabel={tr('跳过中', 'Skipping')}
                  onClick={() => void finishKnowledgeAction.run(true)}
                >
                  {tr('跳过', 'Skip')}
                </ActionButton>
              </div>
            </>
          )}
        </section>
      )}

      {/* COMPLETION READY VIEW */}
      {activeStep === 4 && (
        <section className={cx(s.card, s.ready)} aria-label={tr('导入完成', 'Import complete')}>
          <div className={s.readyMark} aria-hidden="true">
            ✓
          </div>
          <h1>{tr(`${projectName || '项目'} 准备好了`, `${projectName || 'Project'} is ready`)}</h1>
          {skippedSetup ? (
            <p className={cx(s.note, s.noteWarn)}>
              {tr(
                '必需检查还没确认，任务会停在草稿。可随时前往项目设置完成配置。',
                'Required checks are not confirmed yet, so tasks will stay in draft. You can finish setup anytime in Project Settings.',
              )}
              {projectId && onOpenSettings && (
                <>
                  {' '}
                  <button
                    type="button"
                    className={b.secondaryCompact}
                    onClick={() => onOpenSettings(projectId)}
                  >
                    {tr('前往设置', 'Open Settings')}
                  </button>
                </>
              )}
            </p>
          ) : hasActiveJobs ? (
            <p className={s.note}>
              {tr(
                '项目仍在后台准备中，可以先进入项目。',
                'You can open the project while setup continues in the background.',
              )}
            </p>
          ) : (
            <p className={s.note}>
              {tr(
                '可以随时在项目设置中调整配置。',
                'You can change these options in Project Settings at any time.',
              )}
            </p>
          )}
          <div className={s.acts}>
            <button
              type="button"
              className={b.primary}
              onClick={() => {
                if (projectId) onSelectProject(projectId);
              }}
            >
              {tr('进入项目', 'Open project')}
            </button>
          </div>
        </section>
      )}

      {/* BACKGROUND JOBS PANEL */}
      {projectId && jobs.length > 0 && (
        <aside
          className={s.jobsPanel}
          aria-label={tr('后台准备中', 'Background preparation')}
          aria-live="polite"
        >
          <div className={s.sectionHeader}>
            <span className={s.sectionTitle}>
              {jobs.every((j) => j.state === 'passed')
                ? tr('后台准备完成', 'Background preparation complete')
                : tr(
                    `后台准备中 ${jobs.filter((j) => j.state === 'passed').length}/${jobs.length}`,
                    `Preparing in background ${jobs.filter((j) => j.state === 'passed').length}/${jobs.length}`,
                  )}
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
                      <span>{tr(...JOB_KIND_LABELS[job.kind])}</span>
                      <span
                        className={cx(
                          s.tag,
                          job.state === 'passed' && s.tagOk,
                          job.state === 'interrupted' && s.tagWarn,
                          job.state === 'failed' && s.tagDanger,
                        )}
                      >
                        {tr(...JOB_STATE_LABELS[job.state])}
                      </span>
                      {progressText && <code className={s.codeInline}>{progressText}</code>}
                    </div>
                    {job.error && <span className={s.jobError}>{job.error}</span>}
                  </div>
                  {canRetry && (
                    <button
                      type="button"
                      className={b.secondaryCompact}
                      disabled={retryingJobId === job.id}
                      onClick={() => void handleRetryJob(job)}
                    >
                      {retryingJobId === job.id ? tr('重试中…', 'Retrying…') : tr('重试', 'Retry')}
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

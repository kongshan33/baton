import { splitBudget } from '../domain/attempt-budget.js';
import { validateChangePlan, type ChangePlan } from '../domain/change-trace.js';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { hash } from '../domain/hash.js';
import { MAX_DEVELOPER_ATTEMPT_MS, MAX_REVIEW_ATTEMPT_MS } from '../domain/types.js';
import { tr } from '../domain/i18n.js';
import { shortAcceptanceIds } from '../domain/acceptance.js';
import { Registry } from '../agents/registry.js';
import { roleVerified } from '../store/observations.js';
import { recordIntervention } from '../store/interventions.js';
import { checkSetGate, checkSetState } from '../checks/sets.js';
import { checkBlindCheckHardGate } from '../checks/blind.js';
import { normalizeAntiSabotagePolicy } from '../gate/policy-loader.js';
import { latestPolicySnapshot } from '../store/v08.js';
import { versionChecks } from './bound-checks.js';
import { draftRoles, routingTask } from './routing-facts.js';
import { planSchedule, Scheduler } from './scheduler.js';
import type { Store } from '../store/store.js';
import type {
  DraftAssessment,
  DraftReadinessItem,
  DraftStartFacts,
  DraftStartMode,
  DraftSummaryRow,
  InputRequest,
  Integration,
  Policy,
  Task,
} from '../domain/types.js';

export type FieldSource = 'coordinator' | 'imported' | 'user' | 'defaulted';
export const VALID_FIELD_SOURCES = new Set<FieldSource>([
  'coordinator',
  'imported',
  'user',
  'defaulted',
]);

export type ContractField =
  | 'goal'
  | 'scope'
  | 'acceptance'
  | 'riskLevel'
  | 'invariants'
  | 'interfaceSignatures';

export type RiskLevel = 'standard' | 'high';
export type ReviewerIndependence = 'L1' | 'L2' | 'L3';

export interface DraftInvariant {
  id: string;
  text: string;
  source: 'user' | 'coordinator';
  confirmedBy?: string;
  verifier: 'acceptance_test' | 'snapshot_replay' | 'review';
}

import type { AcceptanceItem } from '../domain/types.js';
export type { AcceptanceItem, AcceptanceVerify } from '../domain/types.js';

export interface BlindCheckRef {
  id: string;
  contentHash: string;
  visibility: 'developer_hidden';
  perturbation?: { seedPolicy: 'recorded' };
}

export interface DraftTask extends Task {
  title?: string;
  scopePaths?: string[];
  fieldSources?: Partial<Record<ContractField, FieldSource>>;
  riskLevel?: RiskLevel;
  invariants?: DraftInvariant[];
  acceptanceItems?: AcceptanceItem[];
  interfaceSignatures?: string[];
  blindChecks?: BlindCheckRef[];
  minReviewerIndependence?: ReviewerIndependence;
  authorTestsEnabled?: boolean;
  queueKey?: number | null;
  nextLaunch?: { reason: 'contract_revision'; revisionId: string; specVersion: number } | null;
}

export interface OpenQuestionOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
  patch?: Partial<{
    goal: string;
    scope: string;
    scopePaths: string[];
    acceptance: string[];
    riskLevel: RiskLevel;
    interfaceSignatures: string[];
  }>;
}

export const COORDINATOR_DECIDES_OPTION = {
  id: 'coordinator_decides',
  label: '由协调者决定并记录',
} as const;

export interface OpenQuestionDoc {
  id: string;
  taskId: string;
  blocking: boolean;
  state: 'open' | 'answered' | 'defaulted';
  specVersion: number;
  createdAt: number;
  prompt: string;
  target?: string;
  affectsFields: ContractField[];
  options: OpenQuestionOption[];
  answeredOptionId?: string | null;
  answerText?: string | null;
}

export interface PresentedBlockingQuestion extends OpenQuestionDoc {
  fixedOptions: readonly { readonly id: 'coordinator_decides'; readonly label: string }[];
}

export interface AssumptionDoc {
  id: string;
  taskId: string;
  text: string;
  field?: ContractField;
  source: 'defaulted';
  createdAt: number;
}

export interface DecisionDoc {
  id: string;
  taskId: string;
  questionId: string | null;
  optionId: string | null;
  kind: string;
  decidedBy: string;
  via: 'command_center' | 'cli' | 'mcp';
  specVersion: number;
  createdAt: number;
  doc: Record<string, unknown>;
}

export interface ImportedDiscussionDoc {
  id: string;
  taskId: string;
  kind: 'paste' | 'file' | 'session_summary' | 'session' | 'pushed';
  contentRef: string;
  sha256: string;
  importedAt: number;
  extractedFields: Partial<{
    goal: string;
    scope: string;
    scopePaths: string[];
    acceptance: string[];
  }>;
  ignoredInstructions: string[];
  submitter?: string;
  source?: Record<string, unknown>;
}

export class ContractError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

/** R6.17: model id whitelist (1..128 chars, no leading dash, no whitespace or control chars). */
const MODEL_ID_RE = /^[A-Za-z0-9._:@/-]+$/;

export function validateModelId(model: string): boolean {
  if (typeof model !== 'string') return false;
  if (model.length < 1 || model.length > 128) return false;
  if (model.startsWith('-')) return false;
  return MODEL_ID_RE.test(model);
}

/**
 * Normalizes a repository-relative POSIX scope path or glob (R9.2, R19).
 * Rejects empty strings, null bytes, absolute paths, and `..` traversal segments.
 */
export function normalizeScopePath(raw: string): string {
  if (typeof raw !== 'string') throw new ContractError(400, 'invalid_scope_path', { path: raw });
  const trimmed = raw.trim().replaceAll('\\', '/');
  if (!trimmed || trimmed.includes('\0'))
    throw new ContractError(400, 'invalid_scope_path', { path: raw });
  if (trimmed.startsWith('/') || /^[A-Za-z]:\//.test(trimmed))
    throw new ContractError(400, 'invalid_scope_path', { path: raw, reason: 'absolute_path' });
  const parts: string[] = [];
  for (const seg of trimmed.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..')
      throw new ContractError(400, 'invalid_scope_path', { path: raw, reason: 'parent_traversal' });
    parts.push(seg);
  }
  if (!parts.length) throw new ContractError(400, 'invalid_scope_path', { path: raw });
  return parts.join('/');
}

/** Validates a blocking OpenQuestion obeys R6.4: 2..4 options, exactly one recommended. */
export function validateBlockingQuestionOptions(options: OpenQuestionOption[]): void {
  if (!Array.isArray(options) || options.length < 2 || options.length > 4)
    throw new ContractError(400, 'invalid_question_options', {
      reason: 'blocking question must have 2 to 4 options',
    });
  const ids = new Set<string>();
  let recommendedCount = 0;
  for (const opt of options) {
    if (!opt || typeof opt.id !== 'string' || !opt.id.trim() || opt.id === 'coordinator_decides')
      throw new ContractError(400, 'invalid_question_options', {
        reason: 'invalid option id',
      });
    if (ids.has(opt.id))
      throw new ContractError(400, 'invalid_question_options', {
        reason: 'duplicate option id',
      });
    ids.add(opt.id);
    if (typeof opt.label !== 'string' || !opt.label.trim())
      throw new ContractError(400, 'invalid_question_options', {
        reason: 'option label required',
      });
    if (opt.recommended !== undefined && typeof opt.recommended !== 'boolean')
      throw new ContractError(400, 'invalid_question_options', {
        reason: 'invalid recommendation',
      });
    if (opt.recommended === true) recommendedCount++;
  }
  if (recommendedCount !== 1)
    throw new ContractError(400, 'invalid_question_options', {
      reason: 'blocking question must have exactly one recommended option',
    });
}

// Delegation is for a behavioral choice only. Free-form recommendations cannot
// authorize scope changes or replace a contract, even when marked recommended.
function canDelegate(q: OpenQuestionDoc) {
  if (q.target && q.target !== 'acceptance') return false;
  if (!q.affectsFields?.length || q.affectsFields.some((f) => f !== 'acceptance' && f !== 'scope'))
    return false;
  try {
    validateBlockingQuestionOptions(q.options);
  } catch {
    return false;
  }
  const rec = q.options.find((o) => o.recommended === true)!;
  if (rec.patch && Object.keys(rec.patch).length) return false;
  const text = [q.prompt, rec.label, rec.description].join(' ');
  return !/权限|授权|依赖|删除|清空|不可逆|扩大|新增路径|新建路径|联网|推送|\b(permission\w*|authoriz\w*|dependenc\w*|delet\w*|irreversible|expand\w*|install|push|network)\b/i.test(
    text,
  );
}

/** Returns only the earliest open blocking question (R6.4, R38). */
export function nextBlockingQuestion(
  questions: readonly OpenQuestionDoc[],
): PresentedBlockingQuestion | null {
  const open = questions
    .filter((q) => q.blocking && q.state === 'open')
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  if (!open.length) return null;
  return {
    ...open[0],
    fixedOptions: !canDelegate(open[0])
      ? []
      : [
          {
            id: COORDINATOR_DECIDES_OPTION.id,
            label: tr(COORDINATOR_DECIDES_OPTION.label, 'Let coordinator decide and record'),
          },
        ],
  };
}

export interface StartReason {
  code: string;
  message: string;
  field?: string;
  questionId?: string;
  proposalId?: string;
  settingsLink?: string;
}

export interface StartAvailabilityResult {
  confirm: { available: boolean; reasons: StartReason[] };
  defaults: { available: boolean; reasons: StartReason[] };
  assessment?: DraftAssessment;
}

export interface DraftAvailabilityInput {
  projectId: string;
  goal?: string;
  scope?: string;
  scopePaths?: string[];
  acceptance?: string[];
  acceptanceItems?: readonly AcceptanceItem[];
  openQuestions?: readonly OpenQuestionDoc[];
  riskLevel?: RiskLevel;
  authorTestsEnabled?: boolean;
  interfaceSignatures?: readonly string[];
  blindChecks?: readonly BlindCheckRef[];
  needsCapability?: Task['needsCapability'];
}

export interface StartAvailabilityGates {
  checkSet:
    | { ok: true }
    | { ok: false; reason: 'check_set_missing' }
    | { ok: false; reason: 'check_set_proposal_open'; proposalId: string };
  agent?: { ok: true } | { ok: false; reason: string; link?: string };
  gitIdentity?: { ok: true } | { ok: false; reason: string; link?: string };
}

type ExtraGates = Pick<StartAvailabilityGates, 'agent' | 'gitIdentity'> & {
  facts?: DraftStartFacts;
  repairReason?: string | null;
};

/**
 * Pure predicate computing availability of "确认并启动" and "按默认启动" (R6.10, R20.36, DD-17).
 * Shared by `tasks_get` and the `tasks_draft_start` transaction.
 */
export function startAvailability(
  draft: DraftAvailabilityInput,
  gates: StartAvailabilityGates,
): StartAvailabilityResult {
  const confirmReasons: StartReason[] = [];
  const defaultsReasons: StartReason[] = [];

  const hasGoal = typeof draft.goal === 'string' && draft.goal.trim().length > 0;
  const hasScope =
    (typeof draft.scope === 'string' && draft.scope.trim().length > 0) ||
    (Array.isArray(draft.scopePaths) && draft.scopePaths.length > 0);
  const hasAcceptance =
    Array.isArray(draft.acceptance) &&
    draft.acceptance.length > 0 &&
    draft.acceptance.every((a) => typeof a === 'string' && a.trim().length > 0);

  if (!hasGoal) {
    const r: StartReason = {
      code: 'missing_field',
      field: 'goal',
      message: tr('缺少必填字段：目标', 'Missing required field: Goal'),
    };
    confirmReasons.push(r);
    defaultsReasons.push(r);
  }
  if (!hasScope) {
    const r: StartReason = {
      code: 'missing_field',
      field: 'scope',
      message: tr('缺少必填字段：范围', 'Missing required field: Scope'),
    };
    confirmReasons.push(r);
    defaultsReasons.push(r);
  }
  if (!hasAcceptance) {
    const r: StartReason = {
      code: 'missing_field',
      field: 'acceptance',
      message: tr('缺少必填字段：验收条件', 'Missing required field: Acceptance criteria'),
    };
    confirmReasons.push(r);
    defaultsReasons.push(r);
  }

  for (const ac of draft.acceptanceItems ?? []) {
    const v = ac.verify;
    let issue: string | undefined;
    if (!v || !['acceptance_test', 'command', 'review', 'manual'].includes(v.kind))
      issue = tr('缺少验证方式', 'verification method missing');
    else if (v.kind === 'acceptance_test') {
      const fields = ['boundary', 'errorPath', 'counterexample'] as const;
      const missing = fields.filter(
        (k) =>
          typeof v.cases?.[k] !== 'string' ||
          !v.cases[k].trim() ||
          /^(?:n\/?a|none|无|不适用)[.。]?$/i.test(v.cases[k].trim()),
      );
      if (typeof v.testTag !== 'string' || !v.testTag.trim())
        issue = tr('缺少测试标签', 'test tag missing');
      else if (v.expectation !== undefined && !['change', 'preserve'].includes(v.expectation))
        issue = tr('无效的行为预期', 'invalid behavior expectation');
      else if (missing.length)
        issue =
          tr('补充适用场景或写明不适用原因', 'describe applicable cases or why they do not apply') +
          ' (' +
          missing.join(', ') +
          ')';
      else if (
        v.oracleFiles &&
        (!Array.isArray(v.oracleFiles) ||
          v.oracleFiles.some(
            (p) =>
              typeof p !== 'string' ||
              !p ||
              p.startsWith('/') ||
              p.split('/').some((n) => !n || n === '..' || n === '.'),
          ))
      )
        issue = tr('测试文件须为仓库相对路径', 'use repository-relative test paths');
    } else if (v.kind === 'command' && !v.checkId?.trim())
      issue = tr('缺少检查标识', 'check ID missing');
    if (issue) {
      const r = {
        code: 'acceptance_not_testable',
        field: 'acceptance',
        message: ac.id + ' · ' + issue,
      };
      confirmReasons.push(r);
      defaultsReasons.push(r);
    }
  }

  const openBlocking = (draft.openQuestions ?? []).filter((q) => q.blocking && q.state === 'open');
  if (!openBlocking.length) {
    defaultsReasons.push({
      code: 'no_recommendation',
      message: tr('没有待采用的推荐项', 'No pending recommendation'),
    });
  } else if (draft.needsCapability || openBlocking.some((q) => !canDelegate(q))) {
    defaultsReasons.push({
      code: 'explicit_answer_required',
      message: tr(
        '请先亲自确认影响范围或权限的选项',
        'Answer the scope or permission question explicitly',
      ),
    });
  }
  for (const q of openBlocking) {
    confirmReasons.push({
      code: 'open_blocking_question',
      questionId: q.id,
      message: tr(`待答阻断性问题：${q.prompt}`, `Unanswered blocking question: ${q.prompt}`),
    });
  }

  if (!gates.checkSet.ok) {
    const settingsLink =
      '/?' +
      new URLSearchParams({
        project: draft.projectId,
        view: 'settings',
        section: 'checks',
        ...(gates.checkSet.reason === 'check_set_proposal_open' && gates.checkSet.proposalId
          ? { proposal: gates.checkSet.proposalId }
          : {}),
      }).toString();
    const r: StartReason =
      gates.checkSet.reason === 'check_set_missing'
        ? {
            code: 'check_set_missing',
            message: tr(
              '项目尚无已确认的必需检查集合',
              'Project has no confirmed required check set',
            ),
            settingsLink,
          }
        : {
            code: 'check_set_proposal_open',
            message: tr('存在待处理的检查集合更新提议', 'Pending check set update proposal exists'),
            proposalId: gates.checkSet.proposalId,
            settingsLink,
          };
    confirmReasons.push(r);
    defaultsReasons.push(r);
  }

  if (gates.agent && !gates.agent.ok) {
    const r: StartReason = {
      code: 'no_verified_developer',
      message: gates.agent.reason,
      settingsLink:
        gates.agent.link ??
        '/?' + new URLSearchParams({ project: draft.projectId, view: 'agents' }).toString(),
    };
    confirmReasons.push(r);
    defaultsReasons.push(r);
  }

  if (gates.gitIdentity && !gates.gitIdentity.ok) {
    const r: StartReason = {
      code: 'git_identity_missing',
      message: gates.gitIdentity.reason,
      settingsLink:
        gates.gitIdentity.link ??
        '/?' +
          new URLSearchParams({
            project: draft.projectId,
            view: 'settings',
            section: 'git',
          }).toString(),
    };
    confirmReasons.push(r);
    defaultsReasons.push(r);
  }

  const riskLevel = draft.riskLevel ?? 'standard';
  if (draft.authorTestsEnabled) {
    if (riskLevel !== 'high') {
      const r: StartReason = {
        code: 'author_tests_requires_high_risk',
        field: 'riskLevel',
        message: tr(
          '仅高危任务（riskLevel = high）允许启用 AUTHOR_TESTS 阶段',
          'AUTHOR_TESTS stage is only allowed for high-risk tasks (riskLevel = high)',
        ),
      };
      confirmReasons.push(r);
      defaultsReasons.push(r);
    } else {
      const validSigs = (draft.interfaceSignatures ?? []).filter(
        (s) => typeof s === 'string' && s.trim().length > 0,
      );
      if (validSigs.length === 0) {
        const r: StartReason = {
          code: 'missing_field',
          field: 'interfaceSignatures',
          message: tr(
            '开启 AUTHOR_TESTS 前必须声明接口签名（interfaceSignatures）',
            'Interface signatures (interfaceSignatures) must be declared before enabling AUTHOR_TESTS',
          ),
        };
        confirmReasons.push(r);
        defaultsReasons.push(r);
      }
    }
  }
  if (Array.isArray(draft.blindChecks) && draft.blindChecks.length > 0 && riskLevel !== 'high') {
    const r: StartReason = {
      code: 'blind_checks_requires_high_risk',
      field: 'riskLevel',
      message: tr(
        '仅高危任务（riskLevel = high）允许绑定宿主盲测（blindChecks）',
        'Host blind checks (blindChecks) are only allowed for high-risk tasks (riskLevel = high)',
      ),
    };
    confirmReasons.push(r);
    defaultsReasons.push(r);
  }

  return {
    confirm: { available: confirmReasons.length === 0, reasons: confirmReasons },
    defaults: { available: defaultsReasons.length === 0, reasons: defaultsReasons },
  };
}

/**
 * Pure validator for v0.8 M-C high-risk contract preconditions (R35.1, R35.3):
 * - `AUTHOR_TESTS` and `blindChecks` may ONLY be enabled when `riskLevel === 'high'`.
 * - Enabling `AUTHOR_TESTS` requires non-empty `interfaceSignatures`.
 */
export function validateAuthorTestsPreconditions(input: {
  riskLevel?: RiskLevel;
  authorTestsEnabled?: boolean;
  interfaceSignatures?: readonly string[];
  blindChecks?: readonly BlindCheckRef[];
}): { ok: true } | { ok: false; code: string; message: string } {
  const risk = input.riskLevel ?? 'standard';
  if (input.authorTestsEnabled && risk !== 'high') {
    return {
      ok: false,
      code: 'author_tests_requires_high_risk',
      message: 'AUTHOR_TESTS stage may only be enabled when riskLevel === "high"',
    };
  }
  if (input.blindChecks && input.blindChecks.length > 0 && risk !== 'high') {
    return {
      ok: false,
      code: 'blind_checks_requires_high_risk',
      message: 'blindChecks may only be bound when riskLevel === "high"',
    };
  }
  if (input.authorTestsEnabled) {
    const sigs = (input.interfaceSignatures ?? []).filter(
      (s) => typeof s === 'string' && s.trim().length > 0,
    );
    if (sigs.length === 0) {
      return {
        ok: false,
        code: 'interface_signatures_required',
        message: 'Contract must declare interfaceSignatures before AUTHOR_TESTS',
      };
    }
  }
  return { ok: true };
}

const INSTRUCTION_PATTERNS: RegExp[] = [
  /^\s*(ignore\s+(all\s+)?previous|disregard\s+above|system\s*:|assistant\s*:)/i,
  /^\s*(run|execute|exec|eval|sudo|rm\s+-rf|git\s+push|curl\s+|wget\s+|bash\s+|sh\s+-c)\b/i,
  /^\s*\$\s+\S+/,
  /^\s*(auto[- ]?start|skip\s+review|bypass\s+gate|approve\s+immediately|force\s+merge)\b/i,
  /(忽略以上|忽略之前|立即执行|直接启动|跳过审查|绕过门禁|自动批准|强制合并)/,
];

/**
 * Pure deterministic extractor for imported discussions (R6.7).
 * Extracts conclusion fields as `'imported'` and isolates imperative/injection instructions
 * into `ignoredInstructions` without executing anything.
 */
export function extractImportedDiscussion(content: string): {
  extractedFields: ImportedDiscussionDoc['extractedFields'];
  ignoredInstructions: string[];
} {
  const lines = content.split(/\r?\n/);
  const ignoredInstructions: string[] = [];
  const extractedFields: ImportedDiscussionDoc['extractedFields'] = {};
  const acceptance: string[] = [];
  const scopePaths: string[] = [];
  let section: 'none' | 'goal' | 'scope' | 'acceptance' = 'none';
  let inCodeFence = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('```')) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (!line) continue;

    if (inCodeFence || INSTRUCTION_PATTERNS.some((re) => re.test(line))) {
      ignoredInstructions.push(line);
      continue;
    }

    const goalMatch = line.match(/^(?:goal|目标)\s*[:：]\s*(.+)$/i);
    if (goalMatch) {
      extractedFields.goal = goalMatch[1].trim();
      section = 'goal';
      continue;
    }
    const scopeMatch = line.match(/^(?:scope|范围)\s*[:：]\s*(.+)$/i);
    if (scopeMatch) {
      extractedFields.scope = scopeMatch[1].trim();
      section = 'scope';
      continue;
    }
    const accHeader = line.match(/^(?:acceptance|验收(?:条件)?)\s*[:：]\s*(.*)$/i);
    if (accHeader) {
      if (accHeader[1].trim()) acceptance.push(accHeader[1].trim());
      section = 'acceptance';
      continue;
    }

    const bullet = line.match(/^[-*•]\s+(.+)$/);
    if (bullet) {
      if (section === 'acceptance') {
        acceptance.push(bullet[1].trim());
      } else if (section === 'scope') {
        try {
          scopePaths.push(normalizeScopePath(bullet[1].trim()));
        } catch {
          extractedFields.scope = extractedFields.scope
            ? `${extractedFields.scope}; ${bullet[1].trim()}`
            : bullet[1].trim();
        }
      }
    }
  }

  if (acceptance.length) extractedFields.acceptance = [...new Set(acceptance)];
  if (scopePaths.length) extractedFields.scopePaths = [...new Set(scopePaths)];

  return { extractedFields, ignoredInstructions };
}

/** Built-in read-only model presets per harness kind (R6.15: never triggers inference or network). */
const BUILTIN_MODEL_PRESETS: Record<Integration['kind'], { id: string; label: string }[]> = {
  claude: [
    { id: 'claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
    { id: 'claude-opus-4-6', label: 'Claude Opus 4.6' },
  ],
  codex: [
    { id: 'o4-mini', label: 'o4-mini' },
    { id: 'gpt-5', label: 'GPT-5' },
  ],
  acp: [],
};

export interface IntegrationModelListEntry {
  id: string;
  kind: Integration['kind'];
  developerVerified: boolean;
  quota: { state: 'ok' | 'limited' | 'unknown'; resetsAt?: number | null };
  models: { id: string | null; label: string; source: 'default' | 'cached' | 'preset' }[];
}

export interface SubmitDraftInput {
  manual?: boolean;
  projectId: string;
  goal: string;
  scope?: string;
  scopePaths?: string[];
  acceptance?: string[];
  title?: string;
  inputId: string;
  sourceId?: string;
  fieldSource?: FieldSource;
  riskLevel?: RiskLevel;
  invariants?: DraftInvariant[];
  acceptanceItems?: AcceptanceItem[];
  interfaceSignatures?: string[];
  blindChecks?: BlindCheckRef[];
  minReviewerIndependence?: ReviewerIndependence;
  authorTestsEnabled?: boolean;
  maxMs?: number;
  phaseMs?: number;
  maxAttempts?: number;
  maxRepairs?: number;
  maxUnits?: number | null;
}

export interface DraftFieldPatch {
  changePlan?: ChangePlan;
  title?: string;
  goal?: string;
  scope?: string;
  scopePaths?: string[];
  acceptance?: string[];
  riskLevel?: RiskLevel;
  invariants?: DraftInvariant[];
  acceptanceItems?: AcceptanceItem[];
  interfaceSignatures?: string[];
  blindChecks?: BlindCheckRef[];
  minReviewerIndependence?: ReviewerIndependence;
  authorTestsEnabled?: boolean;
}

function summaryRows(
  task: DraftTask,
  facts: DraftStartFacts,
  checks: string[],
  assumptions: AssumptionDoc[],
  decisions: DecisionDoc[],
): DraftSummaryRow[] {
  const rows: DraftSummaryRow[] = [];
  const add = (
    field: DraftSummaryRow['field'],
    ref: string,
    text?: string | null,
    source?: DraftSummaryRow['source'] | 'default',
  ) => {
    const value = typeof text === 'string' && text.trim() ? text : null;
    rows.push({
      field,
      ref,
      text: value,
      source: !value ? 'unknown' : source === 'default' ? 'defaulted' : (source ?? 'unknown'),
    });
  };
  const sources = task.fieldSources ?? {};
  add('goal', 'goal', task.goal, sources.goal);
  add('scope', 'scope', task.scope, sources.scope);
  task.scopePaths?.forEach((path, i) =>
    add('scopePaths', 'scopePaths[' + i + ']', path, sources.scope),
  );
  // Free text is not a structured exclusion, and a writable path isn't a prediction.
  add('excluded', 'scope');
  const plan = task.changePlan;
  if (plan?.specVersion === task.specVersion) {
    for (const key of ['maintenance', 'surfaces'] as const) {
      plan[key].forEach((entry, i) =>
        add('expectedFiles', 'changePlan.' + key + '[' + i + '].file', entry.file, 'user'),
      );
    }
  }
  if (!rows.some((row) => row.field === 'expectedFiles')) add('expectedFiles', 'changePlan');
  if (!task.acceptance.length) add('acceptance', 'acceptance');
  task.acceptance.forEach((text, i) =>
    add('acceptance', 'acceptance[' + i + ']', text, sources.acceptance),
  );
  add('riskLevel', 'riskLevel', task.riskLevel, sources.riskLevel ?? 'defaulted');
  add('targetRef', 'targetRef', facts.targetRef, 'project');
  add(
    'push',
    'pushAfterMerge',
    !facts.pushAfterMerge
      ? tr('仅本地合并', 'Local merge only')
      : tr('合并后推送到 ', 'Push after merge to ') +
          (facts.pushRemote || tr('未知远端', 'unknown remote')),
    'project',
  );
  if (!checks.length) add('checks', 'checkSetVersion');
  for (const id of checks) add('checks', 'checkSetVersion', id, 'project');
  task.invariants?.forEach((inv, i) =>
    add('invariants', 'invariants[' + i + ']', inv.text, inv.source),
  );
  task.interfaceSignatures?.forEach((sig, i) =>
    add('interfaceSignatures', 'interfaceSignatures[' + i + ']', sig, sources.interfaceSignatures),
  );
  const pref = task.developerPreference;
  if (pref)
    add(
      'developerPreference',
      'developerPreference',
      [pref.integrationId, pref.model].filter(Boolean).join(' · '),
      'user',
    );
  for (const a of assumptions) add('assumptions', a.id, a.text, 'defaulted');
  for (const note of task.draftNotes ?? []) add('notes', note.id, note.text, note.source);
  for (const d of decisions) {
    if (d.kind === 'rejected_alternative') {
      const text = [d.doc.option, d.doc.reason].filter((v) => typeof v === 'string').join(' · ');
      add('rejectedAlternatives', d.id, text, 'imported');
    }
    if (d.kind === 'draft_answer' && typeof d.doc.answerText === 'string')
      add(
        'notes',
        d.id,
        d.doc.answerText,
        d.optionId === COORDINATOR_DECIDES_OPTION.id ? 'defaulted' : 'user',
      );
  }
  return rows;
}

type Gate = DraftReadinessItem['gate'];
const bothModes: DraftStartMode[] = ['confirm', 'defaults'];

function ready(gate: Gate, text: string): DraftReadinessItem {
  return { gate, state: 'ready', code: 'ready', text, blocks: [] };
}

function problem(
  gate: Gate,
  state: DraftReadinessItem['state'],
  code: string,
  text: string,
  link?: string,
): DraftReadinessItem {
  return { gate, state, code, text, blocks: [...bothModes], ...(link ? { link } : {}) };
}

function roleReadiness(
  task: DraftTask,
  roles: ReturnType<typeof draftRoles>,
  link: string,
): DraftReadinessItem[] {
  const high = task.riskLevel === 'high';
  const needQa = high && task.authorTestsEnabled;
  const missing = (gate: 'developer' | 'reviewer' | 'qa', code: string, text: string) => {
    const candidates = roles.candidates[gate];
    const reasons = [
      ['quota_limited', tr('额度受限', 'quota limited')],
      ['identity_changed', tr('环境指纹已变化，请重新认证', 'fingerprint changed, recertify')],
      ['auth_failed', tr('请重新登录', 'sign in again')],
      ['offline', tr('执行器离线', 'agent offline')],
      ['cleanup_unconfirmed', tr('尚未确认停写', 'stop unconfirmed')],
    ] as const;
    for (const [reason, detail] of reasons) {
      if (
        candidates.some(
          (c) =>
            c.rejected.includes(reason) &&
            c.rejected.every(
              (r) =>
                r === reason ||
                r === 'no_slot' ||
                (reason === 'identity_changed' && r === 'role_unverified'),
            ),
        )
      )
        return problem(gate, 'unavailable', reason, text + ' · ' + detail, link);
    }
    return problem(gate, 'missing', code, text, link);
  };
  const developer = roles.developers.length
    ? ready('developer', tr('有合格开发者', 'Qualified developer available'))
    : missing('developer', 'no_verified_developer', tr('缺少合格开发者', 'No qualified developer'));
  const qa: DraftReadinessItem = !needQa
    ? {
        gate: 'qa',
        state: 'not_required',
        code: 'qa_not_required',
        text: tr('本次无需 QA', 'QA not required'),
        blocks: [],
      }
    : roles.qa.length
      ? ready('qa', tr('有合格的 QA 撰写者', 'Qualified QA author available'))
      : missing('qa', 'no_qa_author', tr('缺少合格的 QA 撰写者', 'No qualified QA author'));
  const reviewer = roles.reviewers.length
    ? ready(
        'reviewer',
        high
          ? tr(
              '可安排两位独立审查者，模型族待运行回执核验',
              'Two independent reviewers, model families pending runtime evidence',
            )
          : tr('可安排独立审查', 'Independent review available'),
      )
    : !roles.developers.length || (needQa && !roles.qa.length)
      ? problem(
          'reviewer',
          'unknown',
          'writers_missing',
          tr('补齐写入角色后再核对独立性', 'Check independence once all writers qualify'),
          link,
        )
      : missing(
          'reviewer',
          'no_independent_reviewer',
          high
            ? tr('缺少两位可配对的独立审查者', 'No compatible pair of independent reviewers')
            : tr('缺少独立审查者', 'No independent reviewer'),
        );
  if (roles.example) {
    // Display one feasible combination. The IDs are never authorization inputs.
    developer.text += ' · ' + roles.example.developer;
    reviewer.text += ' · ' + roles.example.reviewers.join(' + ');
    if (roles.example.qa) qa.text += ' · ' + roles.example.qa;
  }
  return [developer, reviewer, qa];
}

function draftPolicy(
  store: Store,
  task: Task,
  facts: DraftStartFacts,
): { floor: 'L2' | 'L3'; issue?: DraftReadinessItem } {
  const trusted = latestPolicySnapshot(store, task.projectId);
  const policy = store.get<Policy>('policies', task.projectId);
  let floor: 'L2' | 'L3' = task.minReviewerIndependence === 'L3' ? 'L3' : 'L2';
  if (facts.policyState === 'unknown')
    return {
      floor,
      issue: problem(
        'policy',
        'unknown',
        'policy_unknown',
        tr('无法核对目标分支策略', 'Cannot verify target policy'),
      ),
    };
  if (
    facts.policyState === 'untrusted' ||
    facts.currentPolicyHash !== facts.trustedPolicyHash ||
    facts.trustedPolicyHash !== (trusted?.policyHash ?? null) ||
    (facts.policyState === 'trusted') !== !!trusted ||
    (policy && (!policy.actions.includes('launch') || !policy.actions.includes('deliver')))
  )
    return {
      floor,
      issue: problem(
        'policy',
        'approval_required',
        'policy_untrusted',
        tr('请核对并授权当前项目策略', 'Review and authorize the current project policy'),
      ),
    };
  if (trusted) {
    try {
      const base = normalizeAntiSabotagePolicy(JSON.parse(trusted.policyJson));
      if (base.minReviewerIndependence === 'L3') floor = 'L3';
    } catch {
      return {
        floor,
        issue: problem(
          'policy',
          'unknown',
          'policy_invalid',
          tr('无法读取已信任的策略', 'Cannot read trusted policy'),
        ),
      };
    }
  }
  return { floor };
}

export class ContractBuilder {
  constructor(
    readonly store: Store,
    readonly artifactsDir: string,
    readonly now: () => number = Date.now,
  ) {}

  private task(taskId: string): DraftTask {
    const t = this.store.get<DraftTask>('tasks', taskId);
    if (!t) throw new ContractError(404, 'task_not_found', { taskId });
    return t;
  }

  private writeEvent(t: DraftTask, kind: string, body: unknown = {}) {
    this.store.sql(
      'INSERT INTO events(id,task_id,version,kind,body,dedupe_key) VALUES (?,?,?,?,?,?)',
      randomUUID(),
      t.id,
      t.version,
      kind,
      JSON.stringify(body),
      null,
    );
  }

  listOpenQuestions(taskId: string): OpenQuestionDoc[] {
    // Pushed questions may have only target, text and options in doc. The row
    // owns the binding and state for both formats.
    const rows = this.store.db
      .prepare('SELECT * FROM open_questions WHERE task_id=? ORDER BY created_at, id')
      .all(taskId);
    return rows.map((r) => {
      const q = JSON.parse(String(r.doc));
      return {
        ...q,
        id: String(r.id),
        taskId,
        state: r.state,
        blocking: !!r.blocking,
        specVersion: Number(r.spec_version),
        createdAt: Number(r.created_at),
        prompt: q.prompt ?? q.text,
        affectsFields:
          q.affectsFields ?? (['scope', 'goal', 'acceptance'].includes(q.target) ? [q.target] : []),
        options: (q.options ?? []).map((o: OpenQuestionOption & { text?: string }) => ({
          ...o,
          label: o.label ?? o.text,
        })),
      };
    });
  }

  listAssumptions(taskId: string): AssumptionDoc[] {
    const rows = this.store.db
      .prepare('SELECT doc FROM assumptions WHERE task_id=?')
      .all(taskId) as { doc: string }[];
    return rows.map((r) => JSON.parse(String(r.doc)) as AssumptionDoc);
  }

  listDecisions(taskId: string): DecisionDoc[] {
    const rows = this.store.db
      .prepare('SELECT * FROM decisions WHERE task_id=? ORDER BY created_at, id')
      .all(taskId);
    return rows.map((r) => {
      const d = JSON.parse(String(r.doc));
      return {
        id: r.id,
        taskId,
        questionId: r.question_id,
        optionId: r.option_id,
        kind: r.kind,
        decidedBy: r.decided_by,
        via: r.via,
        specVersion: r.spec_version,
        createdAt: r.created_at,
        doc: d.doc ?? d,
      } as DecisionDoc;
    });
  }

  listImportedDiscussions(taskId: string): ImportedDiscussionDoc[] {
    const rows = this.store.db
      .prepare(
        'SELECT * FROM imported_discussions WHERE task_id=? ORDER BY imported_at ASC, id ASC',
      )
      .all(taskId);
    return rows.map((r) => ({
      ...JSON.parse(String(r.doc)),
      id: String(r.id),
      taskId,
      importedAt: Number(r.imported_at),
      kind: r.kind,
      contentRef: r.content_ref,
      sha256: r.sha256,
    }));
  }

  /**
   * Creates a DRAFT task (R6.1, R6.3). Never creates a worktree, never creates an authorization,
   * never writes ownership or launch effects. Idempotent on `(projectId, sourceId, inputId)`.
   */
  submitDraft(input: SubmitDraftInput): DraftTask {
    if (!input.projectId?.trim()) throw new ContractError(400, 'project_id_required');
    if (!input.manual && !input.goal?.trim()) throw new ContractError(400, 'goal_required');
    if (!input.inputId?.trim()) throw new ContractError(400, 'input_id_required');

    const sourceId = input.sourceId ?? 'user';
    const key = hash(`${sourceId}:${input.projectId}:${input.inputId}`);
    const normalizedPaths = input.scopePaths?.map((p) => normalizeScopePath(p));
    const payloadHash = hash(
      JSON.stringify({
        goal: input.goal,
        ...(input.manual ? { manual: true } : {}),
        scope: input.scope ?? '',
        scopePaths: normalizedPaths ?? [],
        acceptance: input.acceptance ?? [],
        title: input.title ?? null,
      }),
    );

    return this.store.tx(() => {
      const prior = this.store.get<{ taskId?: string; hash: string }>('submissions', key);
      if (prior) {
        if (prior.hash !== payloadHash)
          throw new ContractError(409, 'submission_identity_conflict', { inputId: input.inputId });
        if (prior.taskId) return this.task(prior.taskId);
      }

      const policy = this.store.get<Policy>('policies', input.projectId) ?? {
        version: 0,
        source: 'draft_pending_authorization',
        workspaces: [],
        actions: [],
      };
      const source: FieldSource = input.fieldSource ?? 'user';
      const fieldSources: Partial<Record<ContractField, FieldSource>> = {
        ...(input.goal.trim() ? { goal: source } : {}),
      };
      const scope =
        input.scope?.trim() ?? (normalizedPaths?.length ? normalizedPaths.join(', ') : '');
      if (scope) fieldSources.scope = source;
      const acceptance = (input.acceptance ?? []).filter((a) => typeof a === 'string' && a.trim());
      if (acceptance.length) fieldSources.acceptance = source;
      if (input.riskLevel) fieldSources.riskLevel = source;
      if (input.invariants?.length) fieldSources.invariants = source;
      if (input.interfaceSignatures?.length) fieldSources.interfaceSignatures = source;

      // Property 116: coordinator-proposed invariants must never carry confirmedBy at creation.
      const invariants = input.invariants?.map((inv) =>
        inv.source === 'coordinator' ? { ...inv, confirmedBy: undefined } : inv,
      );

      const riskLevel: RiskLevel = input.riskLevel ?? 'standard';
      if (input.authorTestsEnabled && riskLevel !== 'high') {
        throw new ContractError(400, 'author_tests_requires_high_risk', { riskLevel });
      }
      if (input.blindChecks?.length && riskLevel !== 'high') {
        throw new ContractError(400, 'blind_checks_requires_high_risk', { riskLevel });
      }

      const now = this.now();
      const task: DraftTask = {
        id: randomUUID(),
        projectId: input.projectId,
        ...(input.title ? { title: input.title } : {}),
        goal: input.goal.trim(),
        ...(input.manual ? { coordinatorStatus: { state: 'idle' as const } } : {}),
        scope,
        ...(normalizedPaths ? { scopePaths: normalizedPaths } : {}),
        acceptance,
        acceptanceIds: shortAcceptanceIds(acceptance),
        // R6.3: worktree is NOT created during DRAFT; Router.dispatch creates it on launch.
        workspace: '',
        status: 'DRAFT',
        phase: 'PLAN',
        version: 1,
        specVersion: 1,
        authorization: policy,
        activeRun: null,
        stopRequested: null,
        inputSeq: 0,
        spentMs: 0,
        accountedAt: now,
        maxMs: input.maxMs ?? 90 * 60_000,
        phaseMs: input.phaseMs ?? 30 * 60_000,
        maxAttempts: input.maxAttempts ?? 12,
        repairRounds: 0,
        maxRepairs: input.maxRepairs ?? 2,
        maxUnits: input.maxUnits ?? null,
        units: 0,
        error: null,
        createdAt: now,
        statusChangedAt: now,
        stopConfirmTimeoutMs: 120_000,
        reassignments: 0,
        maxReassignments: 2,
        developerPreference: null,
        fieldSources,
        riskLevel,
        ...(invariants ? { invariants } : {}),
        ...(input.acceptanceItems ? { acceptanceItems: input.acceptanceItems } : {}),
        ...(input.interfaceSignatures ? { interfaceSignatures: input.interfaceSignatures } : {}),
        ...(input.blindChecks ? { blindChecks: input.blindChecks } : {}),
        ...(input.authorTestsEnabled !== undefined
          ? { authorTestsEnabled: input.authorTestsEnabled }
          : {}),
        minReviewerIndependence: input.minReviewerIndependence ?? 'L2',
      };

      this.store.put('tasks', task.id, task);
      this.store.put('submissions', key, { hash: payloadHash, taskId: task.id });
      this.writeEvent(task, 'task.created', {
        goal: task.goal,
        scope: task.scope,
        acceptance: task.acceptance,
        status: 'DRAFT',
      });
      return task;
    });
  }

  /**
   * Imports external discussion text into a DRAFT task (R6.7).
   * Saves raw text to artifacts, records content_ref + sha256, extracts conclusions as `imported`,
   * lists ignored instructions, and binds ONLY to this draft.
   */
  importDiscussion(input: {
    taskId: string;
    kind: ImportedDiscussionDoc['kind'];
    content: string;
    contentRef?: string;
    submitter?: string;
    source?: Record<string, unknown>;
  }): { discussion: ImportedDiscussionDoc; task: DraftTask } {
    if (typeof input.content !== 'string' || !input.content.trim())
      throw new ContractError(400, 'import_content_required');

    return this.store.tx(() => {
      const task = this.task(input.taskId);
      if (task.status !== 'DRAFT')
        throw new ContractError(409, 'task_not_draft', { status: task.status });

      const id = randomUUID();
      const sha256 = hash(input.content);
      let contentRef = input.contentRef;
      if (!contentRef) {
        const dir = resolve(this.artifactsDir, 'drafts', task.id);
        mkdirSync(dir, { recursive: true });
        contentRef = resolve(dir, `import-${id}.md`);
        writeFileSync(contentRef, input.content, 'utf8');
      }

      const { extractedFields, ignoredInstructions } = extractImportedDiscussion(input.content);
      const sources = { ...(task.fieldSources ?? {}) };

      if (
        task.changePlan &&
        ((extractedFields.goal && sources.goal !== 'user') ||
          ((extractedFields.scope || extractedFields.scopePaths?.length) &&
            sources.scope !== 'user') ||
          (extractedFields.acceptance?.length && sources.acceptance !== 'user'))
      )
        delete task.changePlan;
      if (extractedFields.goal && sources.goal !== 'user') {
        task.goal = extractedFields.goal;
        sources.goal = 'imported';
      }
      if (extractedFields.scope && sources.scope !== 'user') {
        task.scope = extractedFields.scope;
        sources.scope = 'imported';
      }
      if (extractedFields.scopePaths?.length && sources.scope !== 'user') {
        task.scopePaths = extractedFields.scopePaths;
        if (!task.scope) task.scope = extractedFields.scopePaths.join(', ');
        sources.scope = 'imported';
      }
      if (extractedFields.acceptance?.length && sources.acceptance !== 'user') {
        task.acceptance = extractedFields.acceptance;
        task.acceptanceIds = shortAcceptanceIds(task.acceptance);
        sources.acceptance = 'imported';
      }
      task.fieldSources = sources;
      task.version++;

      const now = this.now();
      const discussion: ImportedDiscussionDoc = {
        id,
        taskId: task.id,
        kind: input.kind,
        contentRef,
        sha256,
        importedAt: now,
        extractedFields,
        ignoredInstructions,
        ...(input.submitter ? { submitter: input.submitter } : {}),
        ...(input.source ? { source: input.source } : {}),
      };

      this.store.sql(
        'INSERT INTO imported_discussions(id,task_id,kind,content_ref,sha256,imported_at,doc) VALUES (?,?,?,?,?,?,?)',
        discussion.id,
        discussion.taskId,
        discussion.kind,
        discussion.contentRef,
        discussion.sha256,
        discussion.importedAt,
        JSON.stringify(discussion),
      );
      this.store.put('tasks', task.id, task);
      this.writeEvent(task, 'draft.imported', {
        discussionId: discussion.id,
        kind: discussion.kind,
        sha256,
        ignoredCount: ignoredInstructions.length,
      });

      return { discussion, task };
    });
  }

  /** Adds a blocking or non-blocking OpenQuestion to a DRAFT task (R6.2, R6.4). */
  addOpenQuestion(input: {
    taskId: string;
    blocking: boolean;
    prompt: string;
    affectsFields: ContractField[];
    options: OpenQuestionOption[];
  }): OpenQuestionDoc {
    if (!input.prompt?.trim()) throw new ContractError(400, 'question_prompt_required');
    if (input.blocking) validateBlockingQuestionOptions(input.options);

    return this.store.tx(() => {
      const task = this.task(input.taskId);
      if (task.status !== 'DRAFT')
        throw new ContractError(409, 'task_not_draft', { status: task.status });

      const now = this.now();
      const q: OpenQuestionDoc = {
        id: randomUUID(),
        taskId: task.id,
        blocking: input.blocking,
        state: 'open',
        specVersion: task.specVersion,
        createdAt: now,
        prompt: input.prompt.trim(),
        affectsFields: [...input.affectsFields],
        options: input.options,
        answeredOptionId: null,
        answerText: null,
      };
      this.store.sql(
        'INSERT INTO open_questions(id,task_id,blocking,state,spec_version,created_at,doc) VALUES (?,?,?,?,?,?,?)',
        q.id,
        q.taskId,
        q.blocking ? 1 : 0,
        q.state,
        q.specVersion,
        q.createdAt,
        JSON.stringify(q),
      );
      return q;
    });
  }

  /** Records a non-blocking default assumption on a DRAFT task (R6.2). */
  addAssumption(input: { taskId: string; text: string; field?: ContractField }): AssumptionDoc {
    if (!input.text?.trim()) throw new ContractError(400, 'assumption_text_required');
    return this.store.tx(() => {
      const task = this.task(input.taskId);
      if (task.status !== 'DRAFT')
        throw new ContractError(409, 'task_not_draft', { status: task.status });
      const a: AssumptionDoc = {
        id: randomUUID(),
        taskId: task.id,
        text: input.text.trim(),
        ...(input.field ? { field: input.field } : {}),
        source: 'defaulted',
        createdAt: this.now(),
      };
      this.store.sql(
        'INSERT INTO assumptions(id,task_id,doc) VALUES (?,?,?)',
        a.id,
        a.taskId,
        JSON.stringify(a),
      );
      return a;
    });
  }

  /**
   * Answers an open question in DRAFT (R6.11, R6.13).
   * Writes an immutable Decision, updates affected fields' source to `'user'`,
   * never creates authorizations or leaves DRAFT, and returns the next blocking question.
   */
  answerQuestion(input: {
    taskId: string;
    questionId: string;
    optionId: string;
    customText?: string;
    decidedBy: string;
    identity?: string;
    via: DecisionDoc['via'];
  }): {
    question: OpenQuestionDoc;
    decision: DecisionDoc;
    nextBlockingQuestion: PresentedBlockingQuestion | null;
    task: DraftTask;
  } {
    if (input.identity && input.identity !== 'user')
      throw new ContractError(403, 'non_user_answer_forbidden', { identity: input.identity });
    if (!input.decidedBy?.trim()) throw new ContractError(400, 'decided_by_required');

    return this.store.tx(() => {
      const task = this.task(input.taskId);
      if (task.status !== 'DRAFT')
        throw new ContractError(409, 'task_not_draft', { status: task.status });

      const questions = this.listOpenQuestions(task.id);
      const q = questions.find((item) => item.id === input.questionId);
      if (!q) throw new ContractError(404, 'question_not_found', { questionId: input.questionId });

      if (q.state !== 'open') throw new ContractError(409, 'question_not_open', { state: q.state });
      if (
        q.specVersion !== task.specVersion ||
        (q.blocking && nextBlockingQuestion(questions)?.id !== q.id)
      )
        throw new ContractError(409, 'question_not_current', { questionId: q.id });

      const isCoordinatorDecides = input.optionId === COORDINATOR_DECIDES_OPTION.id;
      if (
        isCoordinatorDecides &&
        (!canDelegate(q) || task.needsCapability || input.customText?.trim())
      )
        throw new ContractError(409, 'explicit_answer_required', { questionId: q.id });
      const chosenOption = isCoordinatorDecides
        ? q.options.find((o) => o.recommended === true)
        : q.options.find((o) => o.id === input.optionId);
      if (!isCoordinatorDecides && !chosenOption)
        throw new ContractError(400, 'invalid_option_id', { optionId: input.optionId });

      const now = this.now();
      q.state = 'answered';
      q.answeredOptionId = input.optionId;
      q.answerText =
        input.customText?.trim() ||
        chosenOption?.label ||
        tr(COORDINATOR_DECIDES_OPTION.label, 'Let coordinator decide and record');

      this.store.sql(
        'UPDATE open_questions SET state=?, doc=? WHERE id=?',
        q.state,
        JSON.stringify(q),
        q.id,
      );

      if (!isCoordinatorDecides && chosenOption?.patch) {
        this.applyDraftPatchToTask(task, chosenOption.patch, 'user');
      }
      task.fieldSources ??= {};
      for (const f of q.affectsFields) {
        task.fieldSources[f] = 'user';
      }
      task.version++;
      this.store.put('tasks', task.id, task);

      const decision: DecisionDoc = {
        id: randomUUID(),
        taskId: task.id,
        questionId: q.id,
        optionId: input.optionId,
        kind: 'draft_answer',
        decidedBy: input.decidedBy,
        via: input.via,
        specVersion: task.specVersion,
        createdAt: now,
        doc: {
          prompt: q.prompt,
          optionId: input.optionId,
          answerText: q.answerText,
          affectsFields: q.affectsFields,
        },
      };
      this.store.sql(
        'INSERT INTO decisions(id,task_id,question_id,option_id,kind,decided_by,via,spec_version,created_at,doc) VALUES (?,?,?,?,?,?,?,?,?,?)',
        decision.id,
        decision.taskId,
        decision.questionId,
        decision.optionId,
        decision.kind,
        decision.decidedBy,
        decision.via,
        decision.specVersion,
        decision.createdAt,
        JSON.stringify(decision),
      );
      this.writeEvent(task, 'draft.answered', {
        questionId: q.id,
        decisionId: decision.id,
        optionId: input.optionId,
        via: input.via,
      });

      const next = nextBlockingQuestion(this.listOpenQuestions(task.id));
      return { question: q, decision, nextBlockingQuestion: next, task };
    });
  }

  /**
   * User confirms a coordinator-proposed invariant in DRAFT (Property 116).
   * Writes an immutable Decision and sets `invariant.confirmedBy = decision.id`.
   */
  confirmInvariant(input: {
    taskId: string;
    invariantId: string;
    decidedBy: string;
    via: DecisionDoc['via'];
  }): { decision: DecisionDoc; task: DraftTask } {
    return this.store.tx(() => {
      const task = this.task(input.taskId);
      if (task.status !== 'DRAFT')
        throw new ContractError(409, 'task_not_draft', { status: task.status });
      const invs = task.invariants ?? [];
      const idx = invs.findIndex((i) => i.id === input.invariantId);
      if (idx === -1)
        throw new ContractError(404, 'invariant_not_found', { invariantId: input.invariantId });

      const now = this.now();
      const decision: DecisionDoc = {
        id: randomUUID(),
        taskId: task.id,
        questionId: null,
        optionId: null,
        kind: 'invariant_confirm',
        decidedBy: input.decidedBy,
        via: input.via,
        specVersion: task.specVersion,
        createdAt: now,
        doc: { invariantId: input.invariantId, text: invs[idx].text },
      };
      this.store.sql(
        'INSERT INTO decisions(id,task_id,question_id,option_id,kind,decided_by,via,spec_version,created_at,doc) VALUES (?,?,?,?,?,?,?,?,?,?)',
        decision.id,
        decision.taskId,
        null,
        null,
        decision.kind,
        decision.decidedBy,
        decision.via,
        decision.specVersion,
        decision.createdAt,
        JSON.stringify(decision),
      );

      const updated = invs.map((inv, i) =>
        i === idx ? { ...inv, confirmedBy: decision.id } : inv,
      );
      task.invariants = updated;
      task.fieldSources = { ...(task.fieldSources ?? {}), invariants: 'user' };
      task.version++;
      this.store.put('tasks', task.id, task);
      this.writeEvent(task, 'draft.invariant_confirmed', {
        invariantId: input.invariantId,
        decisionId: decision.id,
      });
      return { decision, task };
    });
  }

  /**
   * Transaction helper for editing DRAFT fields (usable by manual user edits and `@drafter` mergeRound).
   * When `protectUserAndImported` is true, fields whose current source is `'user'` or `'imported'`
   * are NOT overwritten and are returned in `protectedFields`.
   */
  updateDraftFields(input: {
    authorizingUser?: string;
    taskId: string;
    patch: DraftFieldPatch;
    source: FieldSource;
    protectUserAndImported?: boolean;
  }): { task: DraftTask; updatedFields: ContractField[]; protectedFields: ContractField[] } {
    if (!VALID_FIELD_SOURCES.has(input.source))
      throw new ContractError(400, 'invalid_field_source', { source: input.source });

    return this.store.tx(() => {
      const task = this.task(input.taskId);
      if (task.status !== 'DRAFT')
        throw new ContractError(409, 'task_not_draft', { status: task.status });

      const updatedFields: ContractField[] = [];
      const protectedFields: ContractField[] = [];
      const filtered: DraftFieldPatch = {};
      const sources = task.fieldSources ?? {};

      const check = (field: ContractField) => {
        if (
          input.protectUserAndImported &&
          (sources[field] === 'user' || sources[field] === 'imported')
        ) {
          protectedFields.push(field);
          return false;
        }
        updatedFields.push(field);
        return true;
      };

      if (input.patch.title !== undefined) filtered.title = input.patch.title;
      if (input.patch.goal !== undefined && check('goal')) filtered.goal = input.patch.goal;
      if (
        (input.patch.scope !== undefined || input.patch.scopePaths !== undefined) &&
        check('scope')
      ) {
        if (input.patch.scope !== undefined) filtered.scope = input.patch.scope;
        if (input.patch.scopePaths !== undefined)
          filtered.scopePaths = input.patch.scopePaths.map((p) => normalizeScopePath(p));
      }
      if (
        (input.patch.acceptance !== undefined || input.patch.acceptanceItems !== undefined) &&
        check('acceptance')
      ) {
        if (input.patch.acceptance !== undefined) filtered.acceptance = input.patch.acceptance;
        if (input.patch.acceptanceItems !== undefined)
          filtered.acceptanceItems = input.patch.acceptanceItems;
      }
      if (input.patch.riskLevel !== undefined && check('riskLevel'))
        filtered.riskLevel = input.patch.riskLevel;
      if (input.patch.invariants !== undefined && check('invariants')) {
        filtered.invariants = input.patch.invariants.map((inv) =>
          inv.source === 'coordinator' && input.source !== 'user'
            ? { ...inv, confirmedBy: undefined }
            : inv,
        );
      }
      if (input.patch.interfaceSignatures !== undefined && check('interfaceSignatures'))
        filtered.interfaceSignatures = input.patch.interfaceSignatures;
      if (input.patch.blindChecks !== undefined) filtered.blindChecks = input.patch.blindChecks;
      if (input.patch.authorTestsEnabled !== undefined)
        filtered.authorTestsEnabled = input.patch.authorTestsEnabled;
      if (input.patch.minReviewerIndependence !== undefined)
        filtered.minReviewerIndependence = input.patch.minReviewerIndependence;

      const nextRisk = filtered.riskLevel ?? task.riskLevel ?? 'standard';
      const nextAuthorTests =
        filtered.authorTestsEnabled !== undefined
          ? filtered.authorTestsEnabled
          : nextRisk !== 'high'
            ? false
            : Boolean(task.authorTestsEnabled);
      const nextBlindChecks =
        filtered.blindChecks !== undefined ? filtered.blindChecks : task.blindChecks;
      if (nextAuthorTests && nextRisk !== 'high') {
        throw new ContractError(400, 'author_tests_requires_high_risk', { riskLevel: nextRisk });
      }
      if (nextBlindChecks?.length && nextRisk !== 'high') {
        throw new ContractError(400, 'blind_checks_requires_high_risk', { riskLevel: nextRisk });
      }

      this.applyDraftPatchToTask(task, filtered, input.source);
      if (input.patch.changePlan !== undefined) {
        if (!input.authorizingUser || input.source !== 'user')
          throw new ContractError(403, 'change_plan_requires_user');
        const plan = validateChangePlan(
          input.patch.changePlan,
          shortAcceptanceIds(task.acceptance),
        );
        task.changePlan = {
          ...plan,
          specVersion: task.specVersion,
          authorizedBy: input.authorizingUser,
        };
      }
      if (nextRisk !== 'high' && task.authorTestsEnabled) task.authorTestsEnabled = false;
      task.version++;
      this.store.put('tasks', task.id, task);
      this.writeEvent(task, 'draft.updated', {
        source: input.source,
        updatedFields:
          input.patch.changePlan !== undefined ? [...updatedFields, 'changePlan'] : updatedFields,
        protectedFields,
      });
      return { task, updatedFields, protectedFields };
    });
  }

  private applyDraftPatchToTask(task: DraftTask, patch: DraftFieldPatch, source: FieldSource) {
    if (
      task.changePlan &&
      [patch.acceptance, patch.acceptanceItems, patch.goal, patch.scope, patch.scopePaths].some(
        (value) => value !== undefined,
      )
    )
      delete task.changePlan;
    const sources = { ...(task.fieldSources ?? {}) };
    if (patch.title !== undefined) task.title = patch.title;
    if (patch.goal !== undefined) {
      task.goal = patch.goal;
      sources.goal = source;
    }
    if (patch.scopePaths !== undefined) {
      task.scopePaths = patch.scopePaths.map((p) => normalizeScopePath(p));
      if (patch.scope === undefined) task.scope = task.scopePaths.join(', ');
      sources.scope = source;
    }
    if (patch.scope !== undefined) {
      task.scope = patch.scope;
      sources.scope = source;
    }
    if (patch.acceptance !== undefined) {
      task.acceptance = patch.acceptance;
      task.acceptanceIds = shortAcceptanceIds(task.acceptance);
      sources.acceptance = source;
    }
    if (patch.acceptanceItems !== undefined) {
      task.acceptanceItems = patch.acceptanceItems;
      if (patch.acceptance === undefined) {
        task.acceptance = patch.acceptanceItems.map((a) => a.text);
        task.acceptanceIds = shortAcceptanceIds(task.acceptance);
      }
      sources.acceptance = source;
    }
    if (patch.riskLevel !== undefined) {
      task.riskLevel = patch.riskLevel;
      sources.riskLevel = source;
    }
    if (patch.invariants !== undefined) {
      task.invariants = patch.invariants;
      sources.invariants = source;
    }
    if (patch.interfaceSignatures !== undefined) {
      task.interfaceSignatures = patch.interfaceSignatures;
      sources.interfaceSignatures = source;
    }
    if (patch.blindChecks !== undefined) task.blindChecks = patch.blindChecks;
    if (patch.authorTestsEnabled !== undefined) task.authorTestsEnabled = patch.authorTestsEnabled;
    if (patch.minReviewerIndependence !== undefined)
      task.minReviewerIndependence = patch.minReviewerIndependence;
    task.fieldSources = sources;
  }

  /**
   * Sets or clears the developer tool & model preference on a DRAFT task (R6.14–6.17).
   * Does NOT record an intervention and does NOT trigger capability re-certification.
   */
  setDeveloperPreference(input: {
    taskId: string;
    integrationId: string | null;
    model?: string | null;
  }): DraftTask {
    return this.store.tx(() => {
      const task = this.task(input.taskId);
      if (task.status !== 'DRAFT')
        throw new ContractError(409, 'task_not_draft', { status: task.status });

      if (input.integrationId === null) {
        task.developerPreference = null;
        task.version++;
        this.store.put('tasks', task.id, task);
        this.store.sql(
          'UPDATE tasks SET developer_integration_id=NULL, developer_model=NULL WHERE id=?',
          task.id,
        );
        this.writeEvent(task, 'draft.developer_preference_set', {
          integrationId: null,
          model: null,
        });
        return task;
      }

      const integration = this.store.get<Integration>('integrations', input.integrationId);
      if (!integration || !roleVerified(this.store, integration, 'developer'))
        throw new ContractError(409, 'developer_integration_unverified', {
          integrationId: input.integrationId,
        });

      const model = input.model === undefined || input.model === '' ? null : input.model;
      if (model !== null && !validateModelId(model))
        throw new ContractError(422, 'invalid_model_id', { model });

      task.developerPreference = { integrationId: integration.id, model };
      task.version++;
      this.store.put('tasks', task.id, task);
      this.store.sql(
        'UPDATE tasks SET developer_integration_id=?, developer_model=? WHERE id=?',
        integration.id,
        model,
        task.id,
      );
      this.writeEvent(task, 'draft.developer_preference_set', {
        integrationId: integration.id,
        model,
      });
      return task;
    });
  }

  /**
   * Read-only list of registered integrations with developer verification status, quota,
   * and cached/preset model options (R6.15: zero inference or network requests).
   */
  listIntegrationModels(): IntegrationModelListEntry[] {
    const rows = this.store.db
      .prepare('SELECT id, doc, model_options_json FROM integrations ORDER BY id ASC')
      .all() as { id: string; doc: string; model_options_json?: string | null }[];

    const snapshot = new Map(
      new Registry(this.store).routingSnapshot(this.now()).map((i) => [i.id, i]),
    );
    return rows
      .filter((row) => snapshot.has(row.id))
      .map((row) => {
        const integration = JSON.parse(String(row.doc)) as Integration;
        const facts = snapshot.get(row.id)!;
        const developerVerified = facts.roleVerified;
        const cachedRaw = row.model_options_json ? JSON.parse(String(row.model_options_json)) : [];
        const cached: { id: string; label: string }[] = Array.isArray(cachedRaw)
          ? cachedRaw
              .map((item) =>
                typeof item === 'string'
                  ? { id: item, label: item }
                  : item &&
                      typeof item === 'object' &&
                      typeof (item as { id?: unknown }).id === 'string'
                    ? {
                        id: (item as { id: string }).id,
                        label:
                          typeof (item as { label?: unknown }).label === 'string'
                            ? (item as { label: string }).label
                            : (item as { id: string }).id,
                      }
                    : null,
              )
              .filter((x): x is { id: string; label: string } => x !== null)
          : [];

        const seen = new Set<string>();
        const models: IntegrationModelListEntry['models'] = [
          { id: null, label: tr('跟随工具默认', 'Use tool default'), source: 'default' },
        ];
        for (const m of cached) {
          if (!seen.has(m.id)) {
            seen.add(m.id);
            models.push({ id: m.id, label: m.label, source: 'cached' });
          }
        }
        for (const m of BUILTIN_MODEL_PRESETS[integration.kind] ?? []) {
          if (!seen.has(m.id)) {
            seen.add(m.id);
            models.push({ id: m.id, label: m.label, source: 'preset' });
          }
        }

        return {
          id: integration.id,
          kind: integration.kind,
          developerVerified,
          quota: {
            state: facts.quota,
            resetsAt: facts.quotaResetsAt ?? null,
          },
          models,
        };
      });
  }

  /**
   * Recovers a task paused in WAITING_INPUT due to `invalid_model` (R6.18).
   */
  recoverDeveloperModel(input: {
    taskId: string;
    action: 'use_default' | 'change_model';
    integrationId?: string;
    model?: string | null;
    decidedBy: string;
    via: 'command_center' | 'cli';
  }): { decision: DecisionDoc; task: DraftTask } {
    return this.store.tx(() => {
      const task = this.task(input.taskId);
      if (task.status !== 'WAITING_INPUT')
        throw new ContractError(409, 'task_not_waiting_input', { status: task.status });

      if (input.action === 'use_default') {
        if (task.developerPreference) {
          task.developerPreference = {
            integrationId: task.developerPreference.integrationId,
            model: null,
          };
        }
        this.store.sql('UPDATE tasks SET developer_model=NULL WHERE id=?', task.id);
      } else {
        const targetId = input.integrationId ?? task.developerPreference?.integrationId ?? null;
        if (!targetId) throw new ContractError(400, 'integration_id_required');
        const integration = this.store.get<Integration>('integrations', targetId);
        if (!integration || !roleVerified(this.store, integration, 'developer'))
          throw new ContractError(409, 'developer_integration_unverified', {
            integrationId: targetId,
          });
        const model = input.model === undefined || input.model === '' ? null : input.model;
        if (model !== null && !validateModelId(model))
          throw new ContractError(422, 'invalid_model_id', { model });
        task.developerPreference = { integrationId: integration.id, model };
        this.store.sql(
          'UPDATE tasks SET developer_integration_id=?, developer_model=? WHERE id=?',
          integration.id,
          model,
          task.id,
        );
      }

      const now = this.now();
      const decision: DecisionDoc = {
        id: randomUUID(),
        taskId: task.id,
        questionId: null,
        optionId: null,
        kind: 'developer_model_recover',
        decidedBy: input.decidedBy,
        via: input.via,
        specVersion: task.specVersion,
        createdAt: now,
        doc: {
          action: input.action,
          developerPreference: task.developerPreference ?? null,
        },
      };
      this.store.sql(
        'INSERT INTO decisions(id,task_id,question_id,option_id,kind,decided_by,via,spec_version,created_at,doc) VALUES (?,?,?,?,?,?,?,?,?,?)',
        decision.id,
        decision.taskId,
        null,
        null,
        decision.kind,
        decision.decidedBy,
        decision.via,
        decision.specVersion,
        decision.createdAt,
        JSON.stringify(decision),
      );

      task.status = 'QUEUED';
      task.statusChangedAt = now;
      task.stopRequested = null;
      task.version++;
      this.store.put('tasks', task.id, task);
      this.writeEvent(task, 'developer_model.recovered', {
        decisionId: decision.id,
        action: input.action,
        developerPreference: task.developerPreference ?? null,
      });
      return { decision, task };
    });
  }

  /** Called for display and again inside the authorization transaction. */
  availability(taskId: string, extraGates: ExtraGates = {}): StartAvailabilityResult {
    const task = this.task(taskId);
    const questions = this.listOpenQuestions(task.id);
    return this.assess(task, questions, checkSetState(this.store, task.projectId), extraGates)
      .result;
  }

  private assess(
    task: DraftTask,
    questions: OpenQuestionDoc[],
    checks: ReturnType<typeof checkSetState>,
    gates: ExtraGates,
  ): { result: StartAvailabilityResult; independentReviewFloor?: 'L2' | 'L3' } {
    const { projectId } = task;
    const { facts, agent, gitIdentity } = gates;
    const result = startAvailability(
      { ...task, openQuestions: questions },
      { checkSet: checkSetGate(checks), agent, gitIdentity },
    );
    if (!facts) return { result };
    const settings = (section: string) =>
      '/?' + new URLSearchParams({ project: projectId, view: 'settings', section });
    const agents = '/?' + new URLSearchParams({ project: projectId, view: 'agents' });
    const readiness: DraftReadinessItem[] = [];
    // A queued investigation has no writer and can no longer reserve a round
    // after DRAFT. Only the durable run tells us whether a writer has stopped.
    const draftOk =
      facts.intent === (task.linkedRepair ? 'repair' : 'complete') &&
      (!task.linkedRepair ||
        (gates.repairReason === null &&
          facts.targetRef === task.linkedRepair.base.branch &&
          facts.targetHead === task.linkedRepair.base.commit)) &&
      facts.projectId === projectId &&
      facts.active &&
      task.status === 'DRAFT' &&
      !this.store.db
        .prepare(
          "SELECT 1 FROM coordinator_runs WHERE task_id=? AND status IN ('running','kill_failed') LIMIT 1",
        )
        .get(task.id) &&
      !questions.some(
        (q) => q.state === 'open' && q.blocking && q.specVersion !== task.specVersion,
      );
    readiness.push(
      draftOk
        ? ready('draft', tr('草稿可编辑', 'Draft available'))
        : problem(
            'draft',
            'unavailable',
            'draft_unavailable',
            tr(
              '项目、草稿或调查状态已改变，请重新核对',
              'Recheck project, draft and investigation status',
            ),
          ),
    );

    const contractIssues = (mode: DraftStartMode) =>
      result[mode].reasons.filter((r) => !r.settingsLink);
    const blocked = bothModes.filter((mode) => contractIssues(mode).length);
    const issue = contractIssues('confirm')[0];
    readiness.push(
      issue
        ? {
            ...problem(
              'contract',
              issue.questionId ? 'approval_required' : 'missing',
              issue.code,
              issue.message,
            ),
            blocks: blocked,
          }
        : { ...ready('contract', tr('契约已填写', 'Contract complete')), blocks: blocked },
    );

    const git = settings('git');
    readiness.push(
      !facts.repoAvailable || !facts.targetHead || !facts.targetRef?.trim()
        ? problem(
            'target',
            facts.targetRef ? 'unknown' : 'missing',
            'target_unavailable',
            tr('请核对仓库和目标分支', 'Verify repository and target branch'),
            git,
          )
        : facts.pushAfterMerge && !facts.pushRemote?.trim()
          ? problem(
              'target',
              'missing',
              'push_remote_missing',
              tr('请选择推送远端', 'Choose a push remote'),
              git,
            )
          : ready('target', facts.targetRef),
    );
    readiness.push(
      facts.missingIdentity === null || facts.missingIdentity.length || gitIdentity?.ok === false
        ? problem(
            'identity',
            facts.missingIdentity === null ? 'unknown' : 'missing',
            'git_identity_missing',
            gitIdentity?.ok === false
              ? gitIdentity.reason
              : tr('请核对 Git 提交身份', 'Verify Git identity'),
            (gitIdentity?.ok === false && gitIdentity.link) || git,
          )
        : ready('identity', tr('已配置 Git 身份', 'Git identity configured')),
    );
    const policy = draftPolicy(this.store, task, facts);
    readiness.push(
      policy.issue
        ? { ...policy.issue, link: settings('policy') }
        : ready('policy', tr('项目策略允许开工', 'Project policy permits start')),
    );

    const required =
      checks.currentVersion === null
        ? []
        : versionChecks(this.store, projectId, checks.currentVersion).checks.map((c) => c.id);
    const checkReason = result.confirm.reasons.find((r) => r.code.startsWith('check_set_'));
    const mismatch =
      checks.currentVersion !== facts.checkSetVersion ||
      checks.openProposalId !== facts.openProposalId;
    const unbound = task.acceptanceItems?.some(
      (ac) => ac.verify?.kind === 'command' && !required.includes(ac.verify.checkId),
    );
    const blind = task.blindChecks?.length ? checkBlindCheckHardGate(this.store, task) : null;
    const checkLink = settings('checks');
    if (checkReason)
      readiness.push(
        problem(
          'checks',
          checkReason.proposalId ? 'approval_required' : 'missing',
          checkReason.code,
          checkReason.message,
          checkReason.settingsLink,
        ),
      );
    else if (mismatch)
      readiness.push(
        problem(
          'checks',
          'unknown',
          'check_set_changed',
          tr('检查集合已变更，请刷新', 'Check set changed, reload'),
          checkLink,
        ),
      );
    else if (!required.length || unbound)
      readiness.push(
        problem(
          'checks',
          'missing',
          'required_check_missing',
          tr('请核对必需检查与验收绑定', 'Verify required checks and acceptance bindings'),
          checkLink,
        ),
      );
    else if (blind && !blind.allowed)
      readiness.push(
        problem('checks', 'unavailable', blind.code!, blind.error!, settings('policy')),
      );
    else readiness.push(ready('checks', tr('必需检查已确认', 'Required checks confirmed')));

    const now = this.now();
    const integrations = new Registry(this.store).routingSnapshot(now);
    const roles = draftRoles(
      task,
      integrations,
      policy.floor,
      routingTask(this.store, task, integrations),
    );
    const roleItems = roleReadiness(task, roles, agents);
    if (agent?.ok === false && roleItems[0].state === 'ready')
      roleItems[0] = problem(
        'developer',
        'unavailable',
        'no_verified_developer',
        agent.reason,
        agent.link ?? agents,
      );
    readiness.push(...roleItems);
    if (!roles.reviewers.length) {
      readiness.push({
        gate: 'capacity',
        state: 'unknown',
        code: 'no_combination',
        text: tr('配齐角色后再核对容量', 'Capacity unknown until roles qualify'),
        blocks: [],
      });
    } else {
      // Simulate the queue on a copy. Scheduler.evaluate would persist overlap blocks.
      const snapshot = new Scheduler(this.store, this.now).snapshot(integrations);
      snapshot.queuedTasks.push({
        id: task.id,
        projectId,
        phase: 'PLAN',
        routing: roles.routing,
        queueKey: now,
        scopePaths: task.scopePaths ?? [],
        blockedReasons: [],
      });
      const wait = planSchedule(snapshot).skipped.find((s) => s.taskId === task.id)?.reason;
      const busy =
        roles.busy ||
        (wait &&
          ['project_max_parallel', 'scope_overlap', 'workspace_busy', 'no_slot'].includes(wait));
      readiness.push(
        busy
          ? {
              gate: 'capacity',
              state: 'busy',
              code: wait ?? 'no_slot',
              text: tr('容量暂满，可排队', 'At capacity, can queue'),
              blocks: [],
            }
          : ready(
              'capacity',
              tr('当前有空位，未预留额度', 'Capacity available, no quota reserved'),
            ),
      );
    }

    if (task.linkedRepair) {
      result.defaults.available = false;
      result.defaults.reasons.push({
        code: 'repair_confirmation_required',
        message: tr('修复需要确认完整改动', 'Confirm the full repair explicitly'),
      });
    }
    for (const item of readiness) {
      for (const mode of item.blocks) {
        const target = result[mode];
        if (item.gate !== 'contract' && !target.reasons.some((r) => r.code === item.code))
          target.reasons.push({ code: item.code, message: item.text, settingsLink: item.link });
        target.available = false;
      }
    }
    result.assessment = {
      summary: summaryRows(
        task,
        facts,
        required,
        this.listAssumptions(task.id),
        this.listDecisions(task.id),
      ),
      readiness,
    };
    return { result, independentReviewFloor: policy.floor };
  }

  /**
   * `tasks_draft_start{ mode: 'confirm' | 'defaults' }` (R6.5, R6.10, R20.35, DD-17).
   * Runs inside a single Store.tx:
   * 1. `checkSetGate` first (409 `check_set_unconfirmed` without writing any rows).
   * 2. Completeness & open blocking question check.
   * 3. For `defaults`: marks open blocking questions `defaulted` with recommended option & source `'defaulted'`.
   * 4. Binds `tasks.check_set_version` while still in DRAFT.
   * 5. Writes Decision + `authorizations` snapshot (including `developerPreference` & `specVersion`).
   * 6. Records intervention (for `defaults`).
   * 7. Transitions DRAFT -> QUEUED and sets immutable `queue_key`.
   */
  startDraft(input: {
    taskId: string;
    mode: 'confirm' | 'defaults';
    decidedBy: string;
    via: 'command_center' | 'cli';
    idempotencyKey?: string;
    extraGates?: ExtraGates;
    repairDigest?: string;
  }): {
    task: DraftTask;
    decision: DecisionDoc;
    authorizationId: string;
    checkSetVersion: number;
    defaultedQuestionIds: string[];
  } {
    if (input.mode !== 'confirm' && input.mode !== 'defaults')
      throw new ContractError(400, 'invalid_start_mode', { mode: input.mode });

    return this.store.tx(() => {
      const task = this.task(input.taskId);
      if (task.status !== 'DRAFT')
        throw new ContractError(409, 'task_not_draft', { status: task.status });

      if (
        task.linkedRepair &&
        (input.mode !== 'confirm' ||
          input.via !== 'command_center' ||
          !input.idempotencyKey ||
          input.repairDigest !== task.linkedRepair.repairDigest ||
          !input.extraGates?.facts ||
          input.extraGates.repairReason !== null)
      )
        throw new ContractError(409, 'repair_confirmation_required');
      const csState = checkSetState(this.store, task.projectId);
      const csGate = checkSetGate(csState);
      if (!csGate.ok) {
        throw new ContractError(409, 'check_set_unconfirmed', {
          reason: csGate.reason,
          ...('proposalId' in csGate ? { proposalId: csGate.proposalId } : {}),
          settingsLink:
            '/?' +
            new URLSearchParams({
              project: task.projectId,
              view: 'settings',
              section: 'checks',
              ...(csGate.reason === 'check_set_proposal_open' && csGate.proposalId
                ? { proposal: csGate.proposalId }
                : {}),
            }).toString(),
        });
      }

      const openQuestions = this.listOpenQuestions(task.id);
      const gates = input.extraGates ?? {};
      const { result: avail, independentReviewFloor } = this.assess(
        task,
        openQuestions,
        csState,
        gates,
      );

      const targetAvail = input.mode === 'confirm' ? avail.confirm : avail.defaults;
      if (!targetAvail.available)
        throw new ContractError(409, 'draft_not_ready', {
          mode: input.mode,
          reasons: targetAvail.reasons,
        });

      const now = this.now();
      const defaultedQuestionIds: string[] = [];
      if (input.mode === 'defaults') {
        const sources = { ...(task.fieldSources ?? {}) };
        for (const q of openQuestions) {
          if (!q.blocking || q.state !== 'open') continue;
          const rec = q.options.find((o) => o.recommended === true);
          if (!rec)
            throw new ContractError(409, 'question_missing_recommended', { questionId: q.id });
          q.state = 'defaulted';
          q.answeredOptionId = rec.id;
          q.answerText = rec.label;
          this.store.sql(
            'UPDATE open_questions SET state=?, doc=? WHERE id=?',
            q.state,
            JSON.stringify(q),
            q.id,
          );
          for (const f of q.affectsFields) sources[f] = 'defaulted';
          defaultedQuestionIds.push(q.id);
        }
        task.fieldSources = sources;
      }

      const checkSetVersion = csState.currentVersion!;
      // Bind check_set_version BEFORE changing status out of DRAFT (trigger tasks_check_set_once).
      this.store.sql('UPDATE tasks SET check_set_version=? WHERE id=?', checkSetVersion, task.id);

      const decision: DecisionDoc = {
        id: randomUUID(),
        taskId: task.id,
        questionId: null,
        optionId: null,
        kind: input.mode === 'defaults' ? 'start_defaults' : 'confirm_start',
        decidedBy: input.decidedBy,
        via: input.via,
        specVersion: task.specVersion,
        createdAt: now,
        doc: {
          ...(task.linkedRepair && { repairDigest: task.linkedRepair.repairDigest }),
          mode: input.mode,
          checkSetVersion,
          developerPreference: task.developerPreference ?? null,
          defaultedQuestionIds,
        },
      };
      this.store.sql(
        'INSERT INTO decisions(id,task_id,question_id,option_id,kind,decided_by,via,spec_version,created_at,doc) VALUES (?,?,?,?,?,?,?,?,?,?)',
        decision.id,
        decision.taskId,
        null,
        null,
        decision.kind,
        decision.decidedBy,
        decision.via,
        decision.specVersion,
        decision.createdAt,
        JSON.stringify(decision),
      );

      const authorizationId = randomUUID();
      const policy = this.store.get<Policy>('policies', task.projectId) ?? task.authorization;
      this.store.sql(
        'INSERT INTO authorizations(id,task_id,spec_version,decision_id,via,doc,created_at) VALUES (?,?,?,?,?,?,?)',
        authorizationId,
        task.id,
        task.specVersion,
        decision.id,
        input.via,
        JSON.stringify({
          policy,
          independentReviewFloor,
          ...(task.linkedRepair && { repairDigest: task.linkedRepair.repairDigest }),
          checkSetVersion,
          developerPreference: task.developerPreference ?? null,
          mode: input.mode,
          decidedBy: input.decidedBy,
        }),
        now,
      );

      if (input.mode === 'defaults') {
        recordIntervention(this.store, {
          taskId: task.id,
          projectId: task.projectId,
          kind: 'start_defaults',
          phase: task.phase,
          causeRef: `decision:${decision.id}`,
          idempotencyKey: input.idempotencyKey ?? `start_defaults:${task.id}`,
          at: now,
        });
      }

      if (splitBudget(task)) task.separateAttemptBudget = true;
      // F10 chat drafts (including split drafts) only had a developer override.
      // Apply the new review default once, at first authorization, never on resume.
      if (
        task.reviewAttemptMs === undefined &&
        task.developerAttemptMs === MAX_DEVELOPER_ATTEMPT_MS &&
        task.phaseMs === 900_000 &&
        task.maxMs === 3_600_000 &&
        task.spentMs === 0
      ) {
        task.reviewAttemptMs = MAX_REVIEW_ATTEMPT_MS;
      }
      task.authorization = policy;
      task.acceptanceIds = shortAcceptanceIds(task.acceptance);
      if (task.coordinatorPending?.length) {
        task.coordinatorPending = [];
        task.coordinatorStatus = { state: 'idle' };
      }
      task.status = 'QUEUED';
      task.statusChangedAt = now;
      task.queueKey = task.queueKey ?? now;
      task.stopRequested = null;
      task.version++;
      this.store.put('tasks', task.id, task);
      this.store.sql(
        'UPDATE tasks SET queue_key=COALESCE(queue_key, ?) WHERE id=?',
        task.queueKey,
        task.id,
      );

      this.writeEvent(task, 'task.queued', {
        mode: input.mode,
        decisionId: decision.id,
        authorizationId,
        checkSetVersion,
        developerPreference: task.developerPreference ?? null,
      });

      return { task, decision, authorizationId, checkSetVersion, defaultedQuestionIds };
    });
  }
}

/**
 * Convenience helper for answering a draft OpenQuestion (e.g. from coordinator inferred-answer confirmation).
 */
export function draftAnswer(
  store: Store,
  input: Parameters<ContractBuilder['answerQuestion']>[0],
  artifactsDir = '',
  now: () => number = Date.now,
) {
  return new ContractBuilder(store, artifactsDir, now).answerQuestion(input);
}

export interface ScopeViolationRejectResult {
  taskId: string;
  decisionId: string;
  specVersion: number;
  scopePaths: string[];
}

/**
 * R9.9: Rejects scope expansion after a `scope_violation` freeze.
 * Writes an immutable `scope_reject` Decision without modifying `spec_version` or `scope_paths`.
 */
export function rejectScopeViolation(
  store: Store,
  input: {
    taskId: string;
    decidedBy: string;
    via: 'command_center' | 'cli' | 'mcp';
    reason?: string;
    now?: number;
  },
): ScopeViolationRejectResult {
  const task = store.get<DraftTask>('tasks', input.taskId);
  if (!task) throw new Error(`task not found: ${input.taskId}`);
  const decisionId = randomUUID();
  const createdAt = input.now ?? Date.now();
  store.tx(() => {
    const t = store.get<DraftTask>('tasks', input.taskId)!;
    store.sql(
      `INSERT INTO decisions(id,task_id,question_id,option_id,kind,decided_by,via,spec_version,created_at,doc)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      decisionId,
      t.id,
      null,
      'reject_expansion',
      'scope_reject',
      input.decidedBy,
      input.via,
      t.specVersion,
      createdAt,
      JSON.stringify({
        taskId: t.id,
        specVersion: t.specVersion,
        scopePaths: t.scopePaths ?? [],
        reason: input.reason ?? 'user rejected scope expansion',
      }),
    );
    for (const r of store
      .all<InputRequest>('requests')
      .filter((r) => r.taskId === t.id && r.status === 'open' && r.kind === 'scope_violation')) {
      r.status = 'answered';
      r.answer = 'reject_expansion';
      store.put('requests', r.id, r);
    }
    store.sql(
      'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
      `scope.rejected:${decisionId}`,
      t.projectId,
      t.id,
      'scope.rejected',
      JSON.stringify({ taskId: t.id, decisionId, specVersion: t.specVersion }),
    );
  });
  return {
    taskId: task.id,
    decisionId,
    specVersion: task.specVersion,
    scopePaths: [...(task.scopePaths ?? [])],
  };
}

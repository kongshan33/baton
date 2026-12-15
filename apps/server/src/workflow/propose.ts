import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { hash } from '../domain/hash.js';
import { tr } from '../domain/i18n.js';
import { localCredentials } from '../domain/secrets.js';
import { MAX_DEVELOPER_ATTEMPT_MS, MAX_REVIEW_ATTEMPT_MS, type Task } from '../domain/types.js';
import type { Store } from '../store/store.js';

export type DraftFieldSource = 'coordinator' | 'imported' | 'user' | 'default';
export type DraftFieldName = 'goal' | 'scope' | 'acceptance';
export type QuestionTarget =
  | 'goal'
  | 'scope'
  | 'acceptance'
  | 'authorization'
  | 'irreversible'
  | 'other';

export const BLOCKING_TARGETS: ReadonlySet<QuestionTarget> = new Set([
  'scope',
  'acceptance',
  'authorization',
  'irreversible',
]);

/** Programmatic blocking determination (R6.4, R26.12): ignores any model-supplied blocking flag. */
export function isBlocking(q: { target: string }): boolean {
  return BLOCKING_TARGETS.has(q.target as QuestionTarget);
}

/**
 * Redacts credentials, tokens, private keys, connection strings, login codes, session cookies,
 * and local environment secret values (R6.7b, R26.14, R26.30).
 */
export function redactText(
  text: string,
  extraSecrets: readonly string[] = localCredentials(),
): string {
  let out = text
    .replace(
      /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g,
      '[REDACTED]',
    )
    .replace(/([?&]code=)[^&\s"'`]+/g, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/(baton_session=)[^;\s,"'`]+/g, '$1[REDACTED]')
    .replace(
      /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,})/g,
      '[REDACTED]',
    )
    .replace(
      /(\b[A-Za-z0-9_]*(?:API|SECRET)_?KEY\s*[:=]\s*['"]?)[A-Za-z0-9_\-/+=]{16,}/gi,
      '$1[REDACTED]',
    )
    .replace(
      /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,}|glpat-[A-Za-z0-9_-]{20,})/g,
      '[REDACTED]',
    )
    .replace(
      /(\b(?:access|auth|refresh)_?token\s*[:=]\s*['"]?)[A-Za-z0-9_\-.]{20,}/gi,
      '$1[REDACTED]',
    )
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[REDACTED]')
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]{3,}(@[^\s/]+)/gi, '$1[REDACTED]$2');

  for (const s of extraSecrets) {
    if (s.length < 12) continue;
    out = out.split(s).join('[REDACTED]');
    const encoded = encodeURIComponent(s);
    if (encoded !== s) out = out.split(encoded).join('[REDACTED]');
  }
  return out;
}

export interface ScopePathEntry {
  path: string;
  new: boolean;
}

export interface DraftQuestionOption {
  id?: string;
  text: string;
  recommended: boolean;
}

export interface DraftQuestionInput {
  id?: string;
  target: QuestionTarget;
  text: string;
  options: DraftQuestionOption[];
}

export interface DraftAssumptionInput {
  text: string;
  target: QuestionTarget;
}

export interface IgnoredInstruction {
  path: string;
  excerpt: string;
}

export interface InferredAnswer {
  question_id: string;
  option_index: number;
  quote: string;
}

export interface NeedsCapability {
  kind: 'run_command' | 'write_files' | 'network' | 'user_mcp';
  reason: string;
}

export interface DraftNoteInput {
  id?: string;
  text: string;
  refs: string[];
}

export interface DraftNote {
  id: string;
  text: string;
  source: DraftFieldSource;
  refs: string[];
}

export interface OverlapEntry {
  task_id: string;
  paths: string[];
}

export interface CoordinatorDraftOutput {
  note: string;
  fields: {
    goal: { value: string; source: 'coordinator' | 'imported'; refs: string[] };
    scope: { paths: ScopePathEntry[]; source: 'coordinator' | 'imported'; refs: string[] };
    acceptance: { items: string[]; source: 'coordinator' | 'imported'; refs: string[] };
  };
  questions: DraftQuestionInput[];
  assumptions: DraftAssumptionInput[];
  ignored_instructions: IgnoredInstruction[];
  inferred_answer?: InferredAnswer;
  needs_capability?: NeedsCapability;
  notes: DraftNoteInput[];
  overlaps?: OverlapEntry[];
}

export interface RepoPathIndex {
  repoRoot: string;
  exists(relPath: string): boolean;
  realpathInsideRepo(relPath: string): boolean;
}

/** Normalizes a repository-relative path; returns null if absolute, empty, or escaping repo. */
export function normalizeRepoRelPath(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\0')) return null;
  if (isAbsolute(trimmed)) return null;
  const norm = normalize(trimmed).replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!norm || norm === '.' || norm === '..' || norm.startsWith('../')) return null;
  return norm;
}

export function createRepoPathIndex(repoRoot: string): RepoPathIndex {
  const canonicalRoot = existsSync(repoRoot) ? realpathSync(repoRoot) : resolve(repoRoot);
  return {
    repoRoot: canonicalRoot,
    exists(relPath: string) {
      const norm = normalizeRepoRelPath(relPath);
      if (!norm) return false;
      const full = resolve(canonicalRoot, norm);
      if (!existsSync(full)) return false;
      try {
        const real = realpathSync(full);
        const rel = relative(canonicalRoot, real);
        return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
      } catch {
        return false;
      }
    },
    realpathInsideRepo(relPath: string) {
      const norm = normalizeRepoRelPath(relPath);
      if (!norm) return false;
      const full = resolve(canonicalRoot, norm);
      // Walk up until an existing ancestor is found so symlinks are still checked.
      let probe = full;
      while (!existsSync(probe)) {
        const parent = dirname(probe);
        if (parent === probe) return false;
        probe = parent;
      }
      try {
        const real = realpathSync(probe);
        const rel = relative(canonicalRoot, real);
        return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
      } catch {
        return false;
      }
    },
  };
}

export interface CheckedDraftOutput {
  output: CoordinatorDraftOutput;
  fieldWarnings: Partial<Record<DraftFieldName, string[]>>;
  generatedQuestions: DraftQuestionInput[];
}

/**
 * Validates all ref paths and scope paths against the repository (R26.10, R26.11):
 * - Non-existent or out-of-repo refs are removed and the field is marked "引用路径不存在".
 * - Non-existent scope paths with `new === false` each produce a blocking scope question.
 */
export function checkPaths(
  out: CoordinatorDraftOutput,
  repoIndex: RepoPathIndex,
): CheckedDraftOutput {
  const fieldWarnings: Partial<Record<DraftFieldName, string[]>> = {};
  const addWarning = (field: DraftFieldName, msg: string) => {
    const list = (fieldWarnings[field] ??= []);
    if (!list.includes(msg)) list.push(msg);
  };

  const filterRefs = (refs: string[], field?: DraftFieldName): string[] => {
    const valid: string[] = [];
    for (const r of refs) {
      const norm = normalizeRepoRelPath(r);
      if (!norm || !repoIndex.exists(norm)) {
        if (field) addWarning(field, tr('引用路径不存在', 'Referenced path does not exist'));
      } else if (!valid.includes(norm)) {
        valid.push(norm);
      }
    }
    return valid;
  };

  const generatedQuestions: DraftQuestionInput[] = [];
  const validScopePaths: ScopePathEntry[] = [];
  for (const entry of out.fields.scope.paths) {
    const norm = normalizeRepoRelPath(entry.path);
    if (!norm || !repoIndex.realpathInsideRepo(norm)) {
      addWarning('scope', tr('引用路径不存在', 'Referenced path does not exist'));
      if (!entry.new) {
        generatedQuestions.push({
          target: 'scope',
          text: tr(
            `范围路径 "${entry.path}" 在仓库中不存在，是否作为新建路径保留？`,
            `Scope path "${entry.path}" does not exist in the repository. Keep it as a new path?`,
          ),
          options: [
            { text: tr('作为新建路径保留', 'Keep as new path'), recommended: true },
            { text: tr('从范围中移除', 'Remove from scope'), recommended: false },
          ],
        });
      }
      continue;
    }
    if (!entry.new && !repoIndex.exists(norm)) {
      generatedQuestions.push({
        target: 'scope',
        text: tr(
          `范围路径 "${norm}" 在仓库中不存在，是否作为新建路径保留？`,
          `Scope path "${norm}" does not exist in the repository. Keep it as a new path?`,
        ),
        options: [
          { text: tr('作为新建路径保留', 'Keep as new path'), recommended: true },
          { text: tr('从范围中移除', 'Remove from scope'), recommended: false },
        ],
      });
    }
    validScopePaths.push({ path: norm, new: entry.new });
  }

  const output: CoordinatorDraftOutput = {
    ...out,
    fields: {
      goal: { ...out.fields.goal, refs: filterRefs(out.fields.goal.refs, 'goal') },
      scope: {
        ...out.fields.scope,
        paths: validScopePaths,
        refs: filterRefs(out.fields.scope.refs, 'scope'),
      },
      acceptance: {
        ...out.fields.acceptance,
        refs: filterRefs(out.fields.acceptance.refs, 'acceptance'),
      },
    },
    notes: out.notes.map((n) => ({ ...n, refs: filterRefs(n.refs) })),
    questions: [...out.questions, ...generatedQuestions],
  };

  return { output, fieldWarnings, generatedQuestions };
}

export interface DraftOpenQuestion {
  id: string;
  target: QuestionTarget;
  text: string;
  options: { id: string; text: string; recommended: boolean }[];
  blocking: boolean;
  state: 'open' | 'answered' | 'defaulted';
}

export interface DraftSuggestion {
  id: string;
  field: DraftFieldName | 'note';
  value: unknown;
  roundId: string;
  baseDigest: string;
  noteId?: string;
  action?: 'update' | 'delete';
}

export interface DraftSnapshot {
  goal: string;
  scope: ScopePathEntry[];
  acceptance: string[];
  fieldSources: Record<DraftFieldName, DraftFieldSource>;
  fieldRefs: Record<DraftFieldName, string[]>;
  notes: DraftNote[];
  openQuestions: DraftOpenQuestion[];
}

export interface MergeRoundResult {
  next: DraftSnapshot;
  updates: DraftFieldName[];
  suggestions: DraftSuggestion[];
  inferred?: InferredAnswer;
  noteUpdates: string[];
}

export function fieldDigest(value: unknown): string {
  return hash(JSON.stringify(value));
}

const PROTECTED_SOURCES: ReadonlySet<DraftFieldSource> = new Set(['user', 'imported']);

/**
 * Pure merge of a coordinator or pushed-draft round into the current draft state
 * (R26.20, R26.21, R26.22, R26.33, R6.7c, Property 91).
 *
 * - Fields / notes with source `user` or `imported` are NEVER overwritten; differing values produce
 *   a `DraftSuggestion`.
 * - Fields / notes with source `coordinator` or `default` update in-place.
 * - `inferred_answer` is retained only if it targets a currently open blocking question with a valid option index.
 */
export function mergeRound(
  draft: DraftSnapshot,
  out: CoordinatorDraftOutput,
  roundId: string,
  opts: { updateSource?: 'coordinator' | 'imported' } = {},
): MergeRoundResult {
  const updateSource = opts.updateSource ?? 'coordinator';
  const next: DraftSnapshot = {
    goal: draft.goal,
    scope: draft.scope.map((s) => ({ ...s })),
    acceptance: [...draft.acceptance],
    fieldSources: { ...draft.fieldSources },
    fieldRefs: {
      goal: [...(draft.fieldRefs.goal ?? [])],
      scope: [...(draft.fieldRefs.scope ?? [])],
      acceptance: [...(draft.fieldRefs.acceptance ?? [])],
    },
    notes: draft.notes.map((n) => ({ ...n, refs: [...n.refs] })),
    openQuestions: draft.openQuestions.map((q) => ({ ...q })),
  };

  const updates: DraftFieldName[] = [];
  const suggestions: DraftSuggestion[] = [];
  const noteUpdates: string[] = [];

  const applyField = <T>(
    field: DraftFieldName,
    currentVal: T,
    incomingVal: T,
    incomingRefs: string[],
    assign: (val: T) => void,
  ) => {
    const curDigest = fieldDigest(currentVal);
    const incDigest = fieldDigest(incomingVal);
    if (curDigest === incDigest) return;
    if (PROTECTED_SOURCES.has(draft.fieldSources[field])) {
      suggestions.push({
        id: `sug-${hash(`${roundId}:${field}:${incDigest}`).slice(0, 12)}`,
        field,
        value: incomingVal,
        roundId,
        baseDigest: curDigest,
        action: 'update',
      });
    } else {
      assign(incomingVal);
      next.fieldSources[field] = updateSource;
      next.fieldRefs[field] = [...incomingRefs];
      updates.push(field);
    }
  };

  applyField('goal', draft.goal, out.fields.goal.value, out.fields.goal.refs, (v) => {
    next.goal = v;
  });
  applyField('scope', draft.scope, out.fields.scope.paths, out.fields.scope.refs, (v) => {
    next.scope = v.map((s) => ({ ...s }));
  });
  applyField(
    'acceptance',
    draft.acceptance,
    out.fields.acceptance.items,
    out.fields.acceptance.refs,
    (v) => {
      next.acceptance = [...v];
    },
  );

  // Merge background notes item by item under the exact same protection rules (R26.33).
  const existingById = new Map(draft.notes.map((n) => [n.id, n]));
  const seenIds = new Set<string>();
  const nextNotes: DraftNote[] = [];

  for (let i = 0; i < out.notes.length; i++) {
    const incoming = out.notes[i];
    if (incoming.id && existingById.has(incoming.id)) {
      const existing = existingById.get(incoming.id)!;
      seenIds.add(existing.id);
      const curDigest = fieldDigest({ text: existing.text, refs: existing.refs });
      const incDigest = fieldDigest({ text: incoming.text, refs: incoming.refs });
      if (curDigest === incDigest) {
        nextNotes.push({ ...existing, refs: [...existing.refs] });
      } else if (PROTECTED_SOURCES.has(existing.source)) {
        nextNotes.push({ ...existing, refs: [...existing.refs] });
        suggestions.push({
          id: `sug-${hash(`${roundId}:note:${existing.id}:${incDigest}`).slice(0, 12)}`,
          field: 'note',
          noteId: existing.id,
          action: 'update',
          value: { text: incoming.text, refs: [...incoming.refs] },
          roundId,
          baseDigest: curDigest,
        });
      } else {
        nextNotes.push({
          id: existing.id,
          text: incoming.text,
          source: updateSource,
          refs: [...incoming.refs],
        });
        noteUpdates.push(existing.id);
      }
    } else {
      const newId = incoming.id ?? `note-${hash(`${roundId}:${i}:${incoming.text}`).slice(0, 10)}`;
      nextNotes.push({
        id: newId,
        text: incoming.text,
        source: updateSource,
        refs: [...incoming.refs],
      });
      noteUpdates.push(newId);
    }
  }

  for (const existing of draft.notes) {
    if (seenIds.has(existing.id)) continue;
    if (PROTECTED_SOURCES.has(existing.source)) {
      nextNotes.push({ ...existing, refs: [...existing.refs] });
      const curDigest = fieldDigest({ text: existing.text, refs: existing.refs });
      suggestions.push({
        id: `sug-${hash(`${roundId}:note-del:${existing.id}`).slice(0, 12)}`,
        field: 'note',
        noteId: existing.id,
        action: 'delete',
        value: null,
        roundId,
        baseDigest: curDigest,
      });
    } else {
      noteUpdates.push(existing.id);
    }
  }
  next.notes = nextNotes;

  // Retain inferred_answer only if it targets a currently open blocking question with a valid option.
  let inferred: InferredAnswer | undefined;
  if (out.inferred_answer) {
    const targetQ = draft.openQuestions.find(
      (q) => q.id === out.inferred_answer!.question_id && q.state === 'open' && q.blocking,
    );
    if (
      targetQ &&
      Number.isInteger(out.inferred_answer.option_index) &&
      out.inferred_answer.option_index >= 0 &&
      out.inferred_answer.option_index < targetQ.options.length
    ) {
      inferred = { ...out.inferred_answer };
    }
  }

  return { next, updates, suggestions, inferred, noteUpdates };
}

// ---------------------------------------------------------------------------
// Task 23.12: MCP push draft (`baton_propose_task`, proposed-task.v1)
// ---------------------------------------------------------------------------

export const PROPOSED_TASK_MAX_BYTES = 64 * 1024;
export const PROPOSE_RATE_LIMIT = 10;
export const PROPOSE_RATE_WINDOW_MS = 10 * 60 * 1000;

export interface ProposedTask {
  title: string;
  goal: string;
  scope: (string | ScopePathEntry)[];
  acceptance: string[];
  rejected_alternatives: { option: string; reason: string }[];
  open_questions: DraftQuestionInput[];
  source: { harness: string; session_hint: string };
  draftRef?: string;
  inputId: string;
  notes?: DraftNoteInput[];
}

export interface ValidationError {
  path: string;
  message: string;
}

const VALID_TARGETS = new Set<string>([
  'goal',
  'scope',
  'acceptance',
  'authorization',
  'irreversible',
  'other',
]);

export function validateProposedTask(
  raw: unknown,
): { ok: true; value: ProposedTask } | { ok: false; errors: ValidationError[] } {
  const errors: ValidationError[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: [{ path: '$', message: 'must be an object' }] };
  }
  const obj = raw as Record<string, unknown>;
  const allowed = new Set([
    'title',
    'goal',
    'scope',
    'acceptance',
    'rejected_alternatives',
    'open_questions',
    'source',
    'draftRef',
    'inputId',
    'notes',
  ]);
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) errors.push({ path: k, message: 'unexpected property' });
  }
  if (typeof obj.title !== 'string' || !obj.title.trim()) {
    errors.push({ path: 'title', message: 'must be a non-empty string' });
  }
  if (typeof obj.goal !== 'string' || !obj.goal.trim()) {
    errors.push({ path: 'goal', message: 'must be a non-empty string' });
  }
  if (typeof obj.inputId !== 'string' || !obj.inputId.trim()) {
    errors.push({ path: 'inputId', message: 'must be a non-empty string' });
  }
  if (obj.draftRef !== undefined && (typeof obj.draftRef !== 'string' || !obj.draftRef.trim())) {
    errors.push({ path: 'draftRef', message: 'must be a non-empty string when provided' });
  }
  if (!Array.isArray(obj.scope)) {
    errors.push({ path: 'scope', message: 'must be an array' });
  } else {
    obj.scope.forEach((s, i) => {
      if (typeof s === 'string') {
        if (!s.trim()) errors.push({ path: `scope[${i}]`, message: 'must be non-empty' });
      } else if (s && typeof s === 'object' && !Array.isArray(s)) {
        const se = s as Record<string, unknown>;
        if (typeof se.path !== 'string' || !se.path.trim()) {
          errors.push({ path: `scope[${i}].path`, message: 'must be a non-empty string' });
        }
        if (typeof se.new !== 'boolean') {
          errors.push({ path: `scope[${i}].new`, message: 'must be a boolean' });
        }
      } else {
        errors.push({ path: `scope[${i}]`, message: 'must be string or { path, new }' });
      }
    });
  }
  if (!Array.isArray(obj.acceptance) || !obj.acceptance.every((a) => typeof a === 'string')) {
    errors.push({ path: 'acceptance', message: 'must be an array of strings' });
  }
  if (!Array.isArray(obj.rejected_alternatives)) {
    errors.push({ path: 'rejected_alternatives', message: 'must be an array' });
  } else {
    obj.rejected_alternatives.forEach((r, i) => {
      if (
        !r ||
        typeof r !== 'object' ||
        typeof (r as Record<string, unknown>).option !== 'string' ||
        typeof (r as Record<string, unknown>).reason !== 'string'
      ) {
        errors.push({
          path: `rejected_alternatives[${i}]`,
          message: 'must be { option: string, reason: string }',
        });
      }
    });
  }
  if (!Array.isArray(obj.open_questions)) {
    errors.push({ path: 'open_questions', message: 'must be an array' });
  } else {
    obj.open_questions.forEach((q, i) => {
      if (!q || typeof q !== 'object' || Array.isArray(q)) {
        errors.push({ path: `open_questions[${i}]`, message: 'must be an object' });
        return;
      }
      const qObj = q as Record<string, unknown>;
      if (typeof qObj.target !== 'string' || !VALID_TARGETS.has(qObj.target)) {
        errors.push({ path: `open_questions[${i}].target`, message: 'invalid target' });
      }
      if (typeof qObj.text !== 'string' || !qObj.text.trim()) {
        errors.push({ path: `open_questions[${i}].text`, message: 'must be a non-empty string' });
      }
      if (!Array.isArray(qObj.options) || qObj.options.length < 2 || qObj.options.length > 4) {
        errors.push({ path: `open_questions[${i}].options`, message: 'must have 2 to 4 options' });
      } else {
        qObj.options.forEach((opt, j) => {
          if (
            !opt ||
            typeof opt !== 'object' ||
            typeof (opt as Record<string, unknown>).text !== 'string' ||
            typeof (opt as Record<string, unknown>).recommended !== 'boolean'
          ) {
            errors.push({
              path: `open_questions[${i}].options[${j}]`,
              message: 'must be { text: string, recommended: boolean }',
            });
          }
        });
      }
    });
  }
  if (!obj.source || typeof obj.source !== 'object' || Array.isArray(obj.source)) {
    errors.push({ path: 'source', message: 'must be { harness, session_hint }' });
  } else {
    const src = obj.source as Record<string, unknown>;
    if (typeof src.harness !== 'string' || !src.harness.trim()) {
      errors.push({ path: 'source.harness', message: 'must be a non-empty string' });
    }
    if (typeof src.session_hint !== 'string') {
      errors.push({ path: 'source.session_hint', message: 'must be a string' });
    }
  }
  if (obj.notes !== undefined) {
    if (!Array.isArray(obj.notes)) {
      errors.push({ path: 'notes', message: 'must be an array' });
    } else if (obj.notes.length > 30) {
      errors.push({ path: 'notes', message: 'at most 30 notes' });
    } else {
      obj.notes.forEach((n, i) => {
        if (
          !n ||
          typeof n !== 'object' ||
          typeof (n as Record<string, unknown>).text !== 'string' ||
          !Array.isArray((n as Record<string, unknown>).refs)
        ) {
          errors.push({ path: `notes[${i}]`, message: 'must be { text, refs[] }' });
        }
      });
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: obj as unknown as ProposedTask };
}

export type DraftRefUnmergedReason = 'not_found' | 'other_project' | 'not_draft';

export type ResolveDraftRefResult =
  | { create: false; task: Task }
  | { create: true; reason?: DraftRefUnmergedReason };

/** Parses `draft:<taskId>` or bare `<taskId>` and resolves whether it can be merged (R6.7c). */
export function resolveDraftRef(
  ref: string | undefined,
  credentialProjectId: string,
  lookupTask: (id: string) => Task | undefined,
): ResolveDraftRefResult {
  if (!ref || !ref.trim()) return { create: true };
  const trimmed = ref.trim();
  const taskId = trimmed.startsWith('draft:') ? trimmed.slice('draft:'.length) : trimmed;
  if (!taskId) return { create: true, reason: 'not_found' };
  const task = lookupTask(taskId);
  if (!task) return { create: true, reason: 'not_found' };
  if (task.projectId !== credentialProjectId) return { create: true, reason: 'other_project' };
  if (task.status !== 'DRAFT') return { create: true, reason: 'not_draft' };
  return { create: false, task };
}

export function asRoundOutput(proposed: ProposedTask): CoordinatorDraftOutput {
  const scopePaths: ScopePathEntry[] = proposed.scope.map((s) =>
    typeof s === 'string' ? { path: s, new: false } : { path: s.path, new: s.new },
  );
  return {
    note: tr(
      `来自 ${proposed.source.harness} 的方案推送`,
      `Proposal pushed from ${proposed.source.harness}`,
    ),
    fields: {
      goal: { value: proposed.goal, source: 'imported', refs: [] },
      scope: { paths: scopePaths, source: 'imported', refs: [] },
      acceptance: { items: [...proposed.acceptance], source: 'imported', refs: [] },
    },
    questions: proposed.open_questions.map((q) => ({
      id: q.id,
      target: q.target,
      text: q.text,
      options: q.options.map((o) => ({ text: o.text, recommended: o.recommended })),
    })),
    assumptions: [],
    ignored_instructions: [],
    notes: (proposed.notes ?? []).map((n) => ({
      id: n.id,
      text: n.text,
      refs: [...n.refs],
    })),
  };
}

export interface ProposeActor {
  id: string;
  identity: 'user' | 'coordinator' | 'developer' | 'reviewer' | 'external_agent' | 'memory_reader';
  via: 'command_center' | 'cli' | 'mcp' | 'agent';
  projectId: string;
  taskIds?: string[];
}

export class ProposeError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export interface ProposeTaskResult {
  taskId: string;
  status: Task['status'];
  merged: boolean;
  deduplicated: boolean;
  unmergedReason?: DraftRefUnmergedReason;
  suggestions: DraftSuggestion[];
  triggerVerify: boolean;
}

function writeImportRecordFile(stateDir: string, taskId: string, redactedContent: string): string {
  const dir = join(stateDir, 'drafts', taskId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const existing = readdirSync(dir).filter((f) => /^import-\d+\.md$/.test(f));
  const nextN =
    existing.reduce(
      (max, f) => Math.max(max, Number(f.slice('import-'.length, -'.md'.length))),
      0,
    ) + 1;
  const target = join(dir, `import-${nextN}.md`);
  const tmp = join(dir, `.import-${nextN}.tmp-${process.pid}-${Date.now()}`);
  writeFileSync(tmp, redactedContent, { encoding: 'utf8', mode: 0o600 });
  chmodSync(tmp, 0o400);
  renameSync(tmp, target);
  return `drafts/${taskId}/import-${nextN}.md`;
}

function appendProposeEvent(
  store: Store,
  projectId: string,
  taskId: string | null,
  kind: string,
  payload: Record<string, unknown>,
  now: number,
) {
  store.sql(
    'INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES (?,?,?,?,?)',
    `${kind}:${randomUUID()}`,
    projectId,
    taskId,
    kind,
    JSON.stringify({ ...payload, projectId, at: now }),
  );
}

/**
 * Implements `baton_propose_task` (R6.3, R6.7a, R6.7c, R6.12, R6.13, Property 102).
 * Only ever creates or merges into a DRAFT task; never creates authorizations, worktrees, or attempts.
 */
export function proposeTask(
  store: Store,
  opts: {
    stateDir: string;
    repoRoot: string;
    rawInput: unknown;
    onProposed?: (taskId: string) => void;
    actor: ProposeActor;
    now?: number;
  },
): ProposeTaskResult {
  const now = opts.now ?? Date.now();
  const { actor } = opts;

  // Reject execution agent, coordinator, and memory_reader credentials (R6.7a, Property 102).
  if (
    actor.identity === 'developer' ||
    actor.identity === 'reviewer' ||
    actor.identity === 'coordinator' ||
    actor.identity === 'memory_reader'
  ) {
    store.tx(() =>
      appendProposeEvent(
        store,
        actor.projectId,
        null,
        'draft.propose_denied',
        {
          projectId: actor.projectId,
          actorId: actor.id,
          identity: actor.identity,
          reason: 'forbidden_identity',
        },
        now,
      ),
    );
    throw new ProposeError(
      403,
      'forbidden_identity',
      `identity ${actor.identity} is not allowed to call baton_propose_task`,
    );
  }

  // Enforce 64 KiB payload size cap (R6.7a).
  const serialized = JSON.stringify(opts.rawInput ?? null);
  const byteLength = Buffer.byteLength(serialized, 'utf8');
  if (byteLength > PROPOSED_TASK_MAX_BYTES) {
    store.tx(() =>
      appendProposeEvent(
        store,
        actor.projectId,
        null,
        'draft.propose_denied',
        {
          projectId: actor.projectId,
          actorId: actor.id,
          reason: 'payload_too_large',
          bytes: byteLength,
        },
        now,
      ),
    );
    throw new ProposeError(
      429,
      'payload_too_large',
      `proposed task exceeds ${PROPOSED_TASK_MAX_BYTES} bytes`,
    );
  }

  const parsed = validateProposedTask(opts.rawInput);
  if (!parsed.ok) {
    store.tx(() =>
      appendProposeEvent(
        store,
        actor.projectId,
        null,
        'draft.propose_denied',
        {
          projectId: actor.projectId,
          actorId: actor.id,
          reason: 'invalid_schema',
          errors: parsed.errors,
        },
        now,
      ),
    );
    throw new ProposeError(
      400,
      'invalid_schema',
      'proposed task failed schema validation',
      parsed.errors,
    );
  }
  const proposed = parsed.value;

  // Idempotency check by (projectId, inputId) BEFORE rate limit so retries succeed cleanly.
  const idemKey = `propose:${actor.projectId}:${proposed.inputId}`;
  const existingSub = store.get<Pick<ProposeTaskResult, 'taskId' | 'merged' | 'unmergedReason'>>(
    'submissions',
    idemKey,
  );
  if (existingSub) {
    // An input identifies the original task, even if a retry supplies a different draftRef.
    // Losing access or leaving DRAFT must never turn a replay into a fresh proposal.
    const task = store.get<Task>('tasks', existingSub.taskId);
    if (
      !task ||
      task.id !== existingSub.taskId ||
      task.projectId !== actor.projectId ||
      (actor.taskIds && !actor.taskIds.includes(task.id))
    )
      throw new ProposeError(403, 'draft_access_denied', 'draft access denied');
    return {
      taskId: task.id,
      status: task.status,
      merged: existingSub.merged,
      unmergedReason: existingSub.unmergedReason,
      deduplicated: true,
      suggestions: [],
      triggerVerify: false,
    };
  }

  // A2 can only reconcile proposal IDs up to 200 code units. Keep older keys
  // readable above, but never accept a new MCP write that cannot be looked up.
  if (actor.via === 'mcp' && proposed.inputId.length > 200)
    throw new ProposeError(400, 'invalid_schema', 'inputId must be at most 200 characters');

  const resolved = resolveDraftRef(proposed.draftRef, actor.projectId, (id) =>
    store.get<Task>('tasks', id),
  );
  if (actor.taskIds && (resolved.create || !actor.taskIds.includes(resolved.task.id)))
    throw new ProposeError(403, 'draft_access_denied', 'draft access denied');

  // Per-project rate limit: at most 10 pushes per 10 minutes (R6.7a).
  const windowStart = now - PROPOSE_RATE_WINDOW_MS;
  const recentCount = (
    store.db
      .prepare(
        `SELECT count(*) AS c FROM feed
         WHERE kind IN ('draft.proposed','draft.merged')
           AND project_id = ?
           AND CAST(json_extract(doc, '$.at') AS INTEGER) >= ?`,
      )
      .get(actor.projectId, windowStart) as { c: number }
  ).c;
  if (recentCount >= PROPOSE_RATE_LIMIT) {
    store.tx(() =>
      appendProposeEvent(
        store,
        actor.projectId,
        null,
        'draft.propose_denied',
        {
          projectId: actor.projectId,
          actorId: actor.id,
          reason: 'rate_limited',
          limit: PROPOSE_RATE_LIMIT,
        },
        now,
      ),
    );
    throw new ProposeError(
      429,
      'rate_limited',
      `project exceeded ${PROPOSE_RATE_LIMIT} proposals per 10 minutes`,
    );
  }

  const repoIndex = createRepoPathIndex(opts.repoRoot);
  const checked = checkPaths(asRoundOutput(proposed), repoIndex);
  const redactedRaw = redactText(serialized);
  const digest = hash(redactedRaw);

  if (!resolved.create) {
    const existing = resolved.task as Task & Record<string, unknown>;
    const roundId = `push-${randomUUID().slice(0, 8)}`;
    const contentRef = writeImportRecordFile(opts.stateDir, existing.id, redactedRaw);

    const openQRows = store.db
      .prepare('SELECT id, blocking, state, doc FROM open_questions WHERE task_id = ?')
      .all(existing.id) as { id: string; blocking: number; state: string; doc: string }[];
    const currentOpenQuestions: DraftOpenQuestion[] = openQRows.map((r) => {
      const d = JSON.parse(r.doc) as Partial<DraftOpenQuestion>;
      return {
        id: r.id,
        target: d.target ?? 'other',
        text: d.text ?? '',
        options: d.options ?? [],
        blocking: r.blocking === 1,
        state: r.state as DraftOpenQuestion['state'],
      };
    });

    const existingSources = (existing.fieldSources ?? {}) as Partial<
      Record<DraftFieldName, DraftFieldSource>
    >;
    const existingScopePaths: ScopePathEntry[] = Array.isArray(existing.scopePaths)
      ? (existing.scopePaths as string[]).map((p) => ({ path: p, new: false }))
      : existing.scope
        ? existing.scope
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .map((p) => ({ path: p, new: false }))
        : [];
    const draftSnap: DraftSnapshot = {
      goal: existing.goal,
      scope: existingScopePaths,
      acceptance: existing.acceptance,
      fieldSources: {
        goal: existingSources.goal ?? 'coordinator',
        scope: existingSources.scope ?? 'coordinator',
        acceptance: existingSources.acceptance ?? 'coordinator',
      },
      fieldRefs: (existing.fieldRefs as Record<DraftFieldName, string[]>) ?? {
        goal: [],
        scope: [],
        acceptance: [],
      },
      notes: (existing.draftNotes as DraftNote[]) ?? [],
      openQuestions: currentOpenQuestions,
    };

    const merged = mergeRound(draftSnap, checked.output, roundId, { updateSource: 'imported' });

    store.tx(() => {
      const existingSuggestions = (existing.draftSuggestions as DraftSuggestion[]) ?? [];
      const updatedTask = {
        ...existing,
        goal: merged.next.goal,
        scope: merged.next.scope.map((s) => s.path).join(', '),
        scopePaths: merged.next.scope.map((s) => s.path),
        acceptance: merged.next.acceptance,
        fieldSources: {
          ...existingSources,
          ...merged.next.fieldSources,
        },
        fieldRefs: merged.next.fieldRefs,
        fieldWarnings: checked.fieldWarnings,
        draftNotes: merged.next.notes,
        draftSuggestions: [...existingSuggestions, ...merged.suggestions],
      };
      store.put('tasks', existing.id, updatedTask);

      store.sql(
        `INSERT INTO imported_discussions(id,task_id,kind,content_ref,sha256,imported_at,doc)
         VALUES (?,?,?,?,?,?,?)`,
        randomUUID(),
        existing.id,
        'pushed',
        contentRef,
        digest,
        now,
        JSON.stringify({
          submitter: actor.id,
          via: actor.via,
          source: proposed.source,
          title: proposed.title,
        }),
      );

      for (const alt of proposed.rejected_alternatives) {
        store.sql(
          `INSERT INTO decisions(id,task_id,question_id,option_id,kind,decided_by,via,spec_version,created_at,doc)
           VALUES (?,?,?,?,?,?,?,?,?,?)`,
          randomUUID(),
          existing.id,
          null,
          null,
          'rejected_alternative',
          actor.id,
          actor.via,
          existing.specVersion,
          now,
          JSON.stringify({ option: alt.option, reason: alt.reason }),
        );
      }

      for (const q of checked.output.questions) {
        const qId = q.id ?? `q-${randomUUID().slice(0, 8)}`;
        const blocking = isBlocking(q) ? 1 : 0;
        const options = q.options.map((o, idx) => ({
          id: o.id ?? `opt-${idx + 1}`,
          text: o.text,
          recommended: o.recommended,
        }));
        store.sql(
          `INSERT INTO open_questions(id,task_id,blocking,state,spec_version,created_at,doc)
           VALUES (?,?,?,?,?,?,?)`,
          qId,
          existing.id,
          blocking,
          'open',
          existing.specVersion,
          now,
          JSON.stringify({ target: q.target, text: q.text, options, source: 'pushed' }),
        );
      }

      store.put('submissions', idemKey, {
        id: idemKey,
        taskId: existing.id,
        merged: true,
        at: now,
      });
      appendProposeEvent(
        store,
        actor.projectId,
        existing.id,
        'draft.merged',
        {
          projectId: actor.projectId,
          taskId: existing.id,
          submitter: actor.id,
          draftRef: proposed.draftRef,
          mergedFields: merged.updates,
          suggestionsCount: merged.suggestions.length,
        },
        now,
      );
      opts.onProposed?.(existing.id);
    });

    return {
      taskId: existing.id,
      status: 'DRAFT',
      merged: true,
      deduplicated: false,
      suggestions: merged.suggestions,
      triggerVerify: true,
    };
  }

  // Create a brand new DRAFT task (never QUEUED, no authorization, no worktree, no Attempt).
  const taskId = `t-${randomUUID().slice(0, 8)}`;
  const contentRef = writeImportRecordFile(opts.stateDir, taskId, redactedRaw);
  const scopePaths = checked.output.fields.scope.paths.map((s) => s.path);
  const newTask: Task & Record<string, unknown> = {
    id: taskId,
    projectId: actor.projectId,
    title: proposed.title,
    goal: checked.output.fields.goal.value,
    scope: scopePaths.join(', '),
    scopePaths,
    acceptance: checked.output.fields.acceptance.items,
    workspace: '',
    status: 'DRAFT',
    phase: 'PLAN',
    version: 0,
    specVersion: 1,
    authorization: { version: 0, source: 'unconfirmed', workspaces: [], actions: [] },
    activeRun: null,
    stopRequested: null,
    inputSeq: 0,
    spentMs: 0,
    accountedAt: now,
    maxMs: 3_600_000,
    phaseMs: 900_000,
    developerAttemptMs: MAX_DEVELOPER_ATTEMPT_MS,
    reviewAttemptMs: MAX_REVIEW_ATTEMPT_MS,
    maxAttempts: 6,
    separateAttemptBudget: true,
    repairRounds: 0,
    maxRepairs: 2,
    maxUnits: null,
    units: 0,
    error: null,
    createdAt: now,
    statusChangedAt: now,
    fieldSources: {
      goal: 'imported',
      scope: 'imported',
      acceptance: 'imported',
    },
    fieldRefs: {
      goal: checked.output.fields.goal.refs,
      scope: checked.output.fields.scope.refs,
      acceptance: checked.output.fields.acceptance.refs,
    },
    fieldWarnings: checked.fieldWarnings,
    draftNotes: checked.output.notes.map((n, i) => ({
      id: n.id ?? `note-${i + 1}`,
      text: n.text,
      source: 'imported' as const,
      refs: n.refs,
    })),
    draftSuggestions: [],
    coordinatorStatus: resolved.reason
      ? { state: 'idle', unmergedReason: resolved.reason }
      : { state: 'idle' },
  };

  store.tx(() => {
    store.put('tasks', taskId, newTask);
    store.sql(
      `INSERT INTO imported_discussions(id,task_id,kind,content_ref,sha256,imported_at,doc)
       VALUES (?,?,?,?,?,?,?)`,
      randomUUID(),
      taskId,
      'pushed',
      contentRef,
      digest,
      now,
      JSON.stringify({
        submitter: actor.id,
        via: actor.via,
        source: proposed.source,
        title: proposed.title,
        unmergedReason: resolved.reason ?? null,
      }),
    );

    for (const alt of proposed.rejected_alternatives) {
      store.sql(
        `INSERT INTO decisions(id,task_id,question_id,option_id,kind,decided_by,via,spec_version,created_at,doc)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        randomUUID(),
        taskId,
        null,
        null,
        'rejected_alternative',
        actor.id,
        actor.via,
        1,
        now,
        JSON.stringify({ option: alt.option, reason: alt.reason }),
      );
    }

    for (const q of checked.output.questions) {
      const qId = q.id ?? `q-${randomUUID().slice(0, 8)}`;
      const blocking = isBlocking(q) ? 1 : 0;
      const options = q.options.map((o, idx) => ({
        id: o.id ?? `opt-${idx + 1}`,
        text: o.text,
        recommended: o.recommended,
      }));
      store.sql(
        `INSERT INTO open_questions(id,task_id,blocking,state,spec_version,created_at,doc)
         VALUES (?,?,?,?,?,?,?)`,
        qId,
        taskId,
        blocking,
        'open',
        1,
        now,
        JSON.stringify({ target: q.target, text: q.text, options, source: 'pushed' }),
      );
    }

    store.put('submissions', idemKey, {
      id: idemKey,
      taskId,
      merged: false,
      unmergedReason: resolved.reason,
      at: now,
    });
    appendProposeEvent(
      store,
      actor.projectId,
      taskId,
      'draft.proposed',
      {
        projectId: actor.projectId,
        taskId,
        submitter: actor.id,
        title: proposed.title,
        unmergedReason: resolved.reason ?? null,
      },
      now,
    );
    opts.onProposed?.(taskId);
  });

  return {
    taskId,
    status: 'DRAFT',
    merged: false,
    deduplicated: false,
    unmergedReason: resolved.reason,
    suggestions: [],
    triggerVerify: true,
  };
}

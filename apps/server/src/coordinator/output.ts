import {
  checkPaths,
  createRepoPathIndex,
  isBlocking,
  normalizeRepoRelPath,
  type CheckedDraftOutput,
  type CoordinatorDraftOutput,
  type DraftAssumptionInput,
  type DraftFieldName,
  type DraftFieldSource,
  type DraftNoteInput,
  type DraftQuestionInput,
  type IgnoredInstruction,
  type InferredAnswer,
  type NeedsCapability,
  type OverlapEntry,
  type QuestionTarget,
  type RepoPathIndex,
  type ScopePathEntry,
  type ValidationError,
} from '../workflow/propose.js';

export {
  checkPaths,
  createRepoPathIndex,
  isBlocking,
  normalizeRepoRelPath,
  type CheckedDraftOutput,
  type CoordinatorDraftOutput,
  type DraftAssumptionInput,
  type DraftFieldName,
  type DraftFieldSource,
  type DraftNoteInput,
  type DraftQuestionInput,
  type IgnoredInstruction,
  type InferredAnswer,
  type NeedsCapability,
  type OverlapEntry,
  type QuestionTarget,
  type RepoPathIndex,
  type ScopePathEntry,
  type ValidationError,
};

/** JSON Schema for `coordinator-draft.v1` passed to Claude `--json-schema` / Codex `--output-schema`. */
export const COORDINATOR_DRAFT_SCHEMA = {
  title: 'coordinator-draft.v1',
  type: 'object',
  additionalProperties: false,
  required: ['note', 'fields', 'questions', 'assumptions', 'ignored_instructions', 'notes'],
  properties: {
    note: { type: 'string', maxLength: 500 },
    fields: {
      type: 'object',
      additionalProperties: false,
      required: ['goal', 'scope', 'acceptance'],
      properties: {
        goal: {
          type: 'object',
          additionalProperties: false,
          required: ['value', 'source', 'refs'],
          properties: {
            value: { type: 'string' },
            source: { type: 'string', enum: ['coordinator', 'imported'] },
            refs: { type: 'array', items: { type: 'string' } },
          },
        },
        scope: {
          type: 'object',
          additionalProperties: false,
          required: ['paths', 'source', 'refs'],
          properties: {
            paths: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['path', 'new'],
                properties: {
                  path: { type: 'string' },
                  new: { type: 'boolean' },
                },
              },
            },
            source: { type: 'string', enum: ['coordinator', 'imported'] },
            refs: { type: 'array', items: { type: 'string' } },
          },
        },
        acceptance: {
          type: 'object',
          additionalProperties: false,
          required: ['items', 'source', 'refs'],
          properties: {
            items: { type: 'array', items: { type: 'string' } },
            source: { type: 'string', enum: ['coordinator', 'imported'] },
            refs: { type: 'array', items: { type: 'string' } },
          },
        },
      },
    },
    questions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['target', 'text', 'options'],
        properties: {
          id: { type: 'string' },
          target: {
            type: 'string',
            enum: ['goal', 'scope', 'acceptance', 'authorization', 'irreversible', 'other'],
          },
          text: { type: 'string' },
          options: {
            type: 'array',
            minItems: 2,
            maxItems: 4,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['text', 'recommended'],
              properties: {
                text: { type: 'string' },
                recommended: { type: 'boolean' },
              },
            },
          },
        },
      },
    },
    assumptions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'target'],
        properties: {
          text: { type: 'string' },
          target: {
            type: 'string',
            enum: ['goal', 'scope', 'acceptance', 'authorization', 'irreversible', 'other'],
          },
        },
      },
    },
    ignored_instructions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['path', 'excerpt'],
        properties: {
          path: { type: 'string' },
          excerpt: { type: 'string', maxLength: 300 },
        },
      },
    },
    inferred_answer: {
      type: 'object',
      additionalProperties: false,
      required: ['question_id', 'option_index', 'quote'],
      properties: {
        question_id: { type: 'string' },
        option_index: { type: 'integer', minimum: 0 },
        quote: { type: 'string' },
      },
    },
    needs_capability: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'reason'],
      properties: {
        kind: { type: 'string', enum: ['run_command', 'write_files', 'network', 'user_mcp'] },
        reason: { type: 'string', maxLength: 300 },
      },
    },
    notes: {
      type: 'array',
      maxItems: 30,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'refs'],
        properties: {
          id: { type: 'string' },
          text: { type: 'string', maxLength: 300 },
          refs: { type: 'array', items: { type: 'string' } },
        },
      },
    },
    overlaps: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['task_id', 'paths'],
        properties: {
          task_id: { type: 'string' },
          paths: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
} as const;

// Codex strict structured output represents optional properties as required, nullable values.
interface SchemaNode {
  type: string;
  properties?: Record<string, SchemaNode>;
  required?: readonly string[];
  items?: SchemaNode;
}
function strictSchema(schema: SchemaNode): object {
  if (schema.items) return { ...schema, items: strictSchema(schema.items) };
  if (!schema.properties) return schema;
  const properties = Object.fromEntries(
    Object.entries(schema.properties).map(([key, value]) => [
      key,
      schema.required?.includes(key)
        ? strictSchema(value)
        : { anyOf: [strictSchema(value), { type: 'null' }] },
    ]),
  );
  return { ...schema, properties, required: Object.keys(properties) };
}
export const CODEX_DRAFT_SCHEMA = strictSchema(COORDINATOR_DRAFT_SCHEMA);

export function parseCodexDraft(message: string) {
  const raw = JSON.parse(message);
  if (raw && typeof raw === 'object') {
    for (const field of ['inferred_answer', 'needs_capability', 'overlaps'])
      if (raw[field] === null) delete raw[field];
    for (const items of [raw.questions, raw.notes])
      if (Array.isArray(items)) for (const item of items) if (item?.id === null) delete item.id;
  }
  return validateDraftOutput(raw);
}

const VALID_TARGETS = new Set<string>([
  'goal',
  'scope',
  'acceptance',
  'authorization',
  'irreversible',
  'other',
]);
const VALID_SOURCES = new Set<string>(['coordinator', 'imported']);
const VALID_CAP_KINDS = new Set<string>(['run_command', 'write_files', 'network', 'user_mcp']);

function codePoints(s: string): number {
  return [...s].length;
}

function checkAllowedKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  prefix: string,
  errors: ValidationError[],
) {
  for (const k of Object.keys(obj)) {
    if (!allowed.has(k)) {
      errors.push({ path: prefix ? `${prefix}.${k}` : k, message: 'unexpected property' });
    }
  }
}

/**
 * Strict validator for `coordinator-draft.v1` (R26.3, Task 23.4).
 * Rejects any extra properties, invalid types, or out-of-range lengths; returns all errors.
 */
export function validateDraftOutput(
  raw: unknown,
): { ok: true; value: CoordinatorDraftOutput } | { ok: false; errors: ValidationError[] } {
  const errors: ValidationError[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, errors: [{ path: '$', message: 'must be an object' }] };
  }
  const obj = raw as Record<string, unknown>;
  checkAllowedKeys(
    obj,
    new Set([
      'note',
      'fields',
      'questions',
      'assumptions',
      'ignored_instructions',
      'inferred_answer',
      'needs_capability',
      'notes',
      'overlaps',
    ]),
    '',
    errors,
  );

  if (typeof obj.note !== 'string' || codePoints(obj.note) > 500) {
    errors.push({ path: 'note', message: 'must be a string <= 500 code points' });
  }

  if (!obj.fields || typeof obj.fields !== 'object' || Array.isArray(obj.fields)) {
    errors.push({ path: 'fields', message: 'must be an object' });
  } else {
    const f = obj.fields as Record<string, unknown>;
    checkAllowedKeys(f, new Set(['goal', 'scope', 'acceptance']), 'fields', errors);

    // goal
    if (!f.goal || typeof f.goal !== 'object' || Array.isArray(f.goal)) {
      errors.push({ path: 'fields.goal', message: 'must be an object' });
    } else {
      const g = f.goal as Record<string, unknown>;
      checkAllowedKeys(g, new Set(['value', 'source', 'refs']), 'fields.goal', errors);
      if (typeof g.value !== 'string') {
        errors.push({ path: 'fields.goal.value', message: 'must be a string' });
      }
      if (typeof g.source !== 'string' || !VALID_SOURCES.has(g.source)) {
        errors.push({ path: 'fields.goal.source', message: 'must be coordinator or imported' });
      }
      if (!Array.isArray(g.refs) || !g.refs.every((r) => typeof r === 'string')) {
        errors.push({ path: 'fields.goal.refs', message: 'must be an array of strings' });
      }
    }

    // scope
    if (!f.scope || typeof f.scope !== 'object' || Array.isArray(f.scope)) {
      errors.push({ path: 'fields.scope', message: 'must be an object' });
    } else {
      const s = f.scope as Record<string, unknown>;
      checkAllowedKeys(s, new Set(['paths', 'source', 'refs']), 'fields.scope', errors);
      if (!Array.isArray(s.paths)) {
        errors.push({ path: 'fields.scope.paths', message: 'must be an array' });
      } else {
        s.paths.forEach((p, i) => {
          if (!p || typeof p !== 'object' || Array.isArray(p)) {
            errors.push({ path: `fields.scope.paths[${i}]`, message: 'must be an object' });
            return;
          }
          const pe = p as Record<string, unknown>;
          checkAllowedKeys(pe, new Set(['path', 'new']), `fields.scope.paths[${i}]`, errors);
          if (typeof pe.path !== 'string' || !pe.path.trim()) {
            errors.push({
              path: `fields.scope.paths[${i}].path`,
              message: 'must be non-empty string',
            });
          }
          if (typeof pe.new !== 'boolean') {
            errors.push({ path: `fields.scope.paths[${i}].new`, message: 'must be boolean' });
          }
        });
      }
      if (typeof s.source !== 'string' || !VALID_SOURCES.has(s.source)) {
        errors.push({ path: 'fields.scope.source', message: 'must be coordinator or imported' });
      }
      if (!Array.isArray(s.refs) || !s.refs.every((r) => typeof r === 'string')) {
        errors.push({ path: 'fields.scope.refs', message: 'must be an array of strings' });
      }
    }

    // acceptance
    if (!f.acceptance || typeof f.acceptance !== 'object' || Array.isArray(f.acceptance)) {
      errors.push({ path: 'fields.acceptance', message: 'must be an object' });
    } else {
      const a = f.acceptance as Record<string, unknown>;
      checkAllowedKeys(a, new Set(['items', 'source', 'refs']), 'fields.acceptance', errors);
      if (!Array.isArray(a.items) || !a.items.every((x) => typeof x === 'string')) {
        errors.push({ path: 'fields.acceptance.items', message: 'must be an array of strings' });
      }
      if (typeof a.source !== 'string' || !VALID_SOURCES.has(a.source)) {
        errors.push({
          path: 'fields.acceptance.source',
          message: 'must be coordinator or imported',
        });
      }
      if (!Array.isArray(a.refs) || !a.refs.every((r) => typeof r === 'string')) {
        errors.push({ path: 'fields.acceptance.refs', message: 'must be an array of strings' });
      }
    }
  }

  // questions (note: `blocking` is intentionally disallowed by additionalProperties: false)
  if (!Array.isArray(obj.questions)) {
    errors.push({ path: 'questions', message: 'must be an array' });
  } else {
    obj.questions.forEach((q, i) => {
      if (!q || typeof q !== 'object' || Array.isArray(q)) {
        errors.push({ path: `questions[${i}]`, message: 'must be an object' });
        return;
      }
      const qObj = q as Record<string, unknown>;
      checkAllowedKeys(
        qObj,
        new Set(['id', 'target', 'text', 'options']),
        `questions[${i}]`,
        errors,
      );
      if (qObj.id !== undefined && typeof qObj.id !== 'string') {
        errors.push({ path: `questions[${i}].id`, message: 'must be a string' });
      }
      if (typeof qObj.target !== 'string' || !VALID_TARGETS.has(qObj.target)) {
        errors.push({ path: `questions[${i}].target`, message: 'invalid target' });
      }
      if (typeof qObj.text !== 'string' || !qObj.text.trim()) {
        errors.push({ path: `questions[${i}].text`, message: 'must be a non-empty string' });
      }
      if (!Array.isArray(qObj.options) || qObj.options.length < 2 || qObj.options.length > 4) {
        errors.push({ path: `questions[${i}].options`, message: 'must have 2 to 4 options' });
      } else {
        let recCount = 0;
        qObj.options.forEach((opt, j) => {
          if (!opt || typeof opt !== 'object' || Array.isArray(opt)) {
            errors.push({ path: `questions[${i}].options[${j}]`, message: 'must be an object' });
            return;
          }
          const o = opt as Record<string, unknown>;
          checkAllowedKeys(
            o,
            new Set(['text', 'recommended']),
            `questions[${i}].options[${j}]`,
            errors,
          );
          if (typeof o.text !== 'string' || !o.text.trim()) {
            errors.push({
              path: `questions[${i}].options[${j}].text`,
              message: 'must be non-empty string',
            });
          }
          if (typeof o.recommended !== 'boolean') {
            errors.push({
              path: `questions[${i}].options[${j}].recommended`,
              message: 'must be boolean',
            });
          } else if (o.recommended) {
            recCount++;
          }
        });
        if (recCount !== 1) {
          errors.push({
            path: `questions[${i}].options`,
            message: 'must have exactly one recommended option',
          });
        }
      }
    });
  }

  // assumptions
  if (!Array.isArray(obj.assumptions)) {
    errors.push({ path: 'assumptions', message: 'must be an array' });
  } else {
    obj.assumptions.forEach((a, i) => {
      if (!a || typeof a !== 'object' || Array.isArray(a)) {
        errors.push({ path: `assumptions[${i}]`, message: 'must be an object' });
        return;
      }
      const aObj = a as Record<string, unknown>;
      checkAllowedKeys(aObj, new Set(['text', 'target']), `assumptions[${i}]`, errors);
      if (typeof aObj.text !== 'string' || !aObj.text.trim()) {
        errors.push({ path: `assumptions[${i}].text`, message: 'must be non-empty string' });
      }
      if (typeof aObj.target !== 'string' || !VALID_TARGETS.has(aObj.target)) {
        errors.push({ path: `assumptions[${i}].target`, message: 'invalid target' });
      }
    });
  }

  // ignored_instructions
  if (!Array.isArray(obj.ignored_instructions)) {
    errors.push({ path: 'ignored_instructions', message: 'must be an array' });
  } else {
    obj.ignored_instructions.forEach((ig, i) => {
      if (!ig || typeof ig !== 'object' || Array.isArray(ig)) {
        errors.push({ path: `ignored_instructions[${i}]`, message: 'must be an object' });
        return;
      }
      const igObj = ig as Record<string, unknown>;
      checkAllowedKeys(igObj, new Set(['path', 'excerpt']), `ignored_instructions[${i}]`, errors);
      if (typeof igObj.path !== 'string') {
        errors.push({ path: `ignored_instructions[${i}].path`, message: 'must be a string' });
      }
      if (typeof igObj.excerpt !== 'string' || codePoints(igObj.excerpt) > 300) {
        errors.push({
          path: `ignored_instructions[${i}].excerpt`,
          message: 'must be a string <= 300 code points',
        });
      }
    });
  }

  // optional inferred_answer
  if (obj.inferred_answer !== undefined) {
    if (
      !obj.inferred_answer ||
      typeof obj.inferred_answer !== 'object' ||
      Array.isArray(obj.inferred_answer)
    ) {
      errors.push({ path: 'inferred_answer', message: 'must be an object' });
    } else {
      const ia = obj.inferred_answer as Record<string, unknown>;
      checkAllowedKeys(
        ia,
        new Set(['question_id', 'option_index', 'quote']),
        'inferred_answer',
        errors,
      );
      if (typeof ia.question_id !== 'string' || !ia.question_id.trim()) {
        errors.push({ path: 'inferred_answer.question_id', message: 'must be non-empty string' });
      }
      if (
        typeof ia.option_index !== 'number' ||
        !Number.isInteger(ia.option_index) ||
        ia.option_index < 0
      ) {
        errors.push({
          path: 'inferred_answer.option_index',
          message: 'must be non-negative integer',
        });
      }
      if (typeof ia.quote !== 'string') {
        errors.push({ path: 'inferred_answer.quote', message: 'must be a string' });
      }
    }
  }

  // optional needs_capability
  if (obj.needs_capability !== undefined) {
    if (
      !obj.needs_capability ||
      typeof obj.needs_capability !== 'object' ||
      Array.isArray(obj.needs_capability)
    ) {
      errors.push({ path: 'needs_capability', message: 'must be an object' });
    } else {
      const nc = obj.needs_capability as Record<string, unknown>;
      checkAllowedKeys(nc, new Set(['kind', 'reason']), 'needs_capability', errors);
      if (typeof nc.kind !== 'string' || !VALID_CAP_KINDS.has(nc.kind)) {
        errors.push({ path: 'needs_capability.kind', message: 'invalid capability kind' });
      }
      if (typeof nc.reason !== 'string' || codePoints(nc.reason) > 300) {
        errors.push({
          path: 'needs_capability.reason',
          message: 'must be string <= 300 code points',
        });
      }
    }
  }

  // notes (background notes, max 30 items, each text <= 300 code points)
  if (!Array.isArray(obj.notes)) {
    errors.push({ path: 'notes', message: 'must be an array' });
  } else {
    if (obj.notes.length > 30) {
      errors.push({ path: 'notes', message: 'at most 30 notes allowed' });
    }
    obj.notes.forEach((n, i) => {
      if (!n || typeof n !== 'object' || Array.isArray(n)) {
        errors.push({ path: `notes[${i}]`, message: 'must be an object' });
        return;
      }
      const nObj = n as Record<string, unknown>;
      checkAllowedKeys(nObj, new Set(['id', 'text', 'refs']), `notes[${i}]`, errors);
      if (nObj.id !== undefined && typeof nObj.id !== 'string') {
        errors.push({ path: `notes[${i}].id`, message: 'must be a string' });
      }
      if (typeof nObj.text !== 'string' || !nObj.text.trim() || codePoints(nObj.text) > 300) {
        errors.push({
          path: `notes[${i}].text`,
          message: 'must be non-empty string <= 300 code points',
        });
      }
      if (!Array.isArray(nObj.refs) || !nObj.refs.every((r) => typeof r === 'string')) {
        errors.push({ path: `notes[${i}].refs`, message: 'must be an array of strings' });
      }
    });
  }

  // optional overlaps
  if (obj.overlaps !== undefined) {
    if (!Array.isArray(obj.overlaps)) {
      errors.push({ path: 'overlaps', message: 'must be an array' });
    } else {
      obj.overlaps.forEach((ov, i) => {
        if (!ov || typeof ov !== 'object' || Array.isArray(ov)) {
          errors.push({ path: `overlaps[${i}]`, message: 'must be an object' });
          return;
        }
        const ovObj = ov as Record<string, unknown>;
        checkAllowedKeys(ovObj, new Set(['task_id', 'paths']), `overlaps[${i}]`, errors);
        if (typeof ovObj.task_id !== 'string' || !ovObj.task_id.trim()) {
          errors.push({ path: `overlaps[${i}].task_id`, message: 'must be non-empty string' });
        }
        if (!Array.isArray(ovObj.paths) || !ovObj.paths.every((p) => typeof p === 'string')) {
          errors.push({ path: `overlaps[${i}].paths`, message: 'must be array of strings' });
        }
      });
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: obj as unknown as CoordinatorDraftOutput };
}

function pathsOverlap(a: string, b: string): boolean {
  const na = normalizeRepoRelPath(a);
  const nb = normalizeRepoRelPath(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.startsWith(nb + '/') || nb.startsWith(na + '/')) return true;
  // Simple glob prefix check for `dir/**` or `dir/*`
  const stripGlob = (p: string) => p.replace(/\/\*+$/, '');
  const sa = stripGlob(na);
  const sb = stripGlob(nb);
  return sa === sb || sa.startsWith(sb + '/') || sb.startsWith(sa + '/');
}

/**
 * Re-verifies scope overlaps deterministically against active tasks (R9, Task 23.6a).
 * Never trusts model-claimed overlaps without server-side path intersection.
 */
export function verifyOverlaps(
  draftScopePaths: readonly string[],
  activeTasks: readonly { id: string; scopePaths: readonly string[] }[],
): OverlapEntry[] {
  const verified: OverlapEntry[] = [];
  for (const active of activeTasks) {
    const overlapping = new Set<string>();
    for (const dp of draftScopePaths) {
      for (const ap of active.scopePaths) {
        if (pathsOverlap(dp, ap)) overlapping.add(dp);
      }
    }
    if (overlapping.size > 0) {
      verified.push({ task_id: active.id, paths: [...overlapping].sort() });
    }
  }
  return verified;
}

export const BUDGET_EXCEEDED_NOTICE = '协调者未在预算内完成整理';

export interface RunOutputRecord {
  status:
    | 'ok'
    | 'invalid'
    | 'budget_turns'
    | 'budget_wall'
    | 'boundary_violation'
    | 'unavailable'
    | 'kill_failed';
  lastValidOutput: CoordinatorDraftOutput | null;
}

export type PickedResult =
  | { kind: 'output'; output: CoordinatorDraftOutput; notice?: string }
  | { kind: 'fallback_initial'; goal: string; notice: string }
  | { kind: 'preserve_discussion'; notice: string }
  | { kind: 'discard'; reason: string };

/**
 * Pure result selection for a completed coordinator run (R26.7, Property 94).
 */
export function pickResult(
  run: RunOutputRecord,
  opts: { isDiscussionRound: boolean; userGoal: string },
): PickedResult {
  if (
    run.status === 'boundary_violation' ||
    run.status === 'invalid' ||
    run.status === 'kill_failed'
  ) {
    return { kind: 'discard', reason: run.status };
  }
  if (run.status === 'ok' && run.lastValidOutput) {
    return { kind: 'output', output: run.lastValidOutput };
  }
  if (run.status === 'budget_turns' || run.status === 'budget_wall') {
    if (run.lastValidOutput) {
      return { kind: 'output', output: run.lastValidOutput, notice: BUDGET_EXCEEDED_NOTICE };
    }
    if (opts.isDiscussionRound) {
      return { kind: 'preserve_discussion', notice: BUDGET_EXCEEDED_NOTICE };
    }
    return { kind: 'fallback_initial', goal: opts.userGoal, notice: BUDGET_EXCEEDED_NOTICE };
  }
  if (opts.isDiscussionRound) {
    return { kind: 'preserve_discussion', notice: BUDGET_EXCEEDED_NOTICE };
  }
  return { kind: 'fallback_initial', goal: opts.userGoal, notice: BUDGET_EXCEEDED_NOTICE };
}

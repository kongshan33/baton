import { randomUUID } from 'node:crypto';
import type { Task } from '../domain/types.js';
import type { Store } from '../store/store.js';
import {
  fieldDigest,
  mergeRound,
  type DraftFieldName,
  type DraftFieldSource,
  type DraftNote,
  type DraftOpenQuestion,
  type DraftSnapshot,
  type DraftSuggestion,
  type InferredAnswer,
  type MergeRoundResult,
  type ScopePathEntry,
} from '../workflow/propose.js';

export {
  fieldDigest,
  mergeRound,
  type DraftFieldName,
  type DraftFieldSource,
  type DraftNote,
  type DraftOpenQuestion,
  type DraftSnapshot,
  type DraftSuggestion,
  type InferredAnswer,
  type MergeRoundResult,
  type ScopePathEntry,
};

export class SuggestionError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface SuggestionActor {
  id: string;
  via: 'command_center' | 'cli' | 'mcp' | 'telegram' | 'agent';
}

/**
 * Applies a pending `DraftSuggestion` inside a single SQLite transaction (R26.21, Property 91).
 * - Only local channels (`command_center` / `cli`) are accepted.
 * - Keeps field/note source as `'user'` and writes an immutable `suggestion_accept` Decision.
 * - Returns 409 `suggestion_stale` if the field/note changed since the suggestion was generated.
 */
export function acceptSuggestion(
  store: Store,
  opts: {
    taskId: string;
    suggestionId: string;
    actor: SuggestionActor;
    now?: number;
  },
): { decisionId: string; field: DraftSuggestion['field']; task: Task } {
  const now = opts.now ?? Date.now();
  if (opts.actor.via !== 'command_center' && opts.actor.via !== 'cli') {
    throw new SuggestionError(
      403,
      'forbidden_channel',
      'draft_suggestion_accept requires local channel',
    );
  }

  return store.tx(() => {
    const task = store.get<Task & Record<string, unknown>>('tasks', opts.taskId);
    if (!task) {
      throw new SuggestionError(404, 'task_not_found', `task ${opts.taskId} not found`);
    }
    if (task.status !== 'DRAFT') {
      throw new SuggestionError(
        409,
        'task_not_draft',
        'suggestions can only be accepted while task is DRAFT',
      );
    }

    const suggestions = (task.draftSuggestions as DraftSuggestion[] | undefined) ?? [];
    const idx = suggestions.findIndex((s) => s.id === opts.suggestionId);
    if (idx === -1) {
      throw new SuggestionError(
        404,
        'suggestion_not_found',
        `suggestion ${opts.suggestionId} not found`,
      );
    }
    const sug = suggestions[idx];
    const nextSources = { ...((task.fieldSources as Record<string, DraftFieldSource>) ?? {}) };
    const nextTask: Task & Record<string, unknown> = { ...task };

    if (sug.field === 'goal') {
      if (fieldDigest(task.goal) !== sug.baseDigest) {
        throw new SuggestionError(
          409,
          'suggestion_stale',
          'goal has changed since suggestion was generated',
        );
      }
      nextTask.goal = String(sug.value);
      nextSources.goal = 'user';
    } else if (sug.field === 'scope') {
      const currentScope: ScopePathEntry[] = Array.isArray(task.scopePaths)
        ? (task.scopePaths as string[]).map((p) => ({ path: p, new: false }))
        : task.scope
          ? task.scope
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
              .map((p) => ({ path: p, new: false }))
          : [];
      if (fieldDigest(currentScope) !== sug.baseDigest) {
        throw new SuggestionError(
          409,
          'suggestion_stale',
          'scope has changed since suggestion was generated',
        );
      }
      const nextEntries = sug.value as ScopePathEntry[];
      nextTask.scopePaths = nextEntries.map((e) => e.path);
      nextTask.scope = nextEntries.map((e) => e.path).join(', ');
      nextSources.scope = 'user';
    } else if (sug.field === 'acceptance') {
      if (fieldDigest(task.acceptance) !== sug.baseDigest) {
        throw new SuggestionError(
          409,
          'suggestion_stale',
          'acceptance has changed since suggestion was generated',
        );
      }
      nextTask.acceptance = [...(sug.value as string[])];
      nextSources.acceptance = 'user';
    } else if (sug.field === 'note') {
      const notes = [...((task.draftNotes as DraftNote[] | undefined) ?? [])];
      const nIdx = notes.findIndex((n) => n.id === sug.noteId);
      if (nIdx === -1) {
        throw new SuggestionError(409, 'suggestion_stale', 'note no longer exists');
      }
      const existing = notes[nIdx];
      if (fieldDigest({ text: existing.text, refs: existing.refs }) !== sug.baseDigest) {
        throw new SuggestionError(
          409,
          'suggestion_stale',
          'note has changed since suggestion was generated',
        );
      }
      if (sug.action === 'delete') {
        notes.splice(nIdx, 1);
      } else {
        const val = sug.value as { text: string; refs: string[] };
        notes[nIdx] = {
          id: existing.id,
          text: val.text,
          refs: [...val.refs],
          source: 'user',
        };
      }
      nextTask.draftNotes = notes;
    }

    nextTask.fieldSources = nextSources;
    nextTask.draftSuggestions = suggestions.filter((_, i) => i !== idx);
    store.put('tasks', task.id, nextTask);

    const decisionId = randomUUID();
    store.sql(
      `INSERT INTO decisions(id,task_id,question_id,option_id,kind,decided_by,via,spec_version,created_at,doc)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      decisionId,
      task.id,
      null,
      null,
      'suggestion_accept',
      opts.actor.id,
      opts.actor.via,
      task.specVersion,
      now,
      JSON.stringify({
        suggestionId: sug.id,
        field: sug.field,
        noteId: sug.noteId ?? null,
        action: sug.action ?? 'update',
        roundId: sug.roundId,
      }),
    );

    store.sql(
      'INSERT INTO events(id,task_id,version,kind,body,dedupe_key) VALUES (?,?,?,?,?,?)',
      randomUUID(),
      task.id,
      task.version,
      'draft.suggestion_accepted',
      JSON.stringify({
        projectId: task.projectId,
        suggestionId: sug.id,
        field: sug.field,
        decisionId,
        at: now,
      }),
      null,
    );

    return { decisionId, field: sug.field, task: nextTask };
  });
}

/**
 * Confirms an inferred answer from a discussion round by validating that it matches the pending
 * open blocking question and delegating to `draft_answer` with `decided_by = 'user'` (R26.23, R6.11).
 */
export function confirmInferredAnswer<T>(
  store: Store,
  opts: {
    taskId: string;
    questionId: string;
    optionIndex: number;
    via: 'command_center' | 'cli' | 'mcp' | 'telegram';
    answerFn: (args: {
      taskId: string;
      questionId: string;
      optionId: string;
      decidedBy: 'user';
      via: 'command_center' | 'cli' | 'mcp' | 'telegram';
    }) => T;
  },
): T {
  const row = store.db
    .prepare('SELECT id, blocking, state, doc FROM open_questions WHERE id = ? AND task_id = ?')
    .get(opts.questionId, opts.taskId) as
    | { id: string; blocking: number; state: string; doc: string }
    | undefined;
  if (!row || row.state !== 'open' || row.blocking !== 1) {
    throw new SuggestionError(
      409,
      'question_not_open',
      'inferred answer no longer matches an open blocking question',
    );
  }
  const doc = JSON.parse(row.doc) as { options?: { id?: string; text: string }[] };
  const option = doc.options?.[opts.optionIndex];
  if (!option) {
    throw new SuggestionError(400, 'invalid_option_index', 'option_index out of range');
  }
  const optionId = option.id ?? `opt-${opts.optionIndex + 1}`;
  const result = opts.answerFn({
    taskId: opts.taskId,
    questionId: opts.questionId,
    optionId,
    decidedBy: 'user',
    via: opts.via,
  });

  // Clear stored inferredAnswer on the task after confirmation.
  const task = store.get<Task & Record<string, unknown>>('tasks', opts.taskId);
  if (task && task.inferredAnswer) {
    store.tx(() => {
      store.put('tasks', opts.taskId, { ...task, inferredAnswer: null });
    });
  }
  return result;
}

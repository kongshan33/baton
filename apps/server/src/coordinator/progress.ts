import { appendFileSync, chmodSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { redactText } from '../workflow/propose.js';

/**
 * Branded type for official harness thinking/reasoning summaries (R26.15, R26.16, Property 93).
 * Structurally isolated: NEVER a member of EvidenceRef, FieldRef, or ContextItem.
 */
declare const THINKING_SUMMARY_BRAND: unique symbol;
export interface ThinkingSummary {
  readonly [THINKING_SUMMARY_BRAND]: true;
  readonly kind: 'thinking_summary';
  readonly displayable?: boolean;
  readonly taskId: string;
  readonly round: number;
  readonly text: string;
  readonly at: number;
}

export interface CoordinatorProgressEvent {
  type: 'coordinator.progress';
  taskId: string;
  roundId: string;
  tool: string;
  path?: string;
  pattern?: string;
  at: number;
}

export type RunLogEntry =
  | { kind: 'progress'; event: CoordinatorProgressEvent }
  | { kind: 'thinking_summary'; taskId: string; round: number; text: string; at: number }
  | { kind: 'meta'; taskId: string; round: number; status: string; at: number };

function toRepoRelativePath(rawPath: string, repoRoot: string): string {
  const abs = isAbsolute(rawPath) ? resolve(rawPath) : resolve(repoRoot, rawPath);
  const rel = relative(resolve(repoRoot), abs).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    return '[external-path]';
  }
  return rel;
}

/**
 * Pure function extracting a redacted tool progress event from a stream-json / Codex JSON event
 * (R26.14, Task 23.2). Keeps ONLY tool name and repo-relative path or search pattern.
 */
export function toProgress(
  event: unknown,
  opts: {
    repoRoot: string;
    taskId: string;
    roundId: string;
    secrets?: readonly string[];
    now?: number;
  },
): CoordinatorProgressEvent | null {
  if (!event || typeof event !== 'object') return null;
  const obj = event as Record<string, unknown>;
  const at = opts.now ?? Date.now();

  // Claude stream-json assistant message containing tool_use blocks, or direct tool_use event.
  let toolName: string | undefined;
  let input: Record<string, unknown> | undefined;

  if (obj.type === 'tool_use' && typeof obj.name === 'string') {
    toolName = obj.name;
    input = (obj.input ?? {}) as Record<string, unknown>;
  } else if (obj.type === 'assistant' && obj.message && typeof obj.message === 'object') {
    const content = (obj.message as Record<string, unknown>).content;
    if (Array.isArray(content)) {
      const tu = content.find(
        (b) => b && typeof b === 'object' && (b as Record<string, unknown>).type === 'tool_use',
      ) as Record<string, unknown> | undefined;
      if (tu && typeof tu.name === 'string') {
        toolName = tu.name;
        input = (tu.input ?? {}) as Record<string, unknown>;
      }
    }
  } else if (obj.type === 'item.started' || obj.type === 'item.completed') {
    // Codex --json event shape
    const item = obj.item as Record<string, unknown> | undefined;
    if (item && typeof item.type === 'string' && typeof item.name === 'string') {
      toolName = item.name;
      input = (item.arguments ?? item.input ?? {}) as Record<string, unknown>;
    }
  }

  if (!toolName) return null;

  const out: CoordinatorProgressEvent = {
    type: 'coordinator.progress',
    taskId: opts.taskId,
    roundId: opts.roundId,
    tool: redactText(toolName, opts.secrets),
    at,
  };

  if (input) {
    const rawPath =
      typeof input.file_path === 'string'
        ? input.file_path
        : typeof input.path === 'string'
          ? input.path
          : undefined;
    if (rawPath) {
      out.path = redactText(toRepoRelativePath(rawPath, opts.repoRoot), opts.secrets);
    }
    const rawPattern =
      typeof input.pattern === 'string'
        ? input.pattern
        : typeof input.query === 'string'
          ? input.query
          : undefined;
    if (rawPattern) {
      out.pattern = redactText(rawPattern.slice(0, 200), opts.secrets);
    }
  }

  return out;
}

/**
 * Extracts official thinking / reasoning summary blocks as an isolated `ThinkingSummary`
 * (R26.15, R26.16, Property 93).
 */
export function extractThinkingSummary(
  event: unknown,
  opts: { taskId: string; round: number; secrets?: readonly string[]; now?: number },
): ThinkingSummary | null {
  if (!event || typeof event !== 'object') return null;
  const obj = event as Record<string, unknown>;
  const at = opts.now ?? Date.now();

  let rawText: string | null = null;

  if (obj.type === 'thinking' && typeof obj.thinking === 'string') {
    rawText = obj.thinking;
  } else if (obj.type === 'reasoning_summary' && typeof obj.text === 'string') {
    rawText = obj.text;
  } else if (obj.type === 'assistant' && obj.message && typeof obj.message === 'object') {
    const content = (obj.message as Record<string, unknown>).content;
    if (Array.isArray(content)) {
      const texts: string[] = [];
      for (const b of content) {
        if (!b || typeof b !== 'object') continue;
        const block = b as Record<string, unknown>;
        if (block.type === 'thinking' && typeof block.thinking === 'string') {
          texts.push(block.thinking);
        }
      }
      if (texts.length > 0) rawText = texts.join('\n');
    }
  } else if (obj.type === 'item.completed' && obj.item && typeof obj.item === 'object') {
    const item = obj.item as Record<string, unknown>;
    if (item.type === 'reasoning' && typeof item.text === 'string') {
      rawText = item.text;
    }
  }

  if (!rawText || !rawText.trim()) return null;
  const redacted = redactText(rawText, opts.secrets);
  return {
    kind: 'thinking_summary',
    taskId: opts.taskId,
    round: opts.round,
    text: redacted,
    displayable:
      obj.type === 'reasoning_summary' ||
      (obj.type === 'item.completed' &&
        (obj.item as Record<string, unknown>)?.type === 'reasoning'),
    at,
  } as ThinkingSummary;
}

export function runEventsPath(stateDir: string, taskId: string, round: number): string {
  return join(stateDir, 'coordinator', taskId, `${round}.jsonl`);
}

export function appendRunEvent(
  stateDir: string,
  taskId: string,
  round: number,
  entry: RunLogEntry | ThinkingSummary,
): string {
  const filePath = runEventsPath(stateDir, taskId, round);
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  chmodSync(dirname(filePath), 0o700);
  appendFileSync(filePath, JSON.stringify(entry) + '\n', { encoding: 'utf8', mode: 0o600 });
  return `coordinator/${taskId}/${round}.jsonl`;
}

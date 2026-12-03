import { formatBatonTrailers, type BatonCommitTrailers } from './trailers.js';

export interface CommitRules {
  /** Highest priority: parsed commitlint rules. */
  commitlint?: {
    typeEnum?: string[];
    scopeEnum?: string[];
    headerMaxLength?: number;
    subjectCase?: 'lower-case' | 'sentence-case' | null;
    subjectFullStop?: 'never' | 'always';
  };
  /** Medium priority: AGENTS.md / CONTRIBUTING rules. */
  docs?: {
    conventional?: boolean;
    headerMaxLength?: number;
    lowercaseSubject?: boolean;
    noTrailingPeriod?: boolean;
  };
  /** Lowest priority: inferred from recent git log. */
  recent?: {
    conventional?: boolean;
    commonTypes?: string[];
  };
}

export interface CommitMessageFacts {
  taskId: string;
  specVersion: number;
  title: string;
  commitType?: string | null;
  commitSummary?: string | null;
  changedFiles: readonly string[];
  scopePaths?: readonly string[];
  checksPassed: number;
  checksTotal: number;
  checkSetVersion: number | null;
  agentLabel: string;
  reviewerLabel?: string | null;
  noReviewReason?: string | null;
  isRevert?: boolean;
  revertedCommit?: string | null;
  /** v0.8 trailers (R33.4, task 36.3) included on squash commits. */
  v08Trailers?: BatonCommitTrailers | null;
}

export interface ParsedCommitMessage {
  subject: string;
  bodyParagraphs: string[];
  trailers: Array<{ key: string; value: string }>;
}

const DEFAULT_TYPES = [
  'feat',
  'fix',
  'docs',
  'refactor',
  'perf',
  'test',
  'build',
  'ci',
  'chore',
  'revert',
];

const BATON_BODY_PREFIXES = ['Spec-Version:', 'Checks:', 'Reviewer:'];
const BATON_TRAILER_KEYS = new Set([
  'Baton-Task',
  'Baton-Agent',
  'Reviewed-by',
  'Baton-Policy-Hash',
  'Baton-Gates-Passed',
  'Baton-Reviewed-By',
  'Baton-Tree-Hash',
  'Baton-Evidence-Digest',
]);

function effectiveRules(rules?: CommitRules) {
  const cl = rules?.commitlint;
  const docs = rules?.docs;
  const maxHeader = cl?.headerMaxLength ?? docs?.headerMaxLength ?? 72;
  const allowedTypes = cl?.typeEnum?.length ? cl.typeEnum : DEFAULT_TYPES;
  const scopeEnum = cl?.scopeEnum ?? [];
  const lowercaseSubject =
    cl?.subjectCase === 'lower-case'
      ? true
      : cl?.subjectCase === 'sentence-case'
        ? false
        : (docs?.lowercaseSubject ?? true);
  const noTrailingPeriod =
    cl?.subjectFullStop === 'always' ? false : (docs?.noTrailingPeriod ?? true);
  return { maxHeader, allowedTypes, scopeEnum, lowercaseSubject, noTrailingPeriod };
}

function inferType(facts: CommitMessageFacts, allowedTypes: readonly string[]): string {
  if (facts.isRevert) return allowedTypes.includes('revert') ? 'revert' : allowedTypes[0];
  if (facts.changedFiles.length > 0) {
    const allTest = facts.changedFiles.every((f) =>
      /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[cm]?[jt]sx?$/.test(f),
    );
    if (allTest && allowedTypes.includes('test')) return 'test';
    const allDocs = facts.changedFiles.every((f) => /(?:^|\/)docs\/|\.md$/i.test(f));
    if (allDocs && allowedTypes.includes('docs')) return 'docs';
  }
  if (facts.commitType && allowedTypes.includes(facts.commitType)) return facts.commitType;
  return allowedTypes.includes('feat') ? 'feat' : allowedTypes[0];
}

function inferScope(facts: CommitMessageFacts, scopeEnum: readonly string[]): string | null {
  if (!scopeEnum.length) return null;
  const paths = [...(facts.scopePaths ?? []), ...facts.changedFiles];
  const matched = scopeEnum.filter((s) =>
    paths.some((p) => p === s || p.startsWith(`${s}/`) || p.includes(`/${s}/`)),
  );
  return matched.length === 1 ? matched[0] : null;
}

function truncateCodePoints(str: string, maxLen: number): string {
  const chars = Array.from(str);
  if (chars.length <= maxLen) return str;
  const sliced = chars.slice(0, Math.max(1, maxLen)).join('');
  const lastSpace = sliced.lastIndexOf(' ');
  return lastSpace >= Math.floor(maxLen / 2)
    ? sliced.slice(0, lastSpace).trimEnd()
    : sliced.trimEnd();
}

/**
 * Generates a commit message following rule priority (commitlint > AGENTS.md/CONTRIBUTING >
 * recent commits > English Conventional Commits default, R25.8～25.10, R33.4, Property 74).
 */
export function buildCommitMessage(
  facts: CommitMessageFacts,
  rules?: CommitRules,
): { text: string; needsManualEdit: boolean } {
  const eff = effectiveRules(rules);
  const type = inferType(facts, eff.allowedTypes);
  const scope = inferScope(facts, eff.scopeEnum);
  const prefix = scope ? `${type}(${scope}): ` : `${type}: `;

  let rawSummary = (facts.commitSummary || facts.title || 'update implementation')
    .replace(/\s+/g, ' ')
    .trim();
  if (eff.noTrailingPeriod) {
    rawSummary = rawSummary.replace(/[.。]+$/, '').trim();
  }
  if (eff.lowercaseSubject && /^[A-Z]/.test(rawSummary)) {
    rawSummary = rawSummary[0].toLowerCase() + rawSummary.slice(1);
  }
  const avail = Math.max(8, eff.maxHeader - Array.from(prefix).length);
  const summary = truncateCodePoints(rawSummary, avail);
  const subject = `${prefix}${summary}`;

  // If summary contains non-ASCII characters (e.g. Chinese title) under default English rules, flag for manual edit.
  const needsManualEdit = /[^\x20-\x7E]/.test(summary);

  const bodyLines: string[] = [];
  if (facts.isRevert && facts.revertedCommit) {
    bodyLines.push(`This reverts commit ${facts.revertedCommit}.`);
    bodyLines.push('');
  }
  const checkVer = facts.checkSetVersion !== null ? ` (check set v${facts.checkSetVersion})` : '';
  bodyLines.push(`Spec-Version: ${facts.specVersion}`);
  bodyLines.push(`Checks: ${facts.checksPassed}/${facts.checksTotal} passed${checkVer}`);
  if (facts.reviewerLabel) {
    bodyLines.push(`Reviewer: ${facts.reviewerLabel}`);
  } else {
    bodyLines.push(`Reviewer: none (${facts.noReviewReason ?? 'not reviewed'})`);
  }

  const trailerLines: string[] = [];
  if (facts.v08Trailers) {
    trailerLines.push(...formatBatonTrailers(facts.v08Trailers).split('\n'));
    trailerLines.push(`Baton-Agent: ${facts.agentLabel}`);
    if (facts.reviewerLabel) trailerLines.push(`Reviewed-by: ${facts.reviewerLabel}`);
  } else {
    trailerLines.push(`Baton-Task: ${facts.taskId}`);
    trailerLines.push(`Baton-Agent: ${facts.agentLabel}`);
    if (facts.reviewerLabel) trailerLines.push(`Reviewed-by: ${facts.reviewerLabel}`);
  }

  const text = `${subject}\n\n${bodyLines.join('\n')}\n\n${trailerLines.join('\n')}\n`;
  return { text, needsManualEdit };
}

/** Parses a commit message into subject, body paragraphs and trailing `Key: Value` trailers (Property 75). */
export function parseCommitMessage(raw: string): ParsedCommitMessage {
  const normalized = raw.replace(/\r\n/g, '\n').trimEnd();
  if (!normalized) return { subject: '', bodyParagraphs: [], trailers: [] };

  const paragraphs = normalized.split(/\n{2,}/);
  const subject = paragraphs[0].split('\n')[0];
  const rest = paragraphs.slice(1);

  const trailers: Array<{ key: string; value: string }> = [];
  if (rest.length > 0) {
    const last = rest[rest.length - 1];
    const lastLines = last.split('\n');
    const allTrailers =
      lastLines.length > 0 && lastLines.every((l) => /^[A-Za-z0-9-]+:\s+.+$/.test(l));
    if (allTrailers) {
      for (const l of lastLines) {
        const idx = l.indexOf(':');
        trailers.push({ key: l.slice(0, idx).trim(), value: l.slice(idx + 1).trim() });
      }
      rest.pop();
    }
  }

  return { subject, bodyParagraphs: rest, trailers };
}

/** Prints a parsed commit message back into canonical git commit message text (Property 75). */
export function printCommitMessage(parsed: ParsedCommitMessage): string {
  const blocks: string[] = [parsed.subject];
  for (const p of parsed.bodyParagraphs) {
    if (p.trim()) blocks.push(p);
  }
  if (parsed.trailers.length > 0) {
    blocks.push(parsed.trailers.map((t) => `${t.key}: ${t.value}`).join('\n'));
  }
  return `${blocks.join('\n\n')}\n`;
}

/**
 * Produces `message_final` before creating the squash commit (R25.13, Property 75):
 * Preserves the user's edited subject line and custom body paragraphs, replacing ONLY Baton's
 * generated fact lines (`Spec-Version`, `Checks`, `Reviewer`) and Baton trailers with fresh facts.
 */
export function finalMessage(
  override: string | null | undefined,
  facts: CommitMessageFacts,
  rules?: CommitRules,
): string {
  const generated = buildCommitMessage(facts, rules).text;
  if (!override || !override.trim()) return generated;

  const userParsed = parseCommitMessage(override);
  const freshParsed = parseCommitMessage(generated);

  // Strip old Baton-generated fact paragraphs from user's body, keeping all user prose.
  const userCustomParagraphs = userParsed.bodyParagraphs
    .map((para) =>
      para
        .split('\n')
        .filter((line) => !BATON_BODY_PREFIXES.some((p) => line.startsWith(p)))
        .join('\n')
        .trim(),
    )
    .filter(Boolean);

  // Keep non-Baton trailers added by user, then append fresh Baton trailers.
  const userNonBatonTrailers = userParsed.trailers.filter((t) => !BATON_TRAILER_KEYS.has(t.key));
  const combinedTrailers = [...userNonBatonTrailers, ...freshParsed.trailers];

  return printCommitMessage({
    subject: userParsed.subject,
    bodyParagraphs: [...userCustomParagraphs, ...freshParsed.bodyParagraphs],
    trailers: combinedTrailers,
  });
}

/** Validates a candidate commit message against parsed commitlint rules (R25.12). */
export function validateCommitMessageRules(text: string, rules?: CommitRules): string[] {
  const errors: string[] = [];
  const eff = effectiveRules(rules);
  const parsed = parseCommitMessage(text);
  const subject = parsed.subject.trim();
  if (!subject) {
    errors.push('commit subject must not be empty');
    return errors;
  }
  if (Array.from(subject).length > eff.maxHeader) {
    errors.push(`header exceeds max length ${eff.maxHeader}`);
  }
  if (eff.noTrailingPeriod && subject.endsWith('.')) {
    errors.push('subject must not end with a period');
  }
  if (rules?.commitlint?.typeEnum?.length) {
    const m = subject.match(/^([a-z0-9-]+)(?:\(([^)]+)\))?:\s+(.+)$/);
    if (!m) {
      errors.push('subject must follow Conventional Commits format type(scope)?: summary');
    } else {
      if (!eff.allowedTypes.includes(m[1])) {
        errors.push(`commit type "${m[1]}" not in allowed list: ${eff.allowedTypes.join(', ')}`);
      }
      if (m[2] && eff.scopeEnum.length && !eff.scopeEnum.includes(m[2])) {
        errors.push(`commit scope "${m[2]}" not in allowed list: ${eff.scopeEnum.join(', ')}`);
      }
      if (eff.lowercaseSubject && /^[A-Z]/.test(m[3])) {
        errors.push('commit summary must start with a lowercase letter');
      }
    }
  }
  return errors;
}

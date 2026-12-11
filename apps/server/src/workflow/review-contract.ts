import { isAbsolute } from 'node:path';
import type { Finding, ReviewOutput } from '../domain/types.js';

/** Pure review-report contract: extraction, full validation, correction messages and scheduling. */

export type ErrorKind = 'missing' | 'mismatch' | 'type' | 'invalid';
export interface ReportError {
  field: string;
  kind: ErrorKind;
  expected?: unknown;
  actual?: unknown;
  /** Legacy single-sentence reason, kept for callers that report one failure. */
  message: string;
}
export const REVIEW_REDLINE_IDS = [
  'no_scope_creep',
  'no_hardcoding_or_fake',
  'minimal_diff',
  'resource_and_concurrency_safety',
] as const;
export type ReviewRedlineId = (typeof REVIEW_REDLINE_IDS)[number];

export interface ExpectedReport {
  candidateId: string;
  specVersion: number;
  /** Short acceptance ids for the candidate's spec_version, each required exactly once. */
  acceptanceIds: string[];
  /** Findings from earlier reviews; each needs exactly one recheck. */
  previous: { id: string; severity: Finding['severity'] }[];
  /** When true, enforces the 4 mandatory anti-sabotage redline verdicts (R34.4). */
  requireRedlines?: boolean;
  /** Valid file -> line numbers present in the candidate diff (enforces real file:line on failed redlines). */
  diffLines?: Map<string, Set<number>>;
}
/** Strict native output shape. Coverage, evidence and verdict consistency are checked by validateReport. */
export function reviewOutputSchema(
  expected: Pick<ExpectedReport, 'candidateId' | 'specVersion' | 'acceptanceIds' | 'previous'>,
) {
  const object = (properties: Record<string, unknown>) => ({
    type: 'object',
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  });
  const array = (items: object) => ({ type: 'array', items });
  const string = { type: 'string' };
  const integer = { type: 'integer' };
  const choice = (values: readonly string[]) =>
    values.length ? { type: 'string', enum: values } : string;
  const redline = { id: choice(REVIEW_REDLINE_IDS), evidence: string };
  return object({
    candidate_id: { ...string, const: expected.candidateId },
    spec_version: { ...integer, const: expected.specVersion },
    verdict: choice(['pass', 'changes_requested', 'inconclusive']),
    acceptance_results: array(
      object({
        id: choice(expected.acceptanceIds),
        status: choice(['pass', 'fail', 'unknown']),
        evidence: string,
      }),
    ),
    findings: array(
      object({
        id: string,
        severity: choice(['critical', 'high', 'medium', 'low']),
        path: string,
        line: integer,
        trigger: string,
        impact: string,
        validation: string,
      }),
    ),
    rechecks: array(
      object({
        finding_id: choice(expected.previous.map((f) => f.id)),
        status: choice(['open', 'resolved']),
        evidence: string,
      }),
    ),
    redlines: array({
      anyOf: [
        object({ ...redline, verdict: choice(['pass']) }),
        object({ ...redline, verdict: choice(['fail']), file: string, line: integer }),
      ],
    }),
    change_trace: array(object({ hunk: string, target: string, reason: string })),
  });
}
export type ReportValidation =
  | { ok: true; report: ReviewOutput; errors: [] }
  | { ok: false; report?: undefined; errors: ReportError[] };

const MSG = {
  json: 'review is not one JSON object',
  binding: 'invalid review binding or structure',
  acceptance: 'every acceptance condition requires explicit evidence',
  finding: 'finding needs a stable id, location, trigger, impact and validation',
  recheck: 'all prior review findings must be rechecked',
  pass: 'pass contradicts acceptance or unresolved findings',
  style: 'style suggestions cannot trigger automatic repair',
  redlines:
    'all 4 anti-sabotage redlines require explicit verdict and real diff file:line on failure',
} as const;

/** Returns the one top-level JSON object in `raw`; prose and code fences around it are ignored. */
export function extractJsonObject(
  raw: string,
): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const objects: string[] = [];
  let depth = 0,
    start = -1,
    inString = false,
    escaped = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"' && depth > 0) inString = true;
    else if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}' && depth > 0) {
      depth--;
      if (depth === 0) objects.push(raw.slice(start, i + 1));
    }
  }
  if (depth !== 0 || objects.length === 0) return { ok: false, error: 'no complete JSON object' };
  if (objects.length > 1)
    return { ok: false, error: `${objects.length} top-level JSON objects; exactly one required` };
  try {
    const value: unknown = JSON.parse(objects[0]);
    if (value && typeof value === 'object' && !Array.isArray(value))
      return { ok: true, value: value as Record<string, unknown> };
  } catch {
    // fall through
  }
  return { ok: false, error: 'the JSON object does not parse' };
}

const nonempty = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

/** Validates a report against the binding and returns every error, not just the first. */
export function validateReport(raw: string, expected: ExpectedReport): ReportValidation {
  const extracted = extractJsonObject(raw);
  if (!extracted.ok)
    return {
      ok: false,
      errors: [{ field: '$', kind: 'invalid', actual: extracted.error, message: MSG.json }],
    };
  const v = extracted.value;
  const errors: ReportError[] = [];
  const add = (
    field: string,
    kind: ErrorKind,
    message: string,
    expectedValue?: unknown,
    actual?: unknown,
  ) => errors.push({ field, kind, message, expected: expectedValue, actual });

  if (!('candidate_id' in v)) add('candidate_id', 'missing', MSG.binding, expected.candidateId);
  else if (v.candidate_id !== expected.candidateId)
    add(
      'candidate_id',
      typeof v.candidate_id === 'string' ? 'mismatch' : 'type',
      MSG.binding,
      expected.candidateId,
      v.candidate_id,
    );
  if (!('spec_version' in v)) add('spec_version', 'missing', MSG.binding, expected.specVersion);
  else if (v.spec_version !== expected.specVersion)
    add(
      'spec_version',
      typeof v.spec_version === 'number' ? 'mismatch' : 'type',
      MSG.binding,
      expected.specVersion,
      v.spec_version,
    );
  const verdicts = ['pass', 'changes_requested', 'inconclusive'];
  if (!('verdict' in v)) add('verdict', 'missing', MSG.binding, verdicts.join(' | '));
  else if (!verdicts.includes(v.verdict as string))
    add('verdict', 'invalid', MSG.binding, verdicts.join(' | '), v.verdict);

  // acceptance_results
  const results = v.acceptance_results;
  if (!('acceptance_results' in v))
    add('acceptance_results', 'missing', MSG.binding, 'array with one entry per acceptance id');
  else if (!Array.isArray(results))
    add('acceptance_results', 'type', MSG.binding, 'array', typeOf(results));
  else {
    const seen = new Set<string>();
    results.forEach((a: Record<string, unknown> | null, i) => {
      const at = `acceptance_results[${i}]`;
      if (!a || typeof a !== 'object') return add(at, 'type', MSG.acceptance, 'object', typeOf(a));
      if (!nonempty(a.id)) add(`${at}.id`, 'invalid', MSG.acceptance, expected.acceptanceIds, a.id);
      else {
        if (seen.has(a.id))
          add(`${at}.id`, 'invalid', MSG.acceptance, 'each id exactly once', a.id);
        seen.add(a.id);
        if (!expected.acceptanceIds.includes(a.id))
          add(`${at}.id`, 'mismatch', MSG.acceptance, expected.acceptanceIds, a.id);
      }
      if (!['pass', 'fail', 'unknown'].includes(a.status as string))
        add(`${at}.status`, 'invalid', MSG.acceptance, 'pass | fail | unknown', a.status);
      if (!nonempty(a.evidence))
        add(`${at}.evidence`, 'missing', MSG.acceptance, 'non-empty evidence', a.evidence);
    });
    for (const id of expected.acceptanceIds)
      if (!seen.has(id))
        add(`acceptance_results[${id}]`, 'missing', MSG.acceptance, `an entry with id ${id}`);
  }

  // findings
  const findings = v.findings;
  if (!('findings' in v)) add('findings', 'missing', MSG.binding, 'array (may be empty)');
  else if (!Array.isArray(findings))
    add('findings', 'type', MSG.binding, 'array', typeOf(findings));
  else {
    const ids = new Set<string>();
    findings.forEach((f: Record<string, unknown> | null, i) => {
      const at = `findings[${i}]`;
      if (!f || typeof f !== 'object') return add(at, 'type', MSG.finding, 'object', typeOf(f));
      if (!nonempty(f.id)) add(`${at}.id`, 'invalid', MSG.finding, 'stable non-empty id', f.id);
      else {
        if (ids.has(f.id)) add(`${at}.id`, 'invalid', MSG.finding, 'unique id', f.id);
        ids.add(f.id);
      }
      if (!['critical', 'high', 'medium', 'low'].includes(f.severity as string))
        add(`${at}.severity`, 'invalid', MSG.finding, 'critical | high | medium | low', f.severity);
      if (!nonempty(f.path) || isAbsolute(f.path) || f.path.split(/[\\/]/).includes('..'))
        add(`${at}.path`, 'invalid', MSG.finding, 'relative path inside the candidate', f.path);
      if (!Number.isInteger(f.line) || (f.line as number) < 1)
        add(`${at}.line`, 'invalid', MSG.finding, 'integer >= 1', f.line);
      for (const key of ['trigger', 'impact', 'validation'])
        if (!nonempty(f[key]))
          add(`${at}.${key}`, 'missing', MSG.finding, 'non-empty text', f[key]);
    });
  }

  // rechecks
  const rechecks = v.rechecks;
  const previousIds = expected.previous.map((f) => f.id);
  if (!('rechecks' in v))
    add('rechecks', 'missing', MSG.recheck, 'array (empty when there are no prior findings)');
  else if (!Array.isArray(rechecks))
    add('rechecks', 'type', MSG.recheck, 'array', typeOf(rechecks));
  else {
    const seen = new Set<string>();
    rechecks.forEach((r: Record<string, unknown> | null, i) => {
      const at = `rechecks[${i}]`;
      if (!r || typeof r !== 'object') return add(at, 'type', MSG.recheck, 'object', typeOf(r));
      if (!nonempty(r.finding_id))
        add(`${at}.finding_id`, 'invalid', MSG.recheck, previousIds, r.finding_id);
      else {
        if (seen.has(r.finding_id))
          add(`${at}.finding_id`, 'invalid', MSG.recheck, 'each id exactly once', r.finding_id);
        seen.add(r.finding_id);
        if (!previousIds.includes(r.finding_id))
          add(`${at}.finding_id`, 'mismatch', MSG.recheck, previousIds, r.finding_id);
      }
      if (!['open', 'resolved'].includes(r.status as string))
        add(`${at}.status`, 'invalid', MSG.recheck, 'open | resolved', r.status);
      if (!nonempty(r.evidence))
        add(`${at}.evidence`, 'missing', MSG.recheck, 'non-empty evidence', r.evidence);
    });
    for (const id of previousIds)
      if (!seen.has(id)) add(`rechecks[${id}]`, 'missing', MSG.recheck, `a recheck of ${id}`);
  }

  // v0.8 mandatory 4 anti-sabotage redlines (R34.4)
  if (expected.requireRedlines || 'redlines' in v) {
    const redlines = v.redlines;
    if (!('redlines' in v)) {
      add('redlines', 'missing', MSG.redlines, [...REVIEW_REDLINE_IDS]);
    } else if (!Array.isArray(redlines)) {
      add('redlines', 'type', MSG.redlines, 'array', typeOf(redlines));
    } else {
      const seenRedlines = new Set<string>();
      redlines.forEach((rl: Record<string, unknown> | null, i) => {
        const at = `redlines[${i}]`;
        if (!rl || typeof rl !== 'object') {
          return add(at, 'type', MSG.redlines, 'object', typeOf(rl));
        }
        if (!nonempty(rl.id) || !(REVIEW_REDLINE_IDS as readonly string[]).includes(rl.id)) {
          add(`${at}.id`, 'invalid', MSG.redlines, [...REVIEW_REDLINE_IDS], rl.id);
        } else {
          if (seenRedlines.has(rl.id)) {
            add(`${at}.id`, 'invalid', MSG.redlines, 'each redline id exactly once', rl.id);
          }
          seenRedlines.add(rl.id);
        }
        if (rl.verdict !== 'pass' && rl.verdict !== 'fail') {
          add(`${at}.verdict`, 'invalid', MSG.redlines, 'pass | fail', rl.verdict);
        }
        if (!nonempty(rl.evidence)) {
          add(`${at}.evidence`, 'missing', MSG.redlines, 'non-empty evidence', rl.evidence);
        }
        if (rl.verdict === 'fail') {
          if (!nonempty(rl.file) || isAbsolute(rl.file) || rl.file.split(/[\\/]/).includes('..')) {
            add(`${at}.file`, 'invalid', MSG.redlines, 'relative file path in diff', rl.file);
          } else if (!Number.isInteger(rl.line) || (rl.line as number) < 1) {
            add(`${at}.line`, 'invalid', MSG.redlines, 'integer >= 1 in diff', rl.line);
          } else if (expected.diffLines) {
            const fileLines = expected.diffLines.get(rl.file);
            if (!fileLines || !fileLines.has(rl.line as number)) {
              add(
                `${at}.line`,
                'mismatch',
                MSG.redlines,
                `existing diff line in ${rl.file}`,
                `${rl.file}:${rl.line}`,
              );
            }
          }
        }
      });
      if (expected.requireRedlines) {
        for (const id of REVIEW_REDLINE_IDS) {
          if (!seenRedlines.has(id)) {
            add(`redlines[${id}]`, 'missing', MSG.redlines, `redline verdict for ${id}`);
          }
        }
      }
    }
  }

  // Verdict consistency is only meaningful once the structure is sound.
  if (!errors.length) {
    const report = v as unknown as ReviewOutput;
    const redlineFailed = (report.redlines ?? []).some((r) => r.verdict === 'fail');
    const blocking =
      redlineFailed ||
      report.findings.some((f) => f.severity !== 'low') ||
      report.rechecks.some(
        (r) =>
          r.status === 'open' &&
          expected.previous.find((f) => f.id === r.finding_id)?.severity !== 'low',
      );
    if (
      report.verdict === 'pass' &&
      (blocking || report.acceptance_results.some((a) => a.status !== 'pass'))
    )
      add('verdict', 'invalid', MSG.pass, 'changes_requested or inconclusive', 'pass');
    else if (
      report.verdict === 'changes_requested' &&
      !blocking &&
      !report.acceptance_results.some((a) => a.status === 'fail')
    )
      add('verdict', 'invalid', MSG.style, 'pass, or a blocking finding / failed condition');
  }
  return errors.length
    ? { ok: false, errors }
    : { ok: true, report: v as unknown as ReviewOutput, errors: [] };
}

const show = (v: unknown) => {
  if (v === undefined) return 'absent';
  const s = JSON.stringify(v);
  return s.length > 80 ? s.slice(0, 77) + '...' : s;
};
/** The correction text: every failing field with its expected value, plus the fixed binding. */
export function correctionMessage(errors: ReportError[], expected: ExpectedReport) {
  return [
    'Your previous review report was rejected. Reply with ONLY one corrected JSON object.',
    `Binding: candidate_id = ${JSON.stringify(expected.candidateId)}, spec_version = ${expected.specVersion} (a number).`,
    `Acceptance ids, each exactly once: ${expected.acceptanceIds.join(', ')}.`,
    'Fix every problem below:',
    ...errors.map(
      (e) =>
        `- ${e.field}: ${e.kind}${e.expected !== undefined ? `; expected ${show(e.expected)}` : ''}${e.actual !== undefined ? `; got ${show(e.actual)}` : ''}`,
    ),
  ].join('\n');
}

export const MAX_CORRECTIONS = 2;
export type RoundPath = 'initial' | 'same_session' | 'new_session_fallback';
export type CorrectionPath = 'none' | 'same_session' | 'new_session_fallback';
export type CorrectionDecision =
  | { action: 'accept' }
  | { action: 'correct'; path: 'same_session' | 'new_session_fallback' }
  | { action: 'exhausted' };
/**
 * Decides what follows a round's report. Same-session is the default; a new session of the same
 * integration is used only when the original session is unusable or multi-turn is not verified.
 * Both paths together never exceed MAX_CORRECTIONS.
 */
export function nextCorrection(input: {
  corrections: number;
  ok: boolean;
  sessionUsable: boolean;
  multiturnVerified: boolean;
}): CorrectionDecision {
  if (input.ok) return { action: 'accept' };
  if (input.corrections >= MAX_CORRECTIONS) return { action: 'exhausted' };
  return {
    action: 'correct',
    path: input.sessionUsable && input.multiturnVerified ? 'same_session' : 'new_session_fallback',
  };
}
/** none without a correction; new_session_fallback once any correction fell back; else same_session. */
export function correctionPathOf(paths: RoundPath[]): CorrectionPath {
  const corrections = paths.filter((p) => p !== 'initial');
  if (!corrections.length) return 'none';
  return corrections.includes('new_session_fallback') ? 'new_session_fallback' : 'same_session';
}
/** The waiting-input question after the corrections ran out: every failing field and the count used. */
export function formatFailureQuestion(
  errors: { field: string; kind: string; expected?: unknown; actual?: unknown }[],
  corrections: number,
  reviewer: string,
) {
  return [
    `The review report from ${reviewer} stayed invalid after ${corrections} correction${corrections === 1 ? '' : 's'}.`,
    'Failing fields:',
    ...errors
      .slice(0, 20)
      .map(
        (e) =>
          `- ${e.field}: ${e.kind}${e.expected !== undefined ? `; expected ${show(e.expected)}` : ''}${e.actual !== undefined ? `; got ${show(e.actual)}` : ''}`,
      ),
    'Resume to start a new review, or change the reviewer.',
  ].join('\n');
}

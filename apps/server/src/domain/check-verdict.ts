// R20 check types shared by checks/, core/ (Gate) and the merge queue, and the known-failure verdict
// (design 15.1, 15.4). Pure: domain imports nothing above it.
import type { InfraReason, ReportFormat } from './types.js';

export type { InfraReason, ReportFormat };

export type Use = 'build' | 'typecheck' | 'lint' | 'test';
export type Source = 'package_json' | 'pyproject' | 'stack_default' | 'user';

export interface CheckCandidate {
  /** Stable across revisions: npm:<script>, pyproject:<table>:<task>, default:<tool>, user:<id>. */
  key: string;
  use: Use;
  /** Includes `use` and the uses of the other segments of the resolved command; code-point sorted. */
  covers: Use[];
  source: Source;
  /** The command as written in its source. */
  command: string;
  /** The expanded command text that is actually run (`/bin/sh -c`, DD-14). */
  resolvedCommand: string;
  reportFormat: ReportFormat;
  junitPath?: string;
}

export interface Excluded {
  key: string;
  command: string;
  resolvedCommand: string;
  reason: 'live_agent_or_quota';
  detail: string;
}

export interface Skipped {
  key: string;
  command: string;
  reason: 'launcher' | 'writes_files' | 'covered' | 'lifecycle' | 'unclassified';
  coveredBy?: string;
}

export interface Detection {
  candidates: CheckCandidate[];
  excluded: Excluded[];
  skipped: Skipped[];
  warnings: 'no_test_check'[];
  manifestDigest: string;
}

export interface FailureExtraction {
  complete: boolean;
  ids: string[];
}

export type CheckVerdictKind =
  | 'pass'
  | 'known_failures_only'
  | 'fail'
  | 'new_failures'
  | 'failure_ids_unavailable'
  | 'infra';

export interface CheckVerdict {
  ok: boolean;
  kind: CheckVerdictKind;
  newIds?: string[];
}

/**
 * Design 15.4's ordered table. `infra` wins over every other field (R20.25). A non-zero exit with no
 * extracted ids is treated as an incomplete extraction (15.4 "以下任一情况也判为不完整"), so an empty id
 * set can never pass as "known failures only" (Property 57).
 */
export function checkVerdict(
  item: { knownFailures: string[] | null },
  run: {
    failureClass: 'infra' | null;
    infraReason?: InfraReason;
    exitCode: number | null;
    error: string | null;
    quiescent: boolean;
    extraction: FailureExtraction;
  },
): CheckVerdict {
  if (run.failureClass === 'infra') return { ok: false, kind: 'infra' };
  if (run.exitCode === 0 && run.error === null && run.quiescent) return { ok: true, kind: 'pass' };
  if (item.knownFailures === null) return { ok: false, kind: 'fail' };
  const ids = run.extraction.ids;
  if (
    run.exitCode === null ||
    run.error !== null ||
    !run.quiescent ||
    !run.extraction.complete ||
    ids.length === 0
  )
    return { ok: false, kind: 'failure_ids_unavailable' };
  const known = new Set(item.knownFailures);
  const newIds = [...new Set(ids.filter((id) => !known.has(id)))].sort();
  if (newIds.length === 0) return { ok: true, kind: 'known_failures_only' };
  return { ok: false, kind: 'new_failures', newIds };
}

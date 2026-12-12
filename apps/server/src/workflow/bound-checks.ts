/**
 * Version-bound required checks (design 15.7, task 16.22). A task whose `tasks.check_set_version`
 * is set runs exactly the `required = 1` items of that immutable version, as
 * `['/bin/sh', '-c', resolved_command]`; verdicts come from `checkVerdict`. Tasks with a NULL
 * version (pre-v6 or never authorized under R20) keep the P3 definitions.
 */
import { hasTestTag } from '../domain/acceptance.js';
import { extractFailures, passedTestTitles, acceptanceObservations } from '../checks/failures.js';
import type { CheckOptions } from '../workspace/workspace.js';
import { spawnSync } from 'node:child_process';
import { checkVerdict } from '../domain/check-verdict.js';
import type {
  Candidate,
  CheckDefinition,
  CheckRun,
  Pipeline,
  ReportFormat,
  Task,
} from '../domain/types.js';
import type { Store } from '../store/store.js';

interface ItemRow {
  id: string;
  resolved_command: string;
  timeout_ms: number;
  report_format: ReportFormat;
  junit_path: string | null;
  known_failures_json: string | null;
  trial_id: string | null;
}

/** Bound version of a task, or null when the task predates R20 binding. */
export function boundVersion(store: Store, taskId: string): number | null {
  const row = store.db
    .prepare('SELECT check_set_version AS v FROM tasks WHERE id=?')
    .get(taskId) as { v: number | null } | undefined;
  return row?.v ?? null;
}

/** Check definitions and known failures generated from the task's bound version. */
export function boundChecks(store: Store, taskId: string) {
  const task = store.get<Task>('tasks', taskId);
  const version = boundVersion(store, taskId);
  if (!task || version == null) return null;
  return versionChecks(store, task.projectId, version);
}

export function versionChecks(store: Store, projectId: string, version: number) {
  const rows = store.db
    .prepare(
      `SELECT id, resolved_command, timeout_ms, report_format, junit_path, known_failures_json, trial_id
         FROM check_set_items WHERE project_id=? AND version=? AND required=1 ORDER BY id`,
    )
    .all(projectId, version) as unknown as ItemRow[];
  const checks: CheckDefinition[] = rows.map((r) => ({
    id: r.id,
    argv: ['/bin/sh', '-c', r.resolved_command],
    timeoutMs: r.timeout_ms,
    reportFormat: r.report_format,
    junitPath: r.junit_path,
    itemKey: r.id,
  }));
  const knownFailures: Record<string, string[] | null> = Object.fromEntries(
    rows.map((r) => [
      r.id,
      r.known_failures_json ? (JSON.parse(r.known_failures_json) as string[]) : null,
    ]),
  );
  return { version, checks, knownFailures };
}

/** Verdict input read from a persisted CheckRun (design 15.4). */
export function verdictOf(p: Pick<Pipeline, 'knownFailures'>, c: CheckRun) {
  return checkVerdict(
    { knownFailures: (c.itemKey && p.knownFailures?.[c.itemKey]) || null },
    {
      failureClass: c.failureClass ?? null,
      ...(c.infraReason ? { infraReason: c.infraReason } : {}),
      exitCode: c.exitCode,
      error: c.error,
      quiescent: (c.cleanup as { quiescent?: boolean } | undefined)?.quiescent === true,
      extraction: c.extraction ?? { complete: false, ids: [] },
    },
  );
}

/** Whether a run satisfies its definition: P3 uses `passed`, bound items use `checkVerdict`. */
export function runPasses(p: Pipeline, c: CheckRun) {
  if (p.checkSetVersion == null) return c.passed;
  return verdictOf(p, c).ok;
}

const MANIFEST = /(^|\/)(package\.json|package-lock\.json|pyproject\.toml|uv\.lock)$/;

/**
 * True when the candidate changed a manifest relative to the revision the item's trial ran on.
 * The gate still runs the confirmed command; drift is shown in the report only (DD-14).
 * Unknown (git failure, missing trial) is reported as no drift rather than guessed.
 */
export function manifestDrift(
  store: Store,
  p: Pick<Pipeline, 'id' | 'checkSetVersion'>,
  d: CheckDefinition,
  candidateId: string,
): boolean {
  const task = store.get<Task>('tasks', p.id);
  const candidate = store.get<Candidate>('candidates', candidateId);
  if (!task || !candidate || p.checkSetVersion == null || !d.itemKey) return false;
  const row = store.db
    .prepare(
      `SELECT t.target_revision AS rev FROM check_set_items i JOIN check_trials t ON t.id = i.trial_id
        WHERE i.project_id=? AND i.version=? AND i.id=?`,
    )
    .get(task.projectId, p.checkSetVersion, d.itemKey) as { rev: string } | undefined;
  if (!row) return false;
  const r = spawnSync(
    'git',
    ['-C', task.workspace, 'diff', '--name-only', '--no-renames', row.rev, candidate.tree],
    { encoding: 'utf8', timeout: 20_000, maxBuffer: 8 * 1024 * 1024 },
  );
  if (r.status !== 0) return false;
  return r.stdout.split('\n').some((f) => MANIFEST.test(f));
}

/** Per-run options: R20 items carry report format, key and failure extraction. */
export function checkOptions(
  store: Store,
  p: Pick<Pipeline, 'id' | 'checkSetVersion' | 'riskFloor'>,
  d: CheckDefinition,
  candidateId?: string,
): CheckOptions {
  const task = store.get<Task>('tasks', p.id);
  const items = (task?.acceptanceItems ?? []).flatMap((item) =>
    item.verify.kind === 'acceptance_test' ? [item.verify] : [],
  );
  const tags = items.map((v) => v.testTag);
  const high = p.riskFloor === 'high' || task?.riskLevel === 'high';
  const executionEvidence: CheckOptions =
    tags.length || high
      ? {
          acceptance: {
            oracleFiles: [...new Set(items.flatMap((v) => v.oracleFiles ?? []))],
            observe: acceptanceObservations,
          },
          acceptanceTagsFromReport(format, report) {
            const titles = passedTestTitles(format, report);
            return tags.filter((tag) => titles.some((title) => hasTestTag(title, tag)));
          },
        }
      : {};
  if (p.checkSetVersion == null || !d.itemKey) return executionEvidence;
  return {
    ...executionEvidence,
    reportFormat: d.reportFormat ?? 'none',
    junitPath: d.junitPath ?? null,
    itemKey: d.itemKey,
    checkSetVersion: p.checkSetVersion,
    extract: extractFailures,
    ...(candidateId ? { manifestDrift: manifestDrift(store, p, d, candidateId) } : {}),
  };
}

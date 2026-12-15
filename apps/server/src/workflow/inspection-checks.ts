import { isDeepStrictEqual } from 'node:util';
import { checkSetGate, checkSetState } from '../checks/sets.js';
import { hash } from '../domain/hash.js';
import { scan } from '../domain/secrets.js';
import {
  Conflict,
  type InspectionPlan,
  type InspectionTicket,
  type Policy,
} from '../domain/types.js';
import { inspectionWork, snapshotDigest } from '../store/inspections.js';
import type { Store } from '../store/store.js';
import { runInspectionCheck } from '../workspace/inspection-check.js';
import { R20_MAX_TIMEOUT_MS, R20_MIN_TIMEOUT_MS } from '../workspace/offline-check.js';

export { reconcileInspectionCheck } from '../workspace/inspection-check.js';

interface Definition {
  id: string;
  use: string;
  command: string;
  resolved_command: string;
  timeout_ms: number;
}

type Checks = Pick<InspectionPlan, 'checks' | 'checkSetVersion'>;

// Include optional items. Hash the full confirmed definition, including reporting and trial
// provenance, without copying a command, failure text or a report path into the approval.
function definitions(store: Store, projectId: string) {
  const state = checkSetState(store, projectId);
  const gate = checkSetGate(state);
  if (!gate.ok) throw new Conflict(gate.reason);
  const checkSetVersion = state.currentVersion!;
  const rows = store.db
    .prepare(
      `SELECT id,use,command,resolved_command,source,known_failures_json,required,
            report_format,junit_path,timeout_ms,trial_id,included_from_excluded
       FROM check_set_items WHERE project_id=? AND version=? ORDER BY id LIMIT 257`,
    )
    .all(projectId, checkSetVersion) as unknown as Definition[];
  if (!rows.length || rows.length > 256) throw new Conflict('inspection_check_set_unsupported');
  const checks = rows.map((row) => {
    if (
      !row.id.trim() ||
      row.id.length > 256 ||
      /[\x00-\x1f\x7f]/.test(row.id) ||
      scan(row.id, []).length ||
      !Number.isSafeInteger(row.timeout_ms) ||
      row.timeout_ms < R20_MIN_TIMEOUT_MS ||
      row.timeout_ms > R20_MAX_TIMEOUT_MS ||
      [row.command, row.resolved_command].some(
        (cmd) =>
          !cmd.trim() ||
          cmd.includes('\0') ||
          Buffer.byteLength(cmd) > 32_768 ||
          scan(cmd, []).length,
      )
    ) {
      throw new Conflict('inspection_check_definition_invalid');
    }
    return { id: row.id, label: row.use + ' · ' + row.id + ' · ' + hash(JSON.stringify(row)) };
  });
  return { plan: { checks, checkSetVersion }, rows };
}

export function planInspectionChecks(store: Store, projectId: string): Checks {
  return definitions(store, projectId).plan;
}

export async function startInspectionCheck(
  store: Store,
  directory: string,
  plan: InspectionPlan,
  ticket: InspectionTicket,
  index: number,
  cwd: string,
  stage: string,
) {
  const item = plan.checks[index];
  if (!item) throw new Conflict('inspection_check_missing');
  const current = definitions(store, plan.projectId);
  const pinned = { checks: plan.checks, checkSetVersion: plan.checkSetVersion };
  const row = current.rows[index];
  if (!row || !isDeepStrictEqual(current.plan, pinned))
    throw new Conflict('inspection_check_set_changed');

  function admitted() {
    if (
      store.inTransaction ||
      plan.offline !== true ||
      ticket.action !== 'inspect' ||
      ticket.projectId !== plan.projectId ||
      snapshotDigest(plan) !== ticket.snapshotDigest
    )
      return false;
    const work = inspectionWork(store).find((op) => isDeepStrictEqual(ticket, op.ticket));
    const policy = store.get<Policy>('policies', plan.projectId);
    return (
      work?.state === 'running' &&
      !work.stopRequested &&
      work.record.projectId === plan.projectId &&
      work.record.operationId === ticket.id &&
      work.record.snapshotDigest === ticket.snapshotDigest &&
      (!policy || policy.actions.includes('launch')) &&
      (policy?.version ?? null) === plan.policyVersion &&
      isDeepStrictEqual(planInspectionChecks(store, plan.projectId), pinned)
    );
  }

  return runInspectionCheck({
    store,
    directory,
    plan,
    ticket,
    index,
    cwd,
    stage,
    admitted,
    command: row.resolved_command,
    timeout: row.timeout_ms,
  });
}

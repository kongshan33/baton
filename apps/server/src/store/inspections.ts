import { randomUUID } from 'node:crypto';
import { hash } from '../domain/hash.js';
import {
  Conflict,
  isInspectionId,
  type InspectionAdmission,
  type InspectionEvidence,
  type InspectionPlan,
  type InspectionRecord,
  type InspectionReport,
  type InspectionResult,
  type InspectionTicket,
  type Task,
} from '../domain/types.js';
import type { Store } from './store.js';

const digest = (value: unknown) => hash(JSON.stringify(value));
export const snapshotDigest = (plan: InspectionPlan) => digest(['inspection-v1', plan]);
export function readInspection(store: Store, id: string): InspectionRecord | undefined {
  if (!store.hasInspections || !isInspectionId(id)) return;
  const row = store.db.prepare('SELECT doc FROM inspections WHERE id=?').get(id);
  return row ? JSON.parse(String(row.doc)) : undefined;
}

/** A read-only inspection cannot supply a task authorization or a previous decision. */
export function requireRepairAuthorization(store: Store, task: Task) {
  if (!task.linkedRepair) return;
  const row = store.db
    .prepare(
      `SELECT 1 FROM authorizations a JOIN decisions d ON d.id=a.decision_id
     WHERE a.task_id=? AND d.task_id=a.task_id AND a.spec_version=? AND d.spec_version=a.spec_version
     AND a.via='command_center' AND d.via=a.via AND d.kind='confirm_start'
     AND json_extract(a.doc,'$.mode')='confirm' AND json_extract(a.doc,'$.repairDigest')=?
     AND json_extract(d.doc,'$.doc.repairDigest')=json_extract(a.doc,'$.repairDigest')`,
    )
    .get(task.id, task.specVersion, task.linkedRepair.repairDigest);
  if (!row) throw new Conflict('repair_confirmation_required');
}

function save(store: Store, r: InspectionRecord, now: number) {
  const previous = r.version++;
  r.updatedAt = now;
  if (
    !store.inTransaction ||
    store.sql(
      "UPDATE inspections SET doc=? WHERE id=? AND json_extract(doc,'$.version')=?",
      JSON.stringify(r),
      r.inspectionId,
      previous,
    ).changes !== 1
  )
    throw new Conflict('inspection changed');
  return r;
}

export function prepareInspection(
  store: Store,
  actor: InspectionRecord['actor'],
  plan: InspectionPlan,
  now = Date.now(),
) {
  if (!store.inTransaction) throw new Conflict('inspection transaction required');
  const record: InspectionRecord = {
    inspectionId: `inspection:${randomUUID()}`,
    projectId: plan.projectId,
    actor,
    snapshotDigest: snapshotDigest(plan),
    plan,
    state: 'awaiting_confirmation',
    version: 1,
    operationId: null,
    report: null,
    reportVersion: null,
    failure: null,
    createdAt: now,
    updatedAt: now,
    clearedAt: null,
  };
  store.sql(
    'INSERT INTO inspections(id,project_id,doc) VALUES(?,?,?)',
    record.inspectionId,
    record.projectId,
    JSON.stringify(record),
  );
  return record;
}

/** Only after re-reading the same plan and owner, inside the command receipt transaction. */
export function queueInspection(store: Store, record: InspectionRecord, now = Date.now()) {
  const r = readInspection(store, record.inspectionId);
  if (
    !store.inTransaction ||
    !r ||
    r.version !== record.version ||
    r.state !== 'awaiting_confirmation' ||
    !r.plan ||
    r.snapshotDigest !== record.snapshotDigest ||
    snapshotDigest(r.plan) !== r.snapshotDigest
  )
    throw new Conflict('inspection confirmation expired');
  const { projectId, inspectionId, snapshotDigest: binding } = r;
  const ticket: InspectionTicket = {
    action: 'inspect',
    projectId,
    inspectionId,
    snapshotDigest: binding,
    id: randomUUID(),
    attempt: randomUUID(),
  };
  store.sql(
    `INSERT INTO operations(id,inspection_id,owner,resource,step,doc,state,created_at)
    VALUES(?,?,?,?,'inspect',?,'pending',?)`,
    ticket.id,
    inspectionId,
    inspectionId,
    'workspace:' + inspectionId,
    JSON.stringify(ticket),
    now,
  );
  return save(store, { ...r, state: 'queued', operationId: ticket.id }, now);
}

/** Project and reviewer capacity stays occupied through unconfirmed cancellation. */
export function inspectionHolders(store: Store) {
  if (!store.hasInspections) return [];
  return store.db
    .prepare(
      `SELECT i.project_id AS projectId,
    json_extract(i.doc,'$.plan.review.integrationId') AS reviewerId FROM operations o
    JOIN inspections i ON i.id=o.inspection_id WHERE o.state IN ('running','unknown')`,
    )
    .all() as { projectId: string; reviewerId: string | null }[];
}

type Work = {
  record: InspectionRecord;
  ticket: InspectionTicket;
  state: 'pending' | 'running' | 'unknown';
  stopRequested: boolean;
};
export function inspectionWork(store: Store): Work[] {
  if (!store.hasInspections) return [];
  return store.db
    .prepare(
      `SELECT i.doc,o.doc AS ticket,o.state,o.cancel_by FROM operations o
    JOIN inspections i ON i.id=o.inspection_id WHERE o.state IN ('pending','running','unknown')
    ORDER BY o.created_at,o.rowid`,
    )
    .all()
    .map((row) => ({
      record: JSON.parse(String(row.doc)),
      ticket: JSON.parse(String(row.ticket)),
      state: row.state as Work['state'],
      stopRequested: row.cancel_by !== null,
    }));
}

function bound(store: Store, ticket: InspectionTicket) {
  const r = readInspection(store, ticket.inspectionId);
  const op = store.db
    .prepare(
      'SELECT state,doc,cancel_by FROM operations WHERE id=? AND inspection_id=? AND owner=?',
    )
    .get(ticket.id, ticket.inspectionId, ticket.inspectionId);
  if (
    !op ||
    !r?.plan ||
    r.operationId !== ticket.id ||
    r.snapshotDigest !== ticket.snapshotDigest ||
    r.projectId !== ticket.projectId ||
    ticket.action !== 'inspect' ||
    snapshotDigest(r.plan) !== ticket.snapshotDigest
  )
    throw new Conflict('inspection binding changed');
  const original: InspectionTicket = JSON.parse(String(op.doc));
  for (const key of Object.keys(original) as (keyof InspectionTicket)[])
    if (original[key] !== ticket[key]) throw new Conflict('inspection attempt changed');
  return { r, op };
}

/** Claim exactly once before materialization. No external work until this transaction commits. */
export function claimInspection(
  store: Store,
  ticket: InspectionTicket,
  admit: InspectionAdmission,
  now = Date.now(),
) {
  if (store.inTransaction) throw new Conflict('cannot claim inside another transaction');
  return store.tx(() => {
    const { r, op } = bound(store, ticket);
    if (r.state !== 'queued' || op.state !== 'pending' || op.cancel_by !== null)
      throw new Conflict('inspection already claimed');
    const decision = admit(r);
    if (decision === 'wait') return r;
    if (decision !== 'ready') {
      store.sql(
        "UPDATE operations SET state='stale',finished_at=?,consumed_at=? WHERE id=?",
        now,
        now,
        ticket.id,
      );
      return save(store, { ...r, state: 'failed', failure: 'authorization_changed' }, now);
    }
    store.sql("UPDATE operations SET state='running',claimed_at=? WHERE id=?", now, ticket.id);
    return save(store, { ...r, state: 'running' }, now);
  });
}

export function cancelInspection(store: Store, id: string, by: string, now = Date.now()) {
  return store.tx(() => {
    const r = readInspection(store, id);
    if (!r || !['awaiting_confirmation', 'queued', 'running'].includes(r.state))
      throw new Conflict('inspection not active');
    if (r.operationId) {
      const op = store.db
        .prepare(
          "SELECT state,cancel_by FROM operations WHERE id=? AND inspection_id=? AND state IN ('pending','running','unknown')",
        )
        .get(r.operationId, id);
      if (!op) throw new Conflict('inspection operation missing');
      if (op.cancel_by !== null) return r;
      store.sql('UPDATE operations SET cancel_by=? WHERE id=?', by, r.operationId);
      if (op.state !== 'pending') return save(store, r, now);
      store.sql(
        "UPDATE operations SET state='cancelled',finished_at=?,consumed_at=? WHERE id=?",
        now,
        now,
        r.operationId,
      );
    }
    return save(store, { ...r, state: 'cancelled' }, now);
  });
}

function seal(r: InspectionRecord, e: InspectionEvidence): InspectionReport {
  const { inspectionId, snapshotDigest } = r;
  const plan = r.plan!;
  const ids = new Set(plan.checks.map((c) => c.id));
  if (e.checks.some((c) => !ids.delete(c.id)) || ids.size)
    throw new Conflict('inspection coverage mismatch');
  const reviewer = plan.review;
  const verified = plan.authors.status === 'verified' && !!plan.authors.evidenceRef;
  const excluded =
    reviewer &&
    (plan.authors.excludedIntegrations.includes(reviewer.integrationId) ||
      plan.authors.excludedFamilies.includes(reviewer.family));
  const review = { ...e.review };
  if (excluded) review.independence = 'same_family';
  else if (
    !verified ||
    !reviewer ||
    !reviewer.family ||
    reviewer.family === 'unknown' ||
    !reviewer.fingerprint ||
    !review.evidenceRef
  )
    review.independence = 'unknown';
  const limits = [...new Set([...plan.limitations, ...e.limitations])];
  const complete =
    review.independence === 'independent' &&
    review.outcome === 'passed' &&
    !limits.length &&
    !plan.files.some((f) => f.binary) &&
    e.checks.length > 0 &&
    e.checks.every((c) => c.outcome === 'passed' && c.evidenceRef);
  const conclusion: InspectionReport['conclusion'] =
    e.findings.length ||
    review.outcome === 'findings' ||
    e.checks.some((c) => c.outcome === 'failed')
      ? 'findings'
      : complete
        ? 'no_findings'
        : 'limited';
  const body = {
    inspectionId,
    snapshotDigest,
    readOnly: true as const,
    checks: e.checks,
    review,
    findings: e.findings,
    limitations: limits,
    artifactRefs: e.artifactRefs,
    conclusion,
  };
  return { ...body, reportVersion: digest([r.operationId, body]) };
}

/** A cancellation request wins over a late pass. Unknown writers retain the resource. */
export function settleInspection(store: Store, result: InspectionResult, now = Date.now()) {
  return store.tx(() => {
    const { r, op } = bound(store, result);
    if (r.state !== 'running' || (op.state !== 'running' && op.state !== 'unknown'))
      throw new Conflict('inspection is not running');
    if (result.quiescent !== true) {
      if (op.state === 'unknown') return r;
      store.sql("UPDATE operations SET state='unknown' WHERE id=?", result.id);
      return save(store, r, now);
    }
    const cancelled = op.cancel_by !== null || result.outcome === 'cancelled';
    const report = !cancelled && result.outcome === 'reported' ? seal(r, result.evidence) : null;
    store.sql(
      'UPDATE operations SET state=?,finished_at=?,consumed_at=?,result_hash=? WHERE id=?',
      cancelled ? 'cancelled' : 'applied',
      now,
      now,
      digest(result),
      result.id,
    );
    if (report)
      store.sql(
        "INSERT INTO feed(source,project_id,task_id,kind,doc) VALUES(?,?,NULL,'inspection.reported',?)",
        'inspection.reported:' + r.inspectionId,
        r.projectId,
        JSON.stringify({ inspectionId: r.inspectionId, reportVersion: report.reportVersion }),
      );
    return save(
      store,
      {
        ...r,
        state: cancelled ? 'cancelled' : report ? 'reported' : 'failed',
        failure: !cancelled && result.outcome === 'failed' ? result.reason : null,
        report,
        reportVersion: report?.reportVersion ?? null,
      },
      now,
    );
  });
}

/** Only opaque references are retained. The worker removes its private copy before its final receipt. */
export function clearInspectionEvidence(store: Store, id: string, now = Date.now()) {
  return store.tx(() => {
    const r = readInspection(store, id);
    if (!r || r.state === 'queued' || r.state === 'running')
      throw new Conflict('inspection may be active');
    if (r.clearedAt !== null) return r;
    store.sql(
      "DELETE FROM today_views WHERE project_id=? AND kind='inspection' AND object_id=?",
      r.projectId,
      id,
    );
    return save(
      store,
      {
        ...r,
        state: r.state === 'awaiting_confirmation' ? 'cancelled' : r.state,
        plan: null,
        report: null,
        failure: null,
        clearedAt: now,
      },
      now,
    );
  });
}

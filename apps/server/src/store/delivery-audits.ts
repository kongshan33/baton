import { randomInt } from 'node:crypto';
import { Conflict, type CheckRun, type Pipeline, type Review, type Task } from '../domain/types.js';
import type { Store } from './store.js';
import { listGateCheckResults } from './v08.js';

export const SAMPLE_PERCENT = 10;

export function sampleGreenCompletion(
  store: Store,
  task: Task,
  p: Pipeline,
  now: number,
  draw: () => number = () => randomInt(100),
) {
  if (p.checkSetVersion == null || !p.candidateId || !p.checkIds.length || !p.reviewId) return;
  const gates = listGateCheckResults(store, task.id, p.candidateId).filter(
    (g) =>
      !g.invalidatedAt &&
      g.specVersion === task.specVersion &&
      g.checkSetVersion === p.checkSetVersion,
  );
  if (
    !gates.some((g) => g.gateLevel === 'GATE_3_SANDBOX_TEST' && g.status === 'PASS') ||
    gates.some((g) => (g.status !== 'PASS' && !(g.status === 'SKIPPED' && !g.blocking)) || g.flaky)
  )
    return;
  if (!p.checkIds.every((id) => store.get<CheckRun>('checks', id)?.passed === true)) return;
  for (const id of [p.firstReviewId, p.reviewId].filter((id): id is string => !!id)) {
    const r = store.get<Review>('reviews', id);
    if (
      !r?.valid ||
      r.placeholder ||
      r.ineligibleAt ||
      r.output?.verdict !== 'pass' ||
      r.candidateId !== p.candidateId ||
      r.specVersion !== task.specVersion
    )
      return;
  }
  store.sql(
    'INSERT INTO green_samples(task_id,project_id,candidate_id,drawn_at,draw) VALUES (?,?,?,?,?)',
    task.id,
    task.projectId,
    p.candidateId,
    now,
    draw(),
  );
}

export interface AuditTarget {
  kind: 'gate' | 'review' | 'sample' | 'escape_path';
  escapeEvidence?: string;
  ref: string;
  label: string;
  gatePassed?: boolean;
  candidateId: string;
  decision?: { outcome: string; reason: string; actor: string };
}

type ChangedPaths = (base: string, commit: string) => string[];
/** A path can acquire a risk floor only from an owner-confirmed, merge-bound attribution. */
export function confirmedEscapePaths(store: Store, projectId: string): Set<string> {
  return new Set(
    store.db
      .prepare(
        "SELECT DISTINCT json_extract(ref,'$[1]') AS path FROM delivery_audits WHERE project_id=? AND kind='escape_path' AND outcome='causal'",
      )
      .all(projectId)
      .map((row) => String(row.path)),
  );
}

export function auditTargets(
  store: Store,
  taskId: string,
  changedPaths?: ChangedPaths,
): AuditTarget[] {
  const targets: AuditTarget[] = [];
  const sample = store.db
    .prepare('SELECT * FROM green_samples WHERE task_id=? AND draw<?')
    .get(taskId, SAMPLE_PERCENT);
  if (sample)
    targets.push({
      kind: 'sample',
      ref: taskId,
      label: '',
      candidateId: String(sample.candidate_id),
    });
  for (const g of listGateCheckResults(store, taskId)) {
    if (g.status === 'PASS' || (g.blocking && ['FAIL', 'ESCALATE'].includes(g.status)))
      targets.push({
        kind: 'gate',
        ref: g.id,
        label: g.ruleId,
        candidateId: g.candidateId,
        gatePassed: g.status === 'PASS',
      });
  }
  for (const row of store.db
    .prepare("SELECT doc FROM reviews WHERE json_extract(doc,'$.taskId')=?")
    .all(taskId)) {
    const r = JSON.parse(String(row.doc)) as Review;
    if (
      r.valid &&
      !r.placeholder &&
      r.output &&
      ['pass', 'changes_requested'].includes(r.output.verdict)
    )
      targets.push({
        kind: 'review',
        ref: r.id,
        label: r.output.verdict,
        candidateId: r.candidateId,
      });
  }
  const escapes = store.db
    .prepare(
      `
    SELECT m.id,m.candidate_id,m.pre_merge_base,m.merged_revision,
           group_concat(s.kind || '/' || s.source_ref, ', ') AS sources
    FROM merge_entries m JOIN delivery_signals s ON s.entry_id=m.id
    WHERE m.task_id=? GROUP BY m.id ORDER BY m.merged_at`,
    )
    .all(taskId);
  for (const row of escapes) {
    const evidence = String(row.merged_revision) + ' · ' + String(row.sources);
    for (const review of targets)
      if (review.kind === 'review' && review.candidateId === row.candidate_id)
        review.escapeEvidence = evidence;
    if (!changedPaths || !row.pre_merge_base || !row.merged_revision) continue;
    let paths: string[];
    try {
      paths = changedPaths(String(row.pre_merge_base), String(row.merged_revision));
    } catch {
      continue;
    } // Historical Git objects can be unavailable; never infer paths from the task scope.
    for (const path of paths)
      targets.push({
        kind: 'escape_path',
        ref: JSON.stringify([row.id, path]),
        label: path,
        candidateId: String(row.candidate_id),
        escapeEvidence: evidence,
      });
  }
  const decisions = new Map(
    store.db
      .prepare('SELECT * FROM delivery_audits WHERE task_id=?')
      .all(taskId)
      .map((r) => [
        r.kind + '/' + r.ref,
        { outcome: String(r.outcome), reason: String(r.reason), actor: String(r.actor) },
      ]),
  );
  for (const t of targets) t.decision = decisions.get(t.kind + '/' + t.ref);
  return targets;
}

export function adjudicate(
  store: Store,
  task: Task,
  kind: string,
  ref: string,
  defect: boolean,
  reason: string,
  actor: string,
  now: number,
  identified?: boolean,
  changedPaths?: ChangedPaths,
) {
  return store.tx(() => {
    const target = auditTargets(store, task.id, changedPaths).find(
      (t) => t.kind === kind && t.ref === ref,
    );
    if (!target) throw new Conflict('no matching auditable receipt');
    let outcome = defect ? 'defect' : 'clean';
    if (kind === 'escape_path') outcome = defect ? 'causal' : 'unrelated';
    if (kind === 'gate') {
      if (target.gatePassed) outcome = defect ? 'false_pass' : 'confirmed_pass';
      else outcome = defect ? 'confirmed_block' : 'false_block';
    }
    if (kind === 'review' && defect) {
      if (target.label === 'changes_requested' && typeof identified !== 'boolean')
        throw new Conflict('specify whether this review identified the confirmed defect');
      if (target.label === 'pass' && identified)
        throw new Conflict('a passing review cannot have blocked this defect');
      outcome = identified ? 'caught' : 'missed';
    }
    if (target.decision) {
      if (
        target.decision.outcome !== outcome ||
        target.decision.reason !== reason ||
        target.decision.actor !== actor
      )
        throw new Conflict('audit already concluded');
      return target.decision;
    }
    store.sql(
      'INSERT INTO delivery_audits(project_id,task_id,kind,ref,outcome,reason,actor,at) VALUES(?,?,?,?,?,?,?,?)',
      task.projectId,
      task.id,
      kind,
      ref,
      outcome,
      reason,
      actor,
      now,
    );
    return { outcome, reason, actor };
  });
}

export function auditMetrics(store: Store, projectId: string, from: number, to: number) {
  const totals = store.db
    .prepare(
      `SELECT
    count(*) FILTER (WHERE outcome IN ('false_block','confirmed_pass')) benign, count(*) FILTER (WHERE outcome='false_block') incorrect,
    count(*) FILTER (WHERE outcome IN ('missed','caught')) defects, count(*) FILTER (WHERE outcome='missed') missed
    FROM delivery_audits WHERE project_id=? AND at BETWEEN ? AND ?`,
    )
    .get(projectId, from, to)!;
  const cohort = store.db
    .prepare(
      `SELECT count(*) eligible,count(*) FILTER (WHERE draw<?) selected,
    count(a.ref) completed,count(*) FILTER (WHERE outcome='defect') findings
    FROM green_samples s LEFT JOIN delivery_audits a ON a.kind='sample' AND a.ref=s.task_id
    WHERE s.project_id=? AND s.drawn_at BETWEEN ? AND ?`,
    )
    .get(SAMPLE_PERCENT, projectId, from, to)!;
  const rate = (hits: number, total: number) => ({
    hits,
    total,
    rate: total ? hits / total : null,
  });
  return {
    falseBlockRate: rate(Number(totals.incorrect), Number(totals.benign)),
    reviewMissRate: rate(Number(totals.missed), Number(totals.defects)),
    greenSampling: {
      percent: SAMPLE_PERCENT,
      eligible: Number(cohort.eligible),
      selected: Number(cohort.selected),
      completed: Number(cohort.completed),
      pending: Number(cohort.selected) - Number(cohort.completed),
      findings: Number(cohort.findings),
    },
  };
}

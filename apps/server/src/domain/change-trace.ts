import { taskAcceptanceIds } from './acceptance.js';
import { Conflict, type Task, type Review, type GateCheckResult } from './types.js';

export interface ChangePlan {
  maintenance: { id: string; file: string; description: string }[];
  surfaces: { file: string; key: string; target: string }[];
}
export interface ChangeHunk {
  id: string;
  file: string;
  line: number;
  oldLine: number;
}
export interface ChangeLink {
  hunk: string;
  target: string;
  reason: string;
}
export interface TracedChange extends ChangeLink {
  file: string;
  line: number;
}
const pathOK = (p: unknown): p is string =>
  typeof p === 'string' &&
  p.length <= 1000 &&
  !/[\0\r\n*?]/.test(p) &&
  p.split('/').every((n) => n && n !== '.' && n !== '..');
const nonempty = (s: unknown): s is string =>
  typeof s === 'string' && !!s.trim() && s.length <= 2000;

export function validateChangePlan(value: unknown, ids: string[]): ChangePlan {
  if (!value || typeof value !== 'object') throw new Conflict('invalid change plan');
  const p = value as ChangePlan;
  if (
    !Array.isArray(p.maintenance) ||
    !Array.isArray(p.surfaces) ||
    p.maintenance.length + p.surfaces.length > 500
  )
    throw new Conflict('invalid change plan entries');
  const targets = new Set(ids);
  for (const m of p.maintenance) {
    if (
      !m ||
      typeof m.id !== 'string' ||
      !/^M-[1-9]\d*$/.test(m.id) ||
      targets.has(m.id) ||
      !pathOK(m.file) ||
      !nonempty(m.description)
    )
      throw new Conflict('invalid maintenance authorization');
    targets.add(m.id);
  }
  const keys = new Set<string>();
  for (const s of p.surfaces) {
    if (
      !s ||
      !pathOK(s.file) ||
      keys.has(JSON.stringify([s.file, s.key])) ||
      !nonempty(s.key) ||
      s.key.includes('*') ||
      !targets.has(s.target) ||
      (s.target.startsWith('M-') &&
        !p.maintenance.some((m) => m.id === s.target && m.file === s.file))
    )
      throw new Conflict('invalid compatibility authorization');
    keys.add(JSON.stringify([s.file, s.key]));
  }
  return {
    maintenance: p.maintenance.map(({ id, file, description }) => ({ id, file, description })),
    surfaces: p.surfaces.map(({ file, key, target }) => ({ file, key, target })),
  };
}

export function changeTrace(
  task: Task,
  review: Review | undefined,
  receipt: GateCheckResult | undefined,
) {
  const rows: TracedChange[] = [],
    errors: string[] = [];
  if (
    !receipt?.changeHunks ||
    receipt.status !== 'PASS' ||
    receipt.invalidatedAt ||
    receipt.taskId !== task.id ||
    receipt.specVersion !== task.specVersion ||
    review?.taskId !== task.id ||
    review.specVersion !== task.specVersion ||
    review.candidateId !== receipt.candidateId ||
    !review.valid ||
    review.purgedAt ||
    review.output?.verdict !== 'pass'
  )
    return { rows, errors: ['missing current change inventory or passing review'] };
  const links = review.output.change_trace ?? [];
  if (!Array.isArray(links)) return { rows, errors: ['invalid change_trace'] };
  const inventory = new Map(receipt.changeHunks.map((h) => [h.id, h]));
  const seen = new Set<string>();
  const acs = new Set(
    taskAcceptanceIds(task).filter((id) =>
      review.output!.acceptance_results.some((r) => r.id === id && r.status === 'pass'),
    ),
  );
  const plan = task.changePlan?.specVersion === task.specVersion ? task.changePlan : undefined;
  for (const row of links) {
    const h = row && inventory.get(row.hunk);
    if (!h || seen.has(h.id)) {
      errors.push('unknown or duplicate hunk');
      continue;
    }
    seen.add(h.id);
    const allowed =
      acs.has(row.target) ||
      plan?.maintenance.some((m) => m.id === row.target && m.file === h.file);
    if (!allowed || !nonempty(row.reason))
      errors.push(h.file + ':' + h.line + ' · missing or unauthorized target');
    else
      rows.push({ hunk: h.id, file: h.file, line: h.line, target: row.target, reason: row.reason });
  }
  for (const h of inventory.values())
    if (!seen.has(h.id)) errors.push(h.file + ':' + h.line + ' · orphan hunk');
  for (const s of receipt.surfaceTargets ?? [])
    if (!rows.some((r) => r.file === s.file && r.target === s.target))
      errors.push(s.file + ' · ' + s.key + ' · missing authorized target ' + s.target);
  return { rows, errors };
}

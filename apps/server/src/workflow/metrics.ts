import { auditMetrics } from '../store/delivery-audits.js';
import { escapedDefectRate } from '../store/delivery-signals.js';
import type { Store } from '../store/store.js';
import type { Attempt, Review } from '../domain/types.js';
import { clopperPearson } from '../domain/stats.js';
import type { TaskMetrics as TaskMetricsRow } from '../store/interventions.js';

/** Review metrics: counts with exact intervals. None of these feed the gate. */

export const TARGET_LOWER_BOUND = 0.8;
export const MIN_SAMPLES = 17;

export interface Rate {
  n: number;
  k: number;
  rate: number | null;
  /** [lower, upper]; null when there are no samples. */
  ci: [number, number] | null;
}
export type Grouped = Record<string, Rate>;
export interface ReviewContractMetric extends Rate {
  status: 'pass' | 'insufficient_samples' | 'below_target';
}
export interface ReviewMetrics {
  reviewContract: {
    overall: ReviewContractMetric;
    byHarness: Grouped;
    byProvider: Grouped;
    byModel: Grouped;
  };
  correctionSuccess: { same_session: Rate; new_session_fallback: Rate };
  reviewAdoption: { overall: Rate; byHarness: Grouped; byProvider: Grouped; byModel: Grouped };
  sameSource: {
    overall: { firstRoundValid: Rate; adoption: Rate };
    byHarness: Record<string, Rate>;
  };
}

export function rate(k: number, n: number): Rate {
  if (n === 0) return { n, k, rate: null, ci: null };
  return { n, k, rate: k / n, ci: clopperPearson(k, n) };
}
/** n < 17 cannot reach a lower bound of 80%; otherwise the lower bound decides. */
export function contractStatus(r: Rate): ReviewContractMetric['status'] {
  if (r.n < MIN_SAMPLES) return 'insufficient_samples';
  return r.ci![0] >= TARGET_LOWER_BOUND ? 'pass' : 'below_target';
}

interface Sample {
  review: Review;
  harness: string;
  provider: string;
  model: string;
}
const UNKNOWN = 'unknown';
function samples(store: Store): Sample[] {
  const attempts = new Map(store.all<Attempt>('attempts').map((a) => [a.runId, a]));
  return store
    .all<Review>('reviews')
    .filter((review) => !review.placeholder)
    .map((review) => ({
      review,
      harness: review.harness || UNKNOWN,
      provider: attempts.get(review.runId)?.driver.provider || UNKNOWN,
      model: review.model || attempts.get(review.runId)?.driver.model || UNKNOWN,
    }));
}
function group(
  items: Sample[],
  key: 'harness' | 'provider' | 'model',
  hit: (s: Sample) => boolean,
) {
  const buckets = new Map<string, { k: number; n: number }>();
  for (const s of items) {
    const b = buckets.get(s[key]) ?? { k: 0, n: 0 };
    b.n++;
    if (hit(s)) b.k++;
    buckets.set(s[key], b);
  }
  return Object.fromEntries(
    [...buckets].sort(([a], [b]) => a.localeCompare(b)).map(([name, b]) => [name, rate(b.k, b.n)]),
  );
}
const count = (items: Sample[], hit: (s: Sample) => boolean) =>
  rate(items.filter(hit).length, items.length);

/** Adoption: whether a later human acceptance or re-review upheld the review's verdict. */
export function recordOutcome(
  store: Store,
  reviewId: string,
  overturned: boolean,
  byRef: string,
  now = Date.now(),
) {
  store.db
    .prepare(
      'INSERT OR IGNORE INTO review_outcomes(review_id,overturned,by_ref,at) VALUES (?,?,?,?)',
    )
    .run(reviewId, overturned ? 1 : 0, byRef, now);
}
function outcomes(store: Store) {
  return new Map(
    (
      store.db.prepare('SELECT review_id, overturned FROM review_outcomes').all() as {
        review_id: string;
        overturned: number;
      }[]
    ).map((r) => [r.review_id, r.overturned === 1]),
  );
}

export function reviewMetrics(store: Store): ReviewMetrics {
  // Only reviews by real harnesses count; fake-driver samples never enter a metric.
  const real = samples(store).filter((s) => s.review.real === true);
  const independent = real.filter((s) => s.review.reviewKind !== 'same_source');
  const firstValid = (s: Sample) => s.review.firstRoundValid === true;
  const overall = count(independent, firstValid);
  const decided = outcomes(store);
  const adopted = independent.filter((s) => decided.has(s.review.id));
  const wasAdopted = (s: Sample) => decided.get(s.review.id) === false;
  const corrected = (path: 'same_session' | 'new_session_fallback') =>
    count(
      independent.filter(
        (s) => s.review.correctionPath === path && (s.review.corrections ?? 0) >= 1,
      ),
      (s) => s.review.finalValid === true,
    );
  const sameSource = real.filter((s) => s.review.reviewKind === 'same_source');
  const sameDecided = sameSource.filter((s) => decided.has(s.review.id));
  const harnesses = [...new Set(sameSource.map((s) => s.harness))].sort();
  return {
    reviewContract: {
      overall: { ...overall, status: contractStatus(overall) },
      byHarness: group(independent, 'harness', firstValid),
      byProvider: group(independent, 'provider', firstValid),
      byModel: group(independent, 'model', firstValid),
    },
    correctionSuccess: {
      same_session: corrected('same_session'),
      new_session_fallback: corrected('new_session_fallback'),
    },
    reviewAdoption: {
      overall: count(adopted, wasAdopted),
      byHarness: group(adopted, 'harness', wasAdopted),
      byProvider: group(adopted, 'provider', wasAdopted),
      byModel: group(adopted, 'model', wasAdopted),
    },
    sameSource: {
      overall: {
        firstRoundValid: count(sameSource, firstValid),
        adoption: count(sameDecided, wasAdopted),
      },
      byHarness: Object.fromEntries(
        harnesses.map((h) => [
          h,
          count(
            sameSource.filter((s) => s.harness === h),
            firstValid,
          ),
        ]),
      ),
    },
  };
}

// --- Human intervention metrics (R11) ---
export {
  recordIntervention,
  interventionCount,
  computeTaskMetrics,
  type InterventionKind,
  type TaskMetrics,
} from '../store/interventions.js';

const ISO = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/;
const DAY = 86_400_000;
export const MAX_EXPORT_DAYS = 366;
/** Validates an export range; both ends inclusive, ISO 8601, at most 366 days. */
export function parseStatsRange(
  from: unknown,
  to: unknown,
): { from: number; to: number } | { error: string } {
  const parse = (v: unknown) =>
    typeof v === 'string' && ISO.test(v) && Number.isFinite(Date.parse(v)) ? Date.parse(v) : NaN;
  const a = parse(from),
    b = parse(to);
  if (Number.isNaN(a)) return { error: 'from is not an ISO 8601 time' };
  if (Number.isNaN(b)) return { error: 'to is not an ISO 8601 time' };
  if (a > b) return { error: 'from is later than to' };
  if (b - a > MAX_EXPORT_DAYS * DAY) return { error: 'range exceeds 366 days' };
  return { from: a, to: b };
}
export interface StatsExport extends ReturnType<typeof auditMetrics> {
  waiverUsage: { used: number; assessedDone: number; unknownDone: number; rate: number | null };
  escapedDefects: ReturnType<typeof escapedDefectRate>;
  projectId: string;
  from: number;
  to: number;
  terminalTasks: number;
  done: number;
  failed: number;
  interventions: { total: number; perDoneTask: number | 'unknown' };
  totalSeconds: { sum: number; median: number | 'unknown'; unknown: number };
  successRate: number | 'unknown';
  failedByKind: Record<string, number>;
}
function median(values: number[]) {
  if (!values.length) return 'unknown' as const;
  const v = [...values].sort((x, y) => x - y);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}
/** R11.5: tasks that reached DONE or FAILED within [from, to]. Unknown values are counted apart. */
export function statsExport(
  store: Store,
  projectId: string,
  from: number,
  to: number,
): StatsExport {
  const rows = store
    .all<TaskMetricsRow>('task_metrics')
    .filter((m) => m.projectId === projectId && m.finishedAt >= from && m.finishedAt <= to);
  const done = rows.filter((m) => m.status === 'DONE');
  const failed = rows.filter((m) => m.status === 'FAILED');
  const known = rows.map((m) => m.totalSeconds).filter((x): x is number => x !== null);
  const failedByKind: Record<string, number> = {};
  for (const m of failed) {
    const k = m.failureKind ?? 'unknown';
    failedByKind[k] = (failedByKind[k] ?? 0) + 1;
  }
  const completion = store.db.prepare(
    "SELECT json_extract(body,'$.gate.waiverDecisionIds') AS ids FROM events WHERE task_id=? AND kind='task.completed' ORDER BY cursor DESC LIMIT 1",
  );
  let used = 0,
    assessedDone = 0;
  for (const task of done) {
    const row = completion.get(task.id) as { ids: string | null } | undefined;
    if (!row?.ids) continue;
    assessedDone++;
    if (JSON.parse(row.ids).length) used++;
  }
  return {
    projectId,
    from,
    to,
    terminalTasks: rows.length,
    ...auditMetrics(store, projectId, from, to),
    waiverUsage: {
      used,
      assessedDone,
      unknownDone: done.length - assessedDone,
      rate: assessedDone ? used / assessedDone : null,
    },
    escapedDefects: escapedDefectRate(store, projectId, from, to),
    done: done.length,
    failed: failed.length,
    interventions: {
      total: rows.reduce((n, m) => n + m.interventions, 0),
      perDoneTask: done.length
        ? done.reduce((n, m) => n + m.interventions, 0) / done.length
        : 'unknown',
    },
    totalSeconds: {
      sum: known.reduce((a, b) => a + b, 0),
      median: median(known),
      unknown: rows.length - known.length,
    },
    successRate:
      done.length + failed.length ? done.length / (done.length + failed.length) : 'unknown',
    failedByKind,
  };
}

// --- Knowledge A/B comparison (R7.8, R7.12) ---
export const MIN_AB_SAMPLES = 10;
export interface ABGroup {
  n: number;
  success: Rate;
  interventions: { sum: number; mean: number | 'unknown' };
  seconds: { mean: number | 'unknown'; unknown: number };
  usage: { sum: number; unknown: number };
  /** Tasks in which the same failure kind occurred on two or more attempts. */
  repeatedErrors: number;
}
export interface MemoryAB {
  with: ABGroup;
  without: ABGroup;
  /** 'benefit' only with 10+ tasks per group and the knowledge group's interval wholly above. */
  claim: 'benefit' | 'no_claim';
  insufficientSamples: boolean;
}
function abGroup(store: Store, ids: string[]): ABGroup {
  const metrics = ids
    .map((id) => store.get<TaskMetricsRow>('task_metrics', id))
    .filter((m): m is TaskMetricsRow => !!m);
  const attempts = store.all<Attempt>('attempts');
  const seconds = metrics.map((m) => m.totalSeconds).filter((x): x is number => x !== null);
  let usage = 0,
    usageUnknown = 0,
    repeated = 0;
  for (const m of metrics) {
    const t = store.get<{ units: number }>('tasks', m.id);
    if (t && t.units > 0) usage += t.units;
    else usageUnknown++;
    const kinds = attempts
      .filter((a) => a.taskId === m.id && a.failureKind)
      .map((a) => a.failureKind);
    if (kinds.some((k, i) => kinds.indexOf(k) !== i)) repeated++;
  }
  const done = metrics.filter((m) => m.status === 'DONE').length;
  return {
    n: metrics.length,
    success: rate(done, metrics.length),
    interventions: {
      sum: metrics.reduce((a, m) => a + m.interventions, 0),
      mean: metrics.length
        ? metrics.reduce((a, m) => a + m.interventions, 0) / metrics.length
        : 'unknown',
    },
    seconds: {
      mean: seconds.length ? seconds.reduce((a, b) => a + b, 0) / seconds.length : 'unknown',
      unknown: metrics.length - seconds.length,
    },
    usage: { sum: usage, unknown: usageUnknown },
    repeatedErrors: repeated,
  };
}
/** Callers match benchmark cases and versions. A completed run can contribute to only one arm. */
export function memoryAB(store: Store, groups: { with: string[]; without: string[] }): MemoryAB {
  const withKnowledge = new Set(groups.with);
  const factsOnly = new Set(groups.without);
  for (const id of withKnowledge) {
    if (factsOnly.has(id)) throw new RangeError('A task cannot belong to both knowledge groups');
  }
  const a = abGroup(store, [...withKnowledge]);
  const b = abGroup(store, [...factsOnly]);
  const insufficient = a.n < MIN_AB_SAMPLES || b.n < MIN_AB_SAMPLES;
  // A benefit is claimed only when the whole interval of the knowledge group lies above the other.
  const better = !!a.success.ci && !!b.success.ci && a.success.ci[0] > b.success.ci[1];
  return {
    with: a,
    without: b,
    claim: !insufficient && better ? 'benefit' : 'no_claim',
    insufficientSamples: insufficient,
  };
}

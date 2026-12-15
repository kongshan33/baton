import { setTimeout as delay } from 'node:timers/promises';
import type { DriverFactory } from '../agents/types.js';
import { reviewFamily } from '../domain/review-family.js';
import type {
  InspectionEvidence,
  InspectionPlan,
  InspectionProvider,
  InspectionSelection,
  InspectionTicket,
  Policy,
} from '../domain/types.js';
import {
  claimInspection,
  inspectionWork,
  settleInspection,
  snapshotDigest,
} from '../store/inspections.js';
import type { Store } from '../store/store.js';
import {
  inspectionFreshness,
  inspectionRepository,
  inspectionSnapshot,
  materializeInspection,
  verifyInspectionTree,
} from '../workspace/inspection.js';
import {
  selectionOptions,
  selectionSnapshot,
  selectionFreshness,
  materializeSelection,
} from '../workspace/inspection-selection.js';
import { inspectionCopy } from '../workspace/inspection-copy.js';
import { inspectionAuthors } from './inspection-authors.js';
import {
  planInspectionChecks,
  reconcileInspectionCheck,
  startInspectionCheck,
} from './inspection-checks.js';
import {
  inspectionReviewTurn,
  nativeReviewUnavailable,
  planInspectionReview,
} from './inspection-review.js';

type Work = ReturnType<typeof inspectionWork>[number];
type Check = Awaited<ReturnType<typeof startInspectionCheck>>;
type Active = { done: Promise<void>; result?: Check | null };
type Copy = ReturnType<typeof inspectionCopy>;

/** Rebuild exactly the choices originally confirmed, even if other files have changed. */
export function inspectionInput(plan: InspectionPlan): InspectionSelection {
  const input = { baseBranch: plan.base.branch, sourceBranch: plan.source.branch };
  if (plan.kind === 'commit' && !plan.selection) return input;
  if (plan.kind !== 'selection' || !plan.selection) throw new Error('invalid inspection manifest');
  const { head, entries } = plan.selection;
  return {
    ...input,
    workspace: {
      head,
      entries: entries.map(({ path, version, digest }) => ({ path, version, digest })),
    },
  };
}

function evidence(
  checks: InspectionEvidence['checks'],
  result: Pick<InspectionEvidence, 'review' | 'findings'>,
): InspectionEvidence {
  const { review, findings } = result;
  const limitations = checks
    .filter((c) => c.outcome === 'not_run')
    .map((c) => c.id + ' · ' + c.reason);
  if (review.reason) limitations.push(review.reason);
  const artifactRefs = [...checks, review].flatMap((c) => (c.evidenceRef ? [c.evidenceRef] : []));
  return { checks, review, findings, limitations, artifactRefs };
}

export function createInspectionProvider(
  store: Store,
  directory: string,
  drivers: DriverFactory,
): InspectionProvider {
  return bindWorkflow(store, directory, drivers, planInspectionReview);
}

/** The shared native queue cannot erase inputs per inspection. Exclude it
 * before confirmation and capacity accounting. Keep the driver for reconciliation. */
export function createNativeInspectionProvider(
  store: Store,
  directory: string,
  drivers: DriverFactory,
): InspectionProvider {
  return bindWorkflow(store, directory, drivers, null);
}

/** The controller is the only writer. Async check callbacks publish to memory only.
 * A recovered claim can reconcile existing work, never launch another executor. */
function bindWorkflow(
  store: Store,
  directory: string,
  drivers: DriverFactory,
  selectReviewer: typeof planInspectionReview | null,
): InspectionProvider {
  const active = new Map<string, Active>();
  let stopping = false;

  function plan(projectId: string, selection: InspectionSelection): InspectionPlan {
    const snapshot = selection.workspace
      ? selectionSnapshot(store, projectId, selection)
      : inspectionSnapshot(store, projectId, selection);
    const authors: InspectionPlan['authors'] = selection.workspace
      ? { status: 'unknown', evidenceRef: null, excludedIntegrations: [], excludedFamilies: [] }
      : inspectionAuthors(store, projectId, snapshot);
    const review = selection.workspace
      ? null
      : (selectReviewer?.(store, authors, projectId) ?? null);
    const checks = planInspectionChecks(store, projectId);
    const limitations: string[] = [];
    if (authors.status !== 'verified') limitations.push('无法核验全部改动作者，不能证明审查独立');
    if (selection.workspace) limitations.push('工作区选区仅执行离线检查，不能核验作者或转为修复');
    else if (!selectReviewer) limitations.push(nativeReviewUnavailable);
    else if (!review) limitations.push('没有符合只读认证与作者排除条件的项目审查者');
    else if (!reviewFamily(review.family)) limitations.push('审查模型族未知');
    if (snapshot.files.some((f) => f.binary)) limitations.push('二进制差异未覆盖审查');
    return {
      kind: selection.workspace ? 'selection' : 'commit',
      projectId,
      ...snapshot,
      authors,
      ...checks,
      offline: true,
      policyVersion: store.get<Policy>('policies', projectId)?.version ?? null,
      review,
      limitations,
    };
  }

  function hold(ticket: InspectionTicket) {
    settleInspection(store, { ...ticket, quiescent: false });
  }

  function finish(ticket: InspectionTicket, copy: Copy, result: InspectionEvidence | string) {
    active.delete(ticket.attempt);
    try {
      copy.clean();
    } catch {
      return hold(ticket);
    }
    // Leave a stopped journal across a failed settlement transaction. It is
    // safe to repeat cleanup, but not to replay any work after a crash.
    settleInspection(
      store,
      typeof result === 'string'
        ? { ...ticket, quiescent: true, outcome: 'failed', reason: result }
        : { ...ticket, quiescent: true, outcome: 'reported', evidence: result },
    );
    copy.forget();
  }

  function review(work: Work, copy: Copy, checks: InspectionEvidence['checks'], launch: boolean) {
    const { ticket, record, stopRequested } = work;
    const pinned = record.plan!;
    if (launch) copy.save({ phase: 'review', checks });
    const result = inspectionReviewTurn(
      store,
      drivers,
      ticket,
      pinned,
      copy.source,
      stopRequested ? 'cancel' : launch ? 'launch' : 'poll',
    );
    if (result.state !== 'stopped') return result.state === 'running' ? 'running' : hold(ticket);
    if (!verifyInspectionTree(pinned, copy.source))
      return finish(ticket, copy, 'inspection_tree_changed');
    return finish(ticket, copy, evidence(checks, result));
  }

  function next(work: Work, copy: Copy, checks: InspectionEvidence['checks']) {
    const { ticket, record } = work;
    const pinned = record.plan!;
    const policy = store.get<Policy>('policies', ticket.projectId);
    if (work.stopRequested || work.state !== 'running' || stopping)
      return finish(ticket, copy, 'inspection_interrupted');
    if (
      (policy?.version ?? null) !== pinned.policyVersion ||
      (policy && !policy.actions.includes('launch'))
    )
      return finish(ticket, copy, 'authorization_changed');
    if (!verifyInspectionTree(pinned, copy.source))
      return finish(ticket, copy, 'inspection_tree_changed');
    const index = checks.length;
    if (index === pinned.checks.length) return review(work, copy, checks, true);
    const stage = copy.stage(index, true);
    copy.save({ phase: 'check', checks });
    const running: Active = {
      done: startInspectionCheck(store, directory, pinned, ticket, index, copy.source, stage).then(
        (result) => {
          running.result = result;
        },
        () => {
          running.result = null;
        },
      ),
    };
    active.set(ticket.attempt, running);
  }

  function start(work: Work) {
    const { ticket, record } = work;
    const pinned = record.plan!;
    let copy: Copy;
    try {
      const current = plan(ticket.projectId, inspectionInput(pinned));
      if (snapshotDigest(current) !== ticket.snapshotDigest) throw new Error('approval changed');
      copy = inspectionCopy(store, directory, ticket, true);
    } catch {
      // This call follows our own successful claim and precedes any dispatch.
      settleInspection(store, {
        ...ticket,
        quiescent: true,
        outcome: 'failed',
        reason: 'inspection_preparation_failed',
      });
      return;
    }
    try {
      copy.initialize();
      if (pinned.kind === 'selection') materializeSelection(store, pinned, copy.source);
      else materializeInspection(store, pinned, copy.source);
    } catch {
      return finish(ticket, copy, 'inspection_materialization_failed');
    }
    return next(work, copy, []);
  }

  function resume(work: Work) {
    const { ticket, record, stopRequested } = work;
    const copy = inspectionCopy(store, directory, ticket, false);
    const { phase, checks } = copy.load();
    const index = checks.length;
    if (
      !record.plan ||
      snapshotDigest(record.plan) !== ticket.snapshotDigest ||
      checks.some((c, i) => c.id !== record.plan!.checks[i]?.id)
    )
      return hold(ticket);
    if (phase === 'review') {
      if (index !== record.plan.checks.length) return hold(ticket);
      return review(work, copy, checks, false);
    }
    if (phase === 'check') {
      const stage = copy.stage(index, false);
      const running = active.get(ticket.attempt);
      if (running && running.result === undefined) {
        if (stopRequested && !reconcileInspectionCheck(ticket, index, stage, true)) hold(ticket);
        return;
      }
      const result = running?.result;
      active.delete(ticket.attempt);
      if (!reconcileInspectionCheck(ticket, index, stage, !result?.quiescent || stopRequested))
        return hold(ticket);
      // Only a result from the check launched in this process can continue
      // the sequence. A durable stop receipt by itself has no check verdict.
      if (result?.quiescent && result.check.id === record.plan.checks[index]?.id) {
        if (result.check.reason === 'inspection_tree_changed')
          return finish(ticket, copy, result.check.reason);
        return next(work, copy, [...checks, result.check]);
      }
    }
    return finish(ticket, copy, 'inspection_interrupted');
  }

  function turn(work: Work, fresh = false) {
    try {
      return fresh ? start(work) : resume(work);
    } catch {
      // Lost control data or an uncertain dispatch never releases a holder.
      // Avoid turning a post-commit error into a second receipt.
      if (inspectionWork(store).some((w) => w.ticket.id === work.ticket.id)) hold(work.ticket);
    }
  }

  return {
    selectionOptions: (projectId) => selectionOptions(store, projectId),
    sources(projectId) {
      const { branches, defaultBase } = inspectionRepository(store, projectId);
      return { branches, defaultBase };
    },
    plan,
    freshness(record) {
      if (
        !record.plan ||
        record.clearedAt !== null ||
        record.projectId !== record.plan.projectId ||
        snapshotDigest(record.plan) !== record.snapshotDigest
      )
        return 'unknown';
      return record.plan.kind === 'selection'
        ? selectionFreshness(store, record.plan)
        : inspectionFreshness(store, record.plan);
    },
    advance(draining, admit) {
      stopping = draining;
      if (store.inTransaction) return;
      for (const work of inspectionWork(store)) {
        if (work.state !== 'pending') {
          turn(work);
          continue;
        }
        if (draining) continue;
        const record = claimInspection(store, work.ticket, admit);
        if (record.state === 'running') turn({ ...work, state: 'running', record }, true);
      }
    },
    async drain() {
      // Service close can stop the tick timer without a final advance(true).
      // Signal pending cancellations before awaiting long-running checks.
      stopping = true;
      const owned = inspectionWork(store).filter((w) => w.state !== 'pending');
      for (const work of owned) if (work.stopRequested) turn(work);
      await Promise.all([...active.values()].map((a) => a.done));
      const waiting = new Set(owned.map((w) => w.ticket.id));
      while (waiting.size) {
        const work = inspectionWork(store).filter((w) => waiting.has(w.ticket.id));
        waiting.clear();
        for (const w of work) if (turn(w) === 'running') waiting.add(w.ticket.id);
        if (waiting.size) await delay(100);
      }
    },
  };
}

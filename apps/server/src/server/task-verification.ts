import { contractTestEvidence } from '../domain/contract-test-evidence.js';
import { tr } from '../domain/i18n.js';
import { workspaceAllowed } from '../domain/policy.js';
import type {
  Candidate,
  GateCheckResult,
  InputRequest,
  Pipeline,
  Policy,
  Review,
  Task,
} from '../domain/types.js';
import { readAcceptanceRuns } from '../store/acceptance-runs.js';
import type { Store } from '../store/store.js';
import { reportAcceptance, reportChecks, reportGates } from '../workflow/assurance.js';
import {
  boundRuns,
  completionGate,
  matchesReportReview,
  reportApproval,
  reviewRequirement,
} from '../workflow/report.js';
import { checkLabel } from './task-progress.js';
import type { TaskAuthorizationCheck, TaskVerification } from './types.js';

/** Read the same action and workspace conditions as Core.allowed. Never close a request here. */
export function taskAuthorizationCheck(
  task: Task,
  requests: InputRequest[],
  policy?: Policy,
): TaskAuthorizationCheck | undefined {
  const blocker = requests.find(
    (r) =>
      r.taskId === task.id &&
      r.specVersion === task.specVersion &&
      r.status === 'open' &&
      r.kind === 'blocker' &&
      (r.question === 'Current authorization no longer permits execution' ||
        r.question === 'Execution needs current authorization'),
  );
  if (!blocker) return;
  const workspace = !!policy && workspaceAllowed(policy, task.workspace);
  const launch = !!policy?.actions.includes('launch');
  const deliver = !!policy?.actions.includes('deliver');
  return {
    requestId: blocker.id,
    policyVersion: policy?.version ?? null,
    workspace,
    launch,
    deliver,
    allowed: workspace && launch && deliver,
  };
}

function boundChecks(store: Store, p?: Pipeline, candidate?: Candidate, baseline = false) {
  if (!p) return [];
  const ids = baseline ? p.baselineIds : p.checkIds;
  const runs = boundRuns(store, p, candidate, ids);
  return reportChecks(p, runs).map(({ id, status, sourceRef }, index) => ({
    id,
    sourceRef,
    label: checkLabel(id) ?? tr('第 ' + (index + 1) + ' 项', 'Check ' + (index + 1)),
    status,
    run: runs.find((r) => sourceRef === 'check:' + r.id),
  }));
}

/** Build the journal and the live checklist from a single set of bound receipts. */
export function taskEvidence(
  store: Store,
  task: Task,
  pipeline: Pipeline | undefined,
  allCandidates: (Candidate & { purgedAt?: number | null })[],
  allReviews: Review[],
  receipts: GateCheckResult[],
) {
  const p =
    pipeline?.id === task.id &&
    pipeline.specVersion === task.specVersion &&
    pipeline.inputSeq === task.inputSeq
      ? {
          ...pipeline,
          checks: pipeline.checks ?? [],
          checkIds: pipeline.checkIds ?? [],
          baselineIds: pipeline.baselineIds ?? [],
        }
      : undefined;
  const candidates = allCandidates.filter(
    (c) =>
      c.taskId === task.id &&
      c.projectId === task.projectId &&
      c.kind !== 'replay' &&
      !c.mergeEntryId &&
      !c.purgedAt &&
      c.specVersion === task.specVersion &&
      (c.inputSeq == null || c.inputSeq === task.inputSeq) &&
      (c.policyVersion == null || c.policyVersion === p?.policyVersion),
  );
  const gate = task.status === 'DONE' ? completionGate(store, task.id) : undefined;
  const candidate = candidates.find(
    (c) =>
      c.id === p?.candidateId &&
      c.purpose !== 'baseline' &&
      (task.status !== 'DONE' ||
        (gate?.candidateId === c.id &&
          gate.specVersion === task.specVersion &&
          gate.inputSeq === task.inputSeq &&
          (gate.tree == null || gate.tree === c.tree) &&
          (gate.base == null || gate.base === c.base))),
  );
  const base = candidates.find((c) => c.id === p?.baselineCandidateId && c.purpose === 'baseline');
  const reviews = allReviews.filter(
    (r) =>
      r.taskId === task.id &&
      r.specVersion === task.specVersion &&
      r.inputSeq === task.inputSeq &&
      r.policyVersion === p?.policyVersion &&
      candidates.some((c) => c.id === r.candidateId && c.purpose !== 'baseline') &&
      !r.placeholder &&
      !r.purgedAt &&
      !r.ineligibleAt,
  );
  const { required, high } = reviewRequirement(
    store,
    task,
    p,
    candidate,
    candidate && gate?.riskTier,
  );
  const bound =
    p && candidate
      ? [...new Set([p.firstReviewId, p.reviewId])].flatMap((id) => {
          if (!id || (gate?.reviewIds && !gate.reviewIds.includes(id))) return [];
          const r = reviews.find((r) => r.id === id);
          return matchesReportReview(r, id, task, p.policyVersion, candidate.id) &&
            Array.isArray(r.output?.acceptance_results)
            ? [r]
            : [];
        })
      : [];
  const actual = bound.flatMap((r) => r.independenceLevel ?? []);
  const review = bound.find((r) => r.id === p?.reviewId);
  const gates = receipts.filter(
    (r) =>
      candidate &&
      !r.invalidatedAt &&
      r.taskId === task.id &&
      r.candidateId === candidate.id &&
      r.candidateTreeHash === candidate.tree &&
      r.specVersion === task.specVersion &&
      r.checkSetVersion === (p?.checkSetVersion ?? 0) &&
      (!candidate.risk || candidate.risk.policyHash === r.policyHash),
  );
  const checks = boundChecks(store, p, candidate);
  const baseline = boundChecks(store, p, base, true);
  const summaries = p && candidate ? reportGates(candidate, p, checks, gates) : [];
  const currentRefs = new Set(summaries.flatMap((s) => s.rules.map((r) => r.sourceRef)));
  const runs = checks.flatMap(({ run }) => (run ? [run] : []));
  const tests = contractTestEvidence(
    task,
    candidate,
    p?.checkSetVersion ?? 0,
    gates,
    runs.map((r) => r.id),
    base && candidate && task.acceptanceItems?.some((a) => a.verify.kind === 'acceptance_test')
      ? readAcceptanceRuns(store, p)
      : undefined,
  );
  const approvals = candidate ? reportApproval(store, task, candidate.id, p?.policyVersion) : [];
  const { acceptance } = reportAcceptance(
    store,
    task,
    candidate,
    p,
    runs,
    review,
    gates,
    tests,
    approvals,
  );
  const displayCheck = ({ label, status }: TaskVerification['checks'][number]) => ({
    label,
    status,
  });
  const verification: TaskVerification = {
    candidateId: candidate?.id ?? null,
    specVersion: task.specVersion,
    gates: summaries.map(({ gateLevel, status }) => ({ gateLevel, status })),
    review: {
      required,
      actual: actual.length ? actual : null,
      expected: high ? 2 : 1,
      reports: bound.map((r) => ({
        id: r.id,
        independent: r.independent,
        level: r.independenceLevel ?? null,
        verdict: r.output!.verdict,
      })),
    },
    checks: checks.map(displayCheck),
    baseline: baseline.map(displayCheck),
    acceptance: acceptance.map(({ id, basis }) => {
      if (basis !== 'unknown') return { id, basis, status: 'pass' };
      const verify = task.acceptanceItems?.find((ac) => ac.id === id)?.verify;
      if (
        (!verify || verify.kind === 'review') &&
        review?.output?.acceptance_results.some((a) => a.id === id && a.status === 'fail')
      )
        return { id, basis: 'review', status: 'fail' };
      if (
        verify?.kind === 'command' &&
        checks.some(
          ({ run, status }, i) =>
            status === 'fail' &&
            (run?.itemKey === verify.checkId ||
              run?.id === verify.checkId ||
              p?.checks[i].id === verify.checkId),
        )
      )
        return { id, basis: 'execution', status: 'fail' };
      return { id, basis, status: 'unknown' };
    }),
  };
  return {
    verification,
    visibleGates: gates.filter((g) => currentRefs.has('gate_check:' + g.id)),
    p,
    candidate,
    candidates,
    base,
    reviews,
    gates,
    checks,
    baseline,
    approvals,
  };
}

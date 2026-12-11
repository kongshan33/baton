import { acceptancePairs } from './acceptance-pair.js';
import type { AcceptancePair, Candidate, CheckRun, GateCheckResult, Task } from './types.js';

export interface ContractTestEvidence {
  condition: `v08_acceptance:${string}` | `v08_blind:${string}`;
  label: string;
  evidence?: GateCheckResult;
  pair?: AcceptancePair;
  missing: string;
}

/** Both the pre-review checkpoint and the final transaction require the same bound receipts. */
export function contractTestEvidence(
  task: Pick<Task, 'id' | 'specVersion' | 'acceptanceItems' | 'blindChecks'>,
  candidate: Pick<Candidate, 'id' | 'tree'> | undefined,
  checkSetVersion: number,
  results: readonly GateCheckResult[],
  checkRunIds: readonly string[],
  runs?: ReadonlyMap<string, CheckRun>,
): ContractTestEvidence[] {
  if (
    !task.blindChecks?.length &&
    !task.acceptanceItems?.some((ac) => ac.verify.kind === 'acceptance_test')
  )
    return [];
  const current = results.filter(
    (r) =>
      r.taskId === task.id &&
      r.candidateId === candidate?.id &&
      r.candidateTreeHash === candidate.tree &&
      r.specVersion === task.specVersion &&
      r.checkSetVersion === checkSetVersion &&
      r.gateLevel === 'GATE_3_SANDBOX_TEST' &&
      !r.invalidatedAt,
  );
  const checkRefs = new Set(checkRunIds.map((id) => `check:${id}`));
  const required: ContractTestEvidence[] = [];
  for (const ac of task.acceptanceItems ?? []) {
    if (ac.verify.kind !== 'acceptance_test') continue;
    const tag = ac.verify.testTag;
    const expected = ac.verify.expectation === 'preserve' ? 'baseline_green' : 'fail_to_pass';
    let reason = 'missing_acceptance_test';
    let pair: AcceptancePair | undefined;
    let evidence: GateCheckResult | undefined;
    for (const r of current) {
      if (
        !r.ruleId.startsWith('gate3.check:') ||
        r.status !== 'PASS' ||
        !checkRefs.has(r.evidenceRef)
      )
        continue;
      if (!r.passedTestTags?.includes(tag)) continue;
      reason = 'baseline_assertion_missing';
      for (const stored of r.acceptancePairs ?? []) {
        if (
          stored.acId !== ac.id ||
          stored.tag !== tag ||
          r.evidenceRef !== 'check:' + stored.candidateRunId
        )
          continue;
        const c = runs?.get(stored.candidateRunId),
          b = runs?.get(stored.baseRunId);
        if (!c || c.candidateId !== candidate?.id || !b || b.candidateId === c.candidateId) {
          reason = 'pair_receipt_unavailable';
          continue;
        }
        const actual = acceptancePairs([ac], b, c).find(
          (x) =>
            x.title === stored.title &&
            x.outcome === stored.outcome &&
            x.oracleHash === stored.oracleHash &&
            x.environmentHash === stored.environmentHash,
        );
        if (!actual) {
          reason = 'pair_receipt_mismatch';
          continue;
        }
        if (actual.outcome === expected) {
          pair = actual;
          evidence = r;
          break;
        }
        reason = actual.outcome;
      }
      if (evidence) break;
    }
    const label = ac.id + ' (' + tag + ')';
    required.push({
      condition: `v08_acceptance:${ac.id}`,
      label,
      evidence,
      pair,
      missing:
        reason === 'missing_acceptance_test'
          ? reason + ':' + tag
          : 'acceptance_pair:' + label + ':' + reason,
    });
  }
  for (const ref of task.blindChecks ?? []) {
    const latest = current.findLast(
      (r) => r.ruleId === `gate3.blind:${ref.id}` && r.blindContentHash === ref.contentHash,
    );
    required.push({
      condition: `v08_blind:${ref.id}`,
      label: ref.id,
      evidence: latest?.status === 'PASS' ? latest : undefined,
      missing: 'missing_blind_pass',
    });
  }
  return required;
}

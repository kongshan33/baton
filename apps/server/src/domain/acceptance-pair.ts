import { hasTestTag } from './acceptance.js';
import type { AcceptanceItem, AcceptancePair, CheckRun } from './types.js';

export function acceptancePairs(
  items: readonly AcceptanceItem[],
  base: CheckRun | undefined,
  candidate: CheckRun,
): AcceptancePair[] {
  const observations = candidate.acceptanceObservation;
  if (
    !base ||
    !observations ||
    !candidate.passed ||
    candidate.error ||
    candidate.ineligibleAt ||
    candidate.purgedAt ||
    base.ineligibleAt ||
    base.purgedAt ||
    base.taskId !== candidate.taskId ||
    base.itemKey !== candidate.itemKey ||
    base.definitionHash !== candidate.definitionHash ||
    base.checkSetVersion !== candidate.checkSetVersion
  )
    return [];
  const pairs: AcceptancePair[] = [];
  for (const { id, verify } of items) {
    if (verify.kind !== 'acceptance_test') continue;
    for (const t of observations.tests) {
      if (t.outcome !== 'pass' || !hasTestTag(t.leafName ?? t.title, verify.testTag)) continue;
      const b = base.acceptanceObservation;
      const result =
        !base.error && !base.failureClass && b?.tests.find((test) => test.title === t.title);
      const outcome =
        !b || !result
          ? 'baseline_assertion_missing'
          : !b.oracleHash || b.oracleHash !== observations.oracleHash
            ? 'oracle_changed'
            : b.environmentHash !== observations.environmentHash
              ? 'environment_changed'
              : result.outcome === 'pass'
                ? 'baseline_green'
                : base.exitCode !== null && base.exitCode > 0
                  ? 'fail_to_pass'
                  : 'baseline_assertion_missing';
      pairs.push({
        acId: id,
        tag: verify.testTag,
        title: t.title,
        baseRunId: base.id,
        candidateRunId: candidate.id,
        oracleHash: observations.oracleHash ?? '',
        environmentHash: observations.environmentHash,
        outcome,
      });
    }
  }
  return pairs;
}

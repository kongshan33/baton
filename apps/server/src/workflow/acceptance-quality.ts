import { hash } from '../domain/hash.js';
import type { AcceptanceQuality, CheckRun, LineMutation } from '../domain/types.js';
import { changedLineMutants } from '../gate/changed-line-mutants.js';

type Probe = (original: CheckRun, seed: string, mutation?: LineMutation) => CheckRun | undefined;

function observation(run: CheckRun, includeTitles = true) {
  return JSON.stringify([
    run.exitCode,
    run.passed,
    run.extraction?.ids.slice().sort() ?? [],
    includeTitles
      ? (run.acceptanceObservation?.tests.map((t) => [t.title, t.outcome]).sort() ?? [])
      : [],
  ]);
}
function finished(run?: CheckRun): run is CheckRun {
  return (
    !!run &&
    !run.error &&
    !run.failureClass &&
    !run.purgedAt &&
    !run.ineligibleAt &&
    run.exitCode !== null &&
    (run.cleanup as { quiescent?: boolean })?.quiescent === true
  );
}

export function assessAcceptanceQuality(
  base: CheckRun[],
  candidate: CheckRun[],
  diff: string,
  seed: string,
  probe: Probe,
  checkFailures = false,
) {
  const { mutants, changedSourceLines } = changedLineMutants(diff);
  const quality: AcceptanceQuality = {
    checkIds: candidate.map((c) => c.id),
    seed,
    repeats: [],
    changedSourceLines,
    mutants: [],
  };
  const result = (status: 'PASS' | 'FAIL' | 'ERROR', summary: string) => ({
    status,
    summary,
    acceptanceQuality: quality,
  });
  if (!candidate.length || base.length !== candidate.length)
    return result('ERROR', 'missing baseline or candidate for stability replay');
  // Run independent check definitions in a different order from the first pass. Single-command
  // suites receive the seed as well, and may implement their own case shuffling.
  for (const runs of [base, candidate]) {
    const order = runs
      .slice()
      .sort((a, b) => hash(seed + a.definitionHash).localeCompare(hash(seed + b.definitionHash)));
    if (order.length > 1 && order.every((v, i) => v === runs[i])) order.reverse();
    for (const original of order) {
      const sample = probe(original, seed);
      const outcome =
        !finished(sample) || !finished(original)
          ? 'unavailable'
          : observation(sample, !!original.acceptanceObservation) === observation(original)
            ? 'stable'
            : 'inconsistent';
      const firstOrder = original.acceptanceObservation?.tests.map((t) => t.title),
        secondOrder = sample?.acceptanceObservation?.tests.map((t) => t.title);
      quality.repeats.push({
        replayId: sample?.id,
        observedOrder:
          firstOrder &&
          secondOrder &&
          firstOrder.length > 1 &&
          secondOrder.length === firstOrder.length
            ? JSON.stringify(firstOrder) === JSON.stringify(secondOrder)
              ? 'same'
              : 'changed'
            : 'unreported',
        originalId: original.id,
        outcome,
        digest: hash(sample ? observation(sample) : 'unavailable'),
      });
      if (outcome !== 'stable')
        return result(
          'ERROR',
          outcome === 'inconsistent'
            ? 'flaky: repeated check disagreed (' + original.id + ')'
            : 'stability replay unavailable (' + original.id + ')',
        );
    }
  }
  // A consistently failing ordinary check follows the existing triage path.
  if (checkFailures) return result('PASS', 'repeat stable; ordinary check has a nonzero exit');
  if (changedSourceLines > 0 && !mutants.length)
    return result('ERROR', 'no supported mutant for the changed source lines');
  if (mutants.length > 24)
    return result(
      'ERROR',
      'mutation budget exceeded; split the change (' + mutants.length + ' mutants)',
    );
  for (const mutation of mutants) {
    let outcome: 'survived' | 'inconclusive' | 'killed' = 'survived',
      checkId: string | undefined,
      digest: string | undefined;
    for (const original of candidate) {
      const sample = probe(original, seed, mutation);
      if (!finished(sample)) {
        outcome = 'inconclusive';
        continue;
      }
      const killed =
        sample.exitCode !== 0 &&
        sample.acceptanceObservation?.tests.some(
          (t) =>
            t.outcome === 'assertion_fail' &&
            original.acceptanceObservation?.tests.some(
              (before) => before.title === t.title && before.outcome === 'pass',
            ),
        );
      if (killed) {
        outcome = 'killed';
        checkId = original.id;
        digest = hash(observation(sample));
        break;
      }
      if (sample.exitCode !== 0) outcome = 'inconclusive';
    }
    quality.mutants.push({ ...mutation, outcome, checkId, digest });
  }
  const missed = quality.mutants.find((m) => m.outcome !== 'killed');
  if (missed)
    return result(
      missed.outcome === 'survived' ? 'FAIL' : 'ERROR',
      `mutation ${missed.outcome}: ${missed.file}:${missed.line}`,
    );
  return result(
    'PASS',
    `stable replays; ${mutants.length} changed-line mutants killed / ${mutants.length} generated; ${changedSourceLines} changed source lines inspected`,
  );
}

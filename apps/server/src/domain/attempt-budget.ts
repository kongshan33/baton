import type { Attempt, Pipeline, Task } from './types.js';
import { MAX_DEVELOPER_ATTEMPT_MS } from './types.js';

// Only previously unstarted chat proposals and their splits inherit the new default.
export function splitBudget(t: Task) {
  return (
    t.separateAttemptBudget ??
    (t.status === 'DRAFT' &&
      !t.spentMs &&
      t.developerAttemptMs === MAX_DEVELOPER_ATTEMPT_MS &&
      t.maxAttempts === 6 &&
      !t.linkedRepair)
  );
}

export function attemptBudget(t: Task, attempts: Attempt[], p?: Pipeline) {
  const separate = splitBudget(t);
  let used = 0,
    infrastructure = 0,
    reservedUsed = false;
  for (const a of attempts) {
    if (a.taskId !== t.id) continue;
    if (
      separate &&
      a.status === 'stopped' &&
      (a.infrastructureCharge === 'timeout' || a.infrastructureCharge === 'infra')
    )
      infrastructure++;
    else if (separate && a.postRepairReserve && a.phase === 'REVIEW' && !reservedUsed)
      reservedUsed = true;
    else used++;
  }
  const remaining = Math.max(0, t.maxAttempts - used);
  const reserved = separate && !reservedUsed;
  const useReserve =
    !remaining &&
    reserved &&
    t.repairRounds > 0 &&
    t.phase === 'REVIEW' &&
    p?.stage === 'review' &&
    !!p.candidateId &&
    p.id === t.id &&
    p.specVersion === t.specVersion &&
    p.inputSeq === t.inputSeq;
  return {
    infraRetries: p?.maxInfraRetries ?? 1,
    limit: t.maxAttempts,
    used,
    remaining,
    separate,
    infrastructure,
    reserved,
    useReserve,
    exhausted: !remaining && !useReserve,
  };
}

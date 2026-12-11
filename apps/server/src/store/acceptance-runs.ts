import type { Candidate, CheckRun, Pipeline } from '../domain/types.js';
import type { Store } from './store.js';

export function readAcceptanceRuns(store: Store, p?: Pipeline) {
  const byId = new Map<string, CheckRun>();
  if (!p?.baselineCandidateId || !p.candidateId) return byId;
  const base = store.get<Candidate & { purgedAt?: number }>('candidates', p.baselineCandidateId);
  const candidate = store.get<Candidate>('candidates', p.candidateId);
  if (
    !base ||
    base.purgedAt ||
    !candidate ||
    base.purpose !== 'baseline' ||
    base.base !== candidate.base ||
    base.taskId !== p.id ||
    base.specVersion !== p.specVersion
  )
    return byId;
  const baseIds =
    p.acceptanceReplay?.candidateId === candidate.id &&
    p.acceptanceReplay.specVersion === p.specVersion
      ? p.acceptanceReplay.checkRunIds
      : p.baselineIds;
  for (const [candidateId, ids] of [
    [base.id, baseIds],
    [candidate.id, p.checkIds],
  ] as const) {
    for (const id of ids) {
      const run = store.get<CheckRun>('checks', id);
      if (
        run?.candidateId === candidateId &&
        run.taskId === p.id &&
        !run.purgedAt &&
        !run.ineligibleAt
      )
        byId.set(id, run);
    }
  }
  return byId;
}

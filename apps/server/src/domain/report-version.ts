import { hash } from './hash.js';
import type { ReportLocator, TodayViewKey } from './types.js';

type Result = Pick<ReportLocator, 'projectId' | 'taskId' | 'candidateId' | 'specVersion'>;

/** A withdrawal makes the same candidate actionable again, even after a previous save. */
export function resultVersion(result: Result, lastWithdrawnEntryId: string | null): string {
  const { projectId, taskId, candidateId, specVersion } = result;
  return hash(
    JSON.stringify([
      'result-v1',
      projectId,
      taskId,
      candidateId,
      specVersion,
      lastWithdrawnEntryId,
    ]),
  );
}

export function candidateViewKey(result: ReportLocator): TodayViewKey | null {
  if (!result.candidateId) return null;
  return {
    projectId: result.projectId,
    taskId: result.taskId,
    kind: 'candidate',
    objectId: result.candidateId,
    version: result.resultVersion,
  };
}

export function sameReport(a: ReportLocator, b: ReportLocator): boolean {
  return (
    a.projectId === b.projectId &&
    a.taskId === b.taskId &&
    a.candidateId === b.candidateId &&
    a.specVersion === b.specVersion &&
    a.resultVersion === b.resultVersion &&
    a.reportVersion === b.reportVersion
  );
}

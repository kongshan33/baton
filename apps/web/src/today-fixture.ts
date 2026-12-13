import type { TodayProjection } from './types';
import { buildConsolePageUrl } from './navigate';

// Synthetic Web reply following the r3.1 wire shape.
export function todayFixture(projectId = 'p'): TodayProjection {
  const locator = {
    projectId,
    taskId: 'done',
    candidateId: 'c1',
    specVersion: 2,
    resultVersion: 'a'.repeat(64),
    reportVersion: 'b'.repeat(64),
  };
  return {
    projectId,
    snapshotId: 'snapshot-' + projectId,
    counts: {
      decisions: 0,
      decisionCards: 0,
      acceptance: 1,
      inspections: 0,
      processing: 0,
      drafts: 0,
      saved: 0,
    },
    sections: {
      decisions: { items: [], nextCursor: null },
      acceptance: {
        items: [
          {
            projectId,
            key: 'candidate-' + projectId,
            kind: 'candidate',
            taskId: locator.taskId,
            title: '候选版本 ' + projectId,
            summary: '待核对的修改',
            updatedAt: 10,
            invalidReason: null,
            path: buildConsolePageUrl({ kind: 'report', taskId: locator.taskId, locator }, '', '/'),
            locator,
            view: {
              key: {
                projectId,
                taskId: locator.taskId,
                kind: 'candidate',
                objectId: 'c1',
                version: locator.resultVersion,
              },
              revision: 0,
              allowed: ['save'],
              laterAt: null,
              savedAt: null,
              readAt: null,
            },
          },
        ],
        nextCursor: null,
      },
      processing: { items: [], nextCursor: null },
      drafts: { items: [], nextCursor: null },
      saved: { items: [], nextCursor: null },
    },
  };
}

import type { ReportActions, ReportDecisionView, ReportLocator } from './types';

// Synthetic web fixture. Keep the flattened authorization fields separate from the locator.
export function reportFixture(
  fields: Partial<ReportLocator> = {},
  overrides: Partial<Omit<ReportDecisionView, 'locator'>> = {},
): ReportActions & { decision: ReportDecisionView } {
  const locator = {
    taskId: 't-101',
    projectId: 'p',
    candidateId: 'c-81b2',
    specVersion: 1,
    resultVersion: 'result-1',
    reportVersion: 'r1',
    ...fields,
  };
  return {
    reportVersion: locator.reportVersion,
    specVersion: locator.specVersion,
    candidateId: locator.candidateId,
    canEnqueue: true,
    enqueueDisabledReason: null,
    canRework: true,
    reworkDisabledReason: null,
    decision: {
      locator,
      view: null,
      review: {
        required: 'L3',
        actual: ['L3'],
        missingEvidence: [],
        waivers: [],
        deviations: [],
        baseline: 'passed',
        evidenceRefs: ['review-1'],
      },
      destination: {
        targetRef: 'refs/heads/main',
        targetHead: 'a'.repeat(40),
        pushAfterMerge: true,
        remote: 'origin',
        text: '合并到 main，成功后推送到 origin。',
      },
      disposition: { accepted: null, enqueued: null, returned: null, delivery: null },
      ...overrides,
    },
  };
}

// Synthetic fixed-commit examples. Production must resolve both refs and reprove authors.
import type { InspectionPlan, LinkedRepairInput } from '../../src/domain/types.js';
import { snapshotDigest } from '../../src/store/inspections.js';
import { fixedPlan } from './inspection.js';

export const repairPlan: InspectionPlan = structuredClone(fixedPlan);
export const unverifiedPlan: InspectionPlan = {
  ...structuredClone(fixedPlan),
  authors: { status: 'unknown', evidenceRef: null, excludedIntegrations: [], excludedFamilies: [] },
};
export const directFailure: LinkedRepairInput = {
  projectId: repairPlan.projectId,
  sourceInspectionId: 'inspection:fixed-example',
  snapshotDigest: snapshotDigest(repairPlan),
  version: 1,
  reportVersion: null,
  inputId: 'repair-1',
  goal: 'Correct negative addition',
  failure: 'add(-1, 2) returned 3 instead of 1',
  additionalPaths: ['tests/test_calc.py'],
  acceptance: ['add(-1, 2) returns 1'],
};
export const reportedFailure: LinkedRepairInput = {
  projectId: directFailure.projectId,
  sourceInspectionId: directFailure.sourceInspectionId,
  snapshotDigest: directFailure.snapshotDigest,
  version: 4,
  reportVersion: 'example-report-version',
  inputId: 'repair-2',
  goal: directFailure.goal,
  additionalPaths: [],
  acceptance: [...directFailure.acceptance],
};

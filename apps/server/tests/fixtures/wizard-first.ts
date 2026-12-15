// Synthetic R42 projections for B7/C7/D7. No trial, role or execution evidence.
import type { WizardCheckpoint, WizardPreparation } from '../../src/domain/types.js';
import type { WizardFirstCommand, WizardFirstView } from '../../src/server/types.js';
import { draftExamples } from './draft-handoff.js';
import { fixedPlan } from './inspection.js';

const projectId = 'p';
const base = {
  version: 1,
  projectId,
  inputId: 'first-1',
  revision: 1,
  goal: 'Check addition',
} as const;
const editing: WizardCheckpoint = {
  ...base,
  intent: 'inspect',
  state: 'editing',
  destination: null,
};
const preparation: WizardPreparation = {
  projectId,
  intent: 'inspect',
  digest: 'd'.repeat(64),
  branch: 'main',
  revision: fixedPlan.base.commit,
  checkSetVersion: 1,
  openProposalId: null,
  requirements: [
    {
      kind: 'checks',
      state: 'ready',
      code: 'confirmed',
      text: '已确认离线检查',
      requiredFor: ['inspect'],
    },
    {
      kind: 'developer',
      state: 'unavailable',
      code: 'no_developer',
      text: '检查无需开发角色',
      requiredFor: [],
    },
    { kind: 'knowledge', state: 'skipped', code: 'optional', text: '稍后导入', requiredFor: [] },
  ],
};
const fill: WizardFirstView = {
  version: 1,
  projectId,
  saved: { status: 'saved', checkpoint: editing },
  preparation,
  handoff: null,
  canFill: true,
  canChooseChanges: false,
  canInspect: false,
  canStart: false,
};
const inspection: WizardCheckpoint = {
  ...base,
  revision: 3,
  state: 'handed_off',
  intent: 'inspect',
  destination: { kind: 'inspection', inspectionId: 'inspection:first-1' },
};
const draft: WizardCheckpoint = {
  ...base,
  revision: 2,
  state: 'handed_off',
  intent: 'complete',
  destination: { kind: 'draft', taskId: draftExamples.success.taskId },
};
const save: WizardFirstCommand = {
  projectId,
  action: 'save',
  input: { goal: editing.goal, intent: editing.intent },
  expectedRevision: 0,
  idempotencyKey: 'save-1',
};

export const firstExamples = {
  save,
  skip: {
    ...save,
    action: 'skip',
    expectedRevision: 1,
    idempotencyKey: 'skip-1',
  } satisfies WizardFirstCommand,
  resume: {
    projectId,
    action: 'continue',
    expectedRevision: 1,
    preparationDigest: preparation.digest,
    idempotencyKey: 'go-1',
  } satisfies WizardFirstCommand,
  stale: { status: 409, code: 'wizard_first_changed' },
  legacy: { projectId, step: 'agents', completed: ['setup:skip'], decision: null, kinds: null },
  fill,
  inspect: {
    ...fill,
    saved: { status: 'saved', checkpoint: inspection },
    canFill: false,
    canChooseChanges: true,
    canInspect: true,
  } satisfies WizardFirstView,
  complete: {
    ...fill,
    saved: { status: 'saved', checkpoint: draft },
    preparation: {
      ...preparation,
      intent: 'complete',
      digest: 'e'.repeat(64),
      requirements: [
        {
          kind: 'checks',
          state: 'ready',
          code: 'confirmed',
          text: '已确认检查',
          requiredFor: ['start'],
        },
      ],
    },
    handoff: draftExamples.success.handoff,
    canFill: false,
    canStart: true,
  } satisfies WizardFirstView,
  repair: {
    ...fill,
    saved: {
      status: 'saved',
      checkpoint: {
        ...base,
        intent: 'repair',
        state: 'handed_off',
        revision: 2,
        destination: { kind: 'changes' },
      },
    },
    preparation: {
      ...preparation,
      intent: 'repair',
      digest: 'f'.repeat(64),
      requirements: [
        {
          kind: 'authors',
          state: 'unavailable',
          code: 'unverified',
          text: '原作者未知，仅可检查',
          requiredFor: ['start'],
        },
      ],
    },
    canFill: false,
    canChooseChanges: true,
  } satisfies WizardFirstView,
};

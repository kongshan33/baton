import type {
  DraftStartFacts,
  Task,
  WizardCheckpointRead,
  WizardPreparation,
} from '../domain/types.js';
import { requireDraftReadiness, type DraftAvailability } from './draft-handoff.js';
import type { DraftHandoff, InspectionSources, InspectionView, WizardFirstView } from './types.js';

export interface FirstGoalFacts {
  projectId: string;
  saved: WizardCheckpointRead;
  preparation: WizardPreparation | null;
  sources?: InspectionSources;
  inspection?: InspectionView;
  draft?: {
    task: Pick<Task, 'id' | 'projectId' | 'status' | 'linkedRepair'>;
    handoff: DraftHandoff;
    facts: DraftStartFacts;
    availability: DraftAvailability;
    repairReason?: string | null;
  };
}

/**
 * Render current owner-scoped facts only. The caller must re-read the destination under
 * the same Web session. Neither this view nor a checkpoint can authorize a command.
 */
export function wizardFirstView(facts: FirstGoalFacts): WizardFirstView {
  const { projectId, saved, preparation, sources, inspection, draft } = facts;
  const goal = saved.checkpoint;
  const result: WizardFirstView = {
    version: 1,
    projectId,
    saved,
    preparation: null,
    canFill: saved.status !== 'unsupported' && !goal?.destination,
    canChooseChanges: false,
    canInspect: false,
    canStart: false,
    handoff: null,
  };
  if (!goal) return result;
  if (goal.projectId !== projectId)
    return { ...result, canFill: false, saved: { status: 'unsupported', checkpoint: null } };
  const { intent, destination } = goal;
  const current =
    preparation?.projectId === projectId && preparation.intent === intent ? preparation : null;
  result.preparation = current;
  if (!destination) return result;
  const ready = (path: 'inspect' | 'start') =>
    !!current &&
    current.checkSetVersion !== null &&
    current.openProposalId === null &&
    !current.requirements.some((row) => row.requiredFor.includes(path) && row.state !== 'ready');

  if (destination.kind !== 'draft') {
    result.canChooseChanges =
      intent !== 'complete' && sources?.projectId === projectId && sources.available;
    result.canInspect =
      result.canChooseChanges &&
      destination.kind === 'inspection' &&
      !!inspection &&
      inspection.projectId === projectId &&
      inspection.inspectionId === destination.inspectionId &&
      inspection.state === 'awaiting_confirmation' &&
      inspection.freshness === 'current' &&
      inspection.readOnly === true &&
      inspection.canStart === true &&
      inspection.plan?.projectId === projectId &&
      inspection.plan.offline === true &&
      inspection.plan.checkSetVersion === current?.checkSetVersion &&
      ready('inspect');
    return result;
  }
  if (!draft || intent === 'inspect') return result;
  const { task, handoff, facts: start, availability, repairReason } = draft;
  if (
    task.projectId !== projectId ||
    task.id !== destination.taskId ||
    handoff.projectId !== projectId ||
    handoff.taskId !== task.id ||
    handoff.state !== task.status ||
    (intent === 'repair') !== !!task.linkedRepair
  )
    return result;
  result.handoff = handoff;
  if (
    !current ||
    !ready('start') ||
    task.status !== 'DRAFT' ||
    start.intent !== intent ||
    start.projectId !== projectId ||
    !start.active ||
    !start.repoAvailable ||
    !start.targetRef ||
    !start.targetHead ||
    start.targetRef !== current.branch ||
    start.targetHead !== current.revision ||
    start.checkSetVersion !== current.checkSetVersion ||
    start.openProposalId !== null ||
    (task.linkedRepair &&
      (repairReason !== null ||
        task.linkedRepair.base.branch !== start.targetRef ||
        task.linkedRepair.base.commit !== start.targetHead))
  )
    return result;
  try {
    requireDraftReadiness(availability, 'confirm');
    result.canStart = true;
  } catch {
    // Missing, stale or incomplete preflight still leaves the original draft reachable.
  }
  return result;
}

import { ApiError } from '../api';
import { isInspectionId, type ConsolePage } from '../navigate';
import type {
  IdentityView,
  WizardFirstBinding,
  WizardFirstView,
  WizardPreparation,
} from '../types';
import { request } from './resolveRequest';
import { digest, objectId } from './inspectionScope';

export function localWizardOwner(user: IdentityView, projectId?: string) {
  return (
    user.role === 'owner' &&
    user.identity === 'user' &&
    user.via === 'command_center' &&
    user.channelClass === 'local' &&
    (user.projects.includes('*') || (!!projectId && user.projects.includes(projectId)))
  );
}

export function denied(error: unknown) {
  return error instanceof ApiError && (error.status === 401 || error.status === 403);
}

export function unknownWizard(error: unknown) {
  return (
    error instanceof ApiError &&
    error.status === 404 &&
    (error.message === 'unknown operation' || error.details.code === 'unknown_method')
  );
}

const id = (value: string) =>
  typeof value === 'string' &&
  !!value &&
  value.trim() === value &&
  !value.startsWith('inspection:');
function validPreparation(value: WizardPreparation) {
  return (
    typeof value.digest === 'string' &&
    digest.test(value.digest) &&
    Array.isArray(value.requirements) &&
    value.requirements.every(
      (row) =>
        row &&
        typeof row.text === 'string' &&
        typeof row.code === 'string' &&
        Array.isArray(row.requiredFor) &&
        row.requiredFor.every((path) => path === 'start' || path === 'inspect'),
    ) &&
    (value.branch === null || id(value.branch)) &&
    (value.revision === null || objectId.test(value.revision)) &&
    (value.checkSetVersion === null ||
      (Number.isSafeInteger(value.checkSetVersion) && value.checkSetVersion > 0)) &&
    (value.openProposalId === null || id(value.openProposalId))
  );
}

function valid(view: WizardFirstView, projectId: string) {
  if (
    view?.version !== 1 ||
    view.projectId !== projectId ||
    !view.saved ||
    ![view.canFill, view.canChooseChanges, view.canInspect, view.canStart].every(
      (v) => typeof v === 'boolean',
    )
  )
    return false;
  const { saved, preparation } = view;
  if (saved.status !== 'saved')
    return (
      (saved.status === 'empty' || saved.status === 'unsupported') &&
      saved.checkpoint === null &&
      preparation === null &&
      view.handoff === null
    );
  const cp = saved.checkpoint;
  if (
    !cp ||
    cp.projectId !== projectId ||
    cp.version !== 1 ||
    !id(cp.inputId) ||
    !Number.isSafeInteger(cp.revision) ||
    cp.revision < 1 ||
    !['complete', 'inspect', 'repair'].includes(cp.intent) ||
    typeof cp.goal !== 'string' ||
    cp.goal.length > 8192 ||
    (preparation !== null &&
      (!preparation ||
        preparation.projectId !== projectId ||
        preparation.intent !== cp.intent ||
        !validPreparation(preparation)))
  )
    return false;
  if (cp.state !== 'handed_off')
    return ['editing', 'skipped'].includes(cp.state) && cp.destination === null && !view.handoff;
  const dest = cp.destination;
  if (!dest || view.canFill) return false;
  if (dest.kind === 'draft') return cp.intent !== 'inspect' && id(dest.taskId);
  return (
    !view.handoff &&
    cp.intent !== 'complete' &&
    (dest.kind === 'changes' || (dest.kind === 'inspection' && isInspectionId(dest.inspectionId)))
  );
}

export async function readFirst(projectId: string, signal: AbortSignal) {
  const view = await request<WizardFirstView>('wizard_first_get', { projectId }, signal);
  if (!valid(view, projectId)) throw new ApiError('Invalid wizard checkpoint', 409);
  return view;
}

export function firstBinding(view: WizardFirstView): WizardFirstBinding | null {
  const cp = view.saved.checkpoint;
  return cp && view.preparation
    ? {
        expectedRevision: cp.revision,
        preparationDigest: view.preparation.digest,
      }
    : null;
}

// Navigation is based solely on the latest owner-scoped destination. Never
// reconstruct a draft from the goal, trust a returned URL or start from here.
export function destinationPage(view: WizardFirstView): ConsolePage | null {
  const { projectId, handoff } = view;
  const dest = view.saved.checkpoint?.destination;
  if (!dest) return null;
  if (view.saved.checkpoint?.intent === 'repair' && !view.saved.checkpoint.goal.trim()) return null;
  if (dest.kind === 'draft') {
    if (
      handoff?.projectId !== projectId ||
      handoff.taskId !== dest.taskId ||
      handoff.state !== 'DRAFT' ||
      !digest.test(handoff.revision)
    )
      return null;
    const { taskId, revision } = handoff;
    return { kind: 'draft', taskId, handoff: { projectId, taskId, revision } };
  }
  if (dest.kind === 'inspection')
    return { kind: 'inspect', projectId, inspectionId: dest.inspectionId, first: true };
  return view.canChooseChanges && firstBinding(view)
    ? { kind: 'inspect', projectId, first: true }
    : null;
}

export function boundInspection(view: WizardFirstView, inspectionId?: string) {
  if (view.saved.checkpoint?.intent === 'repair' && !view.saved.checkpoint.goal.trim())
    return false;
  const dest = view.saved.checkpoint?.destination;
  return inspectionId
    ? dest?.kind === 'inspection' && dest.inspectionId === inspectionId
    : dest?.kind === 'changes' && view.canChooseChanges && !!firstBinding(view);
}

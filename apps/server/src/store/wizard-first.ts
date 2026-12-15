import { hash } from '../domain/hash.js';
import { scan, redactIntegrationValues } from '../domain/secrets.js';
import {
  isInspectionId,
  type WizardCheckpointRead,
  type WizardFirstInput,
} from '../domain/types.js';
import type { Store } from './store.js';

// Keep import_wizards.step and its completed string[] readable by the four-step client.
// Resolve the owner through the current authenticated session before using either key.
export function wizardCheckpointKey(projectId: string, ownerId: string) {
  return 'wizard-first:' + projectId + ':' + hash(ownerId);
}

export function wizardReceiptKey(
  projectId: string,
  ownerId: string,
  generation: number,
  key: string,
) {
  return 'wizard-first-write:' + projectId + ':' + hash(JSON.stringify([ownerId, generation, key]));
}

/** Clear only the current project's two key namespaces, including all owners and generations. */
export function clearWizardCheckpoints(store: Store, projectId: string) {
  store.sql(
    "DELETE FROM service_meta WHERE substr(id,1,length(id)-64) IN (?,?) AND substr(id,-64) NOT GLOB '*[^0-9a-f]*'",
    'wizard-first:' + projectId + ':',
    'wizard-first-write:' + projectId + ':',
  );
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function validFirstInput(value: unknown): value is WizardFirstInput {
  if (!object(value) || Object.keys(value).length !== 2) return false;
  const { intent, goal } = value;
  return (
    (intent === 'complete' || intent === 'inspect' || intent === 'repair') &&
    typeof goal === 'string' &&
    goal.length <= 8192 &&
    !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(goal) &&
    !scan(goal).length &&
    redactIntegrationValues(goal) === goal
  );
}

const unsupported = (): WizardCheckpointRead => ({ status: 'unsupported', checkpoint: null });
const identifier = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= 200 && !!v.trim() && !isInspectionId(v);

/** Undefined means no saved goal. Never interpret an unknown format as a blank writable record. */
export function decodeWizardCheckpoint(projectId: string, value: unknown): WizardCheckpointRead {
  if (value === undefined) return { status: 'empty', checkpoint: null };
  if (!object(value) || Object.keys(value).length !== 8) return unsupported();
  const { version, inputId, revision, intent, goal, state, destination } = value;
  const input = { intent, goal };
  if (
    version !== 1 ||
    value.projectId !== projectId ||
    !identifier(inputId) ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 1 ||
    !validFirstInput(input)
  )
    return unsupported();
  const base = { ...input, version, projectId, inputId, revision } as const;
  if ((state === 'editing' || state === 'skipped') && destination === null)
    return { status: 'saved', checkpoint: { ...base, state, destination } };
  if (state !== 'handed_off' || !object(destination)) return unsupported();
  const { kind, taskId, inspectionId } = destination;
  const fields = Object.keys(destination).length;
  if (kind === 'draft' && intent !== 'inspect' && fields === 2 && identifier(taskId))
    return { status: 'saved', checkpoint: { ...base, state, destination: { kind, taskId } } };
  if (intent === 'complete') return unsupported();
  if (kind === 'changes' && fields === 1)
    return { status: 'saved', checkpoint: { ...base, state, destination: { kind } } };
  if (
    kind === 'inspection' &&
    fields === 2 &&
    isInspectionId(inspectionId) &&
    inspectionId.length > 'inspection:'.length
  )
    return { status: 'saved', checkpoint: { ...base, state, destination: { kind, inspectionId } } };
  return unsupported();
}

export function readWizardCheckpoint(store: Store, projectId: string, ownerId: string) {
  return decodeWizardCheckpoint(
    projectId,
    store.get<unknown>('service_meta', wizardCheckpointKey(projectId, ownerId)),
  );
}

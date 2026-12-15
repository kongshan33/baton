import type { ResolveAction, TaskStopReceipt } from '../../src/server/types.js';
import type { ResolveCommand, ResolveTarget } from '../../src/domain/types.js';

// Synthetic shapes only. The server issues the real versions, role key and return locator.
export const original: ResolveTarget = {
  projectId: 'p',
  taskId: 'task-a',
  itemId: 'task:task-a',
  requestId: 'r1',
};
export const expiredRole: ResolveAction = {
  ...original,
  kind: 'routing',
  version: 'v1',
  returnId: 'return-r1',
  candidateId: 'c1',
  path: '/?project=p&running=task-a&requestId=r1',
  roles: [
    {
      roleKey: 'review-v2',
      integrationId: 'review',
      role: 'reviewer',
      version: '2',
      reason: 'identity_changed',
      status: 'expired',
      canRetry: true,
      expectedCertificationRuns: 1,
      mayConsumeModelQuota: true,
    },
  ],
  blockedBy: null,
  canRetryRouting: false,
  queueOnly: false,
  canContinueAfterPass: true,
  dependency: null,
};
export const reverify: ResolveCommand = {
  ...original,
  version: expiredRole.version,
  action: 'reverify',
  roleKey: expiredRole.roles[0].roleKey,
  continueAfterPass: false,
  idempotencyKey: 'one',
};
// Apply these single-field changes to a valid reverify command.
export const rejectedCommands = [
  [{ continueAfterPass: 'true' }, 400, 'explicit boolean required'],
  [{ roleKey: 'different-role' }, 409, 'different role'],
  [{ requestId: 'replacement' }, 409, 'different request'],
  [{ projectId: 'other' }, 403, 'different project'],
  [{ approve: true }, 400, 'combined authorization'],
] as const;
export const stopping: TaskStopReceipt = {
  projectId: 'p',
  taskId: 'task-a',
  version: 'v2',
  operationId: 'launch:run',
  attemptId: 'run',
  status: 'RUNNING',
  accepted: true,
  stopConfirmed: false,
  executionHeld: true,
  state: 'requested',
  canCancel: false,
  duplicate: false,
};

import { randomUUID } from 'node:crypto';
import type { App } from '../../src/server/app.js';
import type { Principal } from '../../src/server/types.js';

export function reportVersions(card: import('../../src/domain/types.js').ReportActions) {
  if (!card.decision || card.decision.locator.reportVersion !== card.reportVersion)
    throw new Error('missing versioned decision');
  return { reportVersion: card.reportVersion, resultVersion: card.decision.locator.resultVersion };
}

// Existing delivery fixtures act as a Web client reviewing one decision at a time.
// Tests of missing, stale or duplicate bindings call dispatch directly.
export function commandCenterRpc(
  app: App,
  user: Principal,
  method: string,
  args: Record<string, unknown>,
) {
  const call = (name: string, params: Record<string, unknown>) =>
    app.dispatch(user, name, params, 'command_center', 'fixture-session');
  if (
    [
      'draft_edit',
      'draft_message_send',
      'draft_developer_preference_set',
      'tasks_draft_start',
      'tasks_define',
    ].includes(method)
  ) {
    const { taskId } = args;
    const { task, revision } = call('draft_get', { taskId });
    return call(method, {
      projectId: task.projectId,
      expectedRevision: revision,
      idempotencyKey: randomUUID(),
      ...args,
    });
  }
  return call(method, args);
}

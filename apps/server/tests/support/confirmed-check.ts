import assert from 'node:assert/strict';
import type { App } from '../../src/server/app.js';
import type { Principal } from '../../src/server/types.js';
import { readProjectRow } from '../../src/projects/projects.js';
import { defaultTargetBranch } from '../../src/checks/sets.js';
import { git } from '../../src/workspace/workspace.js';

/** Only for disposable repositories whose delivery ends at a local merge. */
export function configureLocalDelivery(app: App, owner: Principal, projectId: string) {
  const repo = app.project(owner, projectId).repo;
  git(repo, ['config', '--local', 'user.name', 'Baton fixture']);
  git(repo, ['config', '--local', 'user.email', 'test@example.invalid']);
  app.dispatch(owner, 'git_settings_set', { projectId, pushAfterMerge: false }, 'command_center');
}

/** Exercise the local RPCs, including the supervised trial, before testing authorized starts. */
export async function confirmFixtureCheck(
  app: App,
  owner: Principal,
  projectId: string,
  command: string,
) {
  if (!readProjectRow(app.store, projectId)?.targetBranch) {
    const branch = defaultTargetBranch(app.project(owner, projectId).repo);
    app.dispatch(owner, 'target_branch_set', { projectId, branch }, 'command_center');
  }
  const item = { key: 'user:fixture', use: 'test', command, required: true };
  const job = await app.dispatch(
    owner,
    'checks_trial',
    { projectId, items: [item] },
    'command_center',
  );
  await app.trials.wait(job.id);
  const status = app.dispatch(owner, 'checks_get', { projectId }, 'command_center');
  assert.equal(status.trials[0]?.result, 'pass', JSON.stringify(status.trials));
  const params = { projectId, baseVersion: 0, items: [item] };
  const { previewDigest } = app.dispatch(owner, 'checks_get', params, 'command_center');
  const confirmation = { ...params, previewDigest, idempotencyKey: 'fixture-v1' };
  const result = app.dispatch(owner, 'checks_confirm', confirmation, 'command_center');
  assert.equal(result.version, 1);
  assert.deepEqual(app.dispatch(owner, 'checks_confirm', confirmation, 'command_center'), result);
}

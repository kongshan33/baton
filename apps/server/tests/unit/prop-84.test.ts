import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { mkdirSync, realpathSync } from 'node:fs';
import { scenario } from '../support/scenario.js';
import { App } from '../../src/server/app.js';
import { FolderPicker, pickerArgv, classifyPickerResult } from '../../src/projects/picker.js';
import { killGroup } from '../../src/coordinator/invoke.js';
import { redact } from '../../src/server/redact.js';
import type { Via } from '../../src/server/types.js';
test('Property 84: only authenticated command center can launch the fixed picker; fake launch returns canonical root', async () => {
  const h = scenario();
  try {
    const child = resolve(h.workspace, 'nested');
    mkdirSync(child);
    const picker = new FolderPicker(
      killGroup,
      redact,
      [process.execPath, '-e', 'console.log(process.argv[1])', child],
      'darwin',
    );
    const app = new App(h.store, h.dir, h.factory, { folderPicker: picker });
    const owner = { id: 'owner', role: 'owner' as const, projects: ['*'], tokenHash: '' };
    for (const via of ['cli', 'agent', 'mcp', 'telegram'] as Via[])
      for (const method of [
        'repo_pick_folder',
        'repo_scan_recent',
        'wizard_session_open',
        'wizard_session_close',
        'projects_add',
      ]) {
        assert.throws(() => app.dispatch(owner, method, {}, via), { status: 403 });
      }
    const picked = await app.dispatch(
      owner,
      'repo_pick_folder',
      { script: 'ignored' },
      'command_center',
      'cookie',
    );
    assert.deepEqual(picked, {
      status: 'picked',
      selected: realpathSync(child),
      root: realpathSync(h.workspace),
      relocated: true,
    });
    assert.equal(pickerArgv()[0], '/usr/bin/osascript');
    assert.equal(pickerArgv().length, 5);
    assert.deepEqual(classifyPickerResult(1, '', 'cancelled (-128)', false), {
      status: 'cancelled',
    });
    assert.equal(classifyPickerResult(0, 'relative', '', false).status, 'failed');
    const slow = new FolderPicker(
      killGroup,
      redact,
      [process.execPath, '-e', 'setTimeout(()=>{},60000)'],
      'darwin',
      100,
    );
    const pending = slow.pick();
    assert.throws(() => slow.pick(), { status: 409 });
    assert.equal((await pending).status, 'timeout');
    const closing = slow.pick();
    await slow.close();
    assert.equal((await closing).status, 'timeout');
    const unavailable = new FolderPicker(killGroup, redact, pickerArgv(), 'linux');
    assert.throws(() => unavailable.pick(), { status: 501 });
  } finally {
    h.close();
  }
});

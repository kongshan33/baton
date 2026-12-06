import test from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { scenario } from '../support/scenario.js';
import { App } from '../../src/server/app.js';
import { serve } from '../../src/server/server.js';
import { provision } from '../../src/server/auth.js';
import { RecentSessions } from '../../src/projects/recent-sessions.js';
test('Property 89: worker scan is cookie-bound and memory-only across rescan, logout and expiration', async () => {
  const h = scenario(),
    home = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'recent-home-'))),
    marker = 'scan-' + randomUUID();
  const repo = join(home, 'Code', marker);
  fs.mkdirSync(join(repo, '.git'), { recursive: true });
  fs.writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/' + marker);
  let clock = 0;
  const sessions = new RecentSessions(home, undefined, () => clock);
  const app = new App(h.store, h.dir, h.factory, { recentSessions: sessions });
  provision(h.dir, [{ id: 'owner', role: 'owner', projects: ['*'] }]);
  const host = await serve(app);
  try {
    const token = fs.readFileSync(join(h.dir, 'tokens/owner.token'), 'utf8').trim();
    const login = async () => {
      const r = await fetch(host.url + '/login', {
        method: 'POST',
        headers: { origin: host.url },
        body: JSON.stringify({ token }),
      });
      return r.headers.get('set-cookie')!.split(';')[0];
    };
    const a = await login(),
      b = await login();
    const rpc = async (cookie: string, method: string, params: Record<string, unknown> = {}) =>
      fetch(host.url + '/api', {
        method: 'POST',
        headers: { cookie, origin: host.url },
        body: JSON.stringify({ method, params }),
      });
    const { wizardSessionId } = await (await rpc(a, 'wizard_session_open')).json();
    assert.equal((await rpc(b, 'repo_scan_recent', { wizardSessionId })).status, 404);
    const first = await (await rpc(a, 'repo_scan_recent', { wizardSessionId })).json();
    assert.deepEqual(
      first.items.map((i: { root: string }) => i.root),
      [repo],
    );
    assert.deepEqual(first.items[0].head, { branch: marker });
    fs.renameSync(repo, repo + '-changed');
    const cached = await (await rpc(a, 'repo_scan_recent', { wizardSessionId })).json();
    assert.deepEqual(cached, first);
    const refreshed = await (
      await rpc(a, 'repo_scan_recent', { wizardSessionId, rescan: true })
    ).json();
    assert.equal(refreshed.items[0].root, repo + '-changed');
    await rpc(a, 'wizard_session_close', { wizardSessionId });
    assert.equal((await rpc(a, 'repo_scan_recent', { wizardSessionId })).status, 404);
    // Revalidate selection through the same HTTP import operation used by a pasted path.
    const selected = join(home, 'chosen');
    execFileSync('git', ['init', '-q', selected]);
    execFileSync('git', [
      '-C',
      selected,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=f@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-q',
      '--allow-empty',
      '-m',
      'fixture',
    ]);
    const session = await (await rpc(a, 'wizard_session_open')).json();
    const imported = await rpc(a, 'projects_add', {
      wizardSessionId: session.wizardSessionId,
      path: selected,
    });
    assert.equal(imported.status, 200);
    assert.equal((await rpc(a, 'repo_scan_recent', session)).status, 404);
    const second = await (await rpc(a, 'wizard_session_open')).json();
    clock += 1800001;
    assert.equal((await rpc(a, 'repo_scan_recent', second)).status, 404);
    const third = await (await rpc(a, 'wizard_session_open')).json();
    await fetch(host.url + '/logout', { method: 'POST', headers: { cookie: a, origin: host.url } });
    assert.equal((await rpc(a, 'repo_scan_recent', third)).status, 401);
    for (const file of fs.readdirSync(h.dir).filter((p) => p.startsWith('control.sqlite'))) {
      assert.equal(fs.readFileSync(join(h.dir, file)).includes(marker), false);
    }
  } finally {
    await host.close();
    h.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
});

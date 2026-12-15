// Covers Task 16.23 & Wave 1 wiring: CheckTrials real execution, reportFormat: 'none' options,
// HTTP error mapping (400/403/404/409), feed event decoding, service drain on trials/deps, and /events 410.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import type { DriverFactory } from '../../src/agents/types.js';
import { CheckTrials } from '../../src/checks/trial.js';
import { hash } from '../../src/domain/hash.js';
import { App } from '../../src/server/app.js';
import { provision } from '../../src/server/auth.js';
import { decodeFeedEvent } from '../../src/server/schemas.js';
import { serve } from '../../src/server/server.js';
import type { Principal } from '../../src/server/types.js';
import { Store } from '../../src/store/store.js';

const noDriver: DriverFactory = (() => ({
  inspect: () => 'stopped' as const,
  close() {},
})) as unknown as DriverFactory;

function createFixture(scripts: Record<string, string>, extraFiles: Record<string, string> = {}) {
  const base = resolve('work/p0');
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, 'p6-checks-')));
  const repo = join(root, 'repo');
  const state = join(root, 'state');
  mkdirSync(repo);
  mkdirSync(state);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ name: 'fixture', scripts }, null, 2));
  for (const [rel, body] of Object.entries(extraFiles)) {
    mkdirSync(join(repo, rel, '..'), { recursive: true });
    writeFileSync(join(repo, rel), body);
  }
  git('add', '.');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init');
  const revision = git('rev-parse', 'HEAD');
  const store = new Store(join(state, 'control.sqlite'));
  store.tx(() => {
    store.put('projects', 'p', {
      id: 'p',
      name: 'P',
      repo,
      workflow: { developer: 'dev', reviewers: [], checks: [], humanRequired: false },
    });
    store.sql("UPDATE projects SET repo_path=?, target_branch='main' WHERE id='p'", repo);
  });
  const app = new App(store, state, noDriver);
  const owner: Principal = { id: 'user.local', role: 'owner', projects: ['*'], tokenHash: 'h' };
  return {
    root,
    repo,
    state,
    revision,
    store,
    app,
    owner,
    close() {
      store.close();
      spawnSync('chmod', ['-R', 'u+w', root]);
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test('Task 16.23a: supervised CheckTrials handles pass, baseline_fail TAP ids, and 2s watch timeout with full process/worktree cleanup', async () => {
  const marker = `baton-watch-child-${Date.now()}`;
  const f = createFixture(
    {
      check: 'node -e "process.exit(0)"',
      test: 'node --test fail.test.mjs',
      'live:smoke': 'node -e "process.exit(0)"',
    },
    {
      'fail.test.mjs': `import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('passes', () => assert.equal(1, 1));\ntest('known broken leaf', () => assert.equal(1, 2));\n`,
      'watch.mjs': `import { spawn } from 'node:child_process';\nspawn('sleep', ['30'], { argv0: '${marker}' });\nsetInterval(() => {}, 1000);\n`,
    },
  );
  try {
    const trials = new CheckTrials(f.store, { minTimeoutMs: 1_000 });
    const job = trials.start(
      'p',
      {
        repo: f.repo,
        branch: 'main',
        revision: f.revision,
        manifestDigest: hash('fixture'),
      },
      [
        { key: 'npm:check', resolvedCommand: 'node -e "process.exit(0)"', reportFormat: 'none' },
        { key: 'npm:test', resolvedCommand: 'node --test fail.test.mjs', reportFormat: 'tap' },
        {
          key: 'user:watch',
          resolvedCommand: 'node watch.mjs --watch',
          reportFormat: 'none',
          timeoutMs: 2_000,
        },
      ],
    );
    const finished = await trials.wait(job.id);
    assert.equal(finished?.state, 'completed');

    const rows = f.store.db.prepare('SELECT * FROM check_trials ORDER BY rowid').all() as Record<
      string,
      unknown
    >[];
    assert.deepEqual(
      rows.map((r) => r.result),
      ['pass', 'baseline_fail', 'timeout'],
    );
    assert.equal(rows[1]!.extraction, 'complete');
    assert.deepEqual(JSON.parse(String(rows[1]!.failure_ids_json)), [
      'tap:fail.test.mjs::known broken leaf',
    ]);
    assert.equal(rows[2]!.watch_suspected, 1);
    assert.ok(
      typeof rows[2]!.suggestion === 'string' && !String(rows[2]!.suggestion).includes('--watch'),
    );
    assert.ok(rows.every((r) => r.cleanup_quiescent === 1));

    // Verify no trial stage worktrees remain and no background child survived TreeGuard.
    const trialStages = join(f.state, 'trials', 'p');
    if (existsSync(trialStages)) {
      const leftover = execFileSync('ls', ['-A', trialStages], { encoding: 'utf8' }).trim();
      assert.equal(leftover, '');
    }
    const ps = spawnSync('pgrep', ['-f', marker], { encoding: 'utf8' });
    assert.notEqual(ps.status, 0, 'watch child process must be terminated');
  } finally {
    f.close();
  }
});

test('Task 16.23b: reportFormat none baseline_fail offers only 2 actions and rejects knownFailure: true; all HTTP errors and feed events match schema', async () => {
  const f = createFixture({
    build: 'tsc -p missing.json',
    test: 'node -e "process.exit(0)"',
    'live:agent': 'claude --version',
  });
  let host: Awaited<ReturnType<typeof serve>> | undefined;
  try {
    provision(f.state, [
      { id: 'user.local', role: 'owner', projects: ['*'] },
      { id: 'user.mcp', role: 'owner', projects: ['p'] },
      { id: 'coord', role: 'coordinator', projects: ['p'] },
    ]);
    host = await serve(f.app);
    const localToken = readFileSync(join(f.state, 'tokens/user.local.token'), 'utf8').trim();
    const mcpToken = readFileSync(join(f.state, 'tokens/user.mcp.token'), 'utf8').trim();
    // Decision 0022: business high-risk operations require a Command Center cookie session.
    const loginRes = await fetch(host.url + '/login', {
      method: 'POST',
      headers: { Origin: host.url },
      body: JSON.stringify({ token: localToken }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0];

    const apiCall = async (
      token: string,
      method: string,
      params: Record<string, unknown>,
      channel?: string,
    ) => {
      const useCookie = token === localToken && !channel;
      const res = await fetch(host!.url + '/api', {
        method: 'POST',
        headers: useCookie
          ? { Cookie: cookie, Origin: host!.url }
          : {
              Authorization: 'Bearer ' + token,
              ...(channel ? { 'X-Baton-Channel': channel } : {}),
            },
        body: JSON.stringify({ method, params }),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };

    // MCP channel calling checks_trial / checks_confirm / target_branch_set / deps_cache_build / deps_scripts_set(true) -> 403 + permission.denied
    for (const [method, params] of [
      ['checks_trial', { projectId: 'p', items: [{ key: 'npm:test' }] }],
      [
        'checks_confirm',
        { projectId: 'p', baseVersion: 0, items: [], previewDigest: 'x', idempotencyKey: 'k1' },
      ],
      ['target_branch_set', { projectId: 'p', branch: 'main' }],
      ['deps_cache_build', { projectId: 'p', ecosystem: 'npm', idempotencyKey: 'k2' }],
      ['deps_scripts_set', { projectId: 'p', allowed: true }],
    ] as const) {
      const r = await apiCall(mcpToken, method, params, 'mcp');
      assert.equal(r.status, 403, `${method} must return 403 on MCP`);
    }
    const deniedCount = (
      f.store.db.prepare("SELECT count(*) AS n FROM feed WHERE kind='permission.denied'").get() as {
        n: number;
      }
    ).n;
    assert.equal(deniedCount, 5);

    // 404 on unknown project, 400 on invalid branch
    assert.equal((await apiCall(localToken, 'checks_get', { projectId: 'missing' })).status, 404);
    const badBranch = await apiCall(localToken, 'target_branch_set', {
      projectId: 'p',
      branch: 'no-such-branch',
    });
    assert.equal(badBranch.status, 400);
    assert.equal(badBranch.body.code, 'invalid_target_branch');

    // Detect + seed a baseline_fail trial for reportFormat: 'none' (`npm:build`) and pass for `npm:test`
    const det = await apiCall(localToken, 'checks_detect', { projectId: 'p' });
    assert.equal(det.status, 200);
    const digest = String(det.body.manifestDigest);
    f.store.sql(
      `INSERT INTO check_trials(id,project_id,item_key,resolved_command_hash,timeout_ms,target_branch,target_revision,manifest_digest,result,extraction,cleanup_quiescent,duration_ms,created_at)
       VALUES ('tr-build','p','npm:build',?,600000,'main',?,?,'baseline_fail','unavailable',1,10,?)`,
      hash('tsc -p missing.json'),
      f.revision,
      digest,
      Date.now(),
    );
    f.store.sql(
      `INSERT INTO check_trials(id,project_id,item_key,resolved_command_hash,timeout_ms,target_branch,target_revision,manifest_digest,result,extraction,cleanup_quiescent,duration_ms,created_at)
       VALUES ('tr-test','p','npm:test',?,600000,'main',?,?,'pass',NULL,1,10,?)`,
      hash('node -e "process.exit(0)"'),
      f.revision,
      digest,
      Date.now(),
    );

    const status = await apiCall(localToken, 'checks_get', { projectId: 'p' });
    assert.equal(status.status, 200);
    assert.equal(status.body.proposalStale, false);
    const trials = status.body.trials as { item_key: string; actions: string[]; stale: boolean }[];
    const buildTrial = trials.find((t) => t.item_key === 'npm:build');
    assert.deepEqual(buildTrial?.actions, ['fix', 'not_required']);
    assert.equal(buildTrial?.stale, false);

    // Mark the test trial as from an old revision + different manifest digest -> stale: true
    f.store.sql(
      `UPDATE check_trials SET target_revision='old-rev', manifest_digest='old-digest' WHERE id='tr-test'`,
    );
    const staleStatus = await apiCall(localToken, 'checks_get', { projectId: 'p' });
    assert.equal(staleStatus.status, 200);
    const staleTrials = staleStatus.body.trials as { item_key: string; stale: boolean }[];
    assert.equal(staleTrials.find((t) => t.item_key === 'npm:test')?.stale, true);
    assert.equal(staleTrials.find((t) => t.item_key === 'npm:build')?.stale, false);
    f.store.sql(
      `UPDATE check_trials SET target_revision=?, manifest_digest=? WHERE id='tr-test'`,
      f.revision,
      digest,
    );

    // Rejects knownFailure: true on reportFormat: 'none' with 409 trial_not_eligible
    const badKnown = await apiCall(localToken, 'checks_get', {
      projectId: 'p',
      baseVersion: 0,
      items: [{ key: 'npm:build', required: true, knownFailure: true }],
    });
    assert.equal(badKnown.status, 409);
    assert.equal(badKnown.body.code, 'trial_not_eligible');
    assert.equal(badKnown.body.key, 'npm:build');

    // Excluded script without include: true -> 400 excluded_check_requires_include
    const badExcl = await apiCall(localToken, 'checks_get', {
      projectId: 'p',
      baseVersion: 0,
      items: [{ key: 'npm:live:agent', required: true }],
    });
    assert.equal(badExcl.status, 400);
    assert.equal(badExcl.body.code, 'excluded_check_requires_include');

    // Confirm valid set (npm:test required, npm:build not_required)
    const items = [
      { key: 'npm:test', required: true },
      { key: 'npm:build', required: false },
    ];
    const prev = await apiCall(localToken, 'checks_get', { projectId: 'p', baseVersion: 0, items });
    assert.equal(prev.status, 200);
    const conf = await apiCall(localToken, 'checks_confirm', {
      projectId: 'p',
      baseVersion: 0,
      items,
      previewDigest: prev.body.previewDigest,
      idempotencyKey: 'confirm-v1',
    });
    assert.equal(conf.status, 200);
    assert.equal(conf.body.version, 1);

    // Enable & disable dependency scripts to exercise feed events
    assert.equal(
      (await apiCall(localToken, 'deps_scripts_set', { projectId: 'p', allowed: true })).status,
      200,
    );
    assert.equal(
      (await apiCall(mcpToken, 'deps_scripts_set', { projectId: 'p', allowed: false }, 'mcp'))
        .status,
      200,
    );

    // Every feed event written so far must decode cleanly via decodeFeedEvent!
    const feedRows = f.store.db
      .prepare('SELECT source, kind, doc FROM feed ORDER BY cursor')
      .all() as { source: string; kind: string; doc: string }[];
    assert.ok(feedRows.length >= 8);
    for (const row of feedRows) {
      const decoded = decodeFeedEvent(row.source, row.kind, row.doc);
      assert.equal(
        decoded.ok,
        true,
        `feed kind ${row.kind} failed decode: ${JSON.stringify(decoded)}`,
      );
    }

    // /events cursor expiry returns HTTP 410 with current cursor
    const maxCursor = Number(
      (f.store.db.prepare('SELECT MAX(cursor) AS m FROM feed').get() as { m: number }).m,
    );
    const aheadRes = await fetch(`${host.url}/events?projectId=p&after=${maxCursor + 50}`, {
      headers: { Authorization: 'Bearer ' + localToken },
    });
    assert.equal(aheadRes.status, 410);
    const aheadBody = (await aheadRes.json()) as { code: string; cursor: number };
    assert.equal(aheadBody.code, 'cursor_expired');
    assert.equal(aheadBody.cursor, maxCursor);

    f.store.tx(() => f.store.put('service_meta', 'feed_floor', { cursor: maxCursor }));
    const behindRes = await fetch(`${host.url}/events?projectId=p&after=1`, {
      headers: { Authorization: 'Bearer ' + localToken },
    });
    assert.equal(behindRes.status, 410);
    assert.equal(((await behindRes.json()) as { cursor: number }).cursor, maxCursor);

    // Reconnecting at exact cursor returned by 410 succeeds with 200!
    const ask = new AbortController();
    const okStream = await fetch(`${host.url}/events?projectId=p&after=${maxCursor}`, {
      headers: { Authorization: 'Bearer ' + localToken },
      signal: ask.signal,
    });
    assert.equal(okStream.status, 200);
    ask.abort();
  } finally {
    if (host) await host.close();
    f.close();
  }
});

test('retrying one timed out check keeps the other receipts and confirms the full set', async () => {
  const f = createFixture({
    build: 'echo build',
    typecheck: 'tsc --noEmit',
    lint: 'echo lint',
    'test:harness': 'echo harness',
    test: 'node --test && vitest run',
  });
  const commands: string[] = [];
  const trials = new CheckTrials(f.store, {
    run: async ({ argv, timeoutMs }) => {
      const cmd = argv.at(-1)!;
      commands.push(cmd);
      const timeout = cmd.includes('vitest') && timeoutMs === 600000;
      return {
        failureClass: null,
        infraReason: null,
        exitCode: timeout ? null : 0,
        error: timeout ? 'timeout' : null,
        stdout: '',
        stderr: '',
        cleanup: { quiescent: true },
      };
    },
  });
  const checks = f.app.checks;
  const items = ['npm:build', 'npm:typecheck', 'npm:lint', 'npm:test:harness', 'npm:test'].map(
    (key) => ({ key, required: true }),
  );
  try {
    const all = await checks.trialPlan('p', items);
    await trials.wait(trials.start('p', all, all.items).id);
    const before = checks.get('p').trials;
    assert.equal(before.filter((t) => t.result === 'pass').length, 4);
    const timedOut = before.find((t) => t.item_key === 'npm:test')!;
    assert.equal(timedOut.result, 'timeout');
    assert.notEqual(timedOut.suggestion, 'vitest run');
    assert.throws(() => checks.preview('p', 0, items), /trial_not_eligible/);
    // An owner may already have saved the failed trial as optional. Retrying
    // must not change that choice or the four valid receipts.
    const optional = items.map((item) => ({ ...item, required: item.key !== 'npm:test' }));
    const saved = checks.preview('p', 0, optional);
    checks.confirm('p', 0, optional, saved.previewDigest, { by: 'owner', via: 'command_center' });
    const prefs = join(f.state, 'trial-timeouts.json');
    writeFileSync(prefs, JSON.stringify({ p: { 'npm:test': 1801 } }));
    await assert.rejects(checks.trialPlan('p', items), /invalid_trial_timeouts/);
    writeFileSync(prefs, JSON.stringify({ p: { 'npm:test': 1800 }, other: { 'npm:build': 30 } }));
    const last = checks.get('p').trials.find((t) => t.item_key === 'npm:test')!;
    assert.equal(last.timeout_ms, 600000);
    assert.equal(last.nextTimeoutMs, 1800000);
    const plan = await checks.trialPlan('p', items);
    assert.deepEqual(
      plan.items.map((i) => i.timeoutMs),
      [600000, 600000, 600000, 600000, 1800000],
    );
    const edited = await checks.trialPlan('p', [{ key: 'npm:test', timeoutMs: 1200000 }]);
    assert.equal(edited.items[0]?.timeoutMs, 1200000);
    const retry = await checks.trialPlan('p', [{ key: 'npm:test' }]);
    await trials.wait(trials.start('p', retry, retry.items).id);
    assert.deepEqual(commands.slice(5), ['node --test && vitest run']);
    const after = checks.get('p').trials;
    const stored = checks.get('p').items.find((item) => item.key === 'npm:test')!;
    assert.equal(stored.required, false);
    assert.equal(stored.timeoutMs, 600000);
    for (const row of before.filter((t) => t.result === 'pass'))
      assert.equal(after.find((t) => t.item_key === row.item_key)?.id, row.id);
    assert.throws(
      () =>
        checks.preview(
          'p',
          1,
          items.map((item) => ({ ...item, timeoutMs: 600000 })),
        ),
      /trial_stale/,
    );
    const { previewDigest } = checks.preview('p', 1, items);
    checks.confirm('p', 1, items, previewDigest, { by: 'owner', via: 'command_center' });
    const confirmed = checks.get('p').items;
    assert.equal(confirmed.filter((item) => item.required).length, 5);
    writeFileSync(prefs, JSON.stringify({ p: { 'npm:test': 60 } }));
    assert.equal((await checks.trialPlan('p', [{ key: 'npm:test' }])).items[0]?.timeoutMs, 1800000);
    assert.equal(confirmed.find((item) => item.key === 'npm:test')?.timeoutMs, 1800000);
  } finally {
    await trials.drain();
    f.close();
  }
});

test('checks_get reports live project trial progress separately from completed results', async () => {
  const f = createFixture({ build: 'echo build', test: 'echo test' });
  const read = () => f.app.dispatch(f.owner, 'checks_get', { projectId: 'p' }, 'command_center');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let running!: () => void;
  const entered = new Promise<void>((resolve) => {
    running = resolve;
  });
  let count = 0;
  const trials = new CheckTrials(f.store, {
    run: async () => {
      if (++count === 2) {
        running();
        await gate;
      }
      return {
        failureClass: null,
        infraReason: null,
        exitCode: 0,
        error: null,
        stdout: '',
        stderr: '',
        cleanup: { quiescent: true },
      };
    },
  });
  (f.app as { trials: CheckTrials }).trials = trials;
  try {
    assert.equal(read().activeTrial, null);
    const plan = await f.app.checks.trialPlan('p', [{ key: 'npm:build' }, { key: 'npm:test' }]);
    const job = trials.start('p', plan, plan.items);
    assert.deepEqual(read().activeTrial, {
      matchesTarget: true,
      items: [
        { key: 'npm:build', phase: 'queued' },
        { key: 'npm:test', phase: 'queued' },
      ],
    });
    await Promise.race([entered, trials.wait(job.id)]);
    const view = read();
    assert.deepEqual(view.activeTrial, {
      matchesTarget: true,
      items: [
        { key: 'npm:build', phase: 'done' },
        { key: 'npm:test', phase: 'running' },
      ],
    });
    assert.equal(view.trials.length, 1);
    assert.equal(f.app.checks.get('p', { ...job, projectId: 'other' }).activeTrial, null);
    execFileSync('git', ['-C', f.repo, 'branch', 'other']);
    f.app.checks.setBranch('p', 'other', { by: 'owner', via: 'command_center' });
    assert.equal(read().activeTrial.matchesTarget, false);
    release();
    await trials.wait(job.id);
    assert.equal(read().activeTrial, null);
    assert.equal(read().trials.length, 2);
    assert.equal(read().currentVersion, null);
  } finally {
    release();
    await trials.drain();
    f.close();
  }
});

test('Task 16.23c: /stop refuses while a CheckTrial is active and /stop cancelRunning drains cleanly before close', async () => {
  const f = createFixture({ test: 'sleep 10' });
  let releaseTrial!: () => void;
  const trialGate = new Promise<void>((r) => {
    releaseTrial = r;
  });
  let host: Awaited<ReturnType<typeof serve>> | undefined;
  try {
    provision(f.state, [{ id: 'user.local', role: 'owner', projects: ['*'] }]);
    // Swap app.trials with a controlled runner to deterministically test drain coordination
    (f.app as { trials: CheckTrials }).trials = new CheckTrials(f.store, {
      run: async (o) => {
        // Wait until cancel file appears or releaseTrial is called
        while (!existsSync(join(o.control!.controlDir, 'cancel'))) {
          await Promise.race([trialGate, new Promise((r) => setTimeout(r, 25))]);
          if (existsSync(join(o.control!.controlDir, 'cancel'))) break;
        }
        writeFileSync(
          join(o.control!.controlDir, 'receipt.json'),
          JSON.stringify({ jobId: o.control!.jobId, cleanup: { quiescent: true } }),
        );
        return {
          failureClass: null,
          infraReason: null,
          exitCode: null,
          error: 'cancelled',
          stdout: '',
          stderr: '',
          cleanup: { quiescent: true },
        };
      },
    });
    host = await serve(f.app);
    const localToken = readFileSync(join(f.state, 'tokens/user.local.token'), 'utf8').trim();
    const loginRes = await fetch(host.url + '/login', {
      method: 'POST',
      headers: { Origin: host.url },
      body: JSON.stringify({ token: localToken }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0];

    const trialRes = await fetch(host.url + '/api', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: host.url },
      body: JSON.stringify({
        method: 'checks_trial',
        params: { projectId: 'p', items: [{ key: 'npm:test' }] },
      }),
    });
    assert.equal(trialRes.status, 200);
    // Give setImmediate a turn so the trial enters `running`
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(f.app.activeExecutions().length, 1);

    // Plain /stop refuses with 409 while trial is running
    const refused = await fetch(host.url + '/stop', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + localToken },
      body: JSON.stringify({ cancelRunning: false }),
    });
    assert.equal(refused.status, 409);

    // /stop with cancelRunning: true cancels the trial and drains
    const accepted = await fetch(host.url + '/stop', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + localToken },
      body: JSON.stringify({ cancelRunning: true }),
    });
    assert.equal(accepted.status, 202);
    releaseTrial();
    await new Promise<void>((ok) => host!.server.on('close', () => ok()));
    assert.equal(f.app.activeExecutions().length, 0);
  } finally {
    releaseTrial?.();
    if (host) await host.close();
    f.close();
  }
});

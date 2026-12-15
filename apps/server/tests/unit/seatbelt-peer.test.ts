import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { checkProfile } from '../../src/domain/sandbox.js';
import {
  checkerRuntime,
  isBatonSource,
  sandboxProbe,
} from '../../src/workspace/checker-runtime.js';
import { inspectionSandbox } from '../../src/workspace/inspection-check.js';
import { runOfflineCheck, runOfflineCheckAsync } from '../../src/workspace/offline-check.js';

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-peer-')));
  const dir = (name: string) => {
    const path = join(root, name);
    mkdirSync(path);
    return path;
  };
  return {
    root,
    dir,
    cwd: dir('work'),
    stateDir: dir('state'),
    temp: dir('tmp'),
    logDir: dir('log'),
    timeoutMs: 10000,
  };
}

// Enter through the real offline runner once, including when the suite itself
// is already the outer command. No nested trial job or persistent project.
async function inCheck() {
  if (process.env.BATON_CHECK_PEER) return exercise();
  const f = fixture();
  const outer = await runOfflineCheckAsync({
    ...f,
    sourceRepo: process.cwd(),
    cwd: process.cwd(),
    timeoutMs: 30000,
    env: { BATON_PYTHON: checkerRuntime().python },
    argv: [process.execPath, fileURLToPath(import.meta.url), '--peer-fixture'],
  });
  try {
    assert.equal(outer.cleanup?.quiescent, true);
    if (process.platform !== 'darwin') {
      assert.equal(outer.infraReason, 'sandbox_unavailable');
      return;
    }
    assert.equal(outer.error, null, outer.detail);
    assert.equal(outer.exitCode, 0, outer.stderr);
    assert.equal(outer.stdout.trim(), 'peer checks completed');
  } finally {
    if (outer.cleanup?.quiescent) rmSync(f.root, { recursive: true, force: true });
  }
}

async function exercise() {
  const endpoint = process.env.BATON_CHECK_PEER!;
  assert.ok(endpoint);
  const f = fixture();
  const outside = join(dirname(realpathSync(tmpdir())), 'outside-' + randomUUID());
  const channel = endpoint.slice(endpoint.indexOf(':') + 1);
  try {
    symlinkSync(f.logDir, join(f.temp, 'log-link'));
    const blocked = [outside, join(f.cwd, 'unexpected'), join(f.temp, 'log-link/tamper')];
    const bounds = runOfflineCheck({
      ...f,
      argv: [
        process.execPath,
        '-e',
        `
        const fs = require('node:fs'), assert = require('node:assert/strict');
        fs.writeFileSync(process.env.TMPDIR + '/ok', 'ok');
        assert.equal(process.env.BATON_CHECK_PEER, undefined);
        for (const file of ${JSON.stringify(blocked)})
          assert.throws(() => fs.writeFileSync(file, 'bad', {flag:'wx'}), {code:'EPERM'});
        assert.throws(() => fs.openSync(${JSON.stringify(channel)}, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK), {code:'EPERM'});
      `,
      ],
    });
    assert.equal(bounds.exitCode, 0, bounds.stderr || bounds.detail);
    assert.equal(bounds.cleanup?.quiescent, true);
    assert.equal(readFileSync(join(f.temp, 'ok'), 'utf8'), 'ok');

    // These are genuine requests inside an offline job. The command must never
    // reach its first instruction, even if an authenticated sibling is available.
    for (const [name, argv, reason] of [
      [
        'nested',
        ['/usr/bin/sandbox-exec', '-p', '(version 1)(allow default)', '/usr/bin/true'],
        'system-launcher',
      ],
      ['native', ['/bin/sh', '-c', 'codex sandbox -- /usr/bin/true'], 'codex-probe'],
      ['agent', ['/usr/bin/env', 'codex', 'app-server'], 'codex-native'],
      [
        'wrapped',
        ['/usr/bin/env', '-i', 'bash', '-lc', 'exec codex sandbox -- true'],
        'codex-probe',
      ],
      ['dsh', ['dsh', 'acp'], 'dsh-native'],
    ] as const) {
      const refused = await runOfflineCheckAsync({
        ...f,
        logDir: f.dir('refused-' + name),
        argv: [...argv],
        control: { controlDir: f.dir('control-' + name), jobId: name },
      });
      assert.equal(refused.infraReason, 'sandbox_unavailable');
      assert.equal(refused.detail, 'nested_seatbelt_unsupported:' + reason);
      assert.equal(refused.exitCode, null);
      assert.deepEqual(refused.cleanup?.tracked, []);
      assert.equal(refused.cleanup?.quiescent, true);
      const receipt = JSON.parse(
        readFileSync(join(f.root, 'control-' + name, 'receipt.json'), 'utf8'),
      );
      assert.equal(receipt.jobId, name);
      assert.deepEqual(receipt.cleanup, refused.cleanup);
    }
    // Standalone controller tools need an unconfined host even with a peer.
    // No remote judge or live agent runs while requesting the command prefixes.
    const hostOnly = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "import {cardProbeCommand,remoteCheckCommand} from './tools/host-sandbox.mjs';" +
          "import assert from 'node:assert/strict';" +
          'assert.throws(cardProbeCommand, /nested_seatbelt_unsupported:card-probe/);' +
          "assert.throws(() => remoteCheckCommand('test'), /nested_seatbelt_unsupported:remote-check/);",
      ],
      { encoding: 'utf8', timeout: 10000 },
    );
    assert.equal(hostOnly.status, 0, hostOnly.stderr);
    // A confined process cannot fall back to a second local sandbox when
    // discovery is missing. Test the system check even with a warm self-test.
    try {
      delete process.env.BATON_CHECK_PEER;
      const noPeer = runOfflineCheck({
        ...f,
        logDir: f.dir('without-peer'),
        argv: ['/usr/bin/touch', join(f.temp, 'leak')],
      });
      assert.equal(noPeer.infraReason, 'sandbox_unavailable');
      assert.match(noPeer.detail ?? '', /nested_seatbelt_unsupported:(check|probe)-without-peer/);
      assert.equal(existsSync(join(f.temp, 'leak')), false);
    } finally {
      process.env.BATON_CHECK_PEER = endpoint;
    }

    // The client requests a grant that includes the outer logs and channel.
    // The host must intersect it with the original job and reserve the FIFO.
    const request = { kind: 'offline' as const, writable: [dirname(outside)] };
    const broad = sandboxProbe(
      '/usr/bin/sandbox-exec',
      checkProfile(request),
      request,
      [
        process.execPath,
        '-e',
        `
        const fs = require('node:fs'), assert = require('node:assert/strict');
        assert.throws(() => fs.writeFileSync(${JSON.stringify(outside)}, 'bad', {flag:'wx'}), {code:'EPERM'});
        assert.throws(() => fs.openSync(${JSON.stringify(channel)}, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK), {code:'EPERM'});
      `,
      ],
      { PATH: '/usr/bin:/bin', HOME: f.temp, TMPDIR: f.temp },
      5000,
      f.cwd,
    );
    assert.equal(broad.status, 0, broad.stderr);
    assert.equal(existsSync(outside), false);

    // Even authenticated clients cannot supply custom policy text or loader settings.
    const malformed = { ...request, profile: '(version 1)(allow default)' };
    for (const [scope, env] of [
      [malformed, { PATH: '/usr/bin:/bin' }],
      [request, { PATH: '/usr/bin:/bin', DYLD_PRINT_LIBRARIES: '1' }],
    ] as const) {
      const rejected = sandboxProbe(
        '/usr/bin/sandbox-exec',
        checkProfile(request),
        scope,
        ['/usr/bin/touch', join(f.temp, 'invalid')],
        env,
        5000,
        f.cwd,
      );
      assert.notEqual(rejected.status, 0);
      assert.equal(existsSync(join(f.temp, 'invalid')), false);
    }

    const hidden = join(f.stateDir, 'private');
    writeFileSync(hidden, 'fixture');
    const { scope, policy } = inspectionSandbox(f.stateDir, [f.cwd], [f.stateDir], f.temp);
    const inspected = sandboxProbe(
      '/usr/bin/sandbox-exec',
      policy,
      scope,
      [
        process.execPath,
        '-e',
        `
        const fs=require('node:fs'),net=require('node:net'),assert=require('node:assert/strict');
        assert.throws(() => fs.readFileSync(${JSON.stringify(hidden)}), {code:'EPERM'});
        assert.throws(() => fs.writeFileSync('unexpected','bad'),{code:'EPERM'});
        fs.writeFileSync(process.env.TMPDIR+'/private-ok','ok');
        const s=net.createServer();
        s.once('error', e => {assert.equal(e.code,'EPERM'); console.log('denied')});
        s.listen(0,'127.0.0.1',()=>{s.close();assert.fail('inspection allowed loopback')});
      `,
      ],
      { PATH: '/usr/bin:/bin', HOME: f.temp, TMPDIR: f.temp },
      5000,
      f.cwd,
    );
    assert.equal(inspected.status, 0, inspected.stderr);
    assert.equal(inspected.stdout.trim(), 'denied');

    const limited = runOfflineCheck({
      ...f,
      logDir: f.dir('limit'),
      maxOutputBytes: 64,
      argv: [process.execPath, '-e', "process.stdout.write('x'.repeat(512))"],
    });
    assert.equal(limited.error, 'output_limit');
    assert.equal(limited.stdout, 'x'.repeat(64));
    assert.equal(limited.cleanup?.quiescent, true);

    const timed = runOfflineCheck({
      ...f,
      logDir: f.dir('timed'),
      timeoutMs: 400,
      argv: [process.execPath, '-e', 'setTimeout(()=>{},30000)'],
    });
    assert.equal(timed.error, 'timeout');
    assert.equal(timed.cleanup?.quiescent, true);

    // Simulate losing the confined client before it can send a cancellation.
    // The owner has to observe the disconnect and stop the sibling on its own.
    const runtime = checkerRuntime();
    const client = spawn(runtime.python, ['-I', '-B', runtime.script, '--probe'], {
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    const closed = once(client, 'close');
    const started = join(f.temp, 'orphan');
    client.stdin.end(
      JSON.stringify({
        scope: { kind: 'offline', writable: [f.temp] },
        cwd: f.cwd,
        argv: [
          process.execPath,
          '-e',
          "require('node:fs').writeFileSync(process.env.TMPDIR+'/orphan', String(process.pid)); setTimeout(()=>{},30000)",
        ],
        env: { TMPDIR: f.temp },
        timeout: 10000,
        maxOutputBytes: 2048,
      }),
    );
    for (let i = 0; i < 150 && !existsSync(started); i++) await delay(25);
    client.kill('SIGKILL');
    assert.deepEqual(await closed, [null, 'SIGKILL']);
    const orphan = Number(readFileSync(started, 'utf8'));
    for (let i = 0; i < 150; i++) {
      try {
        process.kill(orphan, 0);
      } catch {
        break;
      }
      await delay(25);
    }
    assert.throws(() => process.kill(orphan, 0), { code: 'ESRCH' });

    const controlDir = f.dir('control'),
      jobId = randomUUID(),
      marker = join(f.temp, 'child');
    const active = runOfflineCheckAsync({
      ...f,
      logDir: f.dir('cancelled'),
      control: { controlDir, jobId },
      argv: [
        process.execPath,
        '-e',
        `
        require('node:child_process').spawn(process.execPath,['-e',
          "require('node:fs').writeFileSync(process.env.TMPDIR+'/child',String(process.pid));setTimeout(()=>{},30000)"
        ],{detached:true,stdio:'ignore'});
        setTimeout(()=>{},30000);
      `,
      ],
    });
    for (let i = 0; i < 150 && !existsSync(marker); i++) await delay(25);
    await delay(250);
    writeFileSync(join(controlDir, 'cancel'), '');
    const cancelled = await active;
    assert.equal(cancelled.error, 'interrupted', cancelled.stderr);
    assert.equal(cancelled.cleanup?.quiescent, true);
    const receipt = JSON.parse(readFileSync(join(controlDir, 'receipt.json'), 'utf8'));
    assert.equal(receipt.jobId, jobId);
    assert.deepEqual(receipt.cleanup, cancelled.cleanup);
    const child = Number(readFileSync(marker, 'utf8'));
    assert.ok(receipt.cleanup.tracked.some((p: { pid: number }) => p.pid === child));
    assert.throws(() => process.kill(child, 0), { code: 'ESRCH' });
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
}

if (process.argv[2] === '--peer-fixture') {
  await exercise();
  console.log('peer checks completed');
} else {
  test('a repository with matching file names cannot opt into the host check channel', (t) => {
    const f = fixture();
    t.after(() => rmSync(f.root, { recursive: true, force: true }));
    for (const file of [
      'packages/harness/runtime/check.py',
      'apps/server/src/workspace/offline-check.ts',
    ]) {
      mkdirSync(dirname(join(f.cwd, file)), { recursive: true });
      writeFileSync(join(f.cwd, file), '');
    }
    assert.equal(isBatonSource(f.cwd), false);
    assert.equal(isBatonSource(), false);
    assert.equal(isBatonSource('.'), false);
    assert.equal(isBatonSource(process.cwd()), true);
    const run = runOfflineCheck({
      ...f,
      sourceRepo: f.cwd,
      argv: [
        process.execPath,
        '-e',
        "require('node:assert/strict').equal(process.env.BATON_CHECK_PEER, undefined)",
      ],
    });
    if (process.platform === 'darwin') {
      assert.equal(run.exitCode, 0, run.stderr);
      assert.equal(run.cleanup?.quiescent, true);
    } else assert.equal(run.infraReason, 'sandbox_unavailable');
  });
  test(
    'sibling checks enforce both scopes, private inspections, limits and confirmed tree cleanup',
    { timeout: 45000 },
    inCheck,
  );
}

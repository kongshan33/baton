// Covers Task 16.24: macOS Seatbelt sandbox integration tests (each case ≤ 30s, R20.23, design 15.6).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { runOfflineCheck } from '../../src/workspace/offline-check.js';
import { ensureSandboxSelftest } from '../../src/workspace/selftest.js';

const isDarwin = process.platform === 'darwin' && existsSync('/usr/bin/sandbox-exec');

function makeSandboxDirs() {
  const base = resolve('work/p0');
  mkdirSync(base, { recursive: true });
  const root = realpathSync(mkdtempSync(join(base, 'p6-sandbox-')));
  const stateDir = join(root, 'state');
  const cwd = join(root, 'stage');
  const temp = join(root, 'tmp');
  const logDir = join(root, 'logs');
  const cacheDir = join(stateDir, 'deps', 'p', 'npm', 'hash', 'job');
  for (const d of [stateDir, cwd, temp, logDir, cacheDir]) mkdirSync(d, { recursive: true });
  writeFileSync(join(cacheDir, 'readonly.txt'), 'immutable');
  chmodSync(cacheDir, 0o555);
  return {
    root,
    stateDir,
    cwd,
    temp,
    logDir,
    cacheDir,
    close() {
      try {
        chmodSync(cacheDir, 0o755);
      } catch {
        // ignore
      }
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test(
  'Task 16.24a: ensureSandboxSelftest verifies EPERM on 192.0.2.1:9, mDNSResponder, read-only cache, and allows 127.0.0.1 loopback',
  { skip: !isDarwin, timeout: 30_000 },
  () => {
    const d = makeSandboxDirs();
    try {
      const res = ensureSandboxSelftest(d.stateDir, { force: true });
      assert.equal(res.ok, true, res.detail);
      const saved = JSON.parse(readFileSync(join(d.stateDir, 'sandbox-selftest.json'), 'utf8'));
      assert.equal(saved.ok, true);
      assert.ok(typeof saved.osVersion === 'string' && saved.osVersion.length > 0);
    } finally {
      d.close();
    }
  },
);

test(
  'Task 16.24b: runOfflineCheck blocks external TCP, DNS UNIX socket, and cache writes while permitting loopback and stage/tmp writes',
  { skip: !isDarwin, timeout: 30_000 },
  () => {
    const d = makeSandboxDirs();
    try {
      const script = `
        import assert from 'node:assert/strict';
        import net from 'node:net';
        import fs from 'node:fs';
        import path from 'node:path';

        // 1. External IP connect fails with EPERM
        const extErr = await new Promise((resolve) => {
          const s = net.connect({ host: '192.0.2.1', port: 9 });
          s.on('error', (e) => resolve(e.code));
          s.on('connect', () => { s.destroy(); resolve('CONNECTED'); });
        });
        assert.equal(extErr, 'EPERM');

        // 2. mDNSResponder UNIX socket fails with EPERM (or ENOENT if absent)
        const dnsErr = await new Promise((resolve) => {
          const s = net.connect('/private/var/run/mDNSResponder');
          s.on('error', (e) => resolve(e.code));
          s.on('connect', () => { s.destroy(); resolve('CONNECTED'); });
        });
        assert.equal(dnsErr, 'EPERM');

        // 3. Loopback 127.0.0.1 listen + connect succeeds
        const srv = net.createServer((c) => c.end('pong'));
        await new Promise((r) => srv.listen(0, '127.0.0.1', r));
        const port = srv.address().port;
        const pong = await new Promise((resolve, reject) => {
          const c = net.connect({ host: '127.0.0.1', port });
          let data = '';
          c.on('data', (b) => (data += b.toString()));
          c.on('end', () => resolve(data));
          c.on('error', reject);
        });
        srv.close();
        assert.equal(pong, 'pong');

        // 4. Writing to read-only cacheDir or cwd (without extraWritable) fails with EPERM
        assert.throws(() => fs.writeFileSync(${JSON.stringify(join(d.cacheDir, 'tamper'))}, 'x'), /EPERM|EACCES/);
        assert.throws(() => fs.writeFileSync(path.join(process.cwd(), 'tamper'), 'x'), /EPERM/);

        // 5. Writing to TMPDIR succeeds
        fs.writeFileSync(path.join(process.env.TMPDIR, 'ok.txt'), 'allowed');
      `;
      const r = runOfflineCheck({
        stateDir: d.stateDir,
        cwd: d.cwd,
        temp: d.temp,
        logDir: d.logDir,
        argv: [process.execPath, '--input-type=module', '-e', script],
        timeoutMs: 15_000,
      });
      assert.equal(r.failureClass, null, r.detail ?? r.stderr);
      assert.equal(r.exitCode, 0, r.stderr);
      assert.equal(r.cleanup?.quiescent, true);
      assert.equal(readFileSync(join(d.temp, 'ok.txt'), 'utf8'), 'allowed');
    } finally {
      d.close();
    }
  },
);

test(
  'Task 16.24c: GIT_CEILING_DIRECTORIES prevents $TMPDIR inside an enclosing Git repo from discovering the outer .git',
  { skip: !isDarwin, timeout: 30_000 },
  () => {
    const d = makeSandboxDirs();
    try {
      const log1 = join(d.logDir, 'r1');
      const log2 = join(d.logDir, 'r2');
      mkdirSync(log1);
      mkdirSync(log2);
      // d.stateDir lives under /Users/river/Documents/Baton/work/p0/... (an enclosing Git repo!)
      const r = runOfflineCheck({
        stateDir: d.stateDir,
        cwd: d.cwd,
        temp: d.temp,
        logDir: log1,
        argv: [
          '/bin/sh',
          '-c',
          'mkdir "$TMPDIR/nogit" && cd "$TMPDIR/nogit" && if git rev-parse --git-dir >/dev/null 2>&1; then exit 1; else exit 0; fi',
        ],
        timeoutMs: 10_000,
      });
      assert.equal(r.exitCode, 0, `outer .git leaked into $TMPDIR: ${r.stderr}`);
      assert.equal(r.cleanup?.quiescent, true);

      // Meanwhile a git repo initialized inside $TMPDIR still works normally!
      const rInit = runOfflineCheck({
        stateDir: d.stateDir,
        cwd: d.cwd,
        temp: d.temp,
        logDir: log2,
        argv: [
          '/bin/sh',
          '-c',
          'mkdir "$TMPDIR/innergit" && cd "$TMPDIR/innergit" && git init -q && git rev-parse --is-inside-work-tree',
        ],
        timeoutMs: 10_000,
      });
      assert.equal(rInit.exitCode, 0, rInit.stderr);
      void execFileSync;
    } finally {
      d.close();
    }
  },
);

test(
  'Regression: offline check allows mkdir + file write inside .baton/artifacts/check-*/snapshot while keeping cacheDir and logDir read-only (EPERM)',
  { skip: !isDarwin, timeout: 30_000 },
  () => {
    const base = resolve('work/p0');
    mkdirSync(base, { recursive: true });
    const repoRoot = realpathSync(mkdtempSync(join(base, 'p6-sandbox-snap-')));
    const stateDir = join(repoRoot, '.baton');
    const artifactsDir = join(stateDir, 'artifacts');
    const checkStage = join(artifactsDir, 'check-reg01');
    const stageDir = join(checkStage, 'snapshot');
    const temp = join(checkStage, 'tmp');
    const logDir = join(checkStage, 'logs');
    const cacheDir = join(stateDir, 'deps', 'p', 'npm', 'hash', 'job');
    for (const d of [stageDir, temp, logDir, cacheDir]) mkdirSync(d, { recursive: true });
    mkdirSync(join(cacheDir, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(cacheDir, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
    symlinkSync(join(cacheDir, 'node_modules'), join(stageDir, 'node_modules'), 'dir');
    chmodSync(cacheDir, 0o555);
    try {
      const script = `
        import assert from 'node:assert/strict';
        import fs from 'node:fs';
        import path from 'node:path';

        // 1. mkdir + file write inside nested .baton/artifacts/check-*/snapshot succeeds
        const distDir = path.join(process.cwd(), 'apps', 'server', 'dist');
        fs.mkdirSync(distDir, { recursive: true });
        fs.writeFileSync(path.join(distDir, 'index.js'), 'export const ok = true;\\n');

        // 2. Writing to cacheDir (directly or via symlinked node_modules) still fails with EPERM/EACCES
        assert.throws(
          () => fs.writeFileSync(${JSON.stringify(join(cacheDir, 'tamper.txt'))}, 'x'),
          /EPERM|EACCES/,
        );
        assert.throws(
          () => fs.writeFileSync(path.join(process.cwd(), 'node_modules', 'pkg', 'tamper.js'), 'x'),
          /EPERM|EACCES/,
        );

        // 3. Writing to logDir or parent repoRoot outside snapshot still fails with EPERM
        assert.throws(
          () => fs.writeFileSync(${JSON.stringify(join(logDir, 'tamper.log'))}, 'x'),
          /EPERM/,
        );
        assert.throws(
          () => fs.writeFileSync(${JSON.stringify(join(repoRoot, 'tamper.txt'))}, 'x'),
          /EPERM/,
        );
      `;
      const r = runOfflineCheck({
        stateDir,
        cwd: stageDir,
        temp,
        logDir,
        extraWritable: [stageDir],
        argv: [process.execPath, '--input-type=module', '-e', script],
        timeoutMs: 15_000,
      });
      assert.equal(r.failureClass, null, r.detail ?? r.stderr);
      assert.equal(r.exitCode, 0, r.stderr);
      assert.equal(r.cleanup?.quiescent, true);
      assert.equal(
        readFileSync(join(stageDir, 'apps', 'server', 'dist', 'index.js'), 'utf8'),
        'export const ok = true;\n',
      );
    } finally {
      try {
        chmodSync(cacheDir, 0o755);
      } catch {
        // ignore
      }
      rmSync(repoRoot, { recursive: true, force: true });
    }
  },
);

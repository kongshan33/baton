import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { testChrome } from '../support/chrome.js';

test('isolated Mac browser checks use a complete local shell without overriding BATON_CHROME', (t) => {
  const cache = mkdtempSync(join(tmpdir(), 'baton-chrome-'));
  t.after(() => rmSync(cache, { recursive: true, force: true }));
  const env = { HOME: '/temp', TMPDIR: '/temp' };
  const desktop = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  assert.equal(testChrome(env, 'darwin', cache), desktop);
  const installed = (n: number) => {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    const dir = join(cache, 'chromium_headless_shell-' + n, 'chrome-headless-shell-mac-' + arch);
    mkdirSync(dir, { recursive: true });
    const exe = join(dir, 'chrome-headless-shell');
    writeFileSync(exe, '', { mode: 0o755 });
    return exe;
  };
  installed(99);
  const shell = installed(100);
  mkdirSync(join(cache, 'chromium_headless_shell-101'));
  assert.equal(testChrome(env, 'darwin', cache), shell);
  assert.equal(testChrome({ ...env, BATON_CHROME: '/explicit' }, 'darwin', cache), '/explicit');
  assert.equal(testChrome({ ...env, HOME: '/normal' }, 'darwin', cache), desktop);
  assert.equal(testChrome(env, 'linux', cache), desktop);
});

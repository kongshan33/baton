import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { harnessPython } from '../../src/domain/harness-python.js';
import { lockfileOf, mountCheckDeps } from '../../src/workspace/check-deps.js';

test('the harness uses the venv selected by the offline dependency mount', (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'baton-python-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const stage = join(root, 'checkout');
  const cache = join(root, 'deps', 'p', 'uv', 'cache with spaces');
  const lock = 'version = 1\n';
  const lockfileHash = lockfileOf({ 'uv.lock': lock })[0].hash;
  mkdirSync(stage);
  writeFileSync(join(stage, 'uv.lock'), lock);
  mkdirSync(join(cache, 'venv', 'bin'), { recursive: true });
  const mounted = mountCheckDeps(
    stage,
    root,
    'p',
    [{ ecosystem: 'uv', lockfileHash, state: 'ready', path: cache }],
    () => assert.fail('expected an existing cache'),
  );
  assert.ok(mounted.ok);
  assert.deepEqual(mounted.readOnly, [cache]);
  assert.equal(harnessPython(stage, mounted.env), join(cache, 'venv/bin/python'));
});

test('explicit and local supervisor paths take precedence over an ambient venv', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'baton-python-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const local = join(root, 'work/p0/venv/bin/python');
  const env = { VIRTUAL_ENV: join(root, 'other') };
  assert.equal(harnessPython(root, {}), local);
  assert.equal(harnessPython(root, { VIRTUAL_ENV: 'relative' }), local);
  mkdirSync(dirname(local), { recursive: true });
  writeFileSync(local, '');
  assert.equal(harnessPython(root, env), local);
  assert.equal(harnessPython(root, { ...env, BATON_PYTHON: '/chosen/python' }), '/chosen/python');
});

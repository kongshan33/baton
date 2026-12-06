import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanRecent, scanRoots } from '../../src/projects/recent.js';
test('Property 86: root/depth pruning, symlinks, TCC and both scan budgets', (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'scan-limits-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  for (const repo of [
    'direct',
    'other/tooDeep',
    'Code/a/b/c',
    'Code/x/y/z/tooDeep',
    'Code/.hidden/repo',
    'Code/vendor/repo',
    'Code/node_modules/repo',
    'Library/secret',
    'Downloads/secret',
    'Code/parent',
    'Code/parent/nested',
    'Code/worktree/nested',
    'Desktop/denied',
  ]) {
    fs.mkdirSync(join(home, repo, '.git'), { recursive: true });
  }
  fs.writeFileSync(join(home, 'Code/worktree/.git'), 'gitdir: elsewhere');
  fs.symlinkSync(join(home, 'other'), join(home, 'Projects'));
  const roots = scanRoots(home);
  const io = {
    ...fs,
    readdirSync: new Proxy(fs.readdirSync, {
      apply(fn, ctx, args) {
        if (args[0] === join(home, 'Desktop')) throw Object.assign(new Error(), { code: 'EPERM' });
        return Reflect.apply(fn, ctx, args);
      },
    }),
  };
  const result = scanRecent(io, () => 0, roots);
  assert.deepEqual(result.items.map((i) => i.name).sort(), ['c', 'direct', 'parent']);
  assert.deepEqual(result.skippedRoots, [{ root: join(home, 'Desktop'), reason: 'tcc_denied' }]);
  for (let n = 1; n <= 5; n++) {
    const r = scanRecent(io, () => 0, roots, { ms: 3000, dirs: n });
    assert.equal(r.listed, n);
    assert.equal(r.limitHit, 'dirs');
  }
  fs.mkdirSync(join(home, 'Documents', '.git'), { recursive: true });
  fs.mkdirSync(join(home, 'Documents', 'GitHub', 'hidden-below-repo', '.git'), { recursive: true });
  assert.ok(!scanRecent(io, () => 0, roots).items.some((i) => i.name === 'hidden-below-repo'));
  let now = 0;
  assert.equal(scanRecent(io, () => ++now, roots, { ms: 5, dirs: 2000 }).limitHit, 'time');
});

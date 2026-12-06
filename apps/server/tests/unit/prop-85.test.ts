import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanRecent, scanRoots } from '../../src/projects/recent.js';
test('Property 85: metadata scan only opens regular Git HEAD files for bounded reads', (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'recent-read-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  for (const name of ['regular', 'linked', 'large']) {
    const git = join(home, name, '.git');
    fs.mkdirSync(git, { recursive: true });
    fs.writeFileSync(join(home, name, 'private'), 'secret');
    if (name === 'linked') fs.symlinkSync(join(home, name, 'private'), join(git, 'HEAD'));
    else
      fs.writeFileSync(
        join(git, 'HEAD'),
        name === 'large' ? 'a'.repeat(300) : 'ref: refs/heads/main\n',
      );
  }
  const reads: string[] = [];
  const io = {
    ...fs,
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      assert.ok(Number(args[1]) & fs.constants.O_NOFOLLOW);
      reads.push(String(args[0]));
      return fs.openSync(...args);
    },
  };
  const result = scanRecent(io, () => 0, scanRoots(home));
  assert.equal(result.items.length, 3);
  assert.ok(reads.every((p) => p.endsWith('/.git/HEAD') && !p.includes('/linked/')));
  assert.deepEqual(result.items.find((r) => r.name === 'regular')?.head, { branch: 'main' });
});

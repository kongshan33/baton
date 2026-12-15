import test from 'node:test';
import assert from 'node:assert/strict';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { scenario } from '../support/scenario.js';
import { Reviews, treeDigest } from '../../src/workflow/reviews.js';
import { Workspaces, git } from '../../src/workspace/workspace.js';

function fixture(t: test.TestContext) {
  const h = scenario('normal');
  const { core, driver } = h.core();
  t.after(() => {
    driver.close();
    h.close();
  });
  const artifacts = join(h.dir, 'artifacts');
  mkdirSync(artifacts, { recursive: true });
  const ws = new Workspaces(core, artifacts);
  const reviews = new Reviews(core, driver, artifacts);
  const sub = join(h.workspace, 'docs', 'v2');
  mkdirSync(sub, { recursive: true });
  const link = join(sub, 'example.py');
  const target = '../../calc.py';
  const freeze = (base: string) => ws.freeze(h.id, true, { base });
  const tree = () => {
    git(h.workspace, ['add', '--', 'docs']);
    return git(h.workspace, ['write-tree']);
  };
  return { h, link, target, tree, freeze, artifacts, reviews };
}
test('review copy displays an unchanged tracked file link as its Git text and retains strict read-only checks', (t) => {
  const { h, link, target, tree, freeze, reviews } = fixture(t);
  symlinkSync(target, link);
  const candidate = freeze(tree());
  const a = reviews.prepare(candidate.id);
  const b = reviews.prepare(candidate.id);
  assert.equal(a.hash, b.hash);
  const copy = join(a.workspace, 'docs/v2/example.py');
  assert.ok(lstatSync(copy).isFile());
  assert.equal(readFileSync(copy, 'utf8'), target);
  assert.equal(readlinkSync(link), target);
  assert.deepEqual(
    readFileSync(join(a.workspace, 'calc.py')),
    readFileSync(join(h.workspace, 'calc.py')),
  );
  unlinkSync(copy);
  writeFileSync(copy, 'changed');
  assert.notEqual(treeDigest(a.workspace), a.hash);
  unlinkSync(copy);
  symlinkSync(target, copy);
  assert.throws(() => treeDigest(a.workspace), /symlink/);
});
for (const target of ['../../missing', '../../../outside', '/tmp', '..', '../../calc.py']) {
  test(
    'review rejects unsupported or newly introduced link ' +
      target +
      ' and cleans incomplete copies',
    (t) => {
      const { h, link, tree, freeze, artifacts, reviews } = fixture(t);
      symlinkSync(target, link);
      const base = target === '../../calc.py' ? git(h.workspace, ['rev-parse', 'HEAD']) : tree();
      const c = freeze(base);
      assert.throws(() => reviews.prepare(c.id), /unsupported review link/);
      assert.equal(readdirSync(artifacts).filter((n) => n.startsWith('review-')).length, 0);
    },
  );
}

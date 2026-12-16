import assert from 'node:assert/strict';
import test from 'node:test';
import { affected, plan } from '../test-plan.js';

test('focused plans include independent server and web checks and both Chrome suites', async () => {
  const fast = await plan('test:fast');
  assert.ok(fast.some((f) => f.endsWith('task-journal.test.ts')));
  assert.ok(fast.some((f) => f.endsWith('TaskJournal.test.tsx')));
  const browser = await plan('test:e2e');
  assert.deepEqual(
    browser.map((f) => f.split('/').at(-1)),
    ['mcp-draft-card.test.ts', 'web-e2e.test.ts'],
  );
  assert.ok(browser.every((file) => !fast.includes(file)));
});

test('changed plan follows reverse imports, cycles, new tests and conservative fallback', async () => {
  const server = 'apps/server/tests/unit/x.test.ts';
  const view = 'apps/web/src/View.test.tsx';
  const tests = [server, view, 'apps/web/src/other.test.ts'];
  const graph = new Map([
    [server, "import '../support/seed.js';"],
    ['apps/server/tests/support/seed.ts', "export * from '../../src/server/example.js';"],
    [view, "import('./View');"],
    ['apps/web/src/View.tsx', "import './style.css'; import './cycle';"],
    ['apps/web/src/cycle.ts', "import './View';"],
  ]);
  const select = (...paths: string[]) => affected(paths, tests, graph);
  assert.deepEqual(await select('apps/server/src/server/example.ts'), [server]);
  assert.deepEqual(await select('apps/web/src/style.css'), [view]);
  assert.deepEqual(await select(view, server), [server, view]);
  assert.deepEqual(await select('apps/web/src/unmapped.ts'), tests.slice(1));
  assert.deepEqual(await select('apps/server/src/store/store.ts'), tests);
  assert.deepEqual(await select('package-lock.json'), tests);
  assert.deepEqual(await select('README.md', 'docs/README.md'), []);
  assert.deepEqual(await select('apps/server/tests/fixtures/README.md'), [server]);
});

test('server pool serializes browsers and bounds concurrent delivery files without dropping work', async () => {
  const { schedule } = await import('../schedule.js');
  const files = [
    'web-e2e',
    'mcp-draft-card',
    'delivery-restart',
    'delivery-merge',
    'delivery-routing',
    'delivery-recovery',
    'layers',
    'gate',
  ].map((f) => f + '.test.js');
  for (const capacity of [1, 2, 4]) {
    const seen: string[] = [];
    const active = new Set<string>();
    let peak = 0;
    await schedule(files, capacity, async (file) => {
      seen.push(file);
      active.add(file);
      peak = Math.max(peak, active.size);
      const chrome = [...active].filter(
        (f) => f.startsWith('web-e2e') || f.startsWith('mcp-draft-card'),
      ).length;
      assert.ok(chrome <= 1);
      assert.ok(
        [...active].filter((f) => f.startsWith('delivery-')).length <=
          Math.max(1, capacity - 1 - chrome),
      );
      await new Promise((resolve) => setImmediate(resolve));
      active.delete(file);
    });
    assert.equal(peak, capacity);
    assert.deepEqual(seen.sort(), [...files].sort());
  }
});

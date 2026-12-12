import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import test from 'node:test';

// Use the checkboxes in the implementation plan as the only source of completion.
const plan = 'docs/internals/specs/coordinator-command-center/tasks.md';
const stages = ['41.1', '41.2', '41.3', '41.4', '41.5', '41.6'];
const read = (file: string) => readFileSync(file, 'utf8');
function parse(text: string) {
  return [...text.matchAll(/^- \[([ xX])\]\s+(?:\*\*)?(41\.\d+)\b(.*)$/gm)].map(
    ([, mark, id, detail]) => ({ id, done: mark !== ' ', detail }),
  );
}

function validate(rows: ReturnType<typeof parse>, handoff: string, readReport = read) {
  assert.deepEqual(
    rows.map((row) => row.id),
    stages,
    'keep all task 41 stages in order',
  );
  let next: string | undefined;
  for (const { id, done, detail } of rows) {
    if (!done) {
      next ??= id;
      continue;
    }
    assert.ok(!next, id + ' signed off before ' + next);
    const report = [...detail.matchAll(/\]\(([^)#]+\.md)(?:#[^)]*)?\)/g)]
      .map(([, link]) => resolve(dirname(plan), link))
      .find((file) => file.startsWith(resolve('docs/reports/p6') + sep));
    assert.ok(report, id + ' needs a linked phase report under docs/reports/p6 on the same line');
    assert.ok(readReport(report).includes(id), 'report must identify ' + id);
  }
  const current = handoff.split('\n')[0].match(/\b41\.\d+\b/)?.[0];
  assert.equal(current, next, 'TASK.md heading must identify the first open stage');
}

const rows = parse(read(plan));
test('delivery handoff matches the first open stage and signed-off stages link evidence', () => {
  validate(rows, read('TASK.md'));
});

test('delivery handoff rejects a skipped stage, missing evidence or stale pointer', () => {
  const open = parse(stages.map((id) => '- [ ] **' + id + '**').join('\n'));
  assert.throws(() => validate(open, '# 41.2'), /first open stage/);
  open[1].done = true;
  assert.throws(() => validate(open, '# 41.1'), /signed off before/);
  open[0].done = true;
  assert.throws(() => validate(open, '# 41.3'), /linked phase report/);
  for (const stage of open.slice(0, 2)) {
    stage.detail += ' [decision](../../../decisions/0019.md) [report](../../../reports/p6/test.md)';
  }
  assert.throws(() => validate(open, '# 41.3', () => '41.1'), /report must identify 41\.2/);
  validate(open, '# 41.3', () => '41.1 and 41.2');
});

// Keep repaired regressions running even if live evidence is still pending.
const checks = await import('../acceptance/trusted-delivery.js');
checks.mergeAcceptance();
checks.routingAcceptance();

await import('../acceptance/slow-check.test.js');
await import('../acceptance/operation-recovery.test.js');

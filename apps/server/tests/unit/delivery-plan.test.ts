// Decision 0027. A new session must be able to find the same architecture and scope by number.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const spec = 'docs/internals/specs/coordinator-command-center';
const plan = readFileSync(spec + '/tasks.md', 'utf8');
const cards = [...plan.matchAll(/^#### (41\.\d+) .+$/gm)].map((m) => m[1]);
const instruction = (...args: string[]) =>
  execFileSync(process.execPath, ['tools/task-41.mjs', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

test('task 41 retains the target decision, execution, reconciliation and read paths', () => {
  const text = readFileSync('docs/internals/architecture.md', 'utf8');
  const graph = text.match(/```mermaid\n(flowchart TD\n[\s\S]*?)\n```/)?.[1];
  assert.ok(graph);
  const svg = readFileSync('docs/internals/baton-target.svg', 'utf8');
  const nodes = [...graph.matchAll(/(\w+)\[\(?"([^"]+)"/g)];
  assert.equal(nodes.length, 14);
  for (const [, id, label] of nodes) {
    const group = svg.match(new RegExp('<g data-node="' + id + '"[^>]*>([\\s\\S]*?)</g>'))?.[1];
    assert.ok(group?.includes('>' + label + '</text>'), id + ' missing or mislabeled in SVG');
  }
  const edges = graph
    .replace(/\[.*?\]/g, '')
    .split('\n')
    .filter((line) => line.includes('-->'))
    .map((line) => line.trim().replace(/\s*-->\s*/, '-'))
    .sort();
  const visual = [...svg.matchAll(/data-edge="([^"]+)"/g)].map(([, edge]) => edge).sort();
  assert.deepEqual(visual, edges);
  assert.deepEqual(
    edges,
    [
      'UI-API',
      'API-CMD',
      'CMD-CORE',
      'CORE-S',
      'CORE-G',
      'CORE-M',
      'S-DB',
      'G-DB',
      'M-DB',
      'CORE-DB',
      'DB-Q',
      'Q-A',
      'Q-C',
      'Q-W',
      'A-R',
      'C-R',
      'W-R',
      'R-CORE',
      'DB-V',
      'V-UI',
    ].sort(),
  );
});

test('a number loads its own task, shared boundaries and evidence requirements', () => {
  assert.deepEqual(cards, ['41.1', '41.2', '41.3', '41.4', '41.5', '41.6']);
  const current = plan.match(/^- \[ \] \*\*(41\.\d+) /m)?.[1];
  if (current) assert.equal(instruction(), instruction(current));
  for (const id of cards) {
    const text = instruction(id);
    for (const required of [
      'DB → Q → A / C / W → R → CORE',
      '目标节点',
      '**前置**',
      '**入口**',
      '**边界**',
      '**验证**',
      '**证据**',
      '**每次交接**',
    ]) {
      assert.ok(text.includes(required), id + ' missing ' + required);
    }
    const steps = [...text.matchAll(/^- \*\*(41\.\d+\.\d+) /gm)].map((m) => m[1]);
    assert.ok(steps.length >= 5, id + ' is missing implementation steps');
    assert.deepEqual(
      steps,
      steps.map((_, i) => id + '.' + (i + 1)),
    );
    // 41.1 already has the original evidence table. Future sign-offs reference each new step.
    if (id !== '41.1') {
      const signed = plan
        .split('\n')
        .find((line) => line.toLowerCase().startsWith('- [x] **' + id + ' '));
      if (signed) {
        const link = signed.match(/\]\(([^)#]*reports\/p6\/[^)#]+\.md)/)?.[1];
        assert.ok(link, id + ' needs a report');
        const report = readFileSync(resolve(spec, link), 'utf8');
        const evidence = new Set(report.match(/\b41\.\d+\.\d+\b/g));
        for (const step of steps)
          assert.ok(evidence.has(step), 'missing evidence reference for ' + step);
      }
    }
  }
  assert.match(instruction('41.2.4'), /> 本轮 \*\*41\.2\.4 /);
  assert.throws(() => instruction('41.2.40'));
  assert.throws(() => instruction('41.9'));
});

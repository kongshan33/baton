// Covers design.md Property 23 (was tests/prop-23.test.ts).
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import fc from 'fast-check';
import { setup } from '../support/helpers.js';
import { Contexts, refreshValidity, type Memory } from '../../src/knowledge/context.js';
import { hash } from '../../src/domain/hash.js';
import {
  KNOWLEDGE_STATUSES,
  TerminalKnowledge,
  InvalidTransition,
  transition,
  type KnowledgeOp,
  type KnowledgeStatus,
} from '../../src/domain/knowledge.js';

const DAY = 86_400_000;
interface Entry {
  status: KnowledgeStatus;
  changeSource: boolean;
  changeDependency: boolean;
  expiresInDays: number | null;
}
const entry: fc.Arbitrary<Entry> = fc.record({
  status: fc.constantFrom<KnowledgeStatus>(...KNOWLEDGE_STATUSES),
  changeSource: fc.boolean(),
  changeDependency: fc.boolean(),
  expiresInDays: fc.option(fc.integer({ min: 1, max: 5 }), { nil: null }),
});

test('Property 23: after refresh, the default context holds exactly the still-valid active entries', () => {
  fc.assert(
    fc.property(
      fc.array(entry, { minLength: 1, maxLength: 8 }),
      fc.integer({ min: 0, max: 6 }),
      (entries, elapsedDays) => {
        const h = setup();
        try {
          const t = h.task();
          const ids = entries.map((e, i) => {
            const source = resolve(h.workspace, `note-${i}.md`);
            const dep = resolve(h.workspace, `dep-${i}.txt`);
            writeFileSync(source, `rule ${i}`);
            writeFileSync(dep, `interface ${i}`);
            const m: Memory = {
              id: `m${i}`,
              projectId: 'p',
              roles: ['developer'],
              source,
              sourceHash: hash(`rule ${i}`),
              content: `rule ${i}`,
              kind: 'rule',
              status: e.status,
              dependencies: [{ kind: 'module_interface', ref: dep, value: hash(`interface ${i}`) }],
              expiresAt: e.expiresInDays === null ? null : 1_000_000 + e.expiresInDays * DAY,
            };
            h.store.tx(() => {
              h.store.put('knowledge', m.id, m);
              if (m.status === 'active')
                h.store.db
                  .prepare('INSERT INTO knowledge_index VALUES (?,?,?)')
                  .run(m.id, 'p', m.content);
            });
            if (e.changeSource) writeFileSync(source, `edited ${i}`);
            if (e.changeDependency) writeFileSync(dep, `changed ${i}`);
            return m.id;
          });
          h.advanceTime(elapsedDays * DAY);
          const visible = new Contexts(h.core).search(
            { projectId: 'p', taskId: t.id, role: 'developer' },
            '',
          );
          const expected = entries
            .map((e, i) => ({ e, id: ids[i] }))
            .filter(
              ({ e }) =>
                e.status === 'active' &&
                !e.changeSource &&
                !e.changeDependency &&
                (e.expiresInDays === null || elapsedDays < e.expiresInDays),
            )
            .map((x) => x.id);
          assert.deepEqual(visible.map((m) => m.id).sort(), expected.sort());
          for (const [i, e] of entries.entries()) {
            const m = h.store.get<Memory>('knowledge', ids[i])!;
            assert.ok((KNOWLEDGE_STATUSES as readonly string[]).includes(m.status));
            if (e.status !== 'active') assert.equal(m.status, e.status);
            else if (e.changeSource || e.changeDependency) assert.equal(m.status, 'invalid');
            else if (e.expiresInDays !== null && elapsedDays >= e.expiresInDays)
              assert.equal(m.status, 'expired');
            // Invalid and expired entries keep their content and source.
            if (e.status === 'active' && (m.status === 'invalid' || m.status === 'expired')) {
              assert.equal(m.content, `rule ${i}`);
              assert.ok(m.source);
              assert.equal(m.statusHistory!.at(-1)!.to, m.status);
            }
          }
          // Refresh is idempotent.
          refreshValidity(h.store, 'p', h.core.now());
          assert.deepEqual(
            new Contexts(h.core)
              .search({ projectId: 'p', taskId: t.id, role: 'developer' }, '')
              .map((m) => m.id)
              .sort(),
            expected.sort(),
          );
        } finally {
          h.close();
        }
      },
    ),
    { numRuns: 30 },
  );
});

test('Property 23: transitions; verify only revives proposed, invalid and expired; retired only becomes deleted', () => {
  const ops: KnowledgeOp[] = ['verify', 'retire', 'delete', 'correct', 'invalidate', 'expire'];
  fc.assert(
    fc.property(
      fc.constantFrom<KnowledgeStatus>(...KNOWLEDGE_STATUSES),
      fc.array(fc.constantFrom(...ops), { maxLength: 10 }),
      (start, sequence) => {
        let s = start;
        for (const op of sequence) {
          const before = s;
          try {
            s = transition(s, op);
          } catch (e) {
            assert.ok(e instanceof TerminalKnowledge || e instanceof InvalidTransition);
            if (before === 'deleted' || (before === 'retired' && op !== 'delete'))
              assert.ok(e instanceof TerminalKnowledge);
            continue;
          }
          if (op === 'verify') {
            assert.ok(['proposed', 'invalid', 'expired'].includes(before));
            assert.equal(s, 'active');
          }
          if (before === 'retired') assert.equal(s, 'deleted');
          assert.notEqual(before, 'deleted');
        }
      },
    ),
    { numRuns: 1000 },
  );
});

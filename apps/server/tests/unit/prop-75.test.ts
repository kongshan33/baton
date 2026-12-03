// Feature: coordinator-command-center, Property 75: 提交消息往返与编辑保留
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { finalMessage, parseCommitMessage, printCommitMessage } from '../../src/git/message.js';

test('Property 75: parseCommitMessage/printCommitMessage round-trip and finalMessage preserves user subject & custom body while updating Baton facts', () => {
  fc.assert(
    fc.property(
      fc.stringMatching(/^[a-z]{3,6}: [a-z0-9 ]{4,40}$/),
      fc.stringMatching(/^[A-Za-z0-9 ]{5,40}$/),
      fc.integer({ min: 1, max: 10 }),
      (subject, customBody, specVer) => {
        const userEdited = `${subject}\n\n${customBody}\n\nSpec-Version: 0\nChecks: 0/0 passed\n\nCo-authored-by: Bob <bob@example.com>\nBaton-Task: old\n`;
        const parsed1 = parseCommitMessage(userEdited);
        const reprinted = printCommitMessage(parsed1);
        const parsed2 = parseCommitMessage(reprinted);
        assert.deepEqual(parsed2, parsed1);

        const fin = finalMessage(userEdited, {
          taskId: 't-new',
          specVersion: specVer,
          title: 'ignored title',
          changedFiles: ['src/a.ts'],
          checksPassed: 5,
          checksTotal: 5,
          checkSetVersion: 2,
          agentLabel: 'codex 0.172.0',
          reviewerLabel: 'antigravity',
        });
        const finParsed = parseCommitMessage(fin);
        assert.equal(finParsed.subject, subject);
        assert.ok(finParsed.bodyParagraphs.some((p) => p.includes(customBody.trim())));
        assert.ok(fin.includes(`Spec-Version: ${specVer}`));
        assert.ok(fin.includes('Checks: 5/5 passed (check set v2)'));
        assert.ok(finParsed.trailers.some((t) => t.key === 'Co-authored-by'));
        assert.ok(finParsed.trailers.some((t) => t.key === 'Baton-Task' && t.value === 't-new'));
      },
    ),
    { numRuns: 100 },
  );
});

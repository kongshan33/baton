// Feature: coordinator-command-center, Property 74: 提交消息遵循规则
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  buildCommitMessage,
  parseCommitMessage,
  validateCommitMessageRules,
} from '../../src/git/message.js';

test('Property 74: buildCommitMessage satisfies Conventional Commits rules, header length <= maxHeader, lowercase subject, no trailing period', () => {
  fc.assert(
    fc.property(
      fc.stringMatching(/^[A-Za-z][A-Za-z0-9 ]{2,90}$/),
      fc.constantFrom('feat', 'fix', 'docs', 'test', 'refactor'),
      fc.integer({ min: 40, max: 72 }),
      (title, commitType, maxLen) => {
        const rules = {
          commitlint: {
            typeEnum: ['feat', 'fix', 'docs', 'test', 'refactor'],
            headerMaxLength: maxLen,
            subjectCase: 'lower-case' as const,
            subjectFullStop: 'never' as const,
          },
        };
        const built = buildCommitMessage(
          {
            taskId: 't-74',
            specVersion: 2,
            title: title + '.',
            commitType,
            changedFiles: ['src/app.ts'],
            checksPassed: 3,
            checksTotal: 3,
            checkSetVersion: 1,
            agentLabel: 'codex 0.172.0',
            reviewerLabel: 'antigravity (L3)',
          },
          rules,
        );
        const parsed = parseCommitMessage(built.text);
        assert.ok(Array.from(parsed.subject).length <= maxLen);
        assert.equal(parsed.subject.endsWith('.'), false);
        assert.deepEqual(validateCommitMessageRules(built.text, rules), []);
      },
    ),
    { numRuns: 100 },
  );
});

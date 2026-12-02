// P6 task 23.15: Property 103 — local session selection is strictly read-only, cwd-filtered, redacted, and never leaks into handoffs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hash } from '../../src/domain/hash.js';
import { Store } from '../../src/store/store.js';
import {
  draftSessionList,
  draftSessionRead,
  encodeClaudeProjectDir,
  SessionError,
  SessionListingCache,
} from '../../src/workflow/sessions.js';
import type { Task } from '../../src/domain/types.js';

function snapshotFiles(paths: string[]): Record<string, { sha256: string; mtimeMs: number }> {
  const out: Record<string, { sha256: string; mtimeMs: number }> = {};
  for (const p of paths) {
    const st = statSync(p);
    out[p] = { sha256: hash(readFileSync(p)), mtimeMs: st.mtimeMs };
  }
  return out;
}

test('Property 103: draftSessionList and draftSessionRead never modify session files, strip tool payloads, redact secrets, and reject unsupported formats with 422', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-p103-'));
  const home = join(dir, 'home');
  const repoA = join(dir, 'repo-a');
  const repoB = join(dir, 'repo-b');
  const stateDir = join(dir, 'state');
  mkdirSync(home, { recursive: true });
  mkdirSync(repoA, { recursive: true });
  mkdirSync(repoB, { recursive: true });
  const repoAReal = realpathSync(repoA);
  const repoBReal = realpathSync(repoB);
  const store = new Store(join(stateDir, 'state.db'));

  try {
    // Seed DRAFT task for import test.
    const now = Date.now();
    const task: Task = {
      id: 't-p103',
      projectId: 'p1',
      goal: 'Initial',
      scope: '',
      acceptance: [],
      workspace: '',
      status: 'DRAFT',
      phase: 'PLAN',
      version: 0,
      specVersion: 1,
      authorization: { version: 0, source: 'unconfirmed', workspaces: [], actions: [] },
      activeRun: null,
      stopRequested: null,
      inputSeq: 0,
      spentMs: 0,
      accountedAt: now,
      maxMs: 60_000,
      phaseMs: 30_000,
      maxAttempts: 3,
      repairRounds: 0,
      maxRepairs: 2,
      maxUnits: null,
      units: 0,
      error: null,
    };
    store.tx(() => store.put('tasks', task.id, task));

    const claudeDir = join(home, '.claude', 'projects', encodeClaudeProjectDir(repoAReal));
    const codexDir = join(home, '.codex', 'sessions', '2026', '12', '02');
    mkdirSync(claudeDir, { recursive: true });
    mkdirSync(codexDir, { recursive: true });

    const secretArb = fc.constantFrom(
      'sk-ant-1234567890abcdefghij123456',
      'ghp_1234567890abcdefghijklmnopqrstuvwxyz12',
      'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456ghi789',
      'postgres://admin:supersecretpass@db.internal:5432/prod',
    );

    let iter = 0;
    fc.assert(
      fc.property(secretArb, fc.string({ minLength: 3, maxLength: 40 }), (secret, topic) => {
        iter++;
        const cleanTopic = topic.replace(/[\r\n]/g, ' ');
        const claudeFile = join(claudeDir, `sess-${iter}.jsonl`);
        const codexMatchFile = join(codexDir, `rollout-match-${iter}.jsonl`);
        const codexOtherFile = join(codexDir, `rollout-other-${iter}.jsonl`);
        const unsupportedFile = join(claudeDir, `unsupported-${iter}.jsonl`);

        writeFileSync(
          claudeFile,
          [
            JSON.stringify({
              type: 'user',
              cwd: repoAReal,
              timestamp: '2026-12-02T10:00:00Z',
              message: {
                role: 'user',
                content: [
                  { type: 'text', text: `Discuss ${cleanTopic} using ${secret}` },
                  {
                    type: 'tool_use',
                    name: 'Bash',
                    input: { command: 'TOOL_PAYLOAD_MUST_NOT_APPEAR' },
                  },
                ],
              },
            }),
            JSON.stringify({
              type: 'assistant',
              cwd: repoAReal,
              timestamp: '2026-12-02T10:01:00Z',
              message: {
                role: 'assistant',
                content: [{ type: 'text', text: `Agreed on ${cleanTopic}` }],
              },
            }),
          ].join('\n') + '\n',
          'utf8',
        );

        writeFileSync(
          codexMatchFile,
          [
            JSON.stringify({
              type: 'session_meta',
              payload: { cwd: repoAReal, timestamp: '2026-12-02T11:00:00Z' },
            }),
            JSON.stringify({
              type: 'response_item',
              payload: {
                type: 'message',
                role: 'user',
                content: [{ type: 'input_text', text: `Codex note ${secret}` }],
              },
            }),
          ].join('\n') + '\n',
          'utf8',
        );

        // Other repo session must be filtered out by cwd.
        writeFileSync(
          codexOtherFile,
          [
            JSON.stringify({
              type: 'session_meta',
              payload: { cwd: repoBReal, timestamp: '2026-12-02T12:00:00Z' },
            }),
            JSON.stringify({
              type: 'response_item',
              payload: {
                type: 'message',
                role: 'user',
                content: [{ type: 'input_text', text: 'OTHER_REPO_SECRET_TEXT' }],
              },
            }),
          ].join('\n') + '\n',
          'utf8',
        );

        // Unsupported format version must report formatSupported: false and throw 422 on read.
        writeFileSync(
          unsupportedFile,
          JSON.stringify({ formatVersion: 'claude-jsonl-v99', cwd: repoAReal, type: 'user' }) +
            '\n',
          'utf8',
        );

        const allFiles = [claudeFile, codexMatchFile, codexOtherFile, unsupportedFile];
        const before = snapshotFiles(allFiles);

        const cache = new SessionListingCache();
        const listed = draftSessionList({
          projectRepoPath: repoA,
          homeDir: home,
          cache,
        });

        // Must never include repoB sessions.
        assert.ok(!listed.items.some((i) => i.title.includes('OTHER_REPO_SECRET_TEXT')));

        const claudeSupported = listed.items.find(
          (i) =>
            i.harness === 'claude' &&
            i.formatSupported &&
            i.title.includes(cleanTopic.slice(0, 10)),
        );
        assert.ok(claudeSupported, 'matching claude session should be listed');

        const readRes = draftSessionRead({
          sessionRef: claudeSupported.sessionRef,
          projectRepoPath: repoA,
          cache,
          store,
          taskId: task.id,
          stateDir,
        });

        // Secrets redacted, tool payloads stripped.
        assert.ok(!readRes.redactedMarkdown.includes(secret));
        assert.ok(!readRes.redactedMarkdown.includes('TOOL_PAYLOAD_MUST_NOT_APPEAR'));
        assert.ok(readRes.redactedMarkdown.includes('[REDACTED]'));
        assert.ok(readRes.contentRef);

        // Unsupported format returns 422 session_format_unsupported.
        const unsup = listed.items.find((i) => !i.formatSupported);
        assert.ok(unsup);
        assert.throws(
          () =>
            draftSessionRead({
              sessionRef: unsup.sessionRef,
              projectRepoPath: repoA,
              cache,
            }),
          (err: unknown) =>
            err instanceof SessionError &&
            err.status === 422 &&
            err.code === 'session_format_unsupported',
        );

        // Invalid sessionRef rejected.
        assert.throws(
          () =>
            draftSessionRead({
              sessionRef: 'sref-forged',
              projectRepoPath: repoA,
              cache,
            }),
          (err: unknown) => err instanceof SessionError && err.status === 400,
        );

        // Session directory files are byte-for-byte identical with identical mtimes.
        const after = snapshotFiles(allFiles);
        assert.deepEqual(after, before);
      }),
      { numRuns: 15 },
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

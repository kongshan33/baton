// Feature: coordinator-command-center, Property 62: 任务列表的搜索、筛选与分组与朴素模型一致
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { Store } from '../../src/store/store.js';
import {
  formatLocalDate,
  tasksList,
  type StatusFilter,
  type TaskListRow,
} from '../../src/server/task-list.js';
import { ApiError, type Principal } from '../../src/server/types.js';
import type { CheckRun, Status, Task } from '../../src/domain/types.js';

const ALL_STATUSES: Status[] = [
  'DRAFT',
  'QUEUED',
  'RUNNING',
  'WAITING_INPUT',
  'PAUSED',
  'RECOVERING',
  'DONE',
  'FAILED',
  'CANCELLED',
];

const FILTERS: StatusFilter[] = [
  'all',
  'in_progress',
  'needs_you',
  'done',
  'done_unmerged',
  'merged',
  'failed',
  'cancelled',
];

const QUERIES = [
  '',
  '合',
  '合并',
  '合并队列',
  'foo',
  'FOO',
  'bar_baz',
  '100%',
  'a"b',
  'x*y',
  'p\\q',
  '特殊_字符%测试',
];

const TIMEZONES = ['UTC', 'Asia/Shanghai', 'America/New_York'];

function asciiLower(s: string): string {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

test('Property 62: tasks_list search, statusFilter, ordering, localDate, reverted, and evidencePurged match naive model', () => {
  fc.assert(
    fc.property(
      fc.array(
        fc.record({
          title: fc.constantFrom(
            '合并队列优化',
            'Fix FooBar_baz 100%',
            '处理 a"b 与 x*y 路径 p\\q',
            '特殊_字符%测试任务',
            '普通任务',
          ),
          goal: fc.constantFrom('完成合并逻辑', 'Support FOO mode', 'Handle p\\q and 100%'),
          scope: fc.constantFrom('src/server/', 'apps/web/'),
          acceptance: fc.constantFrom('测试通过', 'bar_baz passes'),
          status: fc.constantFrom(...ALL_STATUSES),
          ts: fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2026, 0, 10) }),
          mergeState: fc.constantFrom('none', 'queued', 'conflict', 'merged', 'reverted'),
          purged: fc.boolean(),
        }),
        { minLength: 1, maxLength: 15 },
      ),
      fc.constantFrom(...QUERIES),
      fc.constantFrom(...FILTERS),
      fc.constantFrom(...TIMEZONES),
      fc.integer({ min: 1, max: 5 }),
      (specs, query, statusFilter, timeZone, pageSize) => {
        const dir = mkdtempSync(join(tmpdir(), 'baton-prop62-'));
        const store = new Store(join(dir, 'control.sqlite'));
        try {
          const projectId = 'proj-main';
          const caller: Principal = {
            id: 'owner',
            role: 'owner',
            tokenHash: 'test-hash',
            projects: ['*'],
          };

          store.tx(() => {
            specs.forEach((s, idx) => {
              const id = `t-${String(idx).padStart(3, '0')}`;
              const task: Task = {
                id,
                projectId,
                title: s.title,
                goal: s.goal,
                scope: s.scope,
                acceptance: [s.acceptance],
                workspace: '/tmp/ws',
                status: s.status,
                phase: 'IMPLEMENT',
                version: 1,
                specVersion: 1,
                authorization: {
                  version: 1,
                  source: 'test',
                  workspaces: ['/tmp/ws'],
                  actions: ['launch', 'deliver'],
                },
                activeRun: null,
                stopRequested: null,
                inputSeq: 0,
                spentMs: 5000,
                accountedAt: s.ts,
                maxMs: 60_000,
                phaseMs: 30_000,
                maxAttempts: 5,
                repairRounds: 0,
                maxRepairs: 2,
                maxUnits: null,
                units: 0,
                error: null,
                createdAt: s.ts,
                statusChangedAt: s.ts,
              };
              store.put('tasks', id, task);

              if (s.mergeState !== 'none') {
                const isMergedOrReverted = s.mergeState === 'merged' || s.mergeState === 'reverted';
                store.sql(
                  `INSERT INTO merge_entries(
                    id, project_id, task_id, candidate_id, position, state, idempotency_key,
                    target_branch, check_set_version, squash_revision, merged_revision,
                    pre_merge_base, reverted_by_task_id, created_at, updated_at
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                  `me-${idx}`,
                  projectId,
                  id,
                  `cand-${idx}`,
                  idx + 1,
                  s.mergeState,
                  `idem-${idx}`,
                  'main',
                  isMergedOrReverted ? 1 : null,
                  isMergedOrReverted ? 'rev1' : null,
                  isMergedOrReverted ? 'rev1' : null,
                  isMergedOrReverted ? 'rev0' : null,
                  s.mergeState === 'reverted' ? 'rev-task' : null,
                  s.ts,
                  s.ts,
                );
              }

              if (s.purged) {
                const chk: CheckRun = {
                  id: `chk-${idx}`,
                  taskId: id,
                  candidateId: `cand-${idx}`,
                  definitionHash: 'h',
                  argv: ['npm', 'test'],
                  exitCode: 0,
                  passed: true,
                  error: null,
                  stdout: '',
                  stderr: '',
                  startedAt: s.ts,
                  purgedAt: s.ts + 1000,
                };
                store.put('checks', chk.id, chk);
              }
            });
          });

          // Collect all pages from tasksList
          const actual: TaskListRow[] = [];
          let cursor: string | undefined;
          do {
            const page = tasksList(store, caller, {
              projectId,
              query,
              statusFilter,
              cursor,
              limit: pageSize,
              timeZone,
            });
            actual.push(...page.rows);
            cursor = page.nextCursor ?? undefined;
          } while (cursor);

          // Naive reference model
          const qLower = asciiLower(query);
          const terminalSet = new Set<Status>(['DONE', 'FAILED', 'CANCELLED']);
          const expected = specs
            .map((s, idx) => {
              const id = `t-${String(idx).padStart(3, '0')}`;
              const contractText = `${s.goal} ${s.scope} ${s.acceptance}`;
              const matchesQuery =
                query.length === 0 ||
                asciiLower(s.title).includes(qLower) ||
                asciiLower(contractText).includes(qLower);

              const isNeedsYou =
                (!terminalSet.has(s.status) && s.status === 'WAITING_INPUT') ||
                s.mergeState === 'conflict';
              const isMerged = s.mergeState === 'merged' || s.mergeState === 'reverted';

              let matchesFilter = true;
              if (statusFilter === 'in_progress') {
                matchesFilter = !terminalSet.has(s.status) && !isNeedsYou;
              } else if (statusFilter === 'needs_you') {
                matchesFilter = isNeedsYou;
              } else if (statusFilter === 'done') {
                matchesFilter = s.status === 'DONE';
              } else if (statusFilter === 'done_unmerged') {
                matchesFilter = s.status === 'DONE' && !isMerged;
              } else if (statusFilter === 'merged') {
                matchesFilter = s.status === 'DONE' && isMerged;
              } else if (statusFilter === 'failed') {
                matchesFilter = s.status === 'FAILED';
              } else if (statusFilter === 'cancelled') {
                matchesFilter = s.status === 'CANCELLED';
              }

              return {
                taskId: id,
                ts: s.ts,
                reverted: s.mergeState === 'reverted',
                evidencePurged: s.purged,
                localDate: formatLocalDate(s.ts, timeZone),
                include: matchesQuery && matchesFilter,
              };
            })
            .filter((x) => x.include)
            .sort((a, b) => (b.ts !== a.ts ? b.ts - a.ts : a.taskId < b.taskId ? 1 : -1));

          assert.deepEqual(
            actual.map((r) => ({
              taskId: r.taskId,
              reverted: r.reverted,
              evidencePurged: r.evidencePurged,
              localDate: r.localDate,
              statusChangedAt: r.statusChangedAt,
            })),
            expected.map((e) => ({
              taskId: e.taskId,
              reverted: e.reverted,
              evidencePurged: e.evidencePurged,
              localDate: e.localDate,
              statusChangedAt: e.ts,
            })),
          );
        } finally {
          store.close();
          rmSync(dir, { recursive: true, force: true });
        }
      },
    ),
    { numRuns: 60 },
  );
});

test('Property 62: mismatched cursor params digest returns 400', () => {
  const dir = mkdtempSync(join(tmpdir(), 'baton-prop62-cursor-'));
  const store = new Store(join(dir, 'control.sqlite'));
  try {
    const caller: Principal = {
      id: 'owner',
      role: 'owner',
      tokenHash: 'test-hash',
      projects: ['*'],
    };
    store.tx(() => {
      for (let i = 0; i < 3; i++) {
        const t: Task = {
          id: `t-${i}`,
          projectId: 'p1',
          goal: `Goal ${i}`,
          scope: 'src/',
          acceptance: ['ok'],
          workspace: '/tmp/ws',
          status: 'DONE',
          phase: 'FINALIZE',
          version: 1,
          specVersion: 1,
          authorization: {
            version: 1,
            source: 't',
            workspaces: ['/tmp/ws'],
            actions: ['launch', 'deliver'],
          },
          activeRun: null,
          stopRequested: null,
          inputSeq: 0,
          spentMs: 0,
          accountedAt: 1000 + i,
          maxMs: 60_000,
          phaseMs: 30_000,
          maxAttempts: 5,
          repairRounds: 0,
          maxRepairs: 2,
          maxUnits: null,
          units: 0,
          error: null,
          createdAt: 1000 + i,
          statusChangedAt: 1000 + i,
        };
        store.put('tasks', t.id, t);
      }
    });
    const page1 = tasksList(store, caller, { projectId: 'p1', limit: 1, statusFilter: 'all' });
    assert.ok(page1.nextCursor);
    assert.throws(
      () =>
        tasksList(store, caller, {
          projectId: 'p1',
          limit: 1,
          statusFilter: 'failed',
          cursor: page1.nextCursor!,
        }),
      (err: unknown) => err instanceof ApiError && err.status === 400,
    );
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

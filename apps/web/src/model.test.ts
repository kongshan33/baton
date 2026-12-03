import { describe, expect, it } from 'vitest';
import {
  allTasksUrl,
  currentNeed,
  deriveNeeds,
  deriveRows,
  greeting,
  localNeedItems,
  mood,
  needHref,
  taskUrl,
} from './model';
import { buildConsolePageUrl, readConsolePage } from './navigate';
import type { TodayTask, TodayView } from './types';
const task = (patch: Partial<TodayTask> = {}): TodayTask => ({
  id: 't1',
  goal: '目标',
  phase: 'IMPLEMENT',
  status: 'RUNNING',
  spentMs: 0,
  error: null,
  ...patch,
});
const view = (tasks: TodayTask[], requests: TodayView['requests'] = []): TodayView => ({
  tasks,
  requests,
});
describe('deriveNeeds', () => {
  it('makes one card per open question', () => {
    const needs = deriveNeeds(
      view(
        [task()],
        [
          { id: 'r1', taskId: 't1', question: '问题一' },
          { id: 'r2', taskId: 't1', question: '问题二' },
        ],
      ),
    );
    expect(needs.map((n) => [n.id, n.kind, n.text])).toEqual([
      ['r1', '待答复', '问题一'],
      ['r2', '待答复', '问题二'],
    ]);
  });
  it('adds a generic card for drafts and waiting tasks that have no question', () => {
    const needs = deriveNeeds(
      view([
        task({ id: 'd', status: 'DRAFT' }),
        task({ id: 'w', status: 'WAITING_INPUT', error: '额度已用尽' }),
        task({ id: 'x', status: 'WAITING_INPUT' }),
        task({ id: 'ok', status: 'RUNNING' }),
      ]),
    );
    expect(needs.map((n) => [n.id, n.kind, n.text])).toEqual([
      ['d', '草稿', '请查看任务范围和验收条件，确认后启动。'],
      ['w', '待处理', '额度已用尽'],
      ['x', '待处理', '请查看任务详情，确认是否继续推进。'],
    ]);
  });
  it('does not add a generic card when a question already exists', () => {
    const needs = deriveNeeds(
      view([task({ status: 'WAITING_INPUT' })], [{ id: 'r', taskId: 't1', question: 'q' }]),
    );
    expect(needs).toHaveLength(1);
  });
});
describe('deriveRows', () => {
  it('describes phase, state and the open question', () => {
    const [row] = deriveRows(
      view(
        [task({ status: 'WAITING_INPUT', phase: 'PLAN', spentMs: 125000 })],
        [{ id: 'r', taskId: 't1', question: '继续吗？' }],
      ),
    );
    expect(row.description).toBe('整理契约 · 等待处理 · 继续吗？');
    expect(row.warn).toBe(true);
    expect(row.minutes).toBe(2);
  });
  it('shows finished steps, the current one and untouched ones', () => {
    const [row] = deriveRows(view([task({ phase: 'REVIEW' })]));
    expect(row.dots).toEqual(['done', 'done', 'done', 'cur', '']);
    expect(row.lines).toEqual([true, true, true, true, false]);
  });
  it('treats a repair round as the development step', () => {
    expect(deriveRows(view([task({ phase: 'REPAIR' })]))[0].dots).toEqual([
      'done',
      'cur',
      '',
      '',
      '',
    ]);
  });
  it('marks the current step as needing attention when waiting', () => {
    expect(deriveRows(view([task({ status: 'WAITING_INPUT' })]))[0].dots[1]).toBe('need');
    expect(deriveRows(view([task({ status: 'PAUSED' })]))[0].dots[1]).toBe('');
  });
  it('falls back to the raw phase and status names', () => {
    const [row] = deriveRows(view([task({ phase: 'X' as never, status: 'Y' as never })]));
    expect(row.description).toBe('X · Y');
  });
});
describe('mood', () => {
  it('prefers asking for the user over working', () => {
    const data = view([task()], [{ id: 'r', taskId: 't1', question: 'q' }]);
    expect(mood(deriveNeeds(data), data)).toBe('need');
  });
  it('works while something runs and is idle otherwise', () => {
    expect(mood([], view([task()]))).toBe('work');
    expect(mood([], view([task({ status: 'PAUSED' })]))).toBe('idle');
    expect(mood([], view([]))).toBe('idle');
  });
});
describe('currentNeed', () => {
  const needs = deriveNeeds(
    view([task({ id: 'a', status: 'DRAFT' }), task({ id: 'b', status: 'DRAFT' })]),
  );
  it('shows the first card that was not deferred', () => {
    expect(currentNeed(needs, [])?.id).toBe('a');
    expect(currentNeed(needs, ['a'])?.id).toBe('b');
  });
  it('shows the longest-deferred card when all are deferred', () => {
    expect(currentNeed(needs, ['b', 'a'])?.id).toBe('b');
  });
  it('returns nothing without cards', () => {
    expect(currentNeed([], [])).toBeUndefined();
  });
});
describe('greeting and links', () => {
  it.each([
    [5, '早上好'],
    [10, '早上好'],
    [11, '中午好'],
    [12, '中午好'],
    [13, '下午好'],
    [17, '下午好'],
    [18, '晚上好'],
    [23, '晚上好'],
  ])('at %i o’clock says %s', (hour, word) => {
    expect(greeting(hour)).toBe(word + '，今天交给 Baton 什么？');
  });
  it('builds in-page all-tasks and task URLs by status', () => {
    expect(allTasksUrl('p 1')).toBe('/?project=p+1&allTasks=1');
    expect(taskUrl('p', { id: 't-draft', status: 'DRAFT' })).toBe('/?project=p&draft=t-draft');
    expect(taskUrl('p', { id: 't-done', status: 'DONE' })).toBe('/?project=p&report=t-done');
    expect(taskUrl('p', { id: 't-fail', status: 'FAILED' })).toBe('/?project=p&report=t-fail');
    expect(taskUrl('p', { id: 't-cancel', status: 'CANCELLED' })).toBe(
      '/?project=p&report=t-cancel',
    );
    expect(taskUrl('p', { id: 't-run', status: 'RUNNING' })).toBe('/?project=p&running=t-run');
    expect(taskUrl('p', { id: 't-any' })).toBe('/?project=p&running=t-any');
  });
});

describe('needHref and console page routing', () => {
  it('routes draft and open_question items to in-page draft view', () => {
    expect(
      needHref({
        projectId: 'baton',
        taskId: 't-fb9513d4',
        kind: 'open_question',
        link: '/?project=baton&task=t-fb9513d4',
      }),
    ).toBe('/?project=baton&draft=t-fb9513d4');
    expect(
      needHref({
        projectId: 'baton',
        taskId: 't-draft',
        kind: '草稿',
        link: '/?project=baton&draft=t-draft',
      }),
    ).toBe('/?project=baton&draft=t-draft');
  });

  it('routes human_acceptance and report links to in-page report view', () => {
    expect(
      needHref({
        projectId: 'baton',
        taskId: 't-done',
        kind: 'human_acceptance',
        link: '/?project=baton&task=t-done',
      }),
    ).toBe('/?project=baton&report=t-done');
    expect(
      needHref({
        projectId: 'baton',
        taskId: 't-rep',
        kind: 'waiting_input',
        link: '/?project=baton&report=t-rep',
      }),
    ).toBe('/?project=baton&report=t-rep');
  });

  it('routes non-draft task items to in-page running view while keeping merge links', () => {
    expect(
      needHref({
        projectId: 'baton',
        taskId: 't-run',
        kind: 'waiting_input',
        link: '/?project=baton&task=t-run',
      }),
    ).toBe('/?project=baton&running=t-run');
    expect(
      needHref({
        projectId: 'baton',
        taskId: 't-merge',
        kind: 'waiting_input',
        link: '/?project=baton&view=merge&task=t-merge',
      }),
    ).toBe('/?project=baton&view=merge&task=t-merge');
  });

  it('keeps settings links for check_set_proposal and dependency_cache_proposal', () => {
    expect(
      needHref({
        projectId: 'baton',
        taskId: null,
        kind: 'check_set_proposal',
        link: '/?project=baton&view=settings&proposal=prop-1',
      }),
    ).toBe('/?project=baton&view=settings&proposal=prop-1');
    expect(
      needHref({
        projectId: 'baton',
        taskId: null,
        kind: 'dependency_cache_proposal',
        link: '/?project=baton&view=settings&ecosystem=npm&lockfileHash=abc',
      }),
    ).toBe('/?project=baton&view=settings&ecosystem=npm&lockfileHash=abc');
  });

  it('builds draft/running links for localNeedItems', () => {
    const needs = deriveNeeds(
      view([task({ id: 'd1', status: 'DRAFT' }), task({ id: 'w1', status: 'WAITING_INPUT' })]),
    );
    const items = localNeedItems(needs, { id: 'p', name: 'P' });
    expect(items.map((i) => i.link)).toEqual(['/?project=p&draft=d1', '/?project=p&running=w1']);
  });

  it('parses and builds settings ConsolePage URLs', () => {
    expect(readConsolePage('?project=baton&view=settings&proposal=prop-1')).toEqual({
      kind: 'settings',
      section: 'checks',
      proposalId: 'prop-1',
    });
    expect(readConsolePage('?project=baton&view=settings&ecosystem=npm&lockfileHash=h1')).toEqual({
      kind: 'settings',
      section: 'deps',
      ecosystem: 'npm',
      lockfileHash: 'h1',
    });
    expect(readConsolePage('?project=baton&panel=checks')).toEqual({
      kind: 'settings',
      section: 'checks',
    });
    expect(
      buildConsolePageUrl(
        { kind: 'settings', section: 'checks', proposalId: 'prop-1' },
        '?project=baton&draft=t1',
      ),
    ).toBe('/?project=baton&view=settings&section=checks&proposal=prop-1');
    expect(
      buildConsolePageUrl({ kind: 'home' }, '?project=baton&view=settings&proposal=prop-1'),
    ).toBe('/?project=baton');
  });
});

import { describe, expect, it } from 'vitest';
import { currentNeed, deriveNeeds, deriveRows, greeting, mood, workspaceUrl } from './model';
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
  it('links to the legacy workspace, with the task when given', () => {
    expect(workspaceUrl('p 1')).toBe('/workspace?project=p+1');
    expect(workspaceUrl('p', 't')).toBe('/workspace?project=p&task=t');
  });
});

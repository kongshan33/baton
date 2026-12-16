import { useState } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import {
  TaskJournal,
  TaskSteps,
  formatTaskDuration,
  formatTaskTime,
} from './components/TaskJournal';
import { CodeBlock } from './components/CodeBlock';
import { EvidenceViewer } from './components/EvidenceViewer';
import { InlinePanel, TaskDetail, type DetailTab } from './components/TaskDetail';
import { setLocale } from './i18n';
import type { TaskJournalEntry } from './types';

const task = {
  id: 'task',
  status: 'RUNNING',
  phase: 'IMPLEMENT',
  stopRequested: null,
  specVersion: 2,
} as const;
const now = new Date(2026, 5, 10, 15, 32, 47).getTime();
function entry(id: string, patch: Partial<TaskJournalEntry> = {}): TaskJournalEntry {
  return {
    id,
    actor: 'Baton',
    at: now,
    phase: 'IMPLEMENT',
    label: id,
    source: 'system',
    tone: 'neutral',
    specVersion: 2,
    ...patch,
  };
}

it('shows only three latest rows, keeps an open receipt and focus during polling, and reveals updates on demand', async () => {
  const user = userEvent.setup();
  const onOpenHistory = vi.fn();
  const onTarget = vi.fn();
  const journal = [
    entry('整理范围', { at: now - 3000, phase: 'PLAN' }),
    entry('运行开发任务', { at: now - 2000, source: 'execution', actor: 'Agent' }),
    entry('生成检查点', {
      at: now - 1000,
      source: 'checkpoint',
      details: ['记录在工作区'],
      target: 'checkpoints',
    }),
    entry('保存改动'),
  ];
  const renderFeed = (items: TaskJournalEntry[]) => (
    <TaskJournal
      detail={{ task, journal: items }}
      onOpenHistory={onOpenHistory}
      onTarget={onTarget}
    />
  );
  const { rerender } = render(renderFeed(journal));
  expect(screen.queryByText('整理范围')).toBeNull();
  expect(screen.getByText('运行开发任务')).toBeVisible();
  await user.click(screen.getByText('生成检查点'));
  const summary = screen.getByText('生成检查点').closest('summary');
  expect(summary).toHaveFocus();
  expect(screen.getByText('记录在工作区')).toBeVisible();
  rerender(renderFeed([entry('派发检查', { at: now + 1000, phase: 'VERIFY' }), ...journal]));
  expect(screen.queryByText('派发检查')).toBeNull();
  expect(summary).toHaveFocus();
  await user.click(screen.getByRole('button', { name: '查看任务记录' }));
  expect(onTarget).toHaveBeenCalledWith('checkpoints');
  await user.click(screen.getByRole('button', { name: '查看 1 条新进展' }));
  await waitFor(() => expect(screen.getByText('派发检查').closest('summary')).toHaveFocus());
  await user.click(screen.getByRole('button', { name: '全部记录' }));
  expect(onOpenHistory).toHaveBeenCalledWith();
});

it('groups only adjacent compatible checks, retaining timestamps and the original candidate binding', async () => {
  const user = userEvent.setup();
  const onTarget = vi.fn();
  const check = {
    phase: 'VERIFY',
    source: 'check',
    tone: 'ok',
    candidateId: 'c7',
    target: 'checks',
  } as const;
  const journal = [
    entry('构建', check),
    entry('格式', { ...check, at: now - 5000, details: ['说明'] }),
    entry('旧候选', { ...check, at: now - 10000, candidateId: 'c6', target: undefined }),
    entry('未通过', { ...check, at: now - 20000, tone: 'danger' }),
  ];
  render(<TaskJournal detail={{ task, journal }} onTarget={onTarget} />);
  expect(screen.getByText('旧候选')).toBeVisible();
  expect(screen.getByText('未通过')).toBeVisible();
  await user.click(screen.getByText(/2 条检查记录/));
  const item = within(screen.getByText(/2 条检查记录/).closest('details')!);
  expect(item.getByText('15:32:42')).toBeVisible();
  expect(item.getByText('说明')).toBeVisible();
  expect(item.getByText('契约 v2')).toBeVisible();
  expect(item.getByText('c7')).toBeVisible();
  await user.click(item.getByRole('button', { name: '核对依据' }));
  expect(onTarget).toHaveBeenCalledWith('checks');
});

it('links only recorded phases and focuses the requested group by local date without opening every item', async () => {
  const user = userEvent.setup();
  const onOpenHistory = vi.fn();
  const journal = [
    entry('基线记录', { phase: 'BASELINE' }),
    entry('核对范围', { phase: 'PLAN', at: now - 60_000 }),
    entry('第一次核对', { phase: 'PLAN', at: now - 86_400_000 }),
  ];
  const detail = { task, journal, progress: { summary: '基线执行中', phase: 'BASELINE' as const } };
  const { rerender } = render(<TaskSteps detail={detail} onOpenHistory={onOpenHistory} />);
  const stages = screen.getByRole('list', { name: '阶段进度条' });
  expect(stages.querySelector('[aria-current="step"]')).toHaveAttribute('data-phase', 'BASELINE');
  expect(within(stages).getAllByRole('button')).toHaveLength(2);
  await user.tab();
  await user.keyboard('{Enter}');
  expect(onOpenHistory).toHaveBeenCalledWith('PLAN');
  rerender(<TaskJournal detail={detail} full phase="PLAN" />);
  expect(screen.getAllByText('本地时间')).toHaveLength(2);
  const group = document.activeElement!.closest('details')!;
  expect(group).toHaveAttribute('open');
  expect(group).toHaveAttribute('data-phase', 'PLAN');
  expect(group).toHaveTextContent('核对范围');
  await user.click(group.querySelector('summary')!);
  expect(group).not.toHaveAttribute('open');
});

it('uses only recorded legacy activity and never labels inspections with a guessed contract', async () => {
  const user = userEvent.setup();
  setLocale('en');
  const { rerender } = render(
    <TaskJournal detail={{ task, activity: [{ at: now, label: 'Historical record' }] }} />,
  );
  await user.click(screen.getByText('Historical record'));
  expect(screen.queryByText(/Contract v/)).toBeNull();
  rerender(
    <TaskJournal
      detail={{ task, journal: [], activity: [{ at: now, label: 'Historical record' }] }}
    />,
  );
  expect(screen.getByText('No activity recorded yet.')).toBeVisible();
  expect(screen.queryByText('Historical record')).toBeNull();
  rerender(
    <TaskJournal
      detail={{
        journal: [
          {
            id: 'only',
            phase: 'INSPECTION',
            at: now,
            actor: 'Baton',
            source: 'check',
            tone: 'ok',
            label: 'Inspection ready',
          },
        ],
      }}
    />,
  );
  await user.click(screen.getByText('Inspection ready'));
  expect(screen.getByText('Read only')).toBeVisible();
  expect(screen.queryByText(/Contract v/)).toBeNull();
  expect(formatTaskTime(now)).toBe('15:32');
});

it('never treats a baseline, replay or old contract as a saved change in legacy data', async () => {
  const user = userEvent.setup();
  const candidates = [
    { id: 'base', specVersion: 2, purpose: 'baseline', createdAt: now },
    { id: 'other', specVersion: 1, createdAt: now },
    { id: 'replayed', specVersion: 2, kind: 'replay', createdAt: now },
  ] as const;
  const { rerender } = render(<TaskJournal detail={{ task, candidates: [...candidates] }} />);
  expect(screen.getByText('暂无执行记录。')).toBeVisible();
  rerender(
    <TaskJournal
      detail={{
        task,
        candidates: [{ id: 'current', specVersion: 2, createdAt: now }, ...candidates],
      }}
    />,
  );
  await user.click(screen.getByText('已保存本轮改动'));
  expect(screen.getByText('current')).toBeVisible();
  expect(screen.queryByText('other')).toBeNull();
});

it('formats durations cleanly across seconds, minutes and hours', () => {
  expect(formatTaskDuration(45_000, 'zh-CN')).toBe('45 秒');
  expect(formatTaskDuration(900_000, 'zh-CN')).toBe('15 分钟');
  expect(formatTaskDuration(912_000, 'zh-CN')).toBe('15 分 12 秒');
  expect(formatTaskDuration(4_320_000, 'en')).toBe('1h 12m');
});

it('supports CodeBlock diff highlighting, soft-wrap toggle, and verified copy feedback', async () => {
  const user = userEvent.setup();
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  });
  render(
    <CodeBlock diff label="a1b2c3d4 → e5f6a7b8" code={'@@ -1,2 +1,2 @@\n-old line\n+new line'} />,
  );
  expect(screen.getByText('3 行')).toBeVisible();
  const wrapBtn = screen.getByRole('button', { name: '取消换行' });
  expect(wrapBtn).toHaveAttribute('aria-pressed', 'true');
  await user.click(wrapBtn);
  expect(screen.getByRole('button', { name: '自动换行' })).toHaveAttribute('aria-pressed', 'false');
  await user.click(screen.getByRole('button', { name: '复制' }));
  expect(writeText).toHaveBeenCalledWith('@@ -1,2 +1,2 @@\n-old line\n+new line');
  expect(await screen.findByRole('button', { name: '已复制' })).toBeVisible();
});

it('closes InlinePanel on Escape and navigates More menu with arrow keys', async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  const onTab = vi.fn();
  render(
    <TaskDetail
      taskId="task-1234567890"
      title="测试详情"
      onBack={vi.fn()}
      tab="overview"
      onTab={onTab}
      focus={
        <InlinePanel onClose={onClose}>
          <button type="button">内部按钮</button>
        </InlinePanel>
      }
      overview={<div>概览内容</div>}
      journal={<div>记录内容</div>}
      evidence={<div>证据内容</div>}
      info={<div>信息内容</div>}
    />,
  );
  const inner = screen.getByRole('button', { name: '内部按钮' });
  inner.focus();
  await user.keyboard('{Escape}');
  expect(onClose).toHaveBeenCalledOnce();

  const more = screen.getByRole('button', { name: '更多操作' });
  await user.click(more);
  await user.keyboard('{ArrowDown}');
  expect(screen.getByRole('button', { name: '任务信息' })).toHaveFocus();
  await user.keyboard('{ArrowDown}');
  expect(screen.getByRole('button', { name: '执行记录' })).toHaveFocus();
  await user.keyboard('{ArrowDown}');
  expect(screen.getByRole('button', { name: '复制任务编号' })).toHaveFocus();
});

it('filters full activity log by issues and user decisions and renders empty-metadata rows as non-expandable leaves', async () => {
  const user = userEvent.setup();
  const journal = [
    {
      id: 'draft-fail',
      actor: 'Baton',
      at: now,
      phase: 'DRAFT' as const,
      label: '校验失败',
      source: 'check' as const,
      tone: 'danger' as const,
      details: ['缺少验收条件'],
    },
    {
      id: 'draft-decide',
      actor: '用户',
      at: now - 1000,
      phase: 'DRAFT' as const,
      label: '用户确认范围',
      source: 'decision' as const,
      tone: 'ok' as const,
      details: ['确认范围'],
    },
    {
      id: 'plain-leaf',
      actor: 'Baton',
      at: now - 2000,
      phase: 'DRAFT' as const,
      label: '心跳记录',
      source: 'system' as const,
      tone: 'neutral' as const,
    },
  ];
  render(<TaskJournal detail={{ journal }} full />);
  expect(screen.getByText('心跳记录', { selector: 'span' }).closest('summary')).toBeNull();
  expect(screen.getByText('校验失败', { selector: 'span' }).closest('summary')).not.toBeNull();

  await user.click(screen.getByRole('button', { name: /异常与警告/ }));
  expect(screen.getByText('校验失败', { selector: 'span' })).toBeVisible();
  expect(screen.queryByText('用户确认范围', { selector: 'span' })).toBeNull();
  expect(screen.queryByText('心跳记录', { selector: 'span' })).toBeNull();

  await user.click(screen.getByRole('button', { name: /用户决定/ }));
  expect(screen.getByText('用户确认范围', { selector: 'span' })).toBeVisible();
  expect(screen.queryByText('校验失败', { selector: 'span' })).toBeNull();

  await user.click(screen.getByRole('button', { name: /全部/ }));
  expect(screen.getByText('心跳记录', { selector: 'span' })).toBeVisible();
});

it('shows tab badges without altering tab text and preserves journal filter and open rows across tab switches', async () => {
  const user = userEvent.setup();
  const journal: TaskJournalEntry[] = [
    entry('检查异常', {
      at: now,
      phase: 'VERIFY',
      tone: 'warn',
      source: 'check',
      details: ['需要复查'],
    }),
    entry('正常运行', {
      at: now - 1000,
      phase: 'VERIFY',
      tone: 'neutral',
      source: 'execution',
    }),
  ];
  function Harness({ taskId }: { taskId: string }) {
    const [tab, setTab] = useState<DetailTab>('overview');
    return (
      <TaskDetail
        taskId={taskId}
        title="页签状态测试"
        onBack={vi.fn()}
        tab={tab}
        onTab={setTab}
        badges={{ journal: { count: 2 }, evidence: { tone: 'warn' } }}
        focus={<div>焦点区</div>}
        overview={<div>概览内容</div>}
        journal={<TaskJournal detail={{ task, journal }} full />}
        evidence={<div>证据内容</div>}
        info={<div>信息内容</div>}
      />
    );
  }
  const { rerender } = render(<Harness taskId="task-a" />);
  expect(screen.getAllByRole('tab').map((el) => el.textContent)).toEqual([
    '概览',
    '执行记录',
    '证据',
    '任务信息',
  ]);
  expect(
    screen.getByRole('tab', { name: '执行记录' }).querySelector('[data-count="2"]'),
  ).not.toBeNull();
  expect(
    screen.getByRole('tab', { name: '证据' }).querySelector('[data-tone="warn"]'),
  ).not.toBeNull();

  await user.click(screen.getByRole('tab', { name: '执行记录' }));
  await user.click(screen.getByRole('button', { name: /异常与警告/ }));
  await user.click(screen.getByText('检查异常', { selector: 'span' }));
  expect(screen.getByText('需要复查')).toBeVisible();

  await user.click(screen.getByRole('tab', { name: '证据' }));
  expect(screen.getByText('证据内容')).toBeVisible();

  await user.click(screen.getByRole('tab', { name: '执行记录' }));
  expect(screen.getByRole('button', { name: /异常与警告/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(screen.getByText('需要复查')).toBeVisible();
  expect(screen.queryByText('正常运行')).toBeNull();

  // Switching to a new task resets preserved tab state cleanly
  rerender(<Harness taskId="task-b" />);
  expect(screen.getByRole('button', { name: /全部/ })).toHaveAttribute('aria-pressed', 'true');
});

it('builds clickable editor file:line links on diff rows and lets users switch editors', async () => {
  const user = userEvent.setup();
  localStorage.removeItem('baton.editor');
  const diff = [
    'diff --git a/apps/web/src/App.tsx b/apps/web/src/App.tsx',
    '--- a/apps/web/src/App.tsx',
    '+++ b/apps/web/src/App.tsx',
    '@@ -10,1 +12,1 @@',
    '-old line',
    '+new line',
  ].join('\n');
  render(<CodeBlock diff code={diff} basePath="/Users/river/Documents/Baton" />);
  expect(screen.getByRole('link', { name: '12' })).toHaveAttribute(
    'href',
    'vscode://file/Users/river/Documents/Baton/apps/web/src/App.tsx:12',
  );
  expect(screen.getByRole('link', { name: '10' })).toHaveAttribute(
    'href',
    'vscode://file/Users/river/Documents/Baton/apps/web/src/App.tsx:12',
  );
  const fileLink = screen.getByRole('link', {
    name: 'diff --git a/apps/web/src/App.tsx b/apps/web/src/App.tsx',
  });
  expect(fileLink).toHaveAttribute(
    'href',
    'vscode://file/Users/river/Documents/Baton/apps/web/src/App.tsx',
  );
  await user.selectOptions(screen.getByLabelText('点击行号打开的编辑器'), 'cursor');
  expect(
    screen.getByRole('link', {
      name: 'diff --git a/apps/web/src/App.tsx b/apps/web/src/App.tsx',
    }),
  ).toHaveAttribute('href', 'cursor://file/Users/river/Documents/Baton/apps/web/src/App.tsx');
  localStorage.removeItem('baton.editor');
});

it('renders structured review evidence cards with editor links and a raw-text toggle', async () => {
  const user = userEvent.setup();
  localStorage.removeItem('baton.editor');
  const reviewRaw = [
    'Review review:aa5cdc48 · integration=antigravity (gemini-4-neon-high) · kind=independent · independence=L2 · valid=true',
    'Verdict: changes_requested',
    'Redlines:',
    '  [pass] no_scope_creep: 改动全部在约定范围内',
    'Findings:',
    '  [high] F-1 apps/web/src/App.tsx:42 — 缺少空状态处理 | 列表为空时白屏',
    'Acceptance:',
    '  [fail] AC-1: apps/web/src/App.tsx:42-48 尚未覆盖空状态',
    'Rechecks:',
    '  [resolved] 8ed96a52-9d98-4bc4-9e02-4ab1755c7eb8:empty-state-check: apps/web/src/App.tsx:45 已补充空态处理',
  ].join('\n');
  render(
    <EvidenceViewer
      category="review"
      content={reviewRaw}
      basePath="/Users/river/Documents/Baton"
    />,
  );
  expect(screen.getByText('需修改')).toBeVisible();
  expect(screen.getByText('antigravity')).toBeVisible();
  expect(screen.getByText('无越界修改')).toBeVisible();
  expect(screen.getByText('缺少空状态处理')).toBeVisible();
  expect(screen.getByText('已解决')).toBeVisible();
  expect(screen.getByText('empty-state-check')).toBeVisible();
  expect(screen.getByRole('link', { name: 'apps/web/src/App.tsx:42' })).toHaveAttribute(
    'href',
    'vscode://file/Users/river/Documents/Baton/apps/web/src/App.tsx:42',
  );
  expect(screen.getByRole('link', { name: 'App.tsx:45' })).toHaveAttribute(
    'href',
    'vscode://file/Users/river/Documents/Baton/apps/web/src/App.tsx:45',
  );
  await user.click(screen.getByRole('button', { name: '查看原文' }));
  expect(screen.getByText(/Verdict: changes_requested/)).toBeVisible();
});

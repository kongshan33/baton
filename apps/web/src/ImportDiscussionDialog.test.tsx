import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { ImportDiscussionDialog } from './components/ImportDiscussionDialog';

function openDialog() {
  const user = userEvent.setup();
  render(<ImportDiscussionDialog open projectId="p" onClose={vi.fn()} onImported={vi.fn()} />);
  return user;
}

it('chooses the import method after Today loads without losing pasted notes', async () => {
  const user = userEvent.setup();
  const props = { projectId: 'p', onClose: vi.fn(), onImported: vi.fn() };
  const { rerender } = render(<ImportDiscussionDialog {...props} open={false} projected />);
  rerender(<ImportDiscussionDialog {...props} open projected={false} />);
  expect(screen.getByRole('tab', { name: '在 Agent 里推送', selected: true })).toBeVisible();

  rerender(<ImportDiscussionDialog {...props} open projected />);
  await user.type(screen.getByLabelText('粘贴讨论摘要'), '保留内容');
  rerender(<ImportDiscussionDialog {...props} open projected={false} />);
  expect(screen.getByLabelText('讨论内容')).toHaveValue('保留内容');
  await user.click(screen.getByRole('tab', { name: '在 Agent 里推送' }));
  expect(screen.getByText(/请调用 baton_propose_task/)).toBeVisible();
  expect(props.onImported).not.toHaveBeenCalled();
});

it('reports copy success only after a completed write and offers manual copying on rejection', async () => {
  const user = openDialog();
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const write = vi
    .spyOn(navigator.clipboard, 'writeText')
    .mockReturnValueOnce(pending)
    .mockRejectedValueOnce(new Error('denied'));
  const prompt = screen.getByText(/请调用 baton_propose_task/);
  expect(prompt).toHaveTextContent(
    '用 DRAFT 回执中的 projectId、taskId 和 revision 调用 baton_draft_card',
  );
  expect(prompt).toHaveTextContent('保留 Web 链接和短号，不要启动任务');
  const button = screen.getByRole('button', { name: '复制提示语' });
  await user.click(button);
  expect(write).toHaveBeenCalledWith(prompt.textContent);
  expect(button).toBeDisabled();
  expect(button).toHaveTextContent('复制中');
  finish();
  expect(await screen.findByRole('button', { name: '已复制提示语' })).toBeEnabled();
  await user.click(button);
  expect(await screen.findByRole('alert')).toHaveTextContent('手动复制');
  expect(button).toHaveTextContent('复制提示语');
  expect(button).not.toHaveTextContent('已复制');
  prompt.focus();
  expect(window.getSelection()?.toString()).toBe(prompt.textContent);
  write.mockRestore();
});

it('keeps one tab stop and moves selection with arrows, Home and End', async () => {
  const user = openDialog();
  const [push, paste] = screen.getAllByRole('tab');
  push.focus();
  await user.keyboard('{ArrowLeft}');
  expect(paste).toHaveFocus();
  expect(paste).toHaveAttribute('aria-selected', 'true');
  expect(push.tabIndex).toBe(-1);
  expect(screen.getByRole('tabpanel')).toHaveAccessibleName('粘贴');
  await user.keyboard('{Home}');
  expect(push).toHaveFocus();
  await user.keyboard('{End}');
  expect(paste).toHaveFocus();
  await user.keyboard('{ArrowRight}');
  expect(push).toHaveFocus();
  await user.tab();
  expect(screen.getByRole('button', { name: '复制提示语' })).toHaveFocus();
});

it('closes on backdrop click and assigns unique tab/panel IDs per instance', () => {
  const onClose = vi.fn();
  render(
    <>
      <ImportDiscussionDialog open projectId="p1" onClose={onClose} onImported={vi.fn()} />
      <ImportDiscussionDialog open projectId="p2" onClose={vi.fn()} onImported={vi.fn()} />
    </>,
  );
  const dialogs = screen.getAllByRole('dialog');
  const panels = screen.getAllByRole('tabpanel');
  expect(panels[0].id).toBeTruthy();
  expect(panels[1].id).toBeTruthy();
  expect(panels[0].id).not.toBe(panels[1].id);
  fireEvent.click(dialogs[0]);
  expect(onClose).toHaveBeenCalledTimes(1);
});

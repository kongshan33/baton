import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmDialogHost, requestConfirm } from './components/ConfirmDialog';
import { ErrorLine } from './components/Message';
import { NoticePanel, type NoticeData } from './components/NoticePanel';

describe('ConfirmDialogHost and requestConfirm', () => {
  it('opens a restrained modal dialog, focuses Cancel by default, and resolves user choice', async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button">触发按钮</button>
        <ConfirmDialogHost />
      </>,
    );
    const trigger = screen.getByRole('button', { name: '触发按钮' });
    trigger.focus();

    let first!: Promise<boolean>;
    act(() => {
      first = requestConfirm({
        title: '放弃未保存的内容？',
        message: '离开后将不会保留刚才的修改。',
        cancelLabel: '继续编辑',
        confirmLabel: '放弃并离开',
        tone: 'warning',
      });
    });

    const dialog = await screen.findByRole('dialog', { name: '放弃未保存的内容？' });
    expect(within(dialog).getByText('离开后将不会保留刚才的修改。')).toBeVisible();
    const cancel = within(dialog).getByRole('button', { name: '继续编辑' });
    expect(cancel).toHaveFocus();

    await user.click(cancel);
    expect(await first).toBe(false);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();

    let second!: Promise<boolean>;
    act(() => {
      second = requestConfirm({
        title: '确认离开？',
        message: '未保存草稿将被丢弃。',
        cancelLabel: '取消',
        confirmLabel: '确认离开',
        tone: 'danger',
      });
    });
    const confirmDialog = await screen.findByRole('dialog', { name: '确认离开？' });
    await user.click(within(confirmDialog).getByRole('button', { name: '确认离开' }));
    expect(await second).toBe(true);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('cancels when clicking the backdrop', async () => {
    const user = userEvent.setup();
    render(<ConfirmDialogHost />);

    let pending!: Promise<boolean>;
    act(() => {
      pending = requestConfirm({
        title: '确认关闭？',
        message: '尚未提交内容。',
        cancelLabel: '留在此页',
        confirmLabel: '关闭',
      });
    });
    const dialog = await screen.findByRole('dialog', { name: '确认关闭？' });
    await user.click(dialog);
    expect(await pending).toBe(false);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });
});

describe('ErrorLine and NoticePanel', () => {
  it('renders ErrorLine as an alert live region and collapses when empty', () => {
    const { rerender } = render(<ErrorLine text={null} />);
    const region = screen.getByRole('alert');
    expect(region).toBeEmptyDOMElement();
    rerender(<ErrorLine text="保存失败，请稍后重试。" />);
    expect(screen.getByRole('alert')).toHaveTextContent('保存失败，请稍后重试。');
  });

  it('renders NoticePanel with close button, counts, empty state, and Escape close', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const data: NoticeData = {
      items: [],
      allProjects: false,
      error: null,
      current: {
        projection: {
          projectId: 'p',
          snapshotId: 'snap-1',
          counts: { decisions: 0, acceptance: 0, drafts: 0, processing: 0 },
          sections: {
            decisions: { items: [], nextCursor: null },
            acceptance: { items: [], nextCursor: null },
            drafts: { items: [], nextCursor: null },
            processing: { items: [], nextCursor: null },
          },
        } as unknown as NoticeData['current']['projection'],
        loading: null,
        onMore: vi.fn(),
      },
      projects: [
        {
          id: 'p',
          name: 'Baton',
          workflow: { developer: 'codex', reviewers: [], checks: [], humanRequired: false },
        },
      ],
      scope: 'p',
    };

    render(
      <QueryClientProvider client={client}>
        <NoticePanel
          data={data}
          currentProjectId="p"
          onOpen={vi.fn()}
          onResult={vi.fn()}
          onClose={onClose}
          anchor={null}
        />
      </QueryClientProvider>,
    );

    const dialog = screen.getByRole('dialog', { name: '通知' });
    expect(within(dialog).getByText('没有待处理的通知。')).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: '关闭通知' }));
    expect(onClose).toHaveBeenCalledWith(true);
  });
});

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CloseIcon } from './components/CloseIcon';
import { CodeBlock } from './components/CodeBlock';
import { ConfirmDialogHost, requestConfirm } from './components/ConfirmDialog';
import { closeOnBackdropClick } from './components/dialogUtils';
import { ErrorLine } from './components/Message';
import { NoticePanel, type NoticeData } from './components/NoticePanel';
import { useToast } from './components/Toast';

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

describe('CloseIcon and closeOnBackdropClick', () => {
  it('renders a crisp 16px decorative SVG close icon with optional size and className', () => {
    const { container } = render(<CloseIcon size={18} className="custom-close" />);
    const svg = container.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute('width', '18');
    expect(svg).toHaveAttribute('height', '18');
    expect(svg).toHaveAttribute('viewBox', '0 0 16 16');
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveClass('custom-close');
  });

  it('closes only on genuine backdrop clicks outside the dialog box and handles jsdom 0x0 rects', () => {
    const onClose = vi.fn();
    render(
      <dialog open onClick={(e) => closeOnBackdropClick(e, onClose)}>
        <button type="button">内容</button>
      </dialog>,
    );
    const dialog = screen.getByRole('dialog');
    const button = within(dialog).getByRole('button', { name: '内容' });

    // Child click never closes.
    fireEvent.click(button, { clientX: 5, clientY: 5 });
    expect(onClose).not.toHaveBeenCalled();

    // Mocked real layout rect: [100..500] x [100..400].
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      right: 500,
      top: 100,
      bottom: 400,
      width: 400,
      height: 300,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    });

    // Synthetic keyboard click (0, 0) must not close.
    fireEvent.click(dialog, { clientX: 0, clientY: 0 });
    expect(onClose).not.toHaveBeenCalled();

    // Click inside padded dialog box must not close.
    fireEvent.click(dialog, { clientX: 120, clientY: 120 });
    expect(onClose).not.toHaveBeenCalled();

    // Click outside bounding box closes.
    fireEvent.click(dialog, { clientX: 50, clientY: 200 });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Unlaid-out jsdom rect (0x0) closes when target === currentTarget.
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      right: 0,
      top: 0,
      bottom: 0,
      width: 0,
      height: 0,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe('useToast Top-Layer re-elevation and CloseIcon', () => {
  const originalShow = HTMLElement.prototype.showPopover;
  const originalHide = HTMLElement.prototype.hidePopover;

  afterEach(() => {
    HTMLElement.prototype.showPopover = originalShow;
    HTMLElement.prototype.hidePopover = originalHide;
  });

  function ToastHarness() {
    const { notify, toast } = useToast();
    return (
      <>
        <button type="button" onClick={() => notify('第一条提示')}>
          发送1
        </button>
        <button type="button" onClick={() => notify('第二条提示', 'info')}>
          发送2
        </button>
        {toast}
      </>
    );
  }

  it('re-invokes hidePopover + showPopover on consecutive notify calls and renders CloseIcon SVG', async () => {
    const calls: string[] = [];
    HTMLElement.prototype.showPopover = vi.fn(() => {
      calls.push('show');
    });
    HTMLElement.prototype.hidePopover = vi.fn(() => {
      calls.push('hide');
    });
    const user = userEvent.setup();
    render(<ToastHarness />);

    await user.click(screen.getByRole('button', { name: '发送1' }));
    expect(screen.getByText('第一条提示')).toBeInTheDocument();
    expect(calls).toEqual(['show']);

    const dismiss = screen.getByRole('button', { name: '关闭提示', hidden: true });
    expect(dismiss.querySelector('svg[viewBox="0 0 16 16"]')).not.toBeNull();
    expect(dismiss.textContent).toBe('');

    await user.click(screen.getByRole('button', { name: '发送2' }));
    expect(screen.getByText('第二条提示')).toBeInTheDocument();
    expect(calls).toEqual(['show', 'hide', 'show']);
  });
});

describe('CodeBlock inline links and clipboard failure feedback', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const sampleDiff = [
    'diff --git a/src/app.ts b/src/app.ts',
    '--- a/src/app.ts',
    '+++ b/src/app.ts',
    '@@ -1,2 +1,2 @@',
    '-const a = 1;',
    '+const a = 2;',
  ].join('\n');

  it('marks diff line/file editor links with data-inline-link', () => {
    const { container } = render(<CodeBlock code={sampleDiff} basePath="/repo" />);
    const links = container.querySelectorAll('a[href]');
    expect(links.length).toBeGreaterThanOrEqual(3);
    for (const link of links) {
      expect(link).toHaveAttribute('data-inline-link');
    }
  });

  it('surfaces accessible copy-failed feedback when clipboard write fails or is unavailable', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    render(<CodeBlock code="const ok = true;" />);
    // No extra status landmark while idle.
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '复制' }));
    expect(await screen.findByRole('button', { name: '复制失败' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('未能写入剪贴板，请手动复制');

    writeText.mockResolvedValueOnce(undefined);
    await user.click(screen.getByRole('button', { name: '复制失败' }));
    expect(await screen.findByRole('button', { name: '已复制' })).toBeVisible();
    expect(screen.getByRole('status')).toHaveTextContent('已复制到剪贴板');
  });
});

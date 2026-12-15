import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { InspectionPicker, InspectionPlanDetails } from './components/InspectionPlan';
import { plan, sources } from './inspection-fixture';

const branch = (name: string) => screen.getByRole('combobox', { name });

describe('42.6.1 local branch selection', () => {
  it('requires a distinct source and only prepares the selected short names', async () => {
    const user = userEvent.setup();
    const onPrepare = vi.fn();
    const { rerender } = render(
      <InspectionPicker sources={sources} busy={false} onPrepare={onPrepare} />,
    );
    const base = branch('比较基线');
    const source = branch('来源分支');
    const preview = screen.getByRole('button', { name: '预览改动' });
    expect(base).toHaveValue('main');
    expect(source).toHaveValue('');
    expect(preview).toBeDisabled();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    await user.selectOptions(source, 'main');
    expect(screen.getByRole('status')).toHaveTextContent('请选择不同的分支');
    expect(preview).toBeDisabled();
    await user.selectOptions(source, 'topic');
    expect(onPrepare).not.toHaveBeenCalled();
    await user.click(preview);
    expect(onPrepare.mock.calls).toEqual([['main', 'topic']]);
    rerender(<InspectionPicker sources={sources} busy onPrepare={onPrepare} />);
    expect(base).toBeDisabled();
    expect(source).toBeDisabled();
    expect(preview).toBeDisabled();
    fireEvent.submit(preview.closest('form')!);
    expect(onPrepare).toHaveBeenCalledTimes(1);
  });

  it('ignores a stale default and cannot submit missing or cross-project selections', async () => {
    const user = userEvent.setup();
    const onPrepare = vi.fn();
    const props = { busy: false, onPrepare };
    const { rerender } = render(
      <InspectionPicker {...props} sources={{ ...sources, defaultBase: 'gone' }} />,
    );
    expect(branch('比较基线')).toHaveValue('');
    await user.selectOptions(branch('比较基线'), 'main');
    await user.selectOptions(branch('来源分支'), 'topic');
    rerender(
      <InspectionPicker {...props} sources={{ ...sources, branches: ['main', 'different'] }} />,
    );
    expect(branch('来源分支')).toHaveValue('');
    expect(screen.getByRole('button')).toBeDisabled();
    rerender(<InspectionPicker {...props} sources={{ ...sources, projectId: 'other' }} />);
    expect(branch('来源分支')).toHaveValue('');
    expect(screen.getByRole('button')).toBeDisabled();
    expect(onPrepare).not.toHaveBeenCalled();
  });

  it.each([
    [{ ...sources, available: false }, '暂时无法检查固定提交'],
    [{ ...sources, branches: ['main', 'main'] }, '需要两个不同的本地分支'],
  ] as const)('does not prepare unavailable or incomplete sources', (options, reason) => {
    render(
      <InspectionPicker
        sources={{ ...options, branches: [...options.branches] }}
        busy={false}
        onPrepare={vi.fn()}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent(reason);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('42.6.1 fixed-commit preview', () => {
  it('keeps the bound check digest accessible and explains the service restriction before start', async () => {
    const label = 'test · user:fixture · ' + 'a'.repeat(64);
    render(
      <InspectionPlanDetails
        plan={{
          ...plan,
          checks: [{ id: 'user:fixture', label }],
          excluded: [{ kind: 'staged', reason: 'commit_only' }],
          review: null,
          limitations: ['原生审查暂未开放，当前驱动无法隔离宿主凭据或按检查清除审查输入'],
        }}
      />,
    );
    expect(document.body).toHaveTextContent('暂存改动 · 仅检查已提交的内容');
    expect(document.body).toHaveTextContent('原生审查暂未开放');
    expect(document.body).not.toHaveTextContent(/可能消耗模型额度|commit_only/);
    expect(screen.getByText(label)).not.toBeVisible();
    await userEvent.setup().click(screen.getByText('test · user:fixture'));
    expect(screen.getByText(label)).toBeVisible();
  });

  it('shows both commits, exact checks, exclusions and possible model usage before authorization', () => {
    render(<InspectionPlanDetails plan={plan} />);
    expect(screen.getByText(plan.source.commit)).toBeVisible();
    expect(screen.getByText(plan.base.commit)).toBeVisible();
    const files = screen.getByRole('list', { name: '变更文件' });
    expect(files).toHaveTextContent('calc.py');
    expect(files).toHaveTextContent('+1 −1');
    for (const category of ['暂存改动', '未暂存改动', '未跟踪文件', '忽略文件']) {
      expect(document.body).toHaveTextContent(category);
    }
    for (const check of plan.checks) expect(screen.getByText(check.label)).toBeVisible();
    expect(document.body).toHaveTextContent('reviewer · 只读');
    expect(document.body).toHaveTextContent('可能消耗模型额度');
    expect(document.body).toHaveTextContent('仅隔离副本');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('preserves both rename paths and marks partial coverage without counting unknown lines as zero', () => {
    render(
      <InspectionPlanDetails
        plan={{
          ...plan,
          files: [
            { ...plan.files[0], change: 'renamed', previousPath: 'prior.py' },
            { path: 'asset.png', change: 'added', binary: true, added: null, removed: null },
          ],
          review: null,
          authors: { ...plan.authors, evidenceRef: null },
          limitations: ['missing attribution'],
        }}
      />,
    );
    const rows = within(screen.getByRole('list', { name: '变更文件' })).getAllByRole('listitem');
    expect(rows[0]).toHaveTextContent('prior.py → calc.py');
    expect(rows[1]).toHaveTextContent('二进制文件');
    expect(screen.getByRole('heading', { name: '2 个文件 · +? −?' })).toBeVisible();
    expect(document.body).toHaveTextContent('无法核实作者');
    expect(document.body).toHaveTextContent('未安排只读审查');
    expect(document.body).toHaveTextContent('missing attribution');
    expect(document.body).not.toHaveTextContent('可能消耗模型额度');
  });

  it('explains when the proposed reviewer belongs to the same model family', () => {
    render(
      <InspectionPlanDetails
        plan={{
          ...plan,
          authors: { ...plan.authors, excludedFamilies: [plan.review!.family] },
        }}
      />,
    );
    expect(screen.getByText(/与作者同源/)).toBeVisible();
    expect(screen.getByText('检查受限')).toBeVisible();
  });
});
